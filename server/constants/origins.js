// Capacitor로 감싼 iOS/Android 네이티브 앱의 WebView origin.
// 네이티브 앱은 브라우저가 아니라 WebView라서 기기마다 주소가 고정이고(기본적으로
// https://localhost, 구버전 iOS는 capacitor://localhost), 그래서 이 값들은 하드코딩해도 안전하다.
const NATIVE_APP_ORIGINS = ["capacitor://localhost", "https://localhost", "http://localhost"];

module.exports = { NATIVE_APP_ORIGINS };
