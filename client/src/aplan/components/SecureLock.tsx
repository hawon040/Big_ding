import { Fingerprint, Lock, ScanFace } from "lucide-react";
import { useSecureUnlock } from "@/aplan/hooks/useSecureUnlock";
import { PrimaryButton } from "./PrimaryButton";
import type { SecureBody } from "@/types/aplan";

interface SecureLockProps {
  postId: string;
  onUnlocked: (body: SecureBody) => void;
  /** 안내 문구 (기본: 글 보기) */
  description?: string;
}

// 보안 글 잠금 화면: 지문·Face ID로 본인 확인을 해야 본문·사진·투표를 내려받는다.
export function SecureLock({ postId, onUnlocked, description = "내용을 보려면 지문·Face ID로 본인 인증이 필요해요." }: SecureLockProps) {
  const { support, busy, message, unlock } = useSecureUnlock(postId, true);
  const label = support?.ok ? support.label : "지문·Face ID로 열기";
  // 앱에서 얼굴 인식 기기로 확인되면 얼굴 아이콘, 그 밖(지문 기기·웹)에는 지문 아이콘
  const Icon = label.startsWith("Face ID") || label.startsWith("얼굴") ? ScanFace : Fingerprint;

  const open = async () => {
    const body = await unlock();
    if (body) onUnlocked(body);
  };

  return (
    <section
      className="flex w-full flex-col items-center gap-[12px] border border-solid px-[16px] py-[24px] text-center"
      style={{ borderColor: "var(--a-color-border)", borderRadius: "var(--a-radius-control)", background: "var(--a-color-surface-muted)" }}
      aria-label="보안 글 잠금"
    >
      <span
        className="flex size-[44px] items-center justify-center"
        style={{ borderRadius: "50%", background: "var(--a-color-surface-inverse)" }}
        aria-hidden
      >
        <Lock size={20} strokeWidth={1.8} style={{ color: "var(--a-color-on-inverse)" }} />
      </span>
      <span className="flex flex-col gap-[4px]">
        <strong className="text-[15px] leading-[18px] font-bold" style={{ color: "var(--a-color-text-primary)" }}>보안 글이에요</strong>
        <span className="text-[12px] leading-[16px] font-normal" style={{ color: "var(--a-color-text-secondary)" }}>{description}</span>
      </span>
      {support && !support.ok ? (
        <p role="alert" className="m-0 text-[12px] leading-[16px]" style={{ color: "var(--a-color-danger)" }}>{support.message}</p>
      ) : (
        <PrimaryButton onClick={open} loading={busy} disabled={!support}>
          {!busy && <Icon size={18} strokeWidth={1.8} aria-hidden />}
          {label}
        </PrimaryButton>
      )}
      {message && (
        <p role="status" className="m-0 text-[12px] leading-[16px]" style={{ color: "var(--a-color-text-secondary)" }}>{message}</p>
      )}
    </section>
  );
}
