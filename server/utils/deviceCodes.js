// 인증 기기를 등록할 때 입력하는 6자리 코드. 짧게 쓰고 버리므로 메모리에만 둔다 (서버가 다시 켜지면 새로 받는다).
//  - 첫 기기(first): 학교 이메일로 보내거나, 메일을 못 받으면 관리자가 본인 확인 뒤 알려준다.
//    학교 이메일이 저장되지 않은 계정이 직접 입력한 주소로 보냈으면 email에 그 주소를 둔다 (코드를 맞히면 계정에 저장한다)
//  - 다음 기기: 이미 등록된 기기 화면에 띄운다
const crypto = require("crypto");

const MAX_CODES = 3; // 메일로 받은 코드와 관리자에게 받은 코드를 둘 다 쓸 수 있게 몇 개는 함께 둔다
const codes = new Map(); // userId → [{ hash, expiresAt, first, email }]

const sha256 = (value) => crypto.createHash("sha256").update(value).digest();
const activeCodes = (userId) => (codes.get(String(userId)) || []).filter((c) => c.expiresAt > Date.now());

const newCode = () => String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");

const saveDeviceCode = (userId, code, { ttlMs, first = false, email = null }) => {
  const next = [...activeCodes(userId), { hash: sha256(code), expiresAt: Date.now() + ttlMs, first, email }];
  codes.set(String(userId), next.slice(-MAX_CODES));
};

// 맞으면 { first, email }을 돌려주고 그 사용자의 코드를 모두 지운다. 틀리거나 만료됐으면 null
const redeemDeviceCode = (userId, submitted) => {
  const hash = sha256(String(submitted ?? "").trim());
  const found = activeCodes(userId).find((c) => crypto.timingSafeEqual(c.hash, hash));
  if (!found) return null;
  codes.delete(String(userId));
  return { first: found.first, email: found.email };
};

module.exports = { newCode, saveDeviceCode, redeemDeviceCode };
