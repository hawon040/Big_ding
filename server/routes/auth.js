const express = require("express");
const { DEPARTMENT } = require("../constants/department");
const router = express.Router();
const jwt = require("jsonwebtoken");
const User = require("../models/User");
const auth = require("../middleware/authMiddleware");
const { checkAndRecordAttempt, resetAttempts } = require("../utils/codeAttemptLimiter");

// 교수별 인증번호 (가입 시 학과 학생인지 확인). 공개 저장소에 적어두면 누구나 볼 수 있으므로
// 서버 환경변수 PROFESSOR_CODES(JSON, 예: {"유진호":"4821","차대현":"…"})에서 읽는다.
// 환경변수가 없으면 예전 값으로 동작하되 경고를 남긴다 — Render에 새 코드를 넣으면 예전 값은 더 이상 쓰이지 않는다.
const LEGACY_PROFESSOR_CODES = { "유진호": "11", "차대현": "22", "홍진근": "33" };
const professorCodes = (() => {
  try {
    const parsed = JSON.parse(process.env.PROFESSOR_CODES || "null");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return Object.fromEntries(Object.entries(parsed).filter(([, v]) => typeof v === "string" && v));
    }
  } catch {
    console.error("PROFESSOR_CODES 환경변수가 올바른 JSON이 아닙니다.");
  }
  if (process.env.NODE_ENV === "production") {
    console.warn("⚠️ PROFESSOR_CODES 환경변수가 없어 공개된 예전 교수 인증번호를 사용합니다. Render에서 설정해주세요.");
  }
  return LEGACY_PROFESSOR_CODES;
})();
// 문자열이 아닌 값({…}, 배열 등)으로는 절대 통과하지 못하게 한다
const professorCodeMatches = (professor, code) =>
  typeof professor === "string" && typeof code === "string" &&
  Object.prototype.hasOwnProperty.call(professorCodes, professor) && professorCodes[professor] === code;

// 하이픈/공백을 없앤 숫자만 남긴 전화번호. 같은 번호를 다르게 입력해도(010-1234-5678 vs
// 01012345678) 동일하게 비교할 수 있도록 저장/비교 전에 항상 이 형태로 정규화한다.
const normalizePhone = (value) => String(value || "").replace(/\D/g, "");

// 입력 형식: 010-1234-5678 (하이픈 포함, 010 고정)
const PHONE_FORMAT = /^010-\d{4}-\d{4}$/;

// 인증번호(2자리)는 자릿수가 짧아 무차별 대입에 취약하다. IP 기준 rate limit과 별개로,
// "이 학번을 대상으로 한 시도" 자체를 계정 단위로도 제한해서 자동화된 대량 시도를 늦춘다.
const guardCodeAttempt = (res, studentId) => {
  const { allowed, retryAfterMs } = checkAndRecordAttempt(`code:${studentId}`);
  if (!allowed) {
    res.status(429).json({
      message: `시도 횟수를 초과했습니다. ${Math.ceil(retryAfterMs / 60000)}분 후 다시 시도해주세요.`,
    });
  }
  return allowed;
};

// POST /api/auth/check-nickname
router.post("/check-nickname", async (req, res) => {
  try {
    const { nickname } = req.body;

    const exists = await User.findOne({ nickname });

    if (exists) {
      return res.json({
        available: false,
        message: "이미 사용 중인 닉네임입니다."
      });
    }

    res.json({
      available: true,
      message: "사용 가능한 닉네임입니다."
    });
  } catch (err) {
    res.status(500).json({
      message: "서버 오류"
    });
  }
});

// POST /api/auth/verify-code
// 교수별 인증번호 2자리 검증
// 관리자가 교수마다 다른 코드를 설정
// ==========================================
router.post("/verify-code", async (req, res) => {
  try {
    const { studentId, professor, code } = req.body;
    if (!studentId) return res.status(400).json({ message: "학번을 입력해주세요." });
    if (!guardCodeAttempt(res, studentId)) return;

    // 해당 교수의 인증번호와 비교
    if (!professorCodeMatches(professor, code)) {
      return res.status(401).json({ message: "인증번호가 올바르지 않습니다." });
    }

    // 학번이 이미 등록된 경우 중복 체크
    const exists = await User.findOne({ studentId });
    if (exists) return res.status(400).json({ message: "이미 가입된 학번입니다." });

    resetAttempts(`code:${studentId}`);
    res.json({ message: "인증 성공!" });
  } catch (err) {
    res.status(500).json({ message: "서버 오류" });
  }
});

router.post("/check-nickname", async (req, res) => {
  try {
    const { nickname } = req.body;

    const exists = await User.findOne({ nickname });

    if (exists) {
      return res.json({
        available: false,
        message: "이미 사용 중인 닉네임입니다.",
      });
    }

    res.json({
      available: true,
      message: "사용 가능한 닉네임입니다.",
    });

  } catch (err) {
    res.status(500).json({
      message: "서버 오류",
    });
  }
});

// POST /api/auth/register - 회원가입
router.post("/register", async (req, res) => {
  try {
    const { studentId, name, professor, code, password, phone, grade } = req.body;
    if (!studentId) return res.status(400).json({ message: "학번을 입력해주세요." });

    // 학과는 입력과 관계없이 AI 빅데이터 학과로 고정한다. 학년은 선택
    const gradeValue = grade === undefined || grade === null || grade === "" ? undefined : Number(grade);
    if (gradeValue !== undefined && (!Number.isInteger(gradeValue) || gradeValue < 1 || gradeValue > 4)) {
      return res.status(400).json({ message: "학년은 1~4 사이로 선택해주세요." });
    }
    if (!guardCodeAttempt(res, studentId)) return;

    // 교수별 인증번호 검증
    if (!professorCodeMatches(professor, code)) {
      return res.status(401).json({ message: "인증번호가 올바르지 않습니다." });
    }

    // 비밀번호 찾기 본인 확인에 쓸 전화번호. 010으로 시작하는 국내 휴대전화 번호만 허용한다.
    if (!PHONE_FORMAT.test(String(phone || "").trim())) {
  return res.status(400).json({ message: "전화번호는 010-1234-5678 형식으로 입력해주세요." });
}
const normalizedPhone = normalizePhone(phone); // DB에는 숫자만 저장 (find-password 비교용)

    // 중복 학번 체크
    const exists = await User.findOne({ studentId });
    if (exists) return res.status(400).json({ message: "이미 가입된 학번입니다." });

    resetAttempts(`code:${studentId}`);
    // 유저 생성
    const user = new User({
      studentId,
      professorCode: code,       // 인증번호 저장
      password,                  // pre save에서 자동 해시 암호화
      nickname: name,            // 이름을 닉네임으로 저장
      professor,
      phone: normalizedPhone,
      department: DEPARTMENT,
      grade: gradeValue,
      onboardingCompleted: false, // 로그인 후 관심 분야 온보딩으로 이동
      isFirstLogin: false,       // 회원가입으로 생성 → 바로 로그인 가능
    });

    await user.save();
    res.json({ message: "회원가입 완료!" });
  } catch (err) {
    res.status(500).json({ message: "서버 오류", error: err.message });
  }
});

// POST /api/auth/login
// 학번 + 학번에 특수 번호
router.post("/login", async (req, res) => {
  try {
    const { studentId, password } = req.body;

    // 1. 학번으로 유저 찾기
    const user = await User.findOne({ studentId });
    if (!user) return res.status(401).json({ message: "학번이 올바르지 않습니다." });

    // 1-1. 탈퇴한 계정은 로그인 불가
    if (user.isWithdrawn) {
      return res.status(401).json({ message: "탈퇴한 계정입니다." });
    }

    // 1-2. 앱 차단(ban)된 계정은 로그인 자체를 막는다.
    if (user.banned) {
      const stillBanned = user.banType === "permanent" || (user.banUntil && user.banUntil > new Date());
      if (stillBanned) {
        const until = user.banType === "temporary" ? new Date(user.banUntil).toLocaleDateString("ko-KR") : null;
        const message = user.banType === "permanent"
          ? `이용이 영구 정지된 계정입니다. 사유: ${user.banReason || "-"}`
          : `이용이 정지된 계정입니다. (${until}까지) 사유: ${user.banReason || "-"}`;
        return res.status(403).json({ message, banned: true });
      }
      // 기간 만료 → 로그인 허용 + 필드 정리 (lazy expiry)
      user.banned = false; user.banType = undefined; user.banUntil = undefined;
      user.banReason = undefined; user.banSanctionId = undefined;
      await user.save();
    }

    // 2. 비밀번호 검증
    const isMatch = await user.comparePassword(password);
    if (!isMatch) return res.status(401).json({ message: "비밀번호가 올바르지 않습니다." });

    // 3. 토큰 발급
    const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: "7d" });
    res.json({ token, user: { ...user.toObject(), password: undefined }, isFirstLogin: user.isFirstLogin });
  } catch (err) {
    res.status(500).json({ message: "서버 오류" });
  }
});

// POST /api/auth/find-password - 비밀번호 찾기 (로그인 없이, 학번+전화번호로 본인 확인 후 재설정)
// 예전에는 교수별 인증번호(교수당 2자리, 같은 교수 수강생 전체가 공유)로 본인 확인을 했는데,
// 이건 개인 비밀이 아니라서 같은 교수 수강생이라면 학번만 알아도 남의 비밀번호를 바꿀 수 있는
// 문제가 있었다. 가입 때 등록한, 본인만 아는 전화번호로 확인하도록 바꿨다.
router.post("/find-password", async (req, res) => {
  try {
    const { studentId, phone, newPassword } = req.body;
    if (!studentId) return res.status(400).json({ message: "학번을 입력해주세요." });
    if (!phone) return res.status(400).json({ message: "전화번호를 입력해주세요." });
    if (!newPassword) return res.status(400).json({ message: "새 비밀번호를 입력해주세요." });
    if (!guardCodeAttempt(res, studentId)) return;

    const user = await User.findOne({ studentId });
    if (!user || user.isWithdrawn) {
      return res.status(404).json({ message: "가입되지 않은 학번입니다." });
    }
    // 전화번호 등록 이전 가입자는 대조할 값이 없으므로, 관리자 문의로 안내한다.
    if (!user.phone) {
      return res.status(400).json({ message: "등록된 전화번호가 없습니다. 관리자에게 문의해주세요." });
    }
    if (user.phone !== normalizePhone(phone)) {
      return res.status(401).json({ message: "전화번호가 일치하지 않습니다." });
    }

    resetAttempts(`code:${studentId}`);
    user.password = newPassword; // pre save 훅에서 자동 해시 암호화
    await user.save();
    res.json({ message: "비밀번호가 재설정되었습니다." });
  } catch (err) {
    res.status(500).json({ message: "서버 오류" });
  }
});

// PATCH /api/auth/phone - 전화번호 등록/변경 (로그인 필요)
// find-password를 쓰려면 전화번호가 등록되어 있어야 하므로, 이미 가입한(전화번호가 없는)
// 사용자도 로그인한 상태에서 스스로 등록할 수 있게 한다. 계정 탈취 방지를 위해 비밀번호
// 변경(PATCH /password)과 동일하게 현재 비밀번호 확인을 거친 뒤에만 바꿀 수 있다.
router.patch("/phone", auth, async (req, res) => {
  try {
    const { currentPassword, phone } = req.body;
    if (!currentPassword) return res.status(400).json({ message: "현재 비밀번호를 입력해주세요." });

    if (!PHONE_FORMAT.test(String(phone || "").trim())) {
  return res.status(400).json({ message: "전화번호는 010-1234-5678 형식으로 입력해주세요." });
}
const normalizedPhone = normalizePhone(phone);

    const user = await User.findById(req.user.id);
    const isMatch = await user.comparePassword(currentPassword);
    if (!isMatch) return res.status(401).json({ message: "현재 비밀번호가 올바르지 않습니다." });

    user.phone = normalizedPhone;
    await user.save();
    res.json({ message: "전화번호가 등록되었습니다." });
  } catch (err) {
    res.status(500).json({ message: "서버 오류" });
  }
});

// PATCH /api/auth/password
// 비밀번호 변경 (로그인 필요). 탈취되거나 로그아웃하지 않고 자리를 비운 세션으로
// 계정을 완전히 탈취(비번을 바꿔 원래 주인을 잠금)당하지 않도록, 현재 비밀번호
// 확인을 거친 뒤에만 변경을 허용한다.
router.patch("/password", auth, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!newPassword) {
      return res.status(400).json({ message: "새 비밀번호를 입력해주세요." });
    }
        if (newPassword.length < 8) {
      return res.status(400).json({ message: "새 비밀번호는 8자 이상이어야 합니다." });
    }
          if (currentPassword === newPassword) {
        return res.status(400).json({ message: "현재 비밀번호와 다른 비밀번호를 입력해주세요." });
      }
    const user = await User.findById(req.user.id);
    // isFirstLogin(최초 로그인 직후 비밀번호 등록) 단계에서는 아직 본인이 정한 비밀번호가
    // 없으므로 현재 비밀번호 확인을 요구하지 않는다.
    if (!user.isFirstLogin) {
      if (!currentPassword) {
        return res.status(400).json({ message: "현재 비밀번호를 입력해주세요." });
      }
      const isMatch = await user.comparePassword(currentPassword);
      if (!isMatch) {
        return res.status(401).json({ message: "현재 비밀번호가 올바르지 않습니다." });
      }
    }
    user.password = newPassword;
    user.isFirstLogin = false;
    await user.save();
    res.json({ message: "비밀번호가 변경되었습니다." });
  } catch (err) {
    res.status(500).json({ message: "서버 오류" });
  }
});

// GET /api/auth/me
router.get("/me", auth, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select("-password");
    res.json(user);
  } catch (err) {
    res.status(500).json({ message: "서버 오류" });
  }
});

// PATCH /api/auth/register-complete - 회원가입 완료
// 최초 로그인 후 이름, 교수, 비밀번호 등록
router.patch("/register-complete", auth, async (req, res) => {
  try {
    const { name, professor, password } = req.body;

    // 교수 유효성 검사
    const validProfessors = Object.keys(professorCodes); // 하드코딩 대신 위 객체 참조
    if (!validProfessors.includes(professor)) {
      return res.status(400).json({ message: "올바른 교수를 선택하세요." });
    }

    // DB에서 유저 찾기
    const user = await User.findById(req.user.id);

    // 이름, 교수, 비밀번호, 최초로그인 여부 업데이트
    user.nickname = name;        // 이름을 닉네임으로 저장
    user.professor = professor;  // 담당 교수 저장
    user.password = password;    // pre save에서 자동 해시 암호화
    user.isFirstLogin = false;   // 회원가입 완료 표시

    await user.save();
    res.json({ message: "회원가입 완료!" });
  } catch (err) {
    res.status(500).json({ message: "서버 오류" });
  }
});

module.exports = router;