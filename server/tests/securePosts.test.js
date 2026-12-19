// 보안 글: 2중 암호화 저장 + 지문·Face ID(WebAuthn / 앱 생체인증) 열람
const crypto = require("crypto");
const mongoose = require("mongoose");
const { setupDb, createUser, api, createPost, User, Post } = require("./helpers");
const { encryptSecureBody, decryptSecureBody } = require("../utils/postCrypto");
const Report = require("../models/Report");

const ORIGIN = "https://bigding.test";
process.env.CLIENT_URL = ORIGIN;

setupDb();

const SECRET_TEXT = "비밀 본문: 시험 족보 공유";
const b64u = (buf) => Buffer.from(buf).toString("base64url");
const sha256 = (data) => crypto.createHash("sha256").update(data).digest();

// 휴대폰 플랫폼 인증기(지문·Face ID)를 흉내 내는 소프트웨어 인증기 (ES256)
const makeAuthenticator = (origin = ORIGIN) => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const credId = crypto.randomBytes(16);
  const rpIdHash = sha256(new URL(origin).hostname);
  let counter = 0;
  const authData = (flags, extra = Buffer.alloc(0)) => {
    const head = Buffer.alloc(37);
    rpIdHash.copy(head, 0);
    head[32] = flags;
    head.writeUInt32BE(counter, 33);
    return Buffer.concat([head, extra]);
  };
  return {
    id: b64u(credId),
    register(challenge, token) {
      const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge, origin }));
      const len = Buffer.alloc(2);
      len.writeUInt16BE(credId.length);
      const attested = Buffer.concat([Buffer.alloc(16), len, credId, Buffer.from([0xa0])]);
      return {
        token,
        id: b64u(credId),
        clientDataJSON: b64u(clientDataJSON),
        authenticatorData: b64u(authData(0x45, attested)), // UP + UV + AT
        publicKey: b64u(publicKey.export({ type: "spki", format: "der" })),
        publicKeyAlgorithm: -7,
      };
    },
    assert(challenge, token, { flags = 0x05, count, type = "webauthn.get" } = {}) {
      if (count !== undefined) counter = count;
      const clientDataJSON = Buffer.from(JSON.stringify({ type, challenge, origin }));
      const ad = authData(flags);
      const signature = crypto.sign("sha256", Buffer.concat([ad, sha256(clientDataJSON)]), privateKey);
      return {
        method: "webauthn",
        token,
        credentialId: b64u(credId),
        clientDataJSON: b64u(clientDataJSON),
        authenticatorData: b64u(ad),
        signature: b64u(signature),
      };
    },
  };
};

const createSecurePost = (token, body = {}) => createPost(token, { content: SECRET_TEXT, isSecure: "true", ...body });

// 옵션 받기 → (처음이면 등록) → 서명해서 잠금 해제
const unlockWithWebAuthn = async (token, postId, authenticator, assertOpts) => {
  const options = await api(token).get(`/api/posts/${postId}/unlock/options`);
  expect(options.status).toBe(200);
  if (!options.body.unlock.credentialIds.includes(authenticator.id)) {
    const reg = await api(token).post("/api/posts/secure/credentials")
      .send(authenticator.register(options.body.register.challenge, options.body.register.token));
    expect(reg.status).toBe(201);
  }
  const fresh = await api(token).get(`/api/posts/${postId}/unlock/options`);
  return api(token).post(`/api/posts/${postId}/unlock`)
    .send(authenticator.assert(fresh.body.unlock.challenge, fresh.body.unlock.token, assertOpts));
};

describe("보안 글 저장 (2중 암호화)", () => {
  test("DB에는 본문이 평문으로 남지 않고, 데이터 키도 마스터 키로 암호화되어 있다", async () => {
    const { token } = await createUser();
    const created = await createSecurePost(token);
    expect(created.isSecure).toBe(true);
    expect(created.secureBody).toBeUndefined();

    const raw = await mongoose.connection.db.collection("posts").findOne({ _id: new mongoose.Types.ObjectId(created._id) });
    expect(raw.content).toBe("");
    expect(raw.images).toEqual([]);
    expect(raw.secureBody).toMatchObject({ v: 1, kid: expect.any(String), key: expect.any(String), data: expect.any(String) });
    expect(JSON.stringify(raw)).not.toContain("족보");
    expect(decryptSecureBody(raw._id, raw.secureBody)).toEqual({ content: SECRET_TEXT, images: [] });
  });

  test("암호문을 다른 글로 옮기면 열리지 않는다 (글 id에 묶임)", () => {
    const a = new mongoose.Types.ObjectId();
    const b = new mongoose.Types.ObjectId();
    const sealed = encryptSecureBody(a, { content: "x", images: [] });
    expect(() => decryptSecureBody(b, sealed)).toThrow();
    expect(() => decryptSecureBody(a, { ...sealed, data: sealed.data.slice(0, -4) + "AAAA" })).toThrow();
  });

  test("POST_ENCRYPTION_KEY를 새로 넣어도 예전 키로 암호화한 글은 계속 열린다", () => {
    const id = new mongoose.Types.ObjectId();
    const before = encryptSecureBody(id, { content: "old", images: [] });
    process.env.POST_ENCRYPTION_KEY = crypto.randomBytes(32).toString("base64");
    try {
      const after = encryptSecureBody(id, { content: "new", images: [] });
      expect(after.kid).not.toBe(before.kid);
      expect(decryptSecureBody(id, before).content).toBe("old");
      expect(decryptSecureBody(id, after).content).toBe("new");
    } finally {
      delete process.env.POST_ENCRYPTION_KEY;
    }
  });

  test("상세·목록·검색 응답에는 본문·미리보기·암호문이 없다", async () => {
    const author = await createUser();
    const viewer = await createUser();
    const post = await createSecurePost(author.token, {
      title: "보안 제목",
      poll: JSON.stringify({ question: "몇 시?", options: ["1시", "2시"] }),
    });

    const detail = await api(viewer.token).get(`/api/posts/${post._id}`);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ isSecure: true, content: "", images: [], poll: null, contentPreview: "", thumbnail: null });
    expect(detail.body.secureBody).toBeUndefined();

    const list = await api(viewer.token).get("/api/posts?board=all&cursor=&limit=20");
    expect(list.body.items[0]).toMatchObject({ id: post._id, isSecure: true, contentPreview: "" });

    const legacy = await api(viewer.token).get("/api/posts");
    expect(legacy.body[0].secureBody).toBeUndefined();
    expect(legacy.body[0].content).toBe("");

    const byContent = await api(viewer.token).get(`/api/search?q=${encodeURIComponent("족보")}&type=post&cursor=`);
    expect(byContent.body.items).toHaveLength(0);
  });

  test("일반 글은 그대로 평문 저장이고 isSecure=false", async () => {
    const { token } = await createUser();
    const post = await createPost(token, { content: "공개 본문" });
    expect(post.isSecure).toBe(false);
    expect((await Post.findById(post._id)).content).toBe("공개 본문");
  });

  test("잘못된 분류 값은 400", async () => {
    const { token } = await createUser();
    const res = await api(token).post("/api/posts").send({ board: "free", title: "t", content: "c", isSecure: "maybe" });
    expect(res.status).toBe(400);
  });
});

describe("보안 글 열람 — 웹/PWA 생체인증(WebAuthn)", () => {
  test("기기 등록 후 지문·Face ID 서명으로 본문·사진·투표를 받는다", async () => {
    const author = await createUser();
    const viewer = await createUser();
    const post = await createSecurePost(author.token, {
      poll: JSON.stringify({ question: "몇 시?", options: ["1시", "2시"] }),
    });
    const phone = makeAuthenticator();
    const res = await unlockWithWebAuthn(viewer.token, post._id, phone);
    expect(res.status).toBe(200);
    expect(res.body.content).toBe(SECRET_TEXT);
    expect(res.body.images).toEqual([]);
    expect(res.body.poll).toMatchObject({ question: "몇 시?", totalVotes: 0 });

    const me = await User.findById(viewer.id).select("+webauthnCredentials");
    expect(me.webauthnCredentials).toHaveLength(1);
    expect(me.webauthnCredentials[0].credentialId).toBe(phone.id);
    // 기본 조회에는 기기 키가 나오지 않는다
    expect((await User.findById(viewer.id)).webauthnCredentials).toBeUndefined();
  });

  test("지문·얼굴 인증(UV) 없이 화면만 누른 서명은 거부", async () => {
    const { token } = await createUser();
    const post = await createSecurePost(token);
    const res = await unlockWithWebAuthn(token, post._id, makeAuthenticator(), { flags: 0x01 });
    expect(res.status).toBe(403);
  });

  test("다른 키로 만든 서명·다른 글의 챌린지·다른 사이트 서명은 거부", async () => {
    const { token } = await createUser();
    const post = await createSecurePost(token);
    const other = await createSecurePost(token);
    const phone = makeAuthenticator();
    expect((await unlockWithWebAuthn(token, post._id, phone)).status).toBe(200);

    // 다른 글에서 받은 챌린지로 서명해 이 글을 열려고 하면 거부
    const otherOptions = await api(token).get(`/api/posts/${other._id}/unlock/options`);
    const crossPost = await api(token).post(`/api/posts/${post._id}/unlock`)
      .send(phone.assert(otherOptions.body.unlock.challenge, otherOptions.body.unlock.token));
    expect(crossPost.status).toBe(403);

    // 등록 안 된 키(같은 credentialId를 사칭)로 만든 서명은 거부
    const options = await api(token).get(`/api/posts/${post._id}/unlock/options`);
    const forged = makeAuthenticator().assert(options.body.unlock.challenge, options.body.unlock.token);
    const res = await api(token).post(`/api/posts/${post._id}/unlock`).send({ ...forged, credentialId: phone.id });
    expect(res.status).toBe(403);

    // 피싱 사이트(다른 origin)에서 받은 서명은 거부
    const phishing = makeAuthenticator("https://evil.test");
    const reg = await api(token).post("/api/posts/secure/credentials")
      .send(phishing.register(options.body.register.challenge, options.body.register.token));
    expect(reg.status).toBe(403);
  });

  test("서명 카운터가 뒤로 가면(복제 의심) 거부", async () => {
    const { token } = await createUser();
    const post = await createSecurePost(token);
    const phone = makeAuthenticator();
    expect((await unlockWithWebAuthn(token, post._id, phone, { count: 5 })).status).toBe(200);
    expect((await unlockWithWebAuthn(token, post._id, phone, { count: 5 })).status).toBe(403);
    expect((await unlockWithWebAuthn(token, post._id, phone, { count: 6 })).status).toBe(200);
  });

  test("만료·위조된 챌린지 토큰은 거부", async () => {
    const { token } = await createUser();
    const post = await createSecurePost(token);
    const phone = makeAuthenticator();
    await unlockWithWebAuthn(token, post._id, phone);
    const res = await api(token).post(`/api/posts/${post._id}/unlock`).send(phone.assert("abc", "not-a-token"));
    expect(res.status).toBe(403);
  });
});

describe("보안 글 열람 — 휴대폰 앱 생체인증", () => {
  test("앱 WebView 주소에서 온 요청만 받는다", async () => {
    const { token } = await createUser();
    const post = await createSecurePost(token);
    const fromApp = await api(token).post(`/api/posts/${post._id}/unlock`).set("Origin", "https://localhost").send({ method: "native" });
    expect(fromApp.status).toBe(200);
    expect(fromApp.body.content).toBe(SECRET_TEXT);

    const fromWeb = await api(token).post(`/api/posts/${post._id}/unlock`).set("Origin", ORIGIN).send({ method: "native" });
    expect(fromWeb.status).toBe(403);
    const noMethod = await api(token).post(`/api/posts/${post._id}/unlock`).send({});
    expect(noMethod.status).toBe(400);
  });
});

describe("보안 글 권한", () => {
  test("일반 글은 잠금 해제 대상이 아니다(400), 나만 보기 글은 남이 열 수 없다(403)", async () => {
    const author = await createUser();
    const other = await createUser();
    const normal = await createPost(author.token);
    expect((await api(author.token).get(`/api/posts/${normal._id}/unlock/options`)).status).toBe(400);

    const hidden = await createSecurePost(author.token, { visibility: "private" });
    const res = await api(other.token).post(`/api/posts/${hidden._id}/unlock`).set("Origin", "https://localhost").send({ method: "native" });
    expect(res.status).toBe(403);
  });

  test("인증 없으면 401", async () => {
    const { token } = await createUser();
    const post = await createSecurePost(token);
    expect((await api().post(`/api/posts/${post._id}/unlock`).send({ method: "native" })).status).toBe(401);
  });
});

describe("보안 글 수정", () => {
  test("본문 수정은 다시 암호화되고, 일반↔보안 전환도 된다", async () => {
    const { token } = await createUser();
    const post = await createSecurePost(token);

    const edited = await api(token).patch(`/api/posts/${post._id}`).send({ content: "고친 비밀 본문" });
    expect(edited.status).toBe(200);
    expect(edited.body.secureBody).toBeUndefined();
    let doc = await Post.findById(post._id).select("+secureBody");
    expect(doc.content).toBe("");
    expect(decryptSecureBody(doc._id, doc.secureBody).content).toBe("고친 비밀 본문");

    // 제목만 바꿔도 본문은 그대로 유지
    await api(token).patch(`/api/posts/${post._id}`).send({ title: "새 제목" });
    doc = await Post.findById(post._id).select("+secureBody");
    expect(decryptSecureBody(doc._id, doc.secureBody).content).toBe("고친 비밀 본문");

    // 일반 글로 전환하면 평문으로 돌아오고 암호문은 지워진다
    await api(token).patch(`/api/posts/${post._id}`).send({ isSecure: false });
    doc = await Post.findById(post._id).select("+secureBody");
    expect(doc.isSecure).toBe(false);
    expect(doc.content).toBe("고친 비밀 본문");
    expect(doc.secureBody).toBeUndefined();

    // 다시 보안 글로
    await api(token).patch(`/api/posts/${post._id}`).send({ isSecure: "true" });
    doc = await Post.findById(post._id).select("+secureBody");
    expect(doc.isSecure).toBe(true);
    expect(doc.content).toBe("");
    expect(decryptSecureBody(doc._id, doc.secureBody).content).toBe("고친 비밀 본문");
  });
});

describe("관리자 신고 처리", () => {
  test("신고된 보안 글은 관리자가 내용을 확인할 수 있고, 암호문은 내려가지 않는다", async () => {
    const author = await createUser();
    const admin = await createUser({ isAdmin: true });
    const post = await createSecurePost(author.token);
    const report = await Report.create({ reporter: admin.id, targetType: "post", targetId: post._id, reason: "기타" });
    const res = await api(admin.token).get(`/api/reports/${report._id}/target`);
    expect(res.status).toBe(200);
    expect(res.body.post.content).toBe(SECRET_TEXT);
    expect(res.body.post.secureBody).toBeUndefined();
  });

  test("삭제 로그에 보안 글 본문이 평문으로 남지 않는다", async () => {
    const { token } = await createUser();
    const post = await createSecurePost(token);
    expect((await api(token).delete(`/api/posts/${post._id}`)).status).toBe(200);
    const log = await mongoose.connection.db.collection("adminactionlogs").findOne({});
    expect(JSON.stringify(log)).not.toContain("족보");
  });
});
