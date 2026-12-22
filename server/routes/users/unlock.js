// /api/users/me/unlock — "내 커뮤니티 글"을 여는 지문·얼굴 인증
// 커뮤니티 글은 누구나 보지만 작성자는 익명이다. 내가 쓴 글 목록·내 글 표시·내 글 알림·수정·삭제는
// 이 인증을 통과해 받은 열람권(5분, utils/activityToken.js)이 있어야 된다.
//
// 로그인 정보를 훔친 사람이 자기 휴대폰의 지문으로 통과하지 못하도록 인증은 "등록된 기기"에서만 된다.
//  - 첫 기기: 비밀번호를 다시 입력하면 학교 이메일로 6자리 코드를 보내고, 그 코드를 입력한 기기가 등록된다.
//    비밀번호까지 털려도 학교 메일함을 열 수 없으면 등록하지 못한다. 메일을 못 받으면 관리자가 본인 확인 뒤 코드를 준다.
//    학교 이메일이 등록되지 않은 계정(이메일 인증 전 가입)은 이때 학교 이메일을 입력하고, 코드를 맞히면 그 주소가 등록된다.
//  - 다음 기기부터: 이미 등록된 기기에서 띄운 6자리 코드를 입력해야 등록된다.
// 인증을 통과한 기기에는 열람권과 함께 기기 증표도 준다 (utils/trustedDevice.js).
//
// 기기 종류
//  - 웹/PWA: WebAuthn(플랫폼 인증기 = 삼성 지문, iPhone Face ID 등). 서버가 서명과 본인 인증(UV) 플래그를 확인한다.
//  - 휴대폰 앱(Capacitor): 기기 생체인증을 통과한 뒤, 등록할 때 앱에 저장해 둔 무작위 비밀값을 보낸다.
const crypto = require("crypto");
const express = require("express");
const router = express.Router();
const User = require("../../models/User");
const auth = require("../../middleware/authMiddleware");
const { NATIVE_APP_ORIGINS } = require("../../constants/origins");
const { issueActivityToken, requireActivityToken } = require("../../utils/activityToken");
const { issueDeviceToken, loadTrust } = require("../../utils/trustedDevice");
const { newCode, saveDeviceCode, redeemDeviceCode } = require("../../utils/deviceCodes");
const { resolveSchoolEmail, maskEmail, mailConfigured, sendMail } = require("../../utils/schoolEmail");
const { dropTrustedSockets } = require("../../socket/chatSocket");
const { checkAndRecordAttempt, resetAttempts } = require("../../utils/codeAttemptLimiter");
const { issueChallenge, readRegistration, verifyRegistration, verifyAssertion, b64u } = require("../../utils/webauthn");
const v = require("../../utils/validate");

const MAX_DEVICES = 10; // 사용자당 등록 기기 수 (넘으면 오래된 것부터 지운다)
const CODE_TTL_MS = 5 * 60 * 1000;
const MAIL_CODE_TTL_MS = 10 * 60 * 1000;

const sha256 = (value) => crypto.createHash("sha256").update(value).digest();

const loadDevices = async (userId) => {
  const me = await User.findById(userId).select("+webauthnCredentials studentId nickname schoolEmail").lean();
  if (!me) throw new v.HttpError(404, "사용자를 찾을 수 없습니다.");
  return { me, devices: me.webauthnCredentials || [] };
};

const issueRegistration = (me, first) => ({
  ...issueChallenge({ typ: "reg", uid: String(me._id), first }),
  user: { id: b64u(Buffer.from(String(me._id), "hex")), name: me.studentId, displayName: me.nickname },
});

// 앱 기기는 서버가 생체인증 결과를 직접 확인할 수 없어 앱을 믿는 방식이므로, 웹 페이지에서는 쓰지 못하게 한다.
const requireNativeApp = (req) => {
  if (!NATIVE_APP_ORIGINS.includes(req.headers.origin)) {
    throw new v.HttpError(403, "휴대폰 앱에서만 쓸 수 있는 인증 방식입니다.");
  }
};
const readSecret = (value) => {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value)) v.fail("기기 인증 값이 올바르지 않습니다.");
  return sha256(value).toString("hex");
};

// 코드·비밀번호를 계속 틀리면 잠근다 (15분에 5번, 넘으면 30분). 맞히면 resetAttempts로 푼다.
const guardAttempts = (key) => {
  const { allowed, retryAfterMs } = checkAndRecordAttempt(key);
  if (!allowed) throw new v.HttpError(429, `시도 횟수를 초과했어요. ${Math.ceil(retryAfterMs / 60000)}분 뒤에 다시 시도해주세요.`);
};

// 인증을 통과한 기기에 주는 것: 5분짜리 열람권(token)과 오래 가는 기기 증표(deviceToken)
const grant = (userId, credentialId) => ({
  ...issueActivityToken(userId),
  deviceToken: issueDeviceToken(userId, credentialId),
});

// GET /api/users/me/unlock/options — 일회용 챌린지와 내 기기 목록. needsFirstDevice면 등록된 기기가 하나도 없다.
// isTrustedDevice: 이 기기가 등록된 기기로 확인됐는지
router.get("/me/unlock/options", auth, async (req, res) => {
  try {
    const { me, devices } = await loadDevices(req.user.id);
    res.json({
      unlock: {
        ...issueChallenge({ typ: "unlock", uid: req.user.id }),
        credentialIds: devices.filter((d) => !d.secretHash).map((d) => d.credentialId),
      },
      appDeviceIds: devices.filter((d) => d.secretHash).map((d) => d.credentialId),
      needsFirstDevice: devices.length === 0,
      isTrustedDevice: (await loadTrust(req.user.id, req.headers["x-device-token"])).trusted,
      // 계정에 등록된 학교 이메일(가림). null이면 첫 기기를 등록할 때 학교 이메일을 입력받는다
      schoolEmail: me.schoolEmail ? maskEmail(me.schoolEmail) : null,
    });
  } catch (err) {
    v.handleError(res, err);
  }
});

// 첫 기기 등록 코드를 보낼 주소. 계정에 등록된 학교 이메일이 있으면 그 주소로만 보낸다 (입력한 주소는 쓰지 않는다).
// 학교 이메일 인증이 생기기 전에 가입해 등록된 주소가 없으면 본인이 입력한 학교 이메일로 보내고,
// 그 코드를 맞히면 계정에 등록한다 (redeem). 학교 계정 아이디는 학번이 아니므로 학번@bu.ac.kr로 짐작하지 않는다.
// pending: 코드를 맞혔을 때 계정에 등록할 주소
const firstDeviceMailTarget = async (me, rawEmail) => {
  if (me.schoolEmail) return { to: me.schoolEmail, pending: null };
  const to = resolveSchoolEmail(rawEmail);
  if (!to) v.fail(rawEmail ? "학교 이메일(@bu.ac.kr)만 등록할 수 있어요." : "등록된 학교 이메일이 없어요. 학교 이메일(@bu.ac.kr)을 입력해주세요.");
  if (await User.exists({ schoolEmail: to, _id: { $ne: me._id } })) v.fail("이미 다른 계정에 등록된 학교 이메일이에요.");
  return { to, pending: to };
};

// 첫 기기 등록 코드를 학교 이메일로 보낸다. 보냈으면 가린 주소, 못 보냈으면 null을 돌려준다.
const mailFirstDeviceCode = async (me, { to, pending }) => {
  if (!mailConfigured()) return null;
  const code = newCode();
  const warning = "본인이 요청하지 않았다면 누군가 내 비밀번호를 알고 있다는 뜻이에요. 코드를 아무에게도 알려주지 말고 바로 비밀번호를 바꿔주세요.";
  try {
    await sendMail({
      to,
      subject: "[빅데이터 커뮤니티] 내 글 잠금 기기 등록 코드",
      text: `기기 등록 코드는 ${code} 입니다. 10분 안에 입력해주세요.\n\n${warning}`,
      html: `<p>기기 등록 코드는 <strong>${code}</strong> 입니다. 10분 안에 입력해주세요.</p><p>${warning}</p>`,
    });
  } catch (err) {
    console.error("기기 등록 코드 메일 발송 실패:", err.code || "", err.message);
    return null;
  }
  saveDeviceCode(me._id, code, { ttlMs: MAIL_CODE_TTL_MS, first: true, email: pending });
  return maskEmail(to);
};

// 입력한 학교 이메일로 간 코드를 맞혔으면 그 메일함의 주인이므로 계정에 등록한다 (아직 등록된 주소가 없을 때만)
const saveSchoolEmail = async (userId, email) => {
  try {
    await User.updateOne({ _id: userId, schoolEmail: null }, { $set: { schoolEmail: email, schoolEmailVerifiedAt: new Date() } });
  } catch (err) {
    if (err.code === 11000) throw new v.HttpError(409, "이미 다른 계정에 등록된 학교 이메일이에요.");
    throw err;
  }
};

// POST /api/users/me/unlock/devices/first — { password, email? }. 첫 기기 등록 코드를 학교 이메일로 보낸다.
// email: 계정에 등록된 학교 이메일이 없을 때만 쓴다 (options의 schoolEmail이 null).
// 응답 sentTo: 보낸 주소(가림). null이면 보내지 못한 것이므로 관리자에게 코드를 받아야 한다.
router.post("/me/unlock/devices/first", auth, async (req, res) => {
  try {
    const { password, email } = req.body || {};
    if (typeof password !== "string" || !password) v.fail("비밀번호를 입력해주세요.");
    const attemptKey = `unlock-password:${req.user.id}`;
    guardAttempts(attemptKey);
    const account = await User.findById(req.user.id);
    // 401은 클라이언트가 로그아웃으로 처리하므로 403으로 돌려준다
    if (!account || !(await account.comparePassword(password))) throw new v.HttpError(403, "비밀번호가 맞지 않아요.");
    resetAttempts(attemptKey);
    const { me, devices } = await loadDevices(req.user.id);
    if (devices.length) throw new v.HttpError(403, "이미 등록된 기기가 있어요. 등록된 기기에서 코드를 받아 입력해주세요.");
    const target = await firstDeviceMailTarget(me, email);
    guardAttempts(`unlock-mail:${req.user.id}`); // 메일을 계속 보내게 만들지 못하게 한다
    res.json({ sentTo: await mailFirstDeviceCode(me, target) });
  } catch (err) {
    v.handleError(res, err);
  }
});

// POST /api/users/me/unlock/devices — 이 기기 등록. 등록할 때도 지문·얼굴을 확인하므로 바로 열람권을 준다.
// { method: "webauthn", token, id, clientDataJSON, authenticatorData, publicKey, publicKeyAlgorithm }
// 또는 앱에서 { method: "native", token, id, secret }
router.post("/me/unlock/devices", auth, async (req, res) => {
  try {
    const body = req.body || {};
    const { first } = readRegistration(req.user.id, body.token);
    let device;
    if (body.method === "webauthn") {
      device = verifyRegistration(req.user.id, body);
    } else if (body.method === "native") {
      requireNativeApp(req);
      if (typeof body.id !== "string" || !/^app-[A-Za-z0-9_-]{16,64}$/.test(body.id)) v.fail("기기 id가 올바르지 않습니다.");
      device = { credentialId: body.id, secretHash: readSecret(body.secret) };
    } else {
      v.fail("인증 방식을 선택해주세요.");
    }

    // "첫 기기" 토큰을 받아 둔 사이에 다른 기기가 먼저 등록됐으면 거절한다 (조건과 추가를 한 번에 처리)
    const added = await User.updateOne(
      {
        _id: req.user.id,
        "webauthnCredentials.credentialId": { $ne: device.credentialId },
        ...(first ? { "webauthnCredentials.0": { $exists: false } } : {}),
      },
      { $push: { webauthnCredentials: { $each: [{ ...device, createdAt: new Date() }], $slice: -MAX_DEVICES } } }
    );
    if (added.matchedCount === 0) throw new v.HttpError(403, "이미 등록된 기기가 있어요. 등록된 기기에서 코드를 받아 입력해주세요.");
    // 등록 전에는 모든 기기를 믿었으므로, 이미 연결돼 있던 다른 기기의 소켓에서 익명 채팅을 끊는다
    if (first) dropTrustedSockets(req.user.id);
    res.status(201).json({ credentialId: device.credentialId, ...grant(req.user.id, device.credentialId) });
  } catch (err) {
    v.handleError(res, err);
  }
});

// POST /api/users/me/unlock — 등록된 기기로 인증하고 열람권을 받는다.
// { method: "webauthn", token, credentialId, clientDataJSON, authenticatorData, signature }
// 또는 앱에서 { method: "native", credentialId, secret }
router.post("/me/unlock", auth, async (req, res) => {
  try {
    const body = req.body || {};
    if (!["webauthn", "native"].includes(body.method)) v.fail("인증 방식을 선택해주세요.");
    const isNative = body.method === "native";
    if (isNative) requireNativeApp(req);

    const { devices } = await loadDevices(req.user.id);
    const device = devices.find((d) => d.credentialId === body.credentialId && !!d.secretHash === isNative);
    if (!device) throw new v.HttpError(403, "등록되지 않은 기기예요.");

    const used = { "webauthnCredentials.$.lastUsedAt": new Date() };
    if (isNative) {
      const ok = crypto.timingSafeEqual(Buffer.from(readSecret(body.secret), "hex"), Buffer.from(device.secretHash, "hex"));
      if (!ok) throw new v.HttpError(403, "등록되지 않은 기기예요.");
    } else {
      used["webauthnCredentials.$.signCount"] =
        verifyAssertion({ userId: req.user.id, credential: device, body }).signCount;
    }
    await User.updateOne({ _id: req.user.id, "webauthnCredentials.credentialId": device.credentialId }, { $set: used });
    res.json(grant(req.user.id, device.credentialId));
  } catch (err) {
    v.handleError(res, err);
  }
});

// ── 코드로 기기 추가 ── (utils/deviceCodes.js)
// POST /api/users/me/unlock/devices/code — 인증을 마친 기기에서 새 기기용 6자리 코드를 만든다.
router.post("/me/unlock/devices/code", auth, (req, res) => {
  try {
    requireActivityToken(req);
    const code = newCode();
    saveDeviceCode(req.user.id, code, { ttlMs: CODE_TTL_MS });
    res.status(201).json({ code, expiresIn: CODE_TTL_MS / 1000 });
  } catch (err) {
    v.handleError(res, err);
  }
});

// POST /api/users/me/unlock/devices/redeem — { code }를 입력하면 기기 등록용 챌린지를 준다 (첫 기기·다음 기기 공통).
router.post("/me/unlock/devices/redeem", auth, async (req, res) => {
  try {
    const attemptKey = `unlock-device:${req.user.id}`;
    guardAttempts(attemptKey);

    const redeemed = redeemDeviceCode(req.user.id, req.body?.code);
    if (!redeemed) throw new v.HttpError(403, "코드가 맞지 않거나 만료됐어요. 새 코드를 받아 다시 입력해주세요.");
    resetAttempts(attemptKey);
    if (redeemed.email) await saveSchoolEmail(req.user.id, redeemed.email);
    const { me } = await loadDevices(req.user.id);
    res.json({ register: issueRegistration(me, redeemed.first) });
  } catch (err) {
    v.handleError(res, err);
  }
});

module.exports = router;
