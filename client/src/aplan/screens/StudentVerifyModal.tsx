import { useEffect, useState, type FormEvent } from "react";
import { X } from "lucide-react";
import { TextField } from "@/aplan/components/TextField";
import { PrimaryButton } from "@/aplan/components/PrimaryButton";
import "@/styles/aplan-tokens.css";

const STUDENT_ID_RULE = /^\d{8}$/;

interface StudentVerifyModalProps {
  initialStudentId: string;
  onClose: () => void;
  /** 인증 성공 → 인증된 학번을 넘겨준다 */
  onVerified: (studentId: string) => void;
}

// 학번 인증 창. 지금은 화면만 있고 인증은 가짜로 통과시킨다.
export function StudentVerifyModal({ initialStudentId, onClose, onVerified }: StudentVerifyModalProps) {
  const [studentId, setStudentId] = useState(initialStudentId);
  const [name, setName] = useState("");
  const [errors, setErrors] = useState<{ studentId?: string; name?: string }>({});
  const [submitting, setSubmitting] = useState(false);

  // Esc 키로 닫기
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, submitting]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    const next: typeof errors = {};
    if (!STUDENT_ID_RULE.test(studentId)) next.studentId = "학번 8자리를 입력해주세요.";
    if (!trimmedName) next.name = "이름을 입력해주세요.";
    setErrors(next);
    if (Object.keys(next).length) return;

    setSubmitting(true);
    try {
      // TODO: 나중에 실제 인증 API로 교체
      // await api.post("/auth/verify-student", { studentId, name: trimmedName });
      await new Promise((r) => setTimeout(r, 1000)); // 가짜 대기
      const ok = trimmedName !== "fail"; // 임시: 이름에 fail 을 넣으면 실패 화면 확인 가능
      if (!ok) {
        setErrors({ name: "학번 또는 이름이 맞지 않아요." });
        return;
      }
      onVerified(studentId);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center px-[20px]"
      style={{ background: "rgba(0,0,0,0.4)" }}
      onClick={() => !submitting && onClose()}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-label="학번 인증"
        noValidate
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="flex w-full max-w-[360px] flex-col gap-[16px] p-[20px]"
        style={{ borderRadius: "16px", background: "var(--a-color-surface, #fff)" }}
      >
        <div className="flex items-center justify-between">
          <h2 className="m-0 text-[18px] leading-[22px] font-bold" style={{ color: "var(--a-color-text-primary)" }}>
            학번 인증
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label="닫기"
            className="flex size-[28px] items-center justify-center border-0 bg-transparent p-0"
          >
            <X size={20} strokeWidth={1.5} style={{ color: "var(--a-color-icon)" }} />
          </button>
        </div>

        <p className="m-0 text-[13px] leading-[16px] [word-break:keep-all]" style={{ color: "var(--a-color-text-secondary)" }}>
          학번과 이름을 입력해서 재학생인지 확인해요
        </p>

        <div className="flex w-full flex-col gap-[8px]">
          <span className="text-[13px] leading-[16px] font-bold" style={{ color: "var(--a-color-text-primary)" }}>
            학번
          </span>
          <TextField
            label="학번"
            placeholder="예) 20210001"
            inputMode="numeric"
            maxLength={8}
            value={studentId}
            error={errors.studentId}
            onChange={(e) => {
              setStudentId(e.target.value.replace(/\D/g, ""));
              setErrors((p) => ({ ...p, studentId: undefined }));
            }}
          />
        </div>

        <div className="flex w-full flex-col gap-[8px]">
          <span className="text-[13px] leading-[16px] font-bold" style={{ color: "var(--a-color-text-primary)" }}>
            이름
          </span>
          <TextField
            label="이름"
            placeholder="예) 홍길동"
            autoComplete="name"
            value={name}
            error={errors.name}
            onChange={(e) => {
              setName(e.target.value);
              setErrors((p) => ({ ...p, name: undefined }));
            }}
          />
        </div>

        <PrimaryButton type="submit" loading={submitting} className="mt-[4px]">
          인증하기
        </PrimaryButton>
      </form>
    </div>
  );
}