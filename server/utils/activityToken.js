// "이 익명 글이 내 글"이라는 사실을 볼 수 있는 짧은 열람권. 지문·얼굴 인증(routes/users/unlock.js)을 통과하면 발급한다.
// 로그인 토큰만으로는 내 글 목록·내 글 표시·내 글 알림을 볼 수 없고 글·댓글을 고치거나 지울 수도 없다.
// 그래서 계정이 털려도 어떤 익명 글이 내 글인지 알 수 없다.
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const User = require("../models/User");
const { HttpError } = require("./validate");

const TTL_SECONDS = 5 * 60;
const HEADER = "x-activity-token";

// 로그인 토큰과 섞어 쓸 수 없도록 별도 키로 서명한다.
const secret = () =>
  Buffer.from(crypto.hkdfSync("sha256", process.env.JWT_SECRET, "bigding-activity", "token-v1", 32));

const issueActivityToken = (userId) => ({
  token: jwt.sign({ uid: String(userId) }, secret(), { algorithm: "HS256", expiresIn: TTL_SECONDS }),
  expiresIn: TTL_SECONDS,
});

const hasActivityToken = (req) => {
  try {
    const { uid } = jwt.verify(String(req.headers[HEADER] || ""), secret(), { algorithms: ["HS256"] });
    return uid === String(req.user.id);
  } catch {
    return false;
  }
};

// 401은 클라이언트가 로그아웃으로 처리하므로 403으로 돌려준다.
// 내 글인지 확인하기 "전에" 불러야 한다. 순서가 바뀌면 오류 문구 차이로 내 글인지 드러난다.
const requireActivityToken = (req) => {
  if (!hasActivityToken(req)) throw new HttpError(403, "지문·얼굴로 본인 인증을 먼저 해주세요.");
};

// 글·댓글 삭제용. 관리자는 신고 처리로 남의 글을 지우므로 인증 없이 통과시킨다.
const requireActivityTokenOrAdmin = async (req) => {
  if (hasActivityToken(req)) return;
  const me = await User.findById(req.user.id).select("isAdmin").lean();
  if (!me?.isAdmin) requireActivityToken(req);
};

module.exports = { issueActivityToken, hasActivityToken, requireActivityToken, requireActivityTokenOrAdmin };
