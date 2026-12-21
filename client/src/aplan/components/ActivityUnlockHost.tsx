import { useEffect, useSyncExternalStore } from "react";
import { activityApi } from "@/api/aplan";
import { getActivityToken, loginUserId, setDeviceTrusted, useActivityPass } from "@/api/activityPass";
import { checkUnlockSupport } from "@/aplan/hooks/useActivityUnlock";
import { ActivityLock } from "./ActivityLock";
import { BottomSheet } from "./BottomSheet";

// 어느 화면에서든 지문·Face ID 인증을 요청하는 시트. 창은 MainShell의 <ActivityUnlockHost />가 그린다.
//   if (!(await ensureActivityPass())) return;   // 이미 인증했으면 바로 통과, 시트를 닫으면 false
interface UnlockRequest {
  sheetTitle: string;
  title: string;
  description: string;
  canPostpone?: boolean;
  resolve: (ok: boolean) => void;
}

let request: UnlockRequest | null = null;
const listeners = new Set<() => void>();
const show = (next: UnlockRequest | null, previousOk = false) => {
  request?.resolve(previousOk);
  request = next;
  listeners.forEach((fn) => fn());
};
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

const open = (options: Omit<UnlockRequest, "resolve">) =>
  new Promise<boolean>((resolve) => show({ ...options, resolve }));

const OWNER_ONLY = "커뮤니티는 익명이에요. 내가 쓴 글·댓글을 확인하거나 고치려면 지문·Face ID로 본인 확인을 해야 해요.";

export const ensureActivityPass = (description = OWNER_ONLY): Promise<boolean> =>
  getActivityToken()
    ? Promise.resolve(true)
    : open({
        sheetTitle: "본인 인증",
        title: "본인인지 확인해주세요",
        description,
      });

/**
 * 등록된 기기에서만 되는 요청을 보낸다. 서버가 기기 확인을 요구하면 인증 창을 띄우고, 인증하면 retry를 부른다 (없으면 한 번 더 보낸다).
 * 인증하지 않고 창을 닫으면 null
 */
export const withTrustedDevice = async <T,>(
  send: () => Promise<T>, description: string, retry: () => Promise<T | null> = send,
): Promise<T | null> => {
  try {
    return await send();
  } catch (err) {
    if ((err as { response?: { data?: { code?: string } } })?.response?.data?.code !== "VERIFY_DEVICE") throw err;
    return (await ensureActivityPass(description)) ? retry() : null;
  }
};

// 앱을 열 때 이 기기가 등록된 기기인지 확인하고, 아니면 하루에 한 번 인증을 권한다.
const PROMPT_INTERVAL_MS = 24 * 60 * 60 * 1000;
const checkDevice = async () => {
  const [options, support] = await Promise.all([activityApi.options(), checkUnlockSupport()]);
  setDeviceTrusted(options.isTrustedDevice);
  if (options.isTrustedDevice && !options.needsFirstDevice) return;
  if (!support.ok || support.viaPhone || request) return;
  const key = `bd.unlockPromptAt.${loginUserId()}`;
  if (Date.now() - Number(localStorage.getItem(key) || 0) < PROMPT_INTERVAL_MS) return;
  localStorage.setItem(key, String(Date.now()));
  open(options.needsFirstDevice
    ? {
        sheetTitle: "내 글 잠금 켜기",
        title: "내가 쓴 익명 글을 잠가주세요",
        description: "지금 등록해 두면 누가 내 계정에 들어와도 어떤 글이 내 글인지 알 수 없어요. 내가 볼 때는 지문·Face ID로 열면 돼요.",
        canPostpone: true,
      }
    : {
        sheetTitle: "기기 확인",
        title: "이 기기를 확인해주세요",
        description: "한 번 인증해 두면 이 기기에서 댓글의 익명 번호, 모집글 참여, 공강모임 채팅방, 커뮤니티 알림을 쓸 수 있어요.",
        canPostpone: true,
      });
};

export function ActivityUnlockHost() {
  const current = useSyncExternalStore(subscribe, () => request);
  const token = useActivityPass();

  useEffect(() => {
    if (token && current) show(null, true);
  }, [token, current]);
  useEffect(() => {
    checkDevice().catch(() => {}); // 확인하지 못하면 다음에 앱을 열 때 다시 확인한다
    return () => show(null);
  }, []);

  const close = () => show(null);
  return (
    <BottomSheet open={!!current} title={current?.sheetTitle ?? ""} onClose={close}>
      {current && (
        <div className="flex flex-col items-center gap-[14px] pt-[4px]">
          <ActivityLock title={current.title} description={current.description} />
          {current.canPostpone && (
            <button type="button" onClick={close} className="border-0 bg-transparent p-0 text-[13px] leading-[16px]" style={{ color: "var(--a-color-text-secondary)" }}>
              나중에
            </button>
          )}
        </div>
      )}
    </BottomSheet>
  );
}
