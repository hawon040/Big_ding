// "등록된 기기"인지 확인한다. 비밀번호가 털려도 해커의 기기에서는 내가 쓴 글을 알아낼 수 없게 하는 기준이다.
//  - 글쓴이에게만 다르게 반응하는 것(댓글의 익명 번호, 모집글 참여, 공강모임 채팅방, 커뮤니티 알림·푸시)은
//    다른 계정으로 댓글을 달거나 참여를 눌러 보는 식으로 떠볼 수 있어서, 등록된 기기에서만 제대로 동작한다.
//  - 지문·얼굴 인증을 통과한 기기에 기기 증표를 준다. 열람권(5분)과 달리 오래 남으므로 매번 인증하지 않아도 되고,
//    대신 이것만으로는 내 글을 볼 수 없다. 등록된 기기 목록에서 빠지면(관리자 초기화) 바로 무효가 된다.
//  - 등록된 기기가 하나도 없는 계정은 주인의 기기를 구분할 수 없으므로 모든 기기를 믿는다.
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const User = require("../models/User");
const { hasActivityToken } = require("./activityToken");
const { HttpError } = require("./validate");

const HEADER = "x-device-token";
// 클라이언트는 이 값을 보고 지문·얼굴 인증 창을 띄운 뒤 다시 요청한다.
const VERIFY_DEVICE = "VERIFY_DEVICE";
const VERIFY_MESSAGE = "등록된 기기인지 먼저 확인해주세요. 지문·얼굴로 인증하면 이어서 할 수 있어요.";

const secret = () => Buffer.from(crypto.hkdfSync("sha256", process.env.JWT_SECRET, "bigding-device", "token-v1", 32));

const issueDeviceToken = (userId, credentialId) =>
  jwt.sign({ uid: String(userId), cid: credentialId }, secret(), { algorithm: "HS256", expiresIn: "180d" });

const readDeviceToken = (userId, token) => {
  try {
    const { uid, cid } = jwt.verify(String(token || ""), secret(), { algorithms: ["HS256"] });
    return uid === String(userId) ? cid : null;
  } catch {
    return null;
  }
};

// credentialId: 이 기기가 인증할 때 쓴 등록 기기 (확인되지 않으면 null)
const loadTrust = async (userId, token) => {
  const user = await User.findById(userId).select("webauthnCredentials").lean();
  const devices = user?.webauthnCredentials || [];
  const cid = readDeviceToken(userId, token);
  const credentialId = devices.some((d) => d.credentialId === cid) ? cid : null;
  return { trusted: devices.length === 0 || credentialId !== null, credentialId };
};

const deviceTrust = (req) => {
  req.deviceTrust ??= loadTrust(req.user.id, req.headers[HEADER]);
  return req.deviceTrust;
};

const isTrustedDevice = async (req) => hasActivityToken(req) || (await deviceTrust(req)).trusted;

// 글을 찾거나 글쓴이인지 확인하기 "전에" 불러야 한다. 어떤 글이든 똑같이 거절해야 답으로 떠볼 수 없다.
const requireTrustedDevice = async (req) => {
  if (!(await isTrustedDevice(req))) throw new HttpError(403, VERIFY_MESSAGE, VERIFY_DEVICE);
};

module.exports = { issueDeviceToken, loadTrust, deviceTrust, isTrustedDevice, requireTrustedDevice };
