// 학교 이메일(@bu.ac.kr) 주소 확인과 메일 발송 (회원가입 인증번호, 첫 인증 기기 등록 코드)
//
// 보내는 방법 두 가지. 둘 다 설정했으면 MAIL_RELAY_URL을 쓴다.
//  - MAIL_RELAY_URL: HTTPS로 메일을 대신 보내 주는 Google Apps Script 주소 (scripts/mailRelay.gs에 만드는 방법).
//    Render 무료 요금제는 메일 포트(25·465·587)로 나가는 연결을 막으므로 배포 서버에서는 이 방법을 써야 한다.
//  - GMAIL_USER / GMAIL_APP_PASSWORD: Gmail SMTP (포트 587). 로컬이나 유료 서버용
const nodemailer = require("nodemailer");

const TIMEOUT_MS = 15_000;
// 학교 계정이면 아이디 부분은 학번이 아니어도 된다
const SCHOOL_EMAIL_RULE = /^[a-z0-9._%+-]+@bu\.ac\.kr$/;

const normalizeEmail = (value) => String(value || "").trim().toLowerCase();
// 사용자가 입력한 학교 주소를 정리해 돌려준다. 비었거나 학교 주소가 아니면 null.
// 학교 계정 아이디는 학번이 아니므로(예: hong.gd@bu.ac.kr) 학번@bu.ac.kr로 짐작해 보내지 않는다.
const resolveSchoolEmail = (rawEmail) => {
  const email = normalizeEmail(rawEmail);
  return SCHOOL_EMAIL_RULE.test(email) ? email : null;
};
// 화면에는 본인만 알아볼 만큼만 보여준다: 20*****@bu.ac.kr
const maskEmail = (email) => email.replace(/^(.{1,2}).*(?=@)/, "$1*****");

const gmail = () => ({
  user: String(process.env.GMAIL_USER || "").trim(),
  pass: String(process.env.GMAIL_APP_PASSWORD || "").replace(/\s/g, ""),
});
const mailConfigured = () => !!process.env.MAIL_RELAY_URL || !!(gmail().user && gmail().pass);

const sendByRelay = async (mail) => {
  const res = await fetch(process.env.MAIL_RELAY_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ secret: process.env.MAIL_RELAY_SECRET, ...mail }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  // Apps Script는 실패해도 200으로 답하므로 본문의 ok로 확인한다
  const result = await res.json().catch(() => null);
  if (!result?.ok) throw new Error(`메일 전달 실패 (${res.status}): ${result?.error || "응답을 읽지 못했습니다"}`);
};

const sendBySmtp = async (mail) => {
  const { user, pass } = gmail();
  const transport = nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 587,
    secure: false,
    auth: { user, pass },
    // 포트가 막힌 서버에서 기본값(2분)까지 기다리지 않게 한다
    connectionTimeout: TIMEOUT_MS,
    greetingTimeout: TIMEOUT_MS,
    socketTimeout: TIMEOUT_MS,
  });
  await transport.sendMail({ from: process.env.SCHOOL_EMAIL_FROM || `Big Ding <${user}>`, ...mail });
};

// mail: { to, subject, text, html }. 보내지 못하면 던진다.
const sendMail = (mail) => (process.env.MAIL_RELAY_URL ? sendByRelay(mail) : sendBySmtp(mail));

module.exports = { SCHOOL_EMAIL_RULE, normalizeEmail, resolveSchoolEmail, maskEmail, mailConfigured, sendMail };
