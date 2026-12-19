// 보안 글 열람: 지문·Face ID 인증을 거쳐야 암호화된 본문을 풀어서 내려준다.
//  - 웹/PWA: WebAuthn(플랫폼 인증기 = 삼성 지문, iPhone Face ID 등). 서버가 서명과 본인 인증(UV) 플래그를 확인한다.
//  - 휴대폰 앱(Capacitor): 기기 생체인증 플러그인으로 확인한 뒤 요청한다. 앱 WebView 주소에서 온 요청만 받는다.
const express = require("express");
const router = express.Router();
const Post = require("../../models/Post");
const User = require("../../models/User");
const auth = require("../../middleware/authMiddleware");
const { canAccessPost, sameId } = require("../../utils/access");
const { toPoll } = require("../../utils/serializers");
const { decryptSecureBody } = require("../../utils/postCrypto");
const { issueChallenge, verifyRegistration, verifyAssertion, b64u } = require("../../utils/webauthn");
const { NATIVE_APP_ORIGINS } = require("../../constants/origins");
const v = require("../../utils/validate");

const MAX_CREDENTIALS = 10; // 사용자당 등록 기기 수 (넘으면 오래된 것부터 지운다)

// 열 수 있는 보안 글을 불러온다. 상세 조회(GET /:id)와 같은 기준으로 404/403을 던진다.
const loadSecurePost = async (id, userId, select) => {
  if (!v.isId(id)) throw new v.HttpError(404, "게시물을 찾을 수 없습니다.");
  const query = Post.findById(id);
  if (select) query.select(select);
  const post = await query;
  if (!post || post.isDeleted || (post.isBlocked && !sameId(post.author, userId))) {
    throw new v.HttpError(404, "게시물을 찾을 수 없습니다.");
  }
  if (!(await canAccessPost(post, userId))) throw new v.HttpError(403, "권한이 없습니다.");
  if (!post.isSecure) throw new v.HttpError(400, "보안 글이 아닙니다.");
  return post;
};

// GET /api/posts/:id/unlock/options — 웹 생체인증에 쓸 일회용 챌린지 (열람용 + 이 기기 첫 등록용)
router.get("/:id/unlock/options", auth, async (req, res) => {
  try {
    const post = await loadSecurePost(req.params.id, req.user.id);
    const me = await User.findById(req.user.id).select("+webauthnCredentials studentId nickname").lean();
    if (!me) throw new v.HttpError(404, "사용자를 찾을 수 없습니다.");
    res.json({
      unlock: {
        ...issueChallenge({ typ: "unlock", uid: req.user.id, pid: String(post._id) }),
        credentialIds: (me.webauthnCredentials || []).map((c) => c.credentialId),
      },
      register: {
        ...issueChallenge({ typ: "reg", uid: req.user.id }),
        user: { id: b64u(Buffer.from(String(me._id), "hex")), name: me.studentId, displayName: me.nickname },
      },
    });
  } catch (err) {
    v.handleError(res, err);
  }
});

// POST /api/posts/secure/credentials — 이 기기의 생체인증 키 등록 (웹/PWA 첫 열람 때 한 번)
router.post("/secure/credentials", auth, async (req, res) => {
  try {
    const cred = verifyRegistration(req.user.id, req.body || {});
    await User.updateOne({ _id: req.user.id }, { $pull: { webauthnCredentials: { credentialId: cred.credentialId } } });
    await User.updateOne(
      { _id: req.user.id },
      { $push: { webauthnCredentials: { $each: [{ ...cred, createdAt: new Date() }], $slice: -MAX_CREDENTIALS } } }
    );
    res.status(201).json({ credentialId: cred.credentialId });
  } catch (err) {
    v.handleError(res, err);
  }
});

// POST /api/posts/:id/unlock — { method: "webauthn", token, credentialId, clientDataJSON, authenticatorData, signature }
//                              또는 { method: "native" } (휴대폰 앱에서 기기 생체인증을 통과한 뒤)
// 성공하면 복호화한 { content, images, poll }을 돌려준다. 결과는 저장하지 않으므로 볼 때마다 인증해야 한다.
router.post("/:id/unlock", auth, async (req, res) => {
  try {
    const post = await loadSecurePost(req.params.id, req.user.id, "+secureBody");
    const { method } = req.body || {};

    if (method === "webauthn") {
      const me = await User.findById(req.user.id).select("+webauthnCredentials").lean();
      const credential = (me?.webauthnCredentials || []).find((c) => c.credentialId === req.body.credentialId);
      if (!credential) throw new v.HttpError(403, "이 기기의 생체인증이 등록되어 있지 않아요. 다시 시도해주세요.");
      const { signCount } = verifyAssertion({ userId: req.user.id, postId: String(post._id), credential, body: req.body });
      await User.updateOne(
        { _id: req.user.id, "webauthnCredentials.credentialId": credential.credentialId },
        { $set: { "webauthnCredentials.$.signCount": signCount, "webauthnCredentials.$.lastUsedAt": new Date() } }
      );
    } else if (method === "native") {
      // 브라우저 페이지는 Origin 헤더를 바꿀 수 없으므로, 웹에서는 이 방식으로 WebAuthn을 건너뛸 수 없다.
      if (!NATIVE_APP_ORIGINS.includes(req.headers.origin)) {
        throw new v.HttpError(403, "휴대폰 앱에서만 쓸 수 있는 인증 방식입니다.");
      }
    } else {
      v.fail("인증 방식을 선택해주세요.");
    }

    const body = decryptSecureBody(post._id, post.secureBody);
    res.json({ content: body.content, images: body.images, poll: toPoll(post.poll, req.user.id) });
  } catch (err) {
    v.handleError(res, err);
  }
});

module.exports = router;
