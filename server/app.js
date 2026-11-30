// Express 앱 구성 (DB 연결·서버 기동·소켓은 index.js). 테스트에서 이 앱을 그대로 불러 쓴다.
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const compression = require("compression");
const rateLimit = require("express-rate-limit");

const app = express();
app.set("trust proxy", 1);

// 미들웨어
// Helmet: 클릭재킹, MIME 스니핑 등을 막는 표준 보안 HTTP 헤더를 자동으로 붙여준다.
app.use(helmet());
// API 응답(JSON)을 gzip으로 압축해 보낸다 — 게시글·피드 목록이 휴대폰 데이터망에서 훨씬 빨리 도착한다
app.use(compression());
// 허용 origin: 웹(CLIENT_URL, Vercel 배포 주소) + Capacitor로 감싼 iOS/Android 네이티브 앱.
// 네이티브 앱은 브라우저가 아니라 WebView라서 기기마다 주소가 고정이고(기본적으로
// https://localhost, 구버전 iOS는 capacitor://localhost), 그래서 이 두 값은 하드코딩해도 안전하다.
const NATIVE_APP_ORIGINS = ["capacitor://localhost", "https://localhost", "http://localhost"];
app.use(
  cors({
    origin(origin, callback) {
      // origin이 없는 요청(서버-투-서버, curl, 헬스체크 등)은 그대로 허용.
      if (!origin || origin === process.env.CLIENT_URL || NATIVE_APP_ORIGINS.includes(origin)) {
        return callback(null, true);
      }
      return callback(new Error("CORS로 차단된 origin입니다."));
    },
    credentials: true,
  })
);
app.use(express.json({ limit: "100kb" }));
// 요청 값에 섞여 들어온 MongoDB 연산자($ne, $gt 등)를 지운다 (NoSQL 주입 방지)
app.use(require("./middleware/stripMongoOperators"));

// 개발 환경(로컬 npm run dev)에서는 프론트 폴링(2~3초 간격 새로고침)이 많아
// 제한이 너무 빡빡하면 정상 사용도 막혀버린다. 배포 환경(production)에서만
// 엄격하게 걸고, 개발 중에는 넉넉하게 풀어둔다.
const isProd = process.env.NODE_ENV === "production";

// 로그인 무차별 대입 공격 방지: 같은 IP에서 15분 동안 로그인 시도를 제한한다.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isProd ? 10 : 100,
  // 성공한 로그인은 세지 않는다: 학교 와이파이처럼 IP 하나를 여럿이 쓰면 정상 로그인만으로 막히던 문제
  skipSuccessfulRequests: true,
  message: { message: "너무 많은 요청을 시도했습니다. 잠시 후 다시 시도해주세요." },
  standardHeaders: true,
  legacyHeaders: false,
});

// 일반 API 남용/스팸 방지: 같은 IP에서 15분 동안 요청 횟수를 제한한다.
const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isProd ? 300 : 3000,
  message: { message: "요청이 너무 많습니다. 잠시 후 다시 시도해주세요." },
  standardHeaders: true,
  legacyHeaders: false,
});
if (process.env.NODE_ENV !== "test") {
  app.use("/api/", generalLimiter);
  app.use("/api/auth", authLimiter);
}

// 라우터 연결
app.use("/api/auth", require("./routes/auth")); // authLimiter는 위에서 이미 /api/auth에 적용됨
app.use("/api/posts", require("./routes/posts"));
app.use("/api/comments", require("./routes/comments"));
app.use("/api/feed", require("./routes/feed"));
app.use("/api/stories", require("./routes/stories")); // 24시간 스토리
app.use("/api/feeds", require("./routes/feeds")); // 홈 피드 게시물(사진 필수) — 커뮤니티 글과 별개 컬렉션
app.use("/api/search", require("./routes/search"));
app.use("/api/chat", require("./routes/chat"));
app.use("/api/users", require("./routes/users"));
app.use("/api/friends", require("./routes/friends"));
app.use("/api/reports", require("./routes/reports"));
app.use("/api/inquiries", require("./routes/inquiries"));
app.use("/api/admin", require("./routes/admin"));
app.use("/api/notifications", require("./routes/notifications"));
app.use("/api/push", require("./routes/push")); // Web Push 구독 (앱 밖 휴대폰 알림)
app.use("/api/group-chats", require("./routes/groupChat"));
// 새 이미지는 전부 Cloudinary로 올라간다. 이 라우트는 마이그레이션 전 로컬 디스크에
// 저장된 기존 아바타/채팅/게시글 이미지를 계속 보여주기 위한 하위 호환용이다.
app.use("/uploads", express.static("uploads"));

// 헬스체크
app.get("/", (req, res) => res.json({ message: "BigData Community Server 🚀" }));

module.exports = app;
