import axios from "axios";
import { alertDialog } from "@/aplan/components/Dialog";
import { getActivityToken, getDeviceToken } from "./activityPass";

// .env에 박혀있는 값(보통 http://localhost:5000/api)을 그대로 쓰면, 개발자 본인 PC에서만
// 정상 동작하고 다른 사람의 휴대폰/PC에서 접속했을 때는 "localhost"가 그 사람 자신의 기기를
// 가리키게 되어 API/이미지 요청이 전부 실패한다(= 사진이 "첨부 이미지"로 깨지는 원인).
// 그래서 .env의 호스트가 localhost/127.0.0.1인데 실제로는 그게 아닌 다른 주소(같은 네트워크의
// IP나 배포 도메인)로 접속한 상태라면, 지금 브라우저 주소창의 호스트를 그대로 가져와 쓰도록
// 자동으로 보정한다. .env에 실제 배포 도메인을 정확히 넣어둔 경우에는 이 보정이 아무 영향도
// 주지 않는다(조건에 해당하지 않으므로 원래 값 그대로 사용됨).
const resolveEnvHost = (raw: string): string => {
  try {
    const configured = new URL(raw);
    const isLocalhostConfigured = ["localhost", "127.0.0.1"].includes(configured.hostname);
    const isBrowserOnLocalhost = ["localhost", "127.0.0.1"].includes(window.location.hostname);
    if (isLocalhostConfigured && !isBrowserOnLocalhost) {
      // 포트/프로토콜은 .env에 설정된 값을 유지하고, 호스트만 지금 접속 중인 주소로 교체한다.
      configured.hostname = window.location.hostname;
      configured.protocol = window.location.protocol; // https 페이지에서 http 이미지가 막히는 문제 방지
      return configured.toString().replace(/\/$/, "");
    }
    return raw.replace(/\/$/, "");
  } catch {
    return raw.replace(/\/$/, "");
  }
};

const API_BASE_URL = resolveEnvHost(import.meta.env.VITE_API_URL || "http://localhost:5000/api");

// 이미지/아바타 등 업로드 파일이 실제로 위치한 서버 origin (baseURL에서 "/api"를 뗀 부분).
// 서버가 절대 URL(예: http://localhost:5000/...)로 내려주더라도, 그 호스트가 지금 이 브라우저
// 기준으로는 접근 불가능할 수 있으므로(다른 PC/네트워크에서 접속한 경우) 경로만 취해서
// 지금 클라이언트가 실제로 API를 호출하는 origin으로 다시 조합해 보여준다.
const API_ORIGIN = API_BASE_URL.replace(/\/api\/?$/, "");

export const resolveAssetUrl = (url?: string | null): string | undefined => {
  if (!url) return undefined;
  // 브라우저 안에서 만든 주소(미리보기 이미지 등)는 그대로 쓴다.
  if (url.startsWith("data:") || url.startsWith("blob:")) return url;
  if (!url.startsWith("http://") && !url.startsWith("https://")) return `${API_ORIGIN}${url}`;
  try {
    const { pathname } = new URL(url);
    // 우리 서버가 로컬 디스크에 저장한 파일(/uploads/...)만 현재 origin으로 재조합한다.
    // Cloudinary 등 외부 스토리지 URL은 그대로 써야 하므로 건드리지 않는다.
    if (!pathname.startsWith("/uploads/")) return url;
    return `${API_ORIGIN}${pathname}`;
  } catch {
    return url;
  }
};

const api = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: true,
});

// 요청마다 JWT 토큰 자동 첨부
api.interceptors.request.use((config) => {
  const token = localStorage.getItem("token");
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  const activityToken = getActivityToken();
  if (activityToken) config.headers["X-Activity-Token"] = activityToken;
  const deviceToken = token && getDeviceToken();
  if (deviceToken) config.headers["X-Device-Token"] = deviceToken;
  return config;
});

// 401 응답 시 자동 로그아웃 / 관리자가 계정을 차단(ban)한 경우도 즉시 로그아웃
// 단, 로그인/회원가입 요청 자체가 실패한 경우(아이디·비번 오류 등)는 제외한다.
// 이 요청들은 애초에 로그인이 안 된 상태에서 보내는 거라 "로그아웃 처리"가 의미 없고,
// reload()가 걸리면 LoginScreen에 떠야 할 실패 alert가 화면과 함께 사라져버린다.
api.interceptors.response.use(
  (res) => res,
  (err) => {
    const requestUrl: string = err.config?.url || "";
    const isAuthRequest =
      requestUrl.includes("/auth/login") ||
      requestUrl.includes("/auth/register") ||
      requestUrl.includes("/auth/find-password") ||
      requestUrl.includes("/auth/password");;

    if (err.response?.status === 401 && !isAuthRequest) {
      localStorage.removeItem("token");
      window.location.reload();
    }
    if (err.response?.status === 403 && err.response?.data?.banned) {
      localStorage.removeItem("token");
      localStorage.removeItem("user");
            // 제재 안내를 A안 알림 창으로 보여주고, 확인을 누르면 로그인 화면으로 돌아간다
      alertDialog("이용이 제한된 계정이에요", err.response.data.message).then(() => window.location.reload());
    }
    return Promise.reject(err);
  }
);

export default api;
