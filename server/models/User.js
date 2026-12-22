const mongoose = require("mongoose");
const { DEPARTMENT } = require("../constants/department");
const bcrypt = require("bcryptjs");
const { TOPIC_KEYS } = require("../constants/topics");

const userSchema = new mongoose.Schema({
  // 학번 (로그인 아이디, 중복 불가)
  studentId: { type: String, required: true, unique: true },

  // 관리자가 부여한 특수번호 2자리 (초기 비번 뒷자리)
  professorCode: { type: String },

  // 비밀번호 (pre save에서 자동 해시 암호화)
  password: { type: String, required: true },

  // 닉네임 (check-nickname으로 중복확인을 거치므로 DB 단에서도 유일성을 보장한다)
  nickname: { type: String, required: true, unique: true },

  // 프로필 사진 URL (Firebase Storage)
  avatar: { type: String },

  // 비공개 계정 여부 (비공개면 친구가 아닌 사람에게는 글/북마크/팔로워·팔로잉 목록을 숨긴다)
  isPrivate: { type: Boolean, default: false },

  // 담당 교수 (3명 중 1명만 허용)
  professor: {
    type: String,
    enum: ["유진호", "차대현", "홍진근"],
  },

  // 학교 이메일 인증
  schoolEmail: { type: String, lowercase: true, trim: true, unique: true, sparse: true },
  schoolEmailVerifiedAt: { type: Date },

  // 비밀번호 찾기(find-password) 본인 확인용 전화번호. 교수별 인증번호는 같은 교수
  // 수강생끼리 공유하는 값이라 타인 계정 탈취에 쓰일 수 있어, 본인만 아는 값인
  // 전화번호로 대체했다. 이 필드 추가 이전 가입자는 값이 없을 수 있으므로 스키마
  // 단에서는 필수로 두지 않는다(필수로 두면 기존 문서를 저장할 때마다 검증에 걸린다).
  phone: { type: String },

  // 최초 로그인 여부 (true면 회원가입 화면 표시)
  isFirstLogin: { type: Boolean, default: true },

  // 친구 목록
  friends: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],

  // 차단한 사용자 목록
  blockedUsers: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],

  // 나를 팔로우하는 사용자 목록
  followers: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],

 // 내가 팔로우하는 사용자 목록
  following: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],

  // 탈퇴 여부 (탈퇴해도 게시글/댓글은 남기기 위해 문서를 삭제하지 않고 익명화한다)
  isWithdrawn: { type: Boolean, default: false },

  // 관리자 여부 (행사공지 작성, 신고 처리, 게시물/댓글 강제 삭제, 유저 제재 등 전체 운영 권한)
  isAdmin: { type: Boolean, default: false },

  // 행사공지 게시판 작성 전용 권한. isAdmin과 별개로, "관리자 관리" 화면에서 부여하는
  // 제한된 권한이다 — 신고 처리/유저 제재/관리자 관리 등 다른 관리자 권한은 없다.
  canPostEvents: { type: Boolean, default: false },

  // 탈퇴 처리된 시각
  withdrawnAt: { type: Date },

  // 관리자 제재: 앱 차단 (영구 또는 기간제). 이력은 Sanction 컬렉션에 남고,
  // 여기는 매 요청마다 Sanction을 다시 조회하지 않도록 "현재 상태"만 캐싱한 것이다.
  banned: { type: Boolean, default: false },
  banType: { type: String, enum: ["permanent", "temporary"] },
  banReason: { type: String },
  banUntil: { type: Date }, // banType이 temporary일 때만 사용
  banSanctionId: { type: mongoose.Schema.Types.ObjectId, ref: "Sanction" },

  // 관리자 제재: 댓글 작성 제한 (기간제만 지원)
  commentRestrictedUntil: { type: Date },
  commentRestrictionReason: { type: String },
  commentRestrictionSanctionId: { type: mongoose.Schema.Types.ObjectId, ref: "Sanction" },

  // ── A안 ──
  // 관심 주제 key (온보딩에서 3개 이상 선택 — API에서 검증. 온보딩 전엔 빈 배열)
  // 피드 태그 알림: 여기 있는 #태그가 달린 새 피드가 올라오면 알림을 받는다 (소문자, 최대 30개)
  tagAlerts: { type: [String], default: [] },
  interests: { type: [{ type: String, enum: TOPIC_KEYS }], default: [] },
  // false면 로그인 후 온보딩 화면으로 보낸다 (기존 가입자도 다음 로그인 때 온보딩)
  onboardingCompleted: { type: Boolean, default: false },

  department: { type: String, trim: true, maxlength: 50, default: DEPARTMENT }, // AI 빅데이터 학과 고정
  grade: { type: Number, min: 1, max: 4 },
  bio: { type: String, trim: true, maxlength: 20 },

  notificationSettings: {
    comment: { type: Boolean, default: true },      // 댓글·답글
    studyRecruit: { type: Boolean, default: true }, // 관심 주제 스터디 모집
    marketing: { type: Boolean, default: false },   // 저장만 하고 발송 기능은 없음
  },
  // Web Push 구독 (기기·브라우저마다 하나). 앱이 꺼져 있어도 휴대폰 알림창에 알림을 띄우는 데 쓴다.
  // endpoint가 곧 기기 주소라 노출되면 안 되므로 기본 조회에서 뺀다.
  pushSubscriptions: {
    type: [{
      _id: false,
      endpoint: { type: String, required: true },
      keys: {
        p256dh: { type: String, required: true },
        auth: { type: String, required: true },
      },
      // 구독한 기기의 인증 기기 id. 등록된 기기에서 구독했을 때만 있고, 커뮤니티 알림은 이 기기로만 보낸다 (utils/push.js)
      credentialId: { type: String },
      createdAt: { type: Date, default: Date.now },
    }],
    select: false,
    default: [],
  },
  // "내가 쓴 글"을 여는 지문·얼굴 인증 기기 (routes/users/unlock.js). 기본 조회에서는 뺀다.
  //  - 웹/PWA: WebAuthn 공개키만 저장한다. 개인키는 휴대폰 보안 칩을 떠나지 않는다.
  //  - 휴대폰 앱: 앱에 저장된 무작위 비밀값의 해시(secretHash)만 저장한다.
  webauthnCredentials: {
      // 생체 로그인용 기기 공개키 (내 글 잠금용과 분리)
  loginCredentials: {
    type: [{ _id: false, credentialId: String, publicKey: String, alg: Number, signCount: Number }],
    select: false,
    default: [],
  },
    type: [{
      _id: false,
      credentialId: { type: String, required: true },
      publicKey: { type: String }, // SPKI DER (base64url)
      alg: { type: Number },       // COSE 알고리즘 (-7 ES256, -257 RS256, -8 EdDSA)
      secretHash: { type: String }, // 휴대폰 앱 기기만
      signCount: { type: Number, default: 0 },
      createdAt: { type: Date, default: Date.now },
      lastUsedAt: { type: Date },
    }],
    select: false,
    default: [],
  },
  appSettings: {
    darkMode: { type: Boolean, default: false },    // 저장만 (다크 테마 색상은 다음 작업)
  },

  // 최근 검색어 (최신순, 최대 10개. 새 검색 시 앞에 추가·중복 제거·초과분 삭제)
  recentSearches: {
    type: [{
      _id: false,
      keyword: { type: String, required: true },
      searchedAt: { type: Date, default: Date.now },
    }],
    default: [],
  },

  // 목록/프로필마다 집계하지 않도록 저장하는 카운트 ($inc로 갱신, scripts/recount.js로 재계산)
  postCount: { type: Number, default: 0 },
  commentCount: { type: Number, default: 0 },
  scrapCount: { type: Number, default: 0 },
  followerCount: { type: Number, default: 0 },
  followingCount: { type: Number, default: 0 },

}, { timestamps: true }); // createdAt, updatedAt 자동 생성

userSchema.pre("save", async function (next) {
  if (!this.isModified("password")) return next();
  this.password = await bcrypt.hash(this.password, 10);
  this.loginCredentials = [];
  next();
});

// 피드/채팅/채팅목록 조회마다 "나를 차단한 사람" 목록을 찾기 위해 User.find({ blockedUsers: id })를
// 자주 호출하므로 인덱스를 걸어둔다.
userSchema.index({ blockedUsers: 1 });

// 저장 전 비밀번호 자동 해시 암호화
userSchema.pre("save", async function (next) {
  if (!this.isModified("password")) return next();
  this.password = await bcrypt.hash(this.password, 10);
  next();
});

// 로그인 시 비밀번호 검증
userSchema.methods.comparePassword = function (input) {
  return bcrypt.compare(input, this.password);
};

module.exports = mongoose.model("User", userSchema);