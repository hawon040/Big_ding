import { Suspense, lazy, useState, useEffect } from "react";
import { LoginScreen } from "@/aplan/screens/LoginScreen";
import { MainShell } from "@/aplan/MainShell";
import { alertDialog, confirmDialog } from "@/aplan/components/Dialog";
import "@/styles/tokens.css";
import { SplashScreen } from "@/aplan/screens/SplashScreen";
import { OnboardingScreen } from "@/aplan/screens/OnboardingScreen";
import { meApi } from "@/api/aplan";
import { applySavedTheme, applyTheme } from "@/aplan/theme";
import type { Me } from "@/types/aplan";

// 로그인 화면에서만 드물게 여는 화면은 따로 떼어 첫 로딩을 줄인다
const RegisterScreen = lazy(() => import("@/aplan/screens/RegisterScreen").then((m) => ({ default: m.RegisterScreen })));
const FindPasswordScreen = lazy(() => import("@/aplan/screens/FindPasswordScreen").then((m) => ({ default: m.FindPasswordScreen })));

// 스플래시 최소 시간. 서버를 기다리지 않고 바로 들어가는 경우(아래 cachedMe)에는 쓰지 않는다.
const SPLASH_MIN_MS = 400;

// ── 빠른 시작: 마지막으로 받은 내 정보(me)를 기기에 저장해 두고, 다음에 켤 때는 서버 응답을 기다리지 않고
// 바로 메인 화면을 그린다. 서버 확인은 뒤에서 계속하고, 토큰이 만료됐으면 api 인터셉터가 로그인 화면으로 돌려보낸다.
// (Render 무료 서버가 잠들어 있으면 /users/me 응답에 수십 초가 걸려 스플래시에서 멈춰 있던 문제)
const ME_CACHE_KEY = "aplan-me";
const saveMe = (me: Me | null) => {
  try {
    if (me) localStorage.setItem(ME_CACHE_KEY, JSON.stringify(me));
    else localStorage.removeItem(ME_CACHE_KEY);
  } catch {
    // 저장 공간을 못 쓰면 매번 서버를 기다리는 예전 방식으로 동작한다
  }
};
const loadMe = (): Me | null => {
  try {
    const raw = localStorage.getItem(ME_CACHE_KEY);
    return raw ? (JSON.parse(raw) as Me) : null;
  } catch {
    return null;
  }
};

// 새로고침해도 다크모드가 풀리지 않게, 첫 화면이 그려지기 전에 기기에 저장된 테마를 적용한다.
applySavedTheme();

export default function App() {
  const [loggedIn, setLoggedIn] = useState(false);
  // 로그인 전 화면: 로그인(A-02) / 비밀번호 찾기 / 회원가입
  const [authView, setAuthView] = useState<"login" | "findPassword" | "register">("login");

  // 앱 시작: 스플래시(A-01)를 최소 1초 보여주면서 토큰을 확인한다 → 자동 로그인
  const [booting, setBooting] = useState(true);
  const [needsOnboarding, setNeedsOnboarding] = useState(false);
  useEffect(() => {
    const token = localStorage.getItem("token");
    const autoLogin = localStorage.getItem("autoLogin");
    let check: Promise<Me | null>;
    if (token && autoLogin === "true") {
      // 토큰이 아직 유효한지 서버에 확인한다 (만료됐으면 api 인터셉터가 로그아웃 처리)
      check = meApi.get().then(
        (me) => {
          saveMe(me);
          return me;
        },
        () => null,
      );
      const cached = loadMe();
      if (cached) {
        // 저장해 둔 내 정보로 바로 시작하고, 서버 확인 결과는 뒤에서 반영한다
        setLoggedIn(true);
        setNeedsOnboarding(!cached.onboardingCompleted);
        setBooting(false);
        let cancelledFast = false;
        check.then((me) => {
          if (cancelledFast || !me) return;
          if (localStorage.getItem("aplan-theme") === null) applyTheme(me.appSettings.darkMode);
          setNeedsOnboarding(!me.onboardingCompleted);
        });
        return () => {
          cancelledFast = true;
        };
      }
    } else {
      // 자동 로그인을 선택하지 않았다면 이전 토큰은 정리
      localStorage.removeItem("token");
      localStorage.removeItem("user");
      saveMe(null);
      check = Promise.resolve(null);
    }
    const minDelay = new Promise((resolve) => setTimeout(resolve, SPLASH_MIN_MS));
    let cancelled = false;
    Promise.all([check, minDelay]).then(([me]) => {
      if (cancelled) return;
      if (me && localStorage.getItem("aplan-theme") === null) applyTheme(me.appSettings.darkMode); // 이 기기에 저장된 선택이 없을 때만 서버 값을 따른다
      // 미로그인 → 로그인(A-02) / 온보딩 미완료 → 온보딩(A-03) / 완료 → 메인
      setLoggedIn(!!me);
      setNeedsOnboarding(!!me && !me.onboardingCompleted);
      setBooting(false);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // 로그인 화면의 "회원가입" → 개인정보 수집 동의(공용 확인 창) → 회원가입 화면
  const openRegister = async () => {
    const agreed = await confirmDialog({
      title: "개인정보 수집 동의",
      message: "이름, 학번, 전화번호에 대한 개인 정보 수집 및 이용에 동의하시겠습니까?",
      confirmText: "동의",
    });
    if (agreed) setAuthView("register");
  };

  if (booting) return <SplashScreen />;

  // 관심 분야 온보딩 (A-03) — 기존 사용자도 온보딩을 마치지 않았으면 로그인 후 여기로 온다.
  if (loggedIn && needsOnboarding) {
    return <OnboardingScreen onDone={() => setNeedsOnboarding(false)} />;
  }

  // 로그인 (A-02) / 비밀번호 찾기 / 회원가입 — 모두 A안 화면이라 폰 목업 프레임 없이 그린다.
  if (!loggedIn) {
    return (
      <div className="relative min-h-dvh">
        <Suspense fallback={<div className="min-h-dvh" style={{ background: "var(--a-color-bg)" }} aria-busy="true" />}>
        {authView === "register" ? (
          <RegisterScreen onBack={() => setAuthView("login")} onDone={() => setAuthView("login")} />
        ) : authView === "findPassword" ? (
          <FindPasswordScreen
            onBack={() => setAuthView("login")}
            onDone={(message) => {
              setAuthView("login");
              alertDialog(message);
            }}
          />
        ) : (
          <LoginScreen
            onLogin={async () => {
              saveMe(null); // 다른 계정의 저장본이 남지 않게
              const me = await meApi.get().catch(() => null);
              saveMe(me);
              if (me && localStorage.getItem("aplan-theme") === null) applyTheme(me.appSettings.darkMode);
              setNeedsOnboarding(!!me && !me.onboardingCompleted);
              setLoggedIn(true);
            }}
            onRegister={openRegister}
            onFindPassword={() => setAuthView("findPassword")}
          />
        )}
        </Suspense>
      </div>
    );
  }

  // 메인 화면(A안): 하단 5탭(홈·검색·커뮤니티·알림·MY)과 채팅은 MainShell이 전부 그린다.
  return (
    <div className="relative min-h-dvh">
      <MainShell />
    </div>
  );
}