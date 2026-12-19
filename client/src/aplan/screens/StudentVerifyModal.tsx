import { useEffect, useState, type FormEvent } from "react";
import { X } from "lucide-react";
import api from "@/api";
import { TextField } from "@/aplan/components/TextField";
import { PrimaryButton } from "@/aplan/components/PrimaryButton";
import "@/styles/aplan-tokens.css";

const STUDENT_ID_RULE = /^\d{8}$/;
const SCHOOL_EMAIL_RULE = /^[A-Za-z0-9._%+-]+@bu\.ac\.kr$/i;

interface StudentVerifyModalProps {
  initialStudentId: string;
  onClose: () => void;
  onVerified: (studentId: string, verificationToken: string) => void;
}

export function StudentVerifyModal({ initialStudentId, onClose, onVerified }: StudentVerifyModalProps) {
  const [studentId, setStudentId] = useState(initialStudentId);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [errors, setErrors] = useState<{ studentId?: string; email?: string; code?: string }>({});
  const [sending, setSending] = useState(false);
  const [checking, setChecking] = useState(false);
  // 인증확인에 성공하면 서버가 준 토큰. 학번·이메일·인증번호가 바뀌면 다시 확인해야 한다
  const [verificationToken, setVerificationToken] = useState("");
  const busy = sending || checking;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, busy]);

  const serverMessage = (err: any) =>
    err?.response?.data?.message || "서버에 연결할 수 없어요. 잠시 후 다시 시도해주세요.";

  const sendCode = async () => {
    const next: typeof errors = {};
    if (!STUDENT_ID_RULE.test(studentId)) next.studentId = "학번 8자리를 입력해주세요.";
    if (!SCHOOL_EMAIL_RULE.test(email.trim())) next.email = "학교 이메일(@bu.ac.kr)을 입력해주세요.";
    setErrors(next);
    if (Object.keys(next).length) return;

    setSending(true);
    try {
      await api.post("/auth/school-email/send-code", {
        studentId: studentId.trim(),
        email: email.trim(),
      });
      setCodeSent(true);
      setCode("");
      setVerificationToken("");
      setErrors((previous) => ({ ...previous, email: undefined, code: undefined }));
    } catch (err) {
      setErrors((previous) => ({ ...previous, email: serverMessage(err) }));
    } finally {
      setSending(false);
    }
  };

  const checkCode = async () => {
    const next: typeof errors = {};
    if (!STUDENT_ID_RULE.test(studentId)) next.studentId = "학번 8자리를 입력해주세요.";
    if (!codeSent) next.code = "먼저 인증번호를 보내주세요.";
    else if (!/^\d{6}$/.test(code)) next.code = "인증번호 6자리를 입력해주세요.";
    setErrors(next);
    if (Object.keys(next).length) return;

    setChecking(true);
    try {
      const { data } = await api.post("/auth/school-email/verify-code", {
        studentId: studentId.trim(),
        email: email.trim(),
        code,
      });
      setVerificationToken(data.verificationToken);
    } catch (err) {
      setErrors((previous) => ({ ...previous, code: serverMessage(err) }));
    } finally {
      setChecking(false);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!verificationToken) {
      setErrors((previous) => ({ ...previous, code: "인증확인을 먼저 해주세요." }));
      return;
    }
    onVerified(studentId.trim(), verificationToken);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center px-[20px]"
      style={{ background: "rgba(0,0,0,0.4)" }}
      onClick={() => !busy && onClose()}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-label="학교 이메일 인증"
        noValidate
        onSubmit={handleSubmit}
        onClick={(event) => event.stopPropagation()}
        className="flex w-full max-w-[360px] flex-col gap-[16px] p-[20px]"
        style={{ borderRadius: "16px", background: "var(--a-color-bg, #fff)" }}
      >
        <div className="flex items-center justify-between">
          <h2 className="m-0 text-[18px] leading-[22px] font-bold" style={{ color: "var(--a-color-text-primary)" }}>
            학교 이메일 인증
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="닫기"
            className="flex size-[28px] items-center justify-center border-0 bg-transparent p-0"
          >
            <X size={20} strokeWidth={1.5} style={{ color: "var(--a-color-icon)" }} />
          </button>
        </div>

        <p className="m-0 text-[13px] leading-[16px] [word-break:keep-all]" style={{ color: "var(--a-color-text-secondary)" }}>
          학교 이메일로 받은 인증번호를 입력해주세요.
        </p>

        <div className="flex w-full flex-col gap-[8px]">
          <span className="text-[13px] leading-[16px] font-bold" style={{ color: "var(--a-color-text-primary)" }}>
            학번
          </span>
          <TextField
            label="학번"
            placeholder="예) 20210001"
            inputMode="numeric"
            autoComplete="off"
            maxLength={8}
            value={studentId}
            error={errors.studentId}
            onChange={(event) => {
              setStudentId(event.target.value.replace(/\D/g, ""));
              setCodeSent(false);
              setVerificationToken("");
              setErrors((previous) => ({ ...previous, studentId: undefined, email: undefined, code: undefined }));
            }}
          />
        </div>

        <div className="flex w-full flex-col gap-[8px]">
          <span className="text-[13px] leading-[16px] font-bold" style={{ color: "var(--a-color-text-primary)" }}>
            학교 이메일
          </span>
          <TextField
            label="학교 이메일"
            type="email"
            placeholder="student@bu.ac.kr"
            inputMode="email"
            autoComplete="email"
            value={email}
            error={errors.email}
            onChange={(event) => {
              setEmail(event.target.value.trim());
              setCodeSent(false);
              setVerificationToken("");
              setErrors((previous) => ({ ...previous, email: undefined, code: undefined }));
            }}
          />
          <button
            type="button"
            onClick={sendCode}
            disabled={sending}
            aria-label="인증번호 보내기"
            className="h-[40px] border-0 text-[13px] font-bold"
            style={{ borderRadius: "8px", background: "var(--a-color-surface-muted)", color: "var(--a-color-text-primary)" }}
          >
            {sending ? "보내는 중..." : codeSent ? "인증번호 다시 보내기" : "인증번호 보내기"}
          </button>
        </div>

        <div className="flex w-full flex-col gap-[8px]">
          <span className="text-[13px] leading-[16px] font-bold" style={{ color: "var(--a-color-text-primary)" }}>
            인증번호
          </span>
          <div className="flex items-start gap-[8px]">
            <TextField
              label="인증번호"
              placeholder="6자리 숫자"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              error={errors.code}
              className="min-w-0 flex-1"
              onChange={(event) => {
                setCode(event.target.value.replace(/\D/g, ""));
                setVerificationToken("");
                setErrors((previous) => ({ ...previous, code: undefined }));
              }}
            />
            <button
              type="button"
              onClick={checkCode}
              disabled={checking || !!verificationToken}
              className="h-[45px] shrink-0 border-0 px-[14px] text-[13px] font-bold disabled:cursor-not-allowed"
              style={{
                borderRadius: "var(--a-radius-control)",
                background: "var(--a-color-surface-inverse)",
                color: "var(--a-color-on-inverse)",
                opacity: checking ? 0.6 : 1,
              }}
            >
              {checking ? "확인 중..." : verificationToken ? "확인됨" : "인증확인"}
            </button>
          </div>
          {verificationToken && (
            <p role="status" className="m-0 text-[12px] leading-[14px]" style={{ color: "var(--a-color-success, #2e9e5b)" }}>
              학교 이메일 인증이 확인됐어요.
            </p>
          )}
        </div>

        <PrimaryButton type="submit" disabled={!verificationToken} className="mt-[4px]">
          인증 완료
        </PrimaryButton>
      </form>
    </div>
  );
}
