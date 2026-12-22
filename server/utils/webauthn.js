// "내가 쓴 글" 열람용 생체인증(WebAuthn) 검증. 외부 라이브러리 없이 Node crypto로 서명을 확인한다.
// 웹/PWA에서는 휴대폰의 플랫폼 인증기(삼성 지문, iPhone Face ID 등)로 만든 키로 서버가 낸 일회용
// 챌린지에 서명하게 하고, 서버는 등록해 둔 공개키로 서명과 "사용자 인증(UV)" 플래그를 확인한다.
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const { HttpError, fail } = require("./validate");

const CHALLENGE_TTL = "3m";
const FLAG_UP = 0x01; // 사용자가 있었음
const FLAG_UV = 0x04; // 지문·얼굴 등으로 본인 인증함
const FLAG_AT = 0x40; // 등록 응답에 새 키 정보가 들어 있음
// COSE 알고리즘 → Node 키 종류: ES256, RS256, EdDSA
const ALG_KEY_TYPE = { [-7]: "ec", [-257]: "rsa", [-8]: "ed25519" };

const b64u = (buf) => Buffer.from(buf).toString("base64url");
const sha256 = (data) => crypto.createHash("sha256").update(data).digest();
const fromB64u = (value, name) => {
  if (typeof value !== "string" || !value || !/^[A-Za-z0-9_-]+$/.test(value)) fail(`${name} 값이 올바르지 않습니다.`);
  return Buffer.from(value, "base64url");
};
const reject = (message) => {
  // 401은 클라이언트가 로그아웃으로 처리하므로 인증 실패는 403으로 돌려준다.
  throw new HttpError(403, message);
};

// 웹 클라이언트 주소. CORS와 같은 CLIENT_URL을 쓰고, 필요하면 WEBAUTHN_ORIGINS(쉼표 구분)로 더한다.
const allowedOrigins = () =>
  [process.env.CLIENT_URL, ...String(process.env.WEBAUTHN_ORIGINS || "").split(",")]
    .map((o) => String(o || "").trim().replace(/\/+$/, ""))
    .filter(Boolean);

// 챌린지는 DB에 저장하지 않고 서버 서명 토큰으로 돌려받는다. 로그인 토큰과 섞이지 않도록 별도 키로 서명한다.
const challengeSecret = () =>
  Buffer.from(crypto.hkdfSync("sha256", process.env.JWT_SECRET, "bigding-webauthn", "challenge-v1", 32));

const issueChallenge = (claims) => {
  const challenge = b64u(crypto.randomBytes(32));
  const token = jwt.sign({ ...claims, ch: challenge }, challengeSecret(), { algorithm: "HS256", expiresIn: CHALLENGE_TTL });
  return { challenge, token };
};

const readChallenge = (token, expected) => {
  let claims;
  try {
    claims = jwt.verify(String(token || ""), challengeSecret(), { algorithms: ["HS256"] });
  } catch {
    reject("인증 요청이 만료되었어요. 다시 시도해주세요.");
  }
  for (const [key, value] of Object.entries(expected)) {
    if (String(claims[key]) !== String(value)) reject("인증 요청이 올바르지 않습니다.");
  }
  return claims;
};

const checkClientData = (clientDataJSON, type, challenge) => {
  let data;
  try {
    data = JSON.parse(clientDataJSON.toString("utf8"));
  } catch {
    reject("인증 응답이 올바르지 않습니다.");
  }
  if (data?.type !== type || data.challenge !== challenge) reject("인증 응답이 올바르지 않습니다.");
  const origin = String(data.origin || "").replace(/\/+$/, "");
  if (!allowedOrigins().includes(origin)) reject("허용되지 않은 주소에서 온 인증입니다.");
  return origin;
};

const parseAuthData = (buf, origin) => {
  if (buf.length < 37) reject("인증 응답이 올바르지 않습니다.");
  const rpIdHash = buf.subarray(0, 32);
  if (!crypto.timingSafeEqual(rpIdHash, sha256(new URL(origin).hostname))) reject("인증 응답의 사이트 정보가 다릅니다.");
  const flags = buf[32];
  if (!(flags & FLAG_UP) || !(flags & FLAG_UV)) reject("지문·얼굴 인증이 확인되지 않았어요.");
  return { flags, signCount: buf.readUInt32BE(33) };
};

const publicKeyOf = (spkiB64u) => crypto.createPublicKey({ key: Buffer.from(spkiB64u, "base64url"), format: "der", type: "spki" });

// 기기 등록 요청 토큰 확인. first: 등록된 기기가 하나도 없을 때만 유효한 "첫 기기" 등록인지
const readRegistration = (userId, token) => readChallenge(token, { typ: "reg", uid: userId });

// 등록: 브라우저의 AuthenticatorAttestationResponse에서 꺼낸 값으로 새 기기 키를 확인한다.
// body: { token, id, clientDataJSON, authenticatorData, publicKey(SPKI DER), publicKeyAlgorithm } (바이너리는 base64url)
const verifyRegistration = (userId, body, typ = "reg") => {
  const { ch: challenge } = readChallenge(body.token, { typ, uid: userId });
  const clientDataJSON = fromB64u(body.clientDataJSON, "clientDataJSON");
  const origin = checkClientData(clientDataJSON, "webauthn.create", challenge);
  const authData = fromB64u(body.authenticatorData, "authenticatorData");
  const { flags, signCount } = parseAuthData(authData, origin);
  if (!(flags & FLAG_AT) || authData.length < 55) reject("인증 응답에 기기 키가 없습니다.");
  // attested credential data: aaguid(16) + 길이(2) + credentialId
  const idLength = authData.readUInt16BE(53);
  if (authData.length < 55 + idLength) reject("인증 응답이 올바르지 않습니다.");
  const credentialId = b64u(authData.subarray(55, 55 + idLength));
  if (credentialId !== body.id) reject("인증 응답의 기기 키가 다릅니다.");

  const alg = Number(body.publicKeyAlgorithm);
  if (!ALG_KEY_TYPE[alg]) reject("지원하지 않는 인증 방식입니다.");
  fromB64u(body.publicKey, "publicKey");
  let key;
  try {
    key = publicKeyOf(body.publicKey);
  } catch {
    reject("기기 공개키를 읽을 수 없습니다.");
  }
  if (key.asymmetricKeyType !== ALG_KEY_TYPE[alg]) reject("기기 공개키 형식이 다릅니다.");
  return { credentialId, publicKey: body.publicKey, alg, signCount };
};

// 열람: 등록된 공개키로 서명을 확인한다. 성공하면 새 signCount를 돌려준다.
// body: { token, credentialId, clientDataJSON, authenticatorData, signature }
const verifyAssertion = ({ userId, credential, body, typ = "unlock" }) => {
  const { ch: challenge } = readChallenge(body.token, { typ, uid: userId });
  const clientDataJSON = fromB64u(body.clientDataJSON, "clientDataJSON");
  const origin = checkClientData(clientDataJSON, "webauthn.get", challenge);
  const authData = fromB64u(body.authenticatorData, "authenticatorData");
  const { signCount } = parseAuthData(authData, origin);
  const signature = fromB64u(body.signature, "signature");

  const signed = Buffer.concat([authData, sha256(clientDataJSON)]);
  let ok = false;
  try {
    const key = publicKeyOf(credential.publicKey);
    if (credential.alg === -8) ok = crypto.verify(null, signed, key, signature);
    else if (credential.alg === -257) ok = crypto.verify("sha256", signed, { key, padding: crypto.constants.RSA_PKCS1_PADDING }, signature);
    else ok = crypto.verify("sha256", signed, key, signature);
  } catch {
    ok = false;
  }
  if (!ok) reject("생체인증 서명을 확인하지 못했어요.");
  // 카운터를 쓰는 인증기는 매번 커져야 한다 (복제된 키 방지). 패스키처럼 항상 0인 경우는 넘어간다.
  if ((signCount > 0 || credential.signCount > 0) && signCount <= credential.signCount) {
    reject("이 기기의 인증 정보가 올바르지 않습니다. 다시 등록해주세요.");
  }
  return { signCount };
};

module.exports = { issueChallenge, readRegistration, verifyRegistration, verifyAssertion, b64u };
