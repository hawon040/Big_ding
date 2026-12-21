// 지문·Face ID 인증을 통과하면 서버가 주는 5분짜리 열람권 (받는 곳: aplan/hooks/useActivityUnlock.ts).
// 이 값이 있어야 내가 쓴 글·댓글 표시, 내 글에 온 알림, 수정·삭제가 된다. 요청에는 api/index.ts가 자동으로 붙인다.
// 메모리에만 두므로 앱을 다시 켜면 사라지고, 다른 계정으로 로그인하면 쓸 수 없다.
//
// 함께 받는 기기 증표(deviceToken)는 "등록된 기기"라는 표시로, 저장해 두고 요청마다 붙인다. 이것이 없는 기기에서는
// 댓글에 익명 번호가 붙지 않고 모집글 참여·공강모임 채팅방·커뮤니티 알림 개수가 막힌다 (서버 utils/trustedDevice.js).
import { useSyncExternalStore } from "react";

export interface ActivityPass {
  token: string;
  expiresIn: number;
  deviceToken: string;
}

/** 로그인한 사용자 id (로그인 토큰 안에 들어 있다) */
export const loginUserId = (): string => {
  try {
    const payload = (localStorage.getItem("token") || "").split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return String(JSON.parse(atob(payload)).id ?? "");
  } catch {
    return "";
  }
};

const deviceKey = () => `bd.deviceToken.${loginUserId()}`;
export const getDeviceToken = (): string | null => localStorage.getItem(deviceKey());
/** 직접 로그아웃할 때 부른다 (로그인 토큰을 지우기 전에). 여럿이 쓰는 PC에 등록된 기기 표시가 남지 않게 한다 */
export const clearDeviceToken = () => localStorage.removeItem(deviceKey());

// 서버가 이 기기를 등록된 기기로 보는지. 확인하기 전에는 null
let trusted: boolean | null = null;

let pass: { login: string | null; token: string; expiresAt: number } | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((fn) => fn());

export const getActivityToken = (): string | null =>
  pass && pass.expiresAt > Date.now() && pass.login === localStorage.getItem("token") ? pass.token : null;

export const saveActivityPass = (next: ActivityPass) => {
  // 서버보다 먼저 잠기도록 10초 여유를 둔다
  const lifetime = (next.expiresIn - 10) * 1000;
  pass = { login: localStorage.getItem("token"), token: next.token, expiresAt: Date.now() + lifetime };
  localStorage.setItem(deviceKey(), next.deviceToken);
  trusted = true;
  clearTimeout(timer);
  timer = setTimeout(notify, lifetime + 50);
  notify();
};

export const setDeviceTrusted = (next: boolean) => {
  trusted = next;
  notify();
};

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

/** 지금 유효한 열람권. 만료되면(5분) null로 바뀌어 화면이 다시 잠긴다. */
export const useActivityPass = () => useSyncExternalStore(subscribe, getActivityToken);
/** 이 기기의 증표. 인증하면 값이 생기거나 바뀐다 */
export const useDeviceToken = () => useSyncExternalStore(subscribe, getDeviceToken);
/** 등록된 기기가 아닌 것으로 확인됐는지 (안내 문구를 보여줄 때 쓴다) */
export const useIsUntrustedDevice = () => useSyncExternalStore(subscribe, () => trusted === false);
