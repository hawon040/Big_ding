const express = require("express");
const jwt = require("jsonwebtoken");
const User = require("../models/User");
const auth = require("../middleware/authMiddleware");
const { checkAndRecordAttempt, resetAttempts } = require("../utils/codeAttemptLimiter");
const { issueChallenge, verifyRegistration, verifyAssertion, b64u } = require("../utils/webauthn");
const v = require("../utils/validate");

const router = express.Router();
const MAX_DEVICES = 5;
const HIDDEN = ["password", "phone", "schoolEmail", "schoolEmailVerifiedAt", "postCount", "commentCount", "loginCredentials", "webauthnCredentials"];

// 비밀번호를 다시 확인한 뒤 등록용 챌린지 발급
router.post("/register-options", auth, async (req, res) => {
  try {
    const key = `bio-register:${req.user.id}`;
    if (!checkAndRecordAttempt(key).allowed) throw new v.HttpError(429, "잠시 후 다시 시도해주세요.");
    const user = await User.findById(req.user.id);
    // 401은 클라이언트가 로그아웃 처리하므로 403
    if (!user || !(await user.comparePassword(String(req.body?.password || "")))) {
      throw new v.HttpError(403, "비밀번호가 맞지 않아요.");
    }
    resetAttempts(key);
    res.json({
      ...issueChallenge({ typ: "bio-reg", uid: String(user._id) }),
      user: { id: b64u(Buffer.from(String(user._id), "hex")), name: user.studentId, displayName: user.nickname },
    });
  } catch (err) {
    v.handleError(res, err);
  }
});

// 기기의 공개키 저장 (지문·얼굴 정보는 서버로 오지 않는다)
router.post("/register", auth, async (req, res) => {
  try {
    const device = verifyRegistration(req.user.id, req.body || {}, "bio-reg");
    await User.updateOne(
      { _id: req.user.id, "loginCredentials.credentialId": { $ne: device.credentialId } },
      { $push: { loginCredentials: { $each: [device], $slice: -MAX_DEVICES } } }
    );
    res.status(201).json({ credentialId: device.credentialId });
  } catch (err) {
    v.handleError(res, err);
  }
});

const findByCredential = async (credentialId) => {
  const user = typeof credentialId === "string" && credentialId
    ? await User.findOne({ "loginCredentials.credentialId": credentialId }).select("+loginCredentials")
    : null;
  if (!user || user.isWithdrawn) throw new v.HttpError(403, "등록되지 않은 기기예요. 비밀번호로 로그인해주세요.");
  if (user.banned && (user.banType === "permanent" || user.banUntil > new Date())) {
    throw new v.HttpError(403, "이용이 정지된 계정입니다.");
  }
  return user;
};

router.post("/options", async (req, res) => {
  try {
    const user = await findByCredential(req.body?.credentialId);
    res.json(issueChallenge({ typ: "bio-login", uid: String(user._id) }));
  } catch (err) {
    v.handleError(res, err);
  }
});

router.post("/login", async (req, res) => {
  try {
    const body = req.body || {};
    const user = await findByCredential(body.credentialId);
    const credential = user.loginCredentials.find((c) => c.credentialId === body.credentialId);
    const { signCount } = verifyAssertion({ userId: String(user._id), credential, body, typ: "bio-login" });
    await User.updateOne(
      { _id: user._id, "loginCredentials.credentialId": body.credentialId },
      { $set: { "loginCredentials.$.signCount": signCount } }
    );
    const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: "7d" });
    const publicUser = Object.fromEntries(Object.entries(user.toObject()).filter(([k]) => !HIDDEN.includes(k)));
    res.json({ token, user: publicUser, isFirstLogin: user.isFirstLogin });
  } catch (err) {
    v.handleError(res, err);
  }
});

module.exports = router;