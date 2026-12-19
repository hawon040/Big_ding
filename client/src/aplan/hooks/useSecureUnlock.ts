// 보안 글 잠금 해제: 지문·Face ID로 본인 확인 후 서버에서 복호화된 본문을 받는다.
//  - 휴대폰 앱(Capacitor): 기기 생체인증(삼성 지문·얼굴, iPhone Face ID/Touch ID) 플러그인
//  - 웹/PWA: WebAuthn 플랫폼 인증기. 이 기기에서 처음 열 때 기기 키를 한 번 등록하고(지문·Face ID 1회),
//    그 뒤로는 서버가 낸 일회용 챌린지에 서명해서 서버가 직접 확인한다.
// 받은 본문은 화면 state에만 두고 저장하지 않으므로, 글을 다시 열면 다시 인증해야 한다.
import { useCallback, useEffect, useRef, useState } from "react";
import { postApi, type UnlockOptions } from "@/api/aplan";
import type { SecureBody } from "@/types/aplan";

export type UnlockSupport = { ok: true; label: string } | { ok: false; message: string };

// 이 기기(브라우저)에서 등록한 기기 키 id. 서버 목록과 겹치는 것만 쓴다.
const LOCAL_KEY = "bd.secureCredentialIds";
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
const forgetIds = (ids: string[]) =>
  localStorage.setItem(LOCAL_KEY, JSON.stringify(localIds().filter((x) => !ids.includes(x))));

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
    return { ok: false, message: "이 기기에서는 지문·Face ID를 쓸 수 없어요. 지문이나 Face ID가 있는 휴대폰에서 열어주세요." };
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

/** 보안 글 하나의 잠금 해제. enabled가 false면(보안 글이 아님) 아무것도 하지 않는다. */
export function useSecureUnlock(postId: string, enabled: boolean) {
  const [support, setSupport] = useState<UnlockSupport | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const optionsRef = useRef<{ data: UnlockOptions; at: number } | null>(null);
  // 이 기기에 이미 등록된 키가 있는데 브라우저 기록이 지워진 경우: 서버의 모든 키로 시도한다
  const tryAllRef = useRef(false);

  // iPhone Safari는 버튼을 누른 직후에만 Face ID를 띄울 수 있어서, 챌린지를 미리 받아 둔다.
  const prefetch = useCallback(async () => {
    if (isNativeApp()) return null;
    const data = await postApi.unlockOptions(postId);
    optionsRef.current = { data, at: Date.now() };
    return data;
  }, [postId]);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    checkUnlockSupport().then((s) => !cancelled && setSupport(s));
    prefetch().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [enabled, prefetch]);

  const freshOptions = async () => {
    const cached = optionsRef.current;
    if (cached && Date.now() - cached.at < OPTIONS_MAX_AGE) return cached.data;
    return (await prefetch())!;
  };

  const unlockNative = async (): Promise<SecureBody> => {
    const { BiometricAuth, AndroidBiometryStrength } = await loadNativeBiometric();
    await BiometricAuth.authenticate({
      reason: "보안 글을 열려면 본인 인증이 필요해요",
      cancelTitle: "취소",
      allowDeviceCredential: false,
      iosFallbackTitle: "",
      androidTitle: "보안 글 열기",
      androidSubtitle: "지문 또는 얼굴로 본인 확인",
      androidConfirmationRequired: false,
      androidBiometryStrength: AndroidBiometryStrength.weak,
    });
    return postApi.unlock(postId, { method: "native" });
  };

  // 이 기기 키 등록. 성공하면 등록한 키 id를 돌려준다.
  const registerDevice = async (options: UnlockOptions): Promise<string | null> => {
    const { register, unlock } = options;
    let created: PublicKeyCredential | null;
    try {
      created = (await navigator.credentials.create({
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
          excludeCredentials: unlock.credentialIds.map((id) => ({ type: "public-key" as const, id: b64uToBuf(id) })),
          attestation: "none",
          timeout: 60_000,
        },
      })) as PublicKeyCredential | null;
    } catch (err) {
      if (errorName(err) === "InvalidStateError") {
        // 이미 이 기기에 등록된 키가 있다 → 다음 시도에서 그 키로 연다
        tryAllRef.current = true;
        setMessage("이 기기는 이미 등록되어 있어요. 버튼을 한 번 더 눌러 열어주세요.");
        return null;
      }
      throw err;
    }
    if (!created) throw new Error("기기 키를 만들지 못했어요.");
    const res = created.response as AuthenticatorAttestationResponse;
    const publicKey = res.getPublicKey?.();
    if (!publicKey) {
      setMessage("이 브라우저는 지원하지 않아요. 최신 Chrome·Safari·삼성 인터넷에서 열어주세요.");
      return null;
    }
    const credentialId = bufToB64u(created.rawId);
    await postApi.registerCredential({
      token: register.token,
      id: credentialId,
      clientDataJSON: bufToB64u(res.clientDataJSON),
      authenticatorData: bufToB64u(res.getAuthenticatorData()),
      publicKey: bufToB64u(publicKey),
      publicKeyAlgorithm: res.getPublicKeyAlgorithm(),
    });
    rememberId(credentialId);
    return credentialId;
  };

  const assert = async (options: UnlockOptions, allowIds: string[], anyTransport: boolean): Promise<SecureBody> => {
    const got = (await navigator.credentials.get({
      publicKey: {
        challenge: b64uToBuf(options.unlock.challenge),
        allowCredentials: allowIds.map((id) => ({
          type: "public-key" as const,
          id: b64uToBuf(id),
          ...(anyTransport ? {} : { transports: ["internal" as AuthenticatorTransport] }),
        })),
        userVerification: "required",
        timeout: 60_000,
      },
    })) as PublicKeyCredential | null;
    if (!got) throw new Error("인증하지 못했어요.");
    const res = got.response as AuthenticatorAssertionResponse;
    const credentialId = bufToB64u(got.rawId);
    // 챌린지는 한 번만 쓸 수 있으므로 성공·실패와 관계없이 다음 것을 받아 둔다
    optionsRef.current = null;
    try {
      const body = await postApi.unlock(postId, {
        method: "webauthn",
        token: options.unlock.token,
        credentialId,
        clientDataJSON: bufToB64u(res.clientDataJSON),
        authenticatorData: bufToB64u(res.authenticatorData),
        signature: bufToB64u(res.signature),
      });
      rememberId(credentialId);
      tryAllRef.current = false;
      return body;
    } finally {
      prefetch().catch(() => {});
    }
  };

  const unlockWeb = async (): Promise<SecureBody | null> => {
    let options = await freshOptions();
    const serverIds = options.unlock.credentialIds;
    const known = localIds().filter((id) => serverIds.includes(id));
    // 서버에서 지워진 키는 이 기기 목록에서도 지운다
    forgetIds(localIds().filter((id) => !serverIds.includes(id)));
    if (tryAllRef.current && serverIds.length) return assert(options, serverIds, true);
    if (known.length) return assert(options, known, false);

    // 이 기기에서 처음 여는 경우: 기기 키 등록(지문·Face ID 1회) → 이어서 열기(1회 더)
    const credentialId = await registerDevice(options);
    if (!credentialId) return null;
    options = (await prefetch())!;
    try {
      return await assert(options, [credentialId], false);
    } catch (err) {
      // Safari처럼 버튼 한 번에 인증 창을 한 번만 띄울 수 있는 브라우저
      if (errorName(err) === "NotAllowedError") {
        setMessage("이 기기를 등록했어요. 버튼을 한 번 더 눌러 열어주세요.");
        return null;
      }
      throw err;
    }
  };

  const unlock = async (): Promise<SecureBody | null> => {
    if (busy) return null;
    setBusy(true);
    setMessage(null);
    try {
      return isNativeApp() ? await unlockNative() : await unlockWeb();
    } catch (err) {
      setMessage(describeError(err));
      return null;
    } finally {
      setBusy(false);
    }
  };

  return { support, busy, message, unlock };
}
