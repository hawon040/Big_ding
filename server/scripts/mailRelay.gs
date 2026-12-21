// 서버 대신 메일을 보내 주는 Google Apps Script. Render 무료 요금제는 메일 포트를 막으므로 HTTPS로 부탁해서 보낸다.
//
// 만드는 방법 (메일을 보낼 Google 계정으로 로그인해서 한 번만)
//  1. https://script.google.com 에서 새 프로젝트를 만들고 이 파일 내용을 전부 붙여 넣는다.
//  2. 왼쪽 톱니바퀴(프로젝트 설정) > 스크립트 속성에 SECRET을 추가하고 길고 무작위인 값을 넣는다.
//  3. 배포 > 새 배포 > 유형 "웹 앱", 실행 계정 "나", 액세스 권한 "모든 사용자"로 배포하고 권한을 허용한다.
//  4. 나온 웹 앱 주소(…/exec)를 Render 환경변수 MAIL_RELAY_URL에, 2번 값을 MAIL_RELAY_SECRET에 넣는다.
//
// 이 내용을 고치면 배포 > 배포 관리에서 새 버전으로 다시 배포해야 반영된다.
function doPost(e) {
  const reply = (body) =>
    ContentService.createTextOutput(JSON.stringify(body)).setMimeType(ContentService.MimeType.JSON);
  try {
    const mail = JSON.parse(e.postData.contents);
    const secret = PropertiesService.getScriptProperties().getProperty("SECRET");
    if (!secret || mail.secret !== secret) return reply({ ok: false, error: "SECRET이 맞지 않습니다" });
    // 비밀값이 새더라도 학교 주소로만 보낼 수 있게 한다
    if (!/^[a-z0-9._%+-]+@bu\.ac\.kr$/.test(mail.to)) return reply({ ok: false, error: "학교 이메일이 아닙니다" });
    MailApp.sendEmail({ to: mail.to, subject: mail.subject, body: mail.text, htmlBody: mail.html, name: "Big Ding" });
    return reply({ ok: true });
  } catch (err) {
    return reply({ ok: false, error: String(err) });
  }
}
