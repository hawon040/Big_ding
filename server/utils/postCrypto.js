// 커뮤니티 글 본문 2중 암호화 저장 (봉투 암호화, AES-256-GCM)
// 저장소(DB)만 암호화하고, 읽을 때는 서버가 풀어서 내려준다. 글은 누구나 볼 수 있고 작성자만 익명이다.
// 1차: 글마다 새로 만든 데이터 키(DEK, 256비트)로 본문·사진 주소를 암호화한다.
// 2차: 그 데이터 키를 서버 마스터 키(KEK)로 한 번 더 암호화해서 암호문 옆에 저장한다.
// DB에는 암호문과 "암호화된 데이터 키"만 남으므로, DB가 통째로 유출돼도 서버의 마스터 키 없이는 읽을 수 없다.
// 두 단계 모두 글 id를 AAD로 묶어서, 다른 글의 암호문을 복사해 붙여 넣으면 열리지 않는다.
const crypto = require("crypto");

const ALGO = "aes-256-gcm";
const IV_BYTES = 12;
const TAG_BYTES = 16;
const VERSION = 1;

const parseKey = (raw, name) => {
  const s = String(raw).trim();
  const buf = /^[0-9a-f]{64}$/i.test(s) ? Buffer.from(s, "hex") : Buffer.from(s, "base64");
  if (buf.length !== 32) throw new Error(`${name}는 32바이트 키(base64 44자 또는 hex 64자)여야 합니다.`);
  return buf;
};

const keyId = (key) => crypto.createHash("sha256").update(key).digest("hex").slice(0, 12);

// 마스터 키 목록. 맨 앞 키로 새 글을 암호화하고, 복호화는 글에 저장된 키 id(kid)로 고른다.
// - POST_ENCRYPTION_KEY: 운영에서 쓰는 전용 키 (Render 환경변수, 한 번 정하면 바꾸지 말 것). 이 키가 있어야 새 글을 암호화한다
// - POST_ENCRYPTION_KEY_PREVIOUS: 키를 바꿀 때 예전 키를 여기에 옮겨 두면 예전 글도 계속 열린다
// - JWT_SECRET에서 파생한 키: 전용 키를 넣기 전에 "보안 글"로 저장된 글을 계속 읽는 데 쓴다
const keyring = () => {
  const keys = [];
  if (process.env.POST_ENCRYPTION_KEY) keys.push(parseKey(process.env.POST_ENCRYPTION_KEY, "POST_ENCRYPTION_KEY"));
  if (process.env.POST_ENCRYPTION_KEY_PREVIOUS) {
    keys.push(parseKey(process.env.POST_ENCRYPTION_KEY_PREVIOUS, "POST_ENCRYPTION_KEY_PREVIOUS"));
  }
  if (process.env.JWT_SECRET) {
    keys.push(Buffer.from(crypto.hkdfSync("sha256", process.env.JWT_SECRET, "bigding-secure-post", "post-kek-v1", 32)));
  }
  if (!keys.length) throw new Error("글 암호화 키가 없습니다 (POST_ENCRYPTION_KEY 또는 JWT_SECRET 필요).");
  return keys.map((key) => ({ id: keyId(key), key }));
};

const seal = (key, plaintext, aad) => {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  cipher.setAAD(aad);
  const data = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
};

const open = (key, sealed, aad) => {
  const buf = Buffer.from(sealed, "base64");
  const decipher = crypto.createDecipheriv(ALGO, key, buf.subarray(0, IV_BYTES));
  decipher.setAAD(aad);
  decipher.setAuthTag(buf.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([decipher.update(buf.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]);
};

const aadFor = (postId) => Buffer.from(`bigding:post:${String(postId)}`, "utf8");

// { content, images } → Post.secureBody에 저장할 값
const encryptSecureBody = (postId, { content = "", images = [] }) => {
  const [{ id: kid, key: kek }] = keyring();
  const aad = aadFor(postId);
  const dek = crypto.randomBytes(32);
  const payload = Buffer.from(JSON.stringify({ content, images }), "utf8");
  return { v: VERSION, kid, key: seal(kek, dek, aad), data: seal(dek, payload, aad) };
};

// Post.secureBody → { content, images }. 키가 없거나 변조됐으면 예외를 던진다.
const decryptSecureBody = (postId, secureBody) => {
  if (!secureBody?.key || !secureBody?.data) throw new Error("글 암호문이 없습니다.");
  const entry = keyring().find((k) => k.id === secureBody.kid);
  if (!entry) throw new Error(`글 마스터 키(${secureBody.kid})를 찾을 수 없습니다.`);
  const aad = aadFor(postId);
  const dek = open(entry.key, secureBody.key, aad);
  const payload = JSON.parse(open(dek, secureBody.data, aad).toString("utf8"));
  return {
    content: typeof payload.content === "string" ? payload.content : "",
    images: Array.isArray(payload.images) ? payload.images.filter((u) => typeof u === "string") : [],
  };
};

// { content, images } → Post에 저장할 필드. 전용 키가 있으면 모든 글을 암호화한다.
// 전용 키가 없으면 평문으로 저장한다 — JWT_SECRET 파생 키로 전부 암호화하면 JWT_SECRET이 다른 서버(로컬 등)나
// JWT_SECRET을 바꾼 뒤에 모든 글이 열리지 않기 때문이다. 이미 암호화된 글은 수정해도 암호화를 유지한다.
const sealBody = (postId, { content, images }, { keepEncrypted = false } = {}) =>
  process.env.POST_ENCRYPTION_KEY || keepEncrypted
    ? { isSecure: true, content: "", images: [], secureBody: encryptSecureBody(postId, { content, images }) }
    : { isSecure: false, content, images, secureBody: undefined };

// Post(+secureBody) → { content, images }. 복호화하지 못하면 예외를 던진다 (수정처럼 덮어쓰면 안 되는 곳에서 사용)
const openBody = (post) =>
  post.isSecure
    ? decryptSecureBody(post._id, post.secureBody)
    : { content: post.content || "", images: [...(post.images || [])] };

// 화면 표시용. 글 하나를 못 풀어도 목록 전체가 실패하지 않게 안내 문구로 바꾼다.
const openBodyForView = (post) => {
  try {
    return openBody(post);
  } catch (err) {
    console.error(`글 복호화 실패(${post._id}):`, err.message);
    return { content: "내용을 불러오지 못했어요.", images: [] };
  }
};

module.exports = { encryptSecureBody, decryptSecureBody, sealBody, openBody, openBodyForView };
