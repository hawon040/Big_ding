// 내가 쓴 커뮤니티 글 잠금: 지문·Face ID로 본인 확인을 하면 서버가 5분짜리 열람권을 준다 (api/activityPass.ts).
//  - 휴대폰 앱(Capacitor): 기기 생체인증(삼성 지문·얼굴, iPhone Face ID/Touch ID) 후, 등록할 때 저장한 기기 비밀값을 보낸다
//  - 웹/PWA: WebAuthn 플랫폼 인증기. 서버가 낸 일회용 챌린지에 서명해서 서버가 직접 확인한다
//  - 지문·얼굴이 없는 PC: 휴대폰에서 웹으로 등록해 둔 키를 QR 코드로 불러와 인증한다 (등록은 휴대폰에서만)
// 첫 기기는 비밀번호를 확인한 뒤 학교 이메일로 받은 6자리 코드로, 다음 기기부터는 이미 등록된 기기에서 받은 코드로 등록한다.
import { useCallback, useEffect, useRef, useState } from "react";
import { activityApi, type DeviceRegistration, type UnlockOptions } from "@/api/aplan";
import { loginUserId, saveActivityPass, type ActivityPass } from "@/api/activityPass";
import { resyncPush } from "@/utils/webPush";

export type UnlockSupport = { ok: true; label: string; viaPhone?: boolean } | { ok: false; message: string };

// 이 기기(브라우저)에서 등록한 기기 키 id. 서버 목록과 겹치는 것만 쓴다.
const LOCAL_KEY = "bd.secureCredentialIds";
// 휴대폰 앱에서 등록한 기기 id·비밀값 (계정별)
const appDeviceKey = (userId: string) => `bd.unlockDevice.${userId}`;
// 서버 챌린지는 3분 유효. 여유를 두고 2분 30초가 지나면 새로 받는다.
const OPTIONS_MAX_AGE = 150_000;

const b64uToBuf = (value: string): ArrayBuffer => {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out.buffer;
};
const bufToB64u = (buf: ArrayBuffer): string => {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const randomB64u = (size: number) => bufToB64u(crypto.getRandomValues(new Uint8Array(size)).buffer);

const localIds = (): string[] => {
  try {
    const list = JSON.parse(localStorage.getItem(LOCAL_KEY) || "[]");
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};
const rememberId = (id: string) =>
  localStorage.setItem(LOCAL_KEY, JSON.stringify([id, ...localIds().filter((x) => x !== id)].slice(0, 20)));

const loadAppDevice = (userId: string): { id: string; secret: string } | null => {
  try {
    const saved = JSON.parse(localStorage.getItem(appDeviceKey(userId)) || "null");
    return typeof saved?.id === "string" && typeof saved?.secret === "string" ? saved : null;
  } catch {
    return null;
  }
};

// 앱(Capacitor)에서는 네이티브 브리지가 window.Capacitor를 먼저 심어 둔다. 웹 번들에 @capacitor/core를 싣지 않으려고 전역으로 확인한다.
const isNativeApp = () =>
  !!(window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.();
const loadNativeBiometric = () => import("@aparajita/capacitor-biometric-auth");

export async function checkUnlockSupport(): Promise<UnlockSupport> {
  if (isNativeApp()) {
    try {
      const { BiometricAuth, BiometryType } = await loadNativeBiometric();
      const info = await BiometricAuth.checkBiometry();
      if (!info.isAvailable) {
        return { ok: false, message: "휴대폰 설정에서 지문이나 얼굴을 등록한 뒤 다시 시도해주세요." };
      }
      const label =
        info.biometryType === BiometryType.faceId ? "Face ID로 열기"
          : info.biometryType === BiometryType.touchId ? "Touch ID로 열기"
            : info.biometryType === BiometryType.faceAuthentication ? "얼굴 인식으로 열기"
              : info.biometryType === BiometryType.fingerprintAuthentication ? "지문으로 열기"
                : "생체인증으로 열기";
      return { ok: true, label };
    } catch {
      return { ok: false, message: "이 기기에서 생체인증을 확인하지 못했어요." };
    }
  }
  if (!window.isSecureContext || !window.PublicKeyCredential || !navigator.credentials) {
    return { ok: false, message: "이 브라우저에서는 지문·Face ID 인증을 쓸 수 없어요." };
  }
  const available = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().catch(() => false);
  if (!available) {
    return /Android|iPhone|iPad/i.test(navigator.userAgent)
      ? { ok: false, message: "휴대폰 설정에서 지문이나 얼굴을 등록한 뒤 다시 시도해주세요." }
      : { ok: true, label: "휴대폰으로 인증하기", viaPhone: true };
  }
  return { ok: true, label: "지문·Face ID로 열기" };
}

// 사용자에게 보여줄 오류 문구
const describeError = (err: unknown): string => {
  const name = (err as { name?: string })?.name;
  const code = (err as { code?: string })?.code;
  const serverMessage = (err as { response?: { data?: { message?: string } } })?.response?.data?.message;
  if (serverMessage) return serverMessage;
  if (name === "NotAllowedError" || name === "AbortError") return "인증이 취소되었거나 시간이 지났어요. 다시 눌러주세요.";
  if (code === "userCancel" || code === "appCancel" || code === "systemCancel" || code === "userFallback") return "인증이 취소되었어요.";
  if (code === "biometryLockout") return "인증 실패가 너무 많아 잠겼어요. 휴대폰 잠금을 풀었다가 다시 시도해주세요.";
  if (code === "biometryNotEnrolled" || code === "biometryNotAvailable") return "휴대폰 설정에서 지문이나 얼굴을 등록한 뒤 다시 시도해주세요.";
  if (code === "authenticationFailed") return "본인 확인에 실패했어요. 다시 시도해주세요.";
  return "인증하지 못했어요. 다시 시도해주세요.";
};

const errorName = (err: unknown) => (err as { name?: string })?.name;

const nativeAuthenticate = async () => {
  const { BiometricAuth, AndroidBiometryStrength } = await loadNativeBiometric();
  await BiometricAuth.authenticate({
    reason: "내가 쓴 커뮤니티 글을 보거나 고치려면 본인 인증이 필요해요",
    cancelTitle: "취소",
    allowDeviceCredential: false,
    iosFallbackTitle: "",
    androidTitle: "내 커뮤니티 글 열기",
    androidSubtitle: "지문 또는 얼굴로 본인 확인",
    androidConfirmationRequired: false,
    androidBiometryStrength: AndroidBiometryStrength.weak,
  });
};

/** 잠금 해제·기기 등록. 성공하면 열람권을 저장한다 (화면은 useActivityPass로 바뀐 것을 안다). */
export function useActivityUnlock() {
  const [support, setSupport] = useState<UnlockSupport | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // first: 등록된 기기가 하나도 없어 비밀번호가 필요함, code: 6자리 코드가 필요함, ready: 확인을 마쳐 등록만 남음
  const [registration, setRegistration] = useState<"first" | "code" | "ready" | null>(null);
  const [isFirstDevice, setIsFirstDevice] = useState(false);
  // 첫 기기 코드를 보낸 학교 이메일. 아직 보내지 않았으면 undefined, 보내지 못했으면 null
  const [codeSentTo, setCodeSentTo] = useState<string | null | undefined>(undefined);
  // 계정에 등록된 학교 이메일(가림). 아직 모르면 undefined, 등록된 주소가 없으면 null (첫 기기 등록 때 입력받는다)
  const [schoolEmail, setSchoolEmail] = useState<string | null | undefined>(undefined);
  const optionsRef = useRef<{ data: UnlockOptions; at: number } | null>(null);
  const redeemedRef = useRef<DeviceRegistration | null>(null);

  // iPhone Safari는 버튼을 누른 직후에만 Face ID를 띄울 수 있어서, 챌린지를 미리 받아 둔다.
  const prefetch = useCallback(async () => {
    const data = await activityApi.options();
    optionsRef.current = { data, at: Date.now() };
    setIsFirstDevice(data.needsFirstDevice);
    setSchoolEmail(data.schoolEmail ?? null);
    // 코드를 입력하는 중이면 비밀번호 입력으로 되돌리지 않는다
    if (data.needsFirstDevice && !redeemedRef.current) setRegistration((r) => r ?? "first");
    return data;
  }, []);

  useEffect(() => {
    let cancelled = false;
    checkUnlockSupport().then((s) => !cancelled && setSupport(s));
    prefetch().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [prefetch]);

  const freshOptions = async () => {
    const cached = optionsRef.current;
    if (cached && Date.now() - cached.at < OPTIONS_MAX_AGE) return cached.data;
    return prefetch();
  };

  const askForCode = () => {
    setMessage(null);
    setRegistration("code");
    return null;
  };
  const backToUnlock = () => {
    setMessage(null);
    setRegistration(isFirstDevice ? "first" : null);
  };

  const registerWeb = async (register: DeviceRegistration, knownIds: string[]): Promise<ActivityPass | null> => {
    const created = (await navigator.credentials.create({
      publicKey: {
        challenge: b64uToBuf(register.challenge),
        rp: { name: "Big Ding" },
        user: { id: b64uToBuf(register.user.id), name: register.user.name, displayName: register.user.displayName },
        pubKeyCredParams: [
          { type: "public-key", alg: -7 },
          { type: "public-key", alg: -257 },
          { type: "public-key", alg: -8 },
        ],
        authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required", residentKey: "preferred" },
        excludeCredentials: knownIds.map((id) => ({ type: "public-key" as const, id: b64uToBuf(id) })),
        attestation: "none",
        timeout: 60_000,
      },
    })) as PublicKeyCredential | null;
    if (!created) throw new Error("기기 키를 만들지 못했어요.");
    const res = created.response as AuthenticatorAttestationResponse;
    const publicKey = res.getPublicKey?.();
    if (!publicKey) {
      setMessage("이 브라우저는 지원하지 않아요. 최신 Chrome·Safari·삼성 인터넷에서 열어주세요.");
      return null;
    }
    const credentialId = bufToB64u(created.rawId);
    const next = await activityApi.registerDevice({
      method: "webauthn",
      token: register.token,
      id: credentialId,
      clientDataJSON: bufToB64u(res.clientDataJSON),
      authenticatorData: bufToB64u(res.getAuthenticatorData()),
      publicKey: bufToB64u(publicKey),
      publicKeyAlgorithm: res.getPublicKeyAlgorithm(),
    });
    rememberId(credentialId);
    return next;
  };

  const assertWeb = async ({ unlock }: UnlockOptions, allowIds: string[], transport = "internal"): Promise<ActivityPass> => {
    const got = (await navigator.credentials.get({
      publicKey: {
        challenge: b64uToBuf(unlock.challenge),
        allowCredentials: allowIds.map((id) => ({
          type: "public-key" as const,
          id: b64uToBuf(id),
          transports: [transport as AuthenticatorTransport],
        })),
        userVerification: "required",
        timeout: 60_000,
      },
    })) as PublicKeyCredential | null;
    if (!got) throw new Error("인증하지 못했어요.");
    const res = got.response as AuthenticatorAssertionResponse;
    const credentialId = bufToB64u(got.rawId);
    const next = await activityApi.unlock({
      method: "webauthn",
      token: unlock.token,
      credentialId,
      clientDataJSON: bufToB64u(res.clientDataJSON),
      authenticatorData: bufToB64u(res.authenticatorData),
      signature: bufToB64u(res.signature),
    });
    rememberId(credentialId);
    return next;
  };

  const unlockWeb = async (): Promise<ActivityPass | null> => {
    const options = await freshOptions();
    const serverIds = options.unlock.credentialIds;
    if (support?.ok && support.viaPhone) {
      if (serverIds.length) return assertWeb(options, serverIds, "hybrid");
      setMessage("등록된 휴대폰이 없어요. 휴대폰 브라우저에서 로그인해 먼저 등록해주세요.");
      return null;
    }
    const register = redeemedRef.current;
    if (register) {
      try {
        return await registerWeb(register, serverIds);
      } catch (err) {
        if (errorName(err) !== "InvalidStateError") throw err;
        // 이 기기는 이미 등록되어 있다 → 다음에 누르면 그 키로 연다
        redeemedRef.current = null;
        setRegistration(null);
        setMessage("이 기기는 이미 등록되어 있어요. 버튼을 한 번 더 눌러 열어주세요.");
        return null;
      }
    }
    const known = localIds().filter((id) => serverIds.includes(id));
    if (known.length) return assertWeb(options, known);
    if (!serverIds.length) return askForCode();
    // 브라우저 기록만 지워졌을 수 있으므로 등록된 키로 먼저 시도하고, 이 기기에 키가 없으면 코드를 받는다
    try {
      return await assertWeb(options, serverIds);
    } catch (err) {
      if (errorName(err) !== "NotAllowedError") throw err;
      return askForCode();
    }
  };

  const unlockNative = async (): Promise<ActivityPass | null> => {
    const options = await freshOptions();
    const userId = loginUserId();
    const saved = loadAppDevice(userId);
    if (saved && options.appDeviceIds.includes(saved.id)) {
      await nativeAuthenticate();
      return activityApi.unlock({ method: "native", credentialId: saved.id, secret: saved.secret });
    }
    const register = redeemedRef.current;
    if (!register) return askForCode();
    await nativeAuthenticate();
    const device = { id: `app-${randomB64u(16)}`, secret: randomB64u(32) };
    const next = await activityApi.registerDevice({ method: "native", token: register.token, ...device });
    localStorage.setItem(appDeviceKey(userId), JSON.stringify(device));
    return next;
  };

  const run = async (task: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      await task();
    } catch (err) {
      setMessage(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  const unlock = () =>
    run(async () => {
      try {
        const next = await (isNativeApp() ? unlockNative() : unlockWeb());
        if (next) {
          saveActivityPass(next);
          resyncPush(); // 이제 등록된 기기이므로 커뮤니티 푸시도 이 기기로 받는다
        }
      } catch (err) {
        // 서버가 거절했으면(만료·이미 등록된 기기 있음) 받아 둔 챌린지가 낡은 것이므로 새로 받는다
        if ((err as { response?: unknown })?.response) {
          redeemedRef.current = null;
          optionsRef.current = null;
          setRegistration(null);
          prefetch().catch(() => {});
        }
        throw err;
      }
    });

  // 확인한 뒤 바로 지문 창을 띄우지 않고 버튼을 한 번 더 누르게 한다 (Safari는 누른 직후에만 띄울 수 있다)
  const submitCode = (code: string) =>
    run(async () => {
      redeemedRef.current = (await activityApi.redeemDeviceCode(code)).register;
      setRegistration("ready");
      // 입력한 학교 이메일로 받은 코드였다면 이제 그 주소가 등록됐으므로 다시 받아 둔다
      if (schoolEmail === null) prefetch().catch(() => {});
    });
  // email: 등록된 학교 이메일이 없는 계정이 입력한 주소 (등록된 주소가 있으면 서버가 그 주소로만 보낸다)
  const submitPassword = (password: string, email?: string) =>
    run(async () => {
      setCodeSentTo((await activityApi.requestFirstDeviceCode(password, schoolEmail ? undefined : email?.trim())).sentTo);
      setRegistration("code");
    });

  return {
    support, busy, message, registration, isFirstDevice, codeSentTo, schoolEmail,
    askForCode, backToUnlock, unlock, submitCode, submitPassword,
  };
}
