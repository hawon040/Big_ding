import { useEffect, useState, type FormEvent } from "react";
import { X } from "lucide-react";
import api from "@/api";
import { TextField } from "@/aplan/components/TextField";
import { PrimaryButton } from "@/aplan/components/PrimaryButton";
import "@/styles/aplan-tokens.css";

const STUDENT_ID_RULE = /^\d{8}$/;

interface StudentVerifyModalProps {
  initialStudentId: string;
  onClose: () => void;
  onVerified: (studentId: string, verificationToken: string) => void;
}

export function StudentVerifyModal({ initialStudentId, onClose, onVerified }: StudentVerifyModalProps) {
  const [studentId, setStudentId] = useState(initialStudentId);
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [errors, setErrors] = useState<{ studentId?: string; email?: string; code?: string }>({});
  const [sending, setSending] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !sending && !submitting) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, sending, submitting]);

  const serverMessage = (err: any) =>
    err?.response?.data?.message || "서버에 연결할 수 없어요. 잠시 후 다시 시도해주세요.";

  const sendCode = async () => {
    const next: typeof errors = {};
    if (!STUDENT_ID_RULE.test(studentId)) next.studentId = "학번 8자리를 입력해주세요.";
    setErrors(next);
    if (Object.keys(next).length) return;

    setSending(true);
    try {
      await api.post("/auth/school-email/send-code", {
        studentId: studentId.trim(),
      });
      setCodeSent(true);
      setCode("");
      setErrors((previous) => ({ ...previous, email: undefined, code: undefined }));
    } catch (err) {
      setErrors((previous) => ({ ...previous, email: serverMessage(err) }));
    } finally {
      setSending(false);
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const next: typeof errors = {};
    if (!STUDENT_ID_RULE.test(studentId)) next.studentId = "학번 8자리를 입력해주세요.";
    if (!codeSent) next.email = "먼저 인증번호를 보내주세요.";
    if (!/^\d{6}$/.test(code)) next.code = "인증번호 6자리를 입력해주세요.";
    setErrors(next);
    if (Object.keys(next).length) return;

    setSubmitting(true);
    try {
      const { data } = await api.post("/auth/school-email/verify-code", {
        studentId: studentId.trim(),
        code,
      });
      onVerified(studentId.trim(), data.verificationToken);
    } catch (err) {
      const message = serverMessage(err);
      setErrors((previous) => ({ ...previous, code: message }));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center px-[20px]"
      style={{ background: "rgba(0,0,0,0.4)" }}
      onClick={() => !sending && !submitting && onClose()}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-label="학교 이메일 인증"
        noValidate
        onSubmit={handleSubmit}
        onClick={(event) => event.stopPropagation()}
        className="flex w-full max-w-[360px] flex-col gap-[16px] p-[20px]"
        style={{ borderRadius: "16px", background: "var(--a-color-surface, #fff)" }}
      >
        <div className="flex items-center justify-between">
          <h2 className="m-0 text-[18px] leading-[22px] font-bold" style={{ color: "var(--a-color-text-primary)" }}>
            학교 이메일 인증
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={sending || submitting}
            aria-label="닫기"
            className="flex size-[28px] items-center justify-center border-0 bg-transparent p-0"
          >
            <X size={20} strokeWidth={1.5} style={{ color: "var(--a-color-icon)" }} />
          </button>
        </div>

        <p className="m-0 text-[13px] leading-[16px] [word-break:keep-all]" style={{ color: "var(--a-color-text-secondary)" }}>
          학교 이메일로 받은 6자리 인증번호를 5분 안에 입력해주세요.
        </p>

        <div className="flex w-full flex-col gap-[8px]">
          <span className="text-[13px] leading-[16px] font-bold" style={{ color: "var(--a-color-text-primary)" }}>인증 받을 이메일</span>
          <div className="flex items-start">
            <TextField
              label="인증 이메일 학번"
              placeholder="학번 8자리"
              inputMode="numeric"
              autoComplete="off"
              maxLength={8}
              value={studentId}
              error={errors.studentId}
              className="min-w-0 flex-1"
              style={{ borderTopRightRadius: 0, borderBottomRightRadius: 0 }}
              onChange={(event) => {
                setStudentId(event.target.value.replace(/\D/g, ""));
                setCodeSent(false);
                setErrors((previous) => ({ ...previous, studentId: undefined, email: undefined, code: undefined }));
              }}
            />
            <span
              className="flex h-[47px] shrink-0 items-center px-[12px] text-[14px]"
              style={{
                border: `1px solid ${errors.studentId ? "var(--a-color-danger)" : "var(--a-color-border, #d9d9d9)"}`,
                borderLeft: 0,
                borderTopRightRadius: "var(--a-radius-control, 12px)",
                borderBottomRightRadius: "var(--a-radius-control, 12px)",
                color: "var(--a-color-text-secondary)",
              }}
            >
              @bu.ac.kr
            </span>
          </div>
          {errors.email && (
            <p role="alert" className="m-0 text-[12px] leading-[16px]" style={{ color: "var(--a-color-danger)" }}>
              {errors.email}
            </p>
          )}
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

        {codeSent && (
          <div className="flex w-full flex-col gap-[8px]">
            <span className="text-[13px] leading-[16px] font-bold" style={{ color: "var(--a-color-text-primary)" }}>인증번호</span>
            <TextField
              label="인증번호"
              placeholder="6자리"
              inputMode="numeric"
              maxLength={6}
              value={code}
              error={errors.code}
              onChange={(event) => {
                setCode(event.target.value.replace(/\D/g, ""));
                setErrors((previous) => ({ ...previous, code: undefined }));
              }}
            />
          </div>
        )}

        <PrimaryButton type="submit" loading={submitting} className="mt-[4px]">
          인증 완료
        </PrimaryButton>
      </form>
    </div>
  );
}
