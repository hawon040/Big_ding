// 마이페이지 "내 커뮤니티 글" 잠금: 지문·얼굴 인증(WebAuthn / 앱) + 등록된 기기에서만 열림
const crypto = require("crypto");
const { setupDb, createUser, api, createPost, User } = require("./helpers");

// 실제로 메일을 보내지 않고 보낸 내용만 모은다
const mails = [];
jest.mock("../utils/schoolEmail", () => ({
  ...jest.requireActual("../utils/schoolEmail"),
  mailConfigured: () => true,
  sendMail: jest.fn(),
}));
const { sendMail } = require("../utils/schoolEmail");
beforeEach(() => {
  mails.length = 0;
  sendMail.mockReset().mockImplementation(async (mail) => mails.push(mail));
});

const ORIGIN = "https://bigding.test";
process.env.CLIENT_URL = ORIGIN;

setupDb();

const APP = "https://localhost";
const BASE = "/api/users/me/unlock";
const b64u = (buf) => Buffer.from(buf).toString("base64url");
const sha256 = (data) => crypto.createHash("sha256").update(data).digest();

// 휴대폰 플랫폼 인증기(지문·Face ID)를 흉내 내는 소프트웨어 인증기 (ES256)
const makePhone = (origin = ORIGIN) => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const credId = crypto.randomBytes(16);
  const authData = (flags, counter = 0, extra = Buffer.alloc(0)) => {
    const head = Buffer.alloc(37);
    sha256(new URL(origin).hostname).copy(head, 0);
    head[32] = flags;
    head.writeUInt32BE(counter, 33);
    return Buffer.concat([head, extra]);
  };
  return {
    id: b64u(credId),
    register({ challenge, token }, { flags = 0x45 } = {}) { // UP + UV + AT
      const len = Buffer.alloc(2);
      len.writeUInt16BE(credId.length);
      return {
        method: "webauthn", token, id: b64u(credId),
        clientDataJSON: b64u(JSON.stringify({ type: "webauthn.create", challenge, origin })),
        authenticatorData: b64u(authData(flags, 0, Buffer.concat([Buffer.alloc(16), len, credId, Buffer.from([0xa0])]))),
        publicKey: b64u(publicKey.export({ type: "spki", format: "der" })),
        publicKeyAlgorithm: -7,
      };
    },
    assert({ challenge, token }, { flags = 0x05, count = 0 } = {}) {
      const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge, origin }));
      const ad = authData(flags, count);
      return {
        method: "webauthn", token, credentialId: b64u(credId),
        clientDataJSON: b64u(clientDataJSON), authenticatorData: b64u(ad),
        signature: b64u(crypto.sign("sha256", Buffer.concat([ad, sha256(clientDataJSON)]), privateKey)),
      };
    },
  };
};

const options = async (token) => (await api(token).get(`${BASE}/options`)).body;
const register = (token, body) => api(token).post(`${BASE}/devices`).send(body);
const PASSWORD = "password1!"; // helpers.createUser의 비밀번호
// email: 학교 이메일이 등록되지 않은 계정이 입력하는 주소 (등록된 계정은 이 값을 쓰지 않는다). 기본은 겹치지 않는 주소
const firstDevice = (token, password = PASSWORD, email = `m${crypto.randomBytes(4).toString("hex")}@bu.ac.kr`) =>
  api(token).post(`${BASE}/devices/first`).send({ password, email });
const redeem = (token, code) => api(token).post(`${BASE}/devices/redeem`).send({ code });
const mailedCode = () => mails.at(-1).text.match(/\d{6}/)[0];
// 첫 기기 등록용 챌린지: 비밀번호 → 학교 이메일로 받은 코드
const firstRegister = async (token) => {
  await firstDevice(token);
  return (await redeem(token, mailedCode())).body.register;
};
const unlock = async (token, phone, opts) =>
  api(token).post(BASE).send(phone.assert((await options(token)).unlock, opts));
const myPosts = (me, activity) => {
  const req = api(me.token).get(`/api/users/${me.id}/posts`);
  return activity ? req.set("X-Activity-Token", activity) : req;
};
// 첫 기기를 등록한 사용자
const withPhone = async () => {
  const me = await createUser();
  const phone = makePhone();
  const res = await register(me.token, phone.register((await firstRegister(me.token))));
  expect(res.status).toBe(201);
  return { me, phone, activity: res.body.token };
};

describe("내 글 목록 잠금", () => {
  test("로그인만으로는 403, 지문·얼굴 인증을 하면 보인다", async () => {
    const { me, phone, activity } = await withPhone();
    await createPost(me.token, { title: "내가 쓴 글" });
    expect((await myPosts(me)).status).toBe(403);
    expect((await api(me.token).get(`/api/users/${me.id}/comments`)).status).toBe(403);
    expect((await myPosts(me, activity)).body.items.map((p) => p.title)).toEqual(["내가 쓴 글"]);

    const again = await unlock(me.token, phone);
    expect(again.body).toEqual({ token: expect.any(String), expiresIn: 300, deviceToken: expect.any(String) });
    expect((await myPosts(me, again.body.token)).status).toBe(200);
  });

  test("로그인 토큰이나 다른 사람의 열람권으로는 열 수 없다", async () => {
    const { me } = await withPhone();
    const other = await withPhone();
    expect((await myPosts(me, me.token)).status).toBe(403);
    expect((await myPosts(me, other.activity)).status).toBe(403);
    // 남의 목록은 내 열람권이 있어도 볼 수 없다
    const peek = await api(other.me.token).get(`/api/users/${me.id}/posts`).set("X-Activity-Token", other.activity);
    expect(peek.status).toBe(403);
  });

  test("열람권은 5분 뒤 만료된다", async () => {
    const { me, activity } = await withPhone();
    const now = Date.now();
    const spy = jest.spyOn(Date, "now").mockReturnValue(now + 6 * 60 * 1000);
    try {
      expect((await myPosts(me, activity)).status).toBe(403);
    } finally {
      spy.mockRestore();
    }
  });

  test("로그인하지 않으면 401", async () => {
    expect((await api().get(`${BASE}/options`)).status).toBe(401);
    expect((await api().post(BASE).send({ method: "native" })).status).toBe(401);
  });
});

describe("계정을 훔친 사람이 자기 휴대폰으로 시도", () => {
  test("등록된 기기가 있으면 새 기기는 코드 없이 등록할 수 없다", async () => {
    const { me } = await withPhone();
    const opts = await options(me.token);
    expect(opts.needsFirstDevice).toBe(false);
    // 비밀번호를 알아도 등록된 기기가 있으면 첫 기기로 등록할 수 없다
    expect((await firstDevice(me.token)).status).toBe(403);
    // 열람용 챌린지를 등록에 돌려써도 안 된다
    expect((await register(me.token, makePhone().register(opts.unlock))).status).toBe(403);
    expect((await unlock(me.token, makePhone())).status).toBe(403);
  });

  test("주인보다 먼저 받아 둔 '첫 기기' 등록 요청도, 주인이 등록한 뒤에는 거절된다", async () => {
    const me = await createUser();
    const stolen = (await firstRegister(me.token));
    expect((await register(me.token, makePhone().register((await firstRegister(me.token))))).status).toBe(201);
    expect((await register(me.token, makePhone().register(stolen))).status).toBe(403);
    expect((await User.findById(me.id).select("+webauthnCredentials")).webauthnCredentials).toHaveLength(1);
  });

  test("등록된 기기가 없어도 비밀번호를 모르면 첫 기기로 등록할 수 없고, 5번 넘게 틀리면 잠긴다", async () => {
    const me = await createUser();
    const opts = await options(me.token);
    expect(opts).toMatchObject({ needsFirstDevice: true });
    expect(opts.register).toBeUndefined();
    expect((await register(me.token, makePhone().register(opts.unlock))).status).toBe(403);
    expect((await firstDevice(me.token, { $ne: null })).status).toBe(400);
    for (let i = 0; i < 5; i += 1) expect((await firstDevice(me.token, "wrong")).status).toBe(403);
    expect((await firstDevice(me.token)).status).toBe(429); // 잠긴 동안에는 맞는 비밀번호도 안 된다
  });

  test("비밀번호까지 털려도 학교 이메일로 간 코드가 없으면 첫 기기로 등록할 수 없다", async () => {
    const me = await createUser({ schoolEmail: "hong.gd@bu.ac.kr" });
    const res = await firstDevice(me.token);
    expect(res.body).toEqual({ sentTo: "ho*****@bu.ac.kr" }); // 코드나 챌린지는 응답에 없다
    expect(mails).toHaveLength(1);
    const wrong = String((Number(mailedCode()) + 1) % 1_000_000).padStart(6, "0");
    expect((await redeem(me.token, wrong)).status).toBe(403);
    expect((await redeem(me.token, mailedCode())).status).toBe(200);
  });

  test("가입할 때 인증한 학교 이메일이 있으면 다른 주소를 넣어도 그 주소로만 보내고, 다른 사람은 그 코드를 쓸 수 없다", async () => {
    const me = await createUser({ schoolEmail: "hong.gd@bu.ac.kr" });
    expect((await options(me.token)).schoolEmail).toBe("ho*****@bu.ac.kr");
    expect((await firstDevice(me.token, PASSWORD, "thief@bu.ac.kr")).status).toBe(200);
    expect(mails.map((m) => m.to)).toEqual(["hong.gd@bu.ac.kr"]);
    expect((await redeem((await createUser()).token, mailedCode())).status).toBe(403);
    expect((await redeem(me.token, mailedCode())).status).toBe(200);
    expect((await User.findById(me.id)).schoolEmail).toBe("hong.gd@bu.ac.kr");
  });

  test("학교 이메일이 등록되지 않은 계정은 학번 주소로 짐작하지 않고, 입력한 학교 이메일로 보내 코드를 맞히면 등록한다", async () => {
    const me = await createUser(); // 학교 이메일 인증이 생기기 전에 가입한 계정
    expect((await options(me.token)).schoolEmail).toBeNull();
    const send = (email) => api(me.token).post(`${BASE}/devices/first`).send({ password: PASSWORD, email });
    expect((await send(undefined)).status).toBe(400);
    expect((await send("me@gmail.com")).status).toBe(400);
    await createUser({ schoolEmail: "taken@bu.ac.kr" });
    expect((await send("taken@bu.ac.kr")).status).toBe(400); // 다른 계정에 등록된 주소
    expect(mails).toHaveLength(0);

    const res = await send(" Real.Me@BU.ac.kr ");
    expect(res.body).toEqual({ sentTo: "re*****@bu.ac.kr" });
    expect(mails.map((m) => m.to)).toEqual(["real.me@bu.ac.kr"]);
    // 코드를 맞히기 전에는 등록하지 않는다
    expect((await User.findById(me.id)).schoolEmail).toBeUndefined();
    expect((await redeem(me.token, mailedCode())).status).toBe(200);
    const saved = await User.findById(me.id);
    expect(saved.schoolEmail).toBe("real.me@bu.ac.kr");
    expect(saved.schoolEmailVerifiedAt).toBeInstanceOf(Date);
    expect((await options(me.token)).schoolEmail).toBe("re*****@bu.ac.kr");
  });

  test("관리자가 준 코드로 등록해도 학교 이메일은 바뀌지 않는다", async () => {
    const me = await createUser();
    await firstDevice(me.token); // 메일 코드는 쓰지 않고 관리자 코드만 쓴다
    const { saveDeviceCode } = require("../utils/deviceCodes");
    saveDeviceCode(me.id, "135790", { ttlMs: 60_000, first: true });
    expect((await redeem(me.token, "135790")).status).toBe(200);
    expect((await User.findById(me.id)).schoolEmail).toBeUndefined();
  });

  test("메일은 15분에 5번까지만 보낸다", async () => {
    const me = await createUser();
    for (let i = 0; i < 5; i += 1) expect((await firstDevice(me.token)).status).toBe(200);
    expect((await firstDevice(me.token)).status).toBe(429);
    expect(mails).toHaveLength(5);
  });

  test("다른 기기 추가 코드는 인증을 마친 기기에서만 받을 수 있다", async () => {
    const { me } = await withPhone();
    expect((await api(me.token).post(`${BASE}/devices/code`)).status).toBe(403);
  });

  test("코드를 5번 넘게 틀리면 잠긴다", async () => {
    const { me } = await withPhone();
    for (let i = 0; i < 5; i += 1) expect((await redeem(me.token, "abc")).status).toBe(403);
    expect((await redeem(me.token, "abc")).status).toBe(429);
  });

  test("앱 인증 방식은 등록된 비밀값이 없으면 통하지 않는다", async () => {
    const { me } = await withPhone();
    const res = await api(me.token).post(BASE).set("Origin", APP)
      .send({ method: "native", credentialId: "app-0123456789abcdef", secret: b64u(crypto.randomBytes(32)) });
    expect(res.status).toBe(403);
  });
});

describe("다른 기기 추가", () => {
  test("등록된 기기에서 받은 코드로 새 기기를 등록하고, 코드는 한 번만 쓸 수 있다", async () => {
    const { me, phone, activity } = await withPhone();
    const { code } = (await api(me.token).post(`${BASE}/devices/code`).set("X-Activity-Token", activity)).body;
    expect(code).toMatch(/^\d{6}$/);
    const redeemed = await api(me.token).post(`${BASE}/devices/redeem`).send({ code });
    expect(redeemed.status).toBe(200);
    const second = makePhone();
    expect((await register(me.token, second.register(redeemed.body.register))).status).toBe(201);
    expect((await api(me.token).post(`${BASE}/devices/redeem`).send({ code })).status).toBe(403);
    expect((await unlock(me.token, phone)).status).toBe(200);
    expect((await unlock(me.token, second)).status).toBe(200);
  });

  test("기기를 잃어버리면 관리자가 초기화하고, 다음 기기가 첫 기기로 등록된다", async () => {
    const { me } = await withPhone();
    const admin = await createUser({ isAdmin: true });
    expect((await api(me.token).delete(`/api/admin/users/${me.id}/unlock-devices`)).status).toBe(403);
    expect((await api(admin.token).delete(`/api/admin/users/${me.id}/unlock-devices`)).status).toBe(200);
    expect((await options(me.token)).needsFirstDevice).toBe(true);
    expect((await register(me.token, makePhone().register(await firstRegister(me.token)))).status).toBe(201);
  });

  test("메일을 보내지 못하면 관리자가 준 코드로 등록한다", async () => {
    const me = await createUser();
    const admin = await createUser({ isAdmin: true });
    const codeUrl = (id) => `/api/admin/users/${id}/unlock-code`;
    const quiet = jest.spyOn(console, "error").mockImplementation(() => {});
    sendMail.mockRejectedValue(new Error("연결 시간 초과"));
    expect((await firstDevice(me.token)).body).toEqual({ sentTo: null });
    quiet.mockRestore();

    expect((await api(me.token).post(codeUrl(me.id))).status).toBe(403);
    // 관리자 계정이 털려도 해커가 자기 코드를 만들 수는 없다
    expect((await api(admin.token).post(codeUrl(admin.id))).status).toBe(400);
    const { code } = (await api(admin.token).post(codeUrl(me.id))).body;
    const reg = (await redeem(me.token, code)).body.register;
    expect((await register(me.token, makePhone().register(reg))).status).toBe(201);
    expect((await api(admin.token).post(codeUrl(me.id))).status).toBe(400); // 이미 등록된 회원
  });
});

describe("서명 검증 (웹/PWA)", () => {
  test("지문·얼굴 확인(UV) 없이 화면만 누른 등록·서명은 거부", async () => {
    const me = await createUser();
    const phone = makePhone();
    const reg = await firstRegister(me.token);
    expect((await register(me.token, phone.register(reg, { flags: 0x41 }))).status).toBe(403);
    expect((await register(me.token, phone.register(reg))).status).toBe(201);
    expect((await unlock(me.token, phone, { flags: 0x01 })).status).toBe(403);
  });

  test("다른 키의 서명·다른 사람의 챌린지·피싱 사이트·위조 토큰은 거부", async () => {
    const { me, phone } = await withPhone();
    const other = await createUser();
    const send = (body) => api(me.token).post(BASE).send(body);
    const mine = (await options(me.token)).unlock;
    expect((await send({ ...makePhone().assert(mine), credentialId: phone.id })).status).toBe(403);
    expect((await send(phone.assert((await options(other.token)).unlock))).status).toBe(403);
    expect((await send(phone.assert({ challenge: "abc", token: "not-a-token" }))).status).toBe(403);
    const evil = makePhone("https://evil.test");
    expect((await register(other.token, evil.register((await firstRegister(other.token))))).status).toBe(403);
    expect((await send({})).status).toBe(400);
  });

  test("서명 카운터가 뒤로 가면(복제 의심) 거부", async () => {
    const { me, phone } = await withPhone();
    expect((await unlock(me.token, phone, { count: 5 })).status).toBe(200);
    expect((await unlock(me.token, phone, { count: 5 })).status).toBe(403);
    expect((await unlock(me.token, phone, { count: 6 })).status).toBe(200);
  });
});

describe("휴대폰 앱", () => {
  test("앱에서 등록한 비밀값으로 열고, 웹 주소에서는 쓸 수 없다", async () => {
    const me = await createUser();
    const device = { id: `app-${b64u(crypto.randomBytes(16))}`, secret: b64u(crypto.randomBytes(32)) };
    const reg = { method: "native", token: (await firstRegister(me.token)).token, ...device };
    expect((await api(me.token).post(`${BASE}/devices`).set("Origin", ORIGIN).send(reg)).status).toBe(403);
    const added = await api(me.token).post(`${BASE}/devices`).set("Origin", APP).send(reg);
    expect(added.status).toBe(201);
    expect((await myPosts(me, added.body.token)).status).toBe(200);
    expect((await options(me.token)).appDeviceIds).toEqual([device.id]);

    const proof = { method: "native", credentialId: device.id, secret: device.secret };
    expect((await api(me.token).post(BASE).set("Origin", APP).send(proof)).status).toBe(200);
    expect((await api(me.token).post(BASE).set("Origin", ORIGIN).send(proof)).status).toBe(403);
    const wrong = { ...proof, secret: b64u(crypto.randomBytes(32)) };
    expect((await api(me.token).post(BASE).set("Origin", APP).send(wrong)).status).toBe(403);
    // 비밀값은 해시로만 저장한다
    const saved = await User.findById(me.id).select("+webauthnCredentials");
    expect(JSON.stringify(saved)).not.toContain(device.secret);
  });
});
