import { useState } from "react";
import { Fingerprint, Lock, ScanFace } from "lucide-react";
import { useActivityUnlock } from "@/aplan/hooks/useActivityUnlock";
import { PrimaryButton } from "./PrimaryButton";
import { TextField } from "./TextField";

interface ActivityLockProps {
  title: string;
  description: string;
}

const linkClass = "border-0 bg-transparent p-0 text-[12px] leading-[14px] underline";
// 학교 계정 아이디는 학번이 아닐 수 있다 (예: hong.gd@bu.ac.kr)
const SCHOOL_EMAIL_RULE = /^[A-Za-z0-9._%+-]+@bu\.ac\.kr$/i;
const secondary = { color: "var(--a-color-text-secondary)" } as const;

// 내가 쓴 커뮤니티 글 잠금 화면 (마이페이지, 인증 시트 ActivityUnlockHost). 인증을 통과하면 서버가 열람권을 준다.
export function ActivityLock({ title, description }: ActivityLockProps) {
  const {
    support, busy, message, registration, isFirstDevice, codeSentTo, schoolEmail,
    askForCode, backToUnlock, unlock, submitCode, submitPassword,
  } = useActivityUnlock();
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [email, setEmail] = useState("");
  // 등록된 학교 이메일이 없는 계정(이메일 인증 전 가입)은 코드를 받을 학교 이메일을 입력한다
  const needsEmail = schoolEmail === null;
  const emailOk = SCHOOL_EMAIL_RULE.test(email.trim());
  const label = support?.ok ? support.label : "지문·Face ID로 열기";
  // 앱에서 얼굴 인식 기기로 확인되면 얼굴 아이콘, 그 밖(지문 기기·웹)에는 지문 아이콘
  const Icon = label.startsWith("Face ID") || label.startsWith("얼굴") ? ScanFace : Fingerprint;
  const unsupported = support && !support.ok ? support.message : null;
  const viaPhone = !!support?.ok && !!support.viaPhone;
  const step = unsupported || viaPhone ? null : registration;
  const codeGuide =
    !isFirstDevice ? "아직 등록되지 않은 기기예요. 등록된 기기의 마이페이지 > 내 커뮤니티 글에서 '다른 기기 추가'를 누르고, 나온 6자리 코드를 입력해주세요."
      : codeSentTo ? `${codeSentTo}로 보낸 6자리 코드를 입력해주세요. 메일이 안 보이면 스팸함도 확인해주세요.`
        : codeSentTo === null ? "학교 이메일로 코드를 보내지 못했어요. 관리자에게 본인 확인을 받고, 관리자가 알려준 6자리 코드를 입력해주세요."
          : "학교 이메일이나 관리자에게 받은 6자리 코드를 입력해주세요.";
  const guide =
    step === "first"
      ? needsEmail
        ? `${description} 등록된 학교 이메일이 없어요. 내 학교 이메일로 등록 코드를 보내드리고, 코드를 확인하면 이 이메일이 계정에 등록돼요.`
        : `${description} 비밀번호를 확인하면 ${schoolEmail ?? "학교 이메일"}로 등록 코드를 보내드려요.`
      : step === "code" ? codeGuide
        : step === "ready" ? "확인했어요. 지문·Face ID로 인증하면 이 기기가 등록돼요."
          : viaPhone ? `${description} 이 기기에는 지문·Face ID가 없어서, 등록한 휴대폰으로 QR 코드를 찍어 인증해요.`
            : description;

  return (
    <section
      className="flex w-full flex-col items-center gap-[12px] border border-solid px-[16px] py-[24px] text-center"
      style={{ borderColor: "var(--a-color-border)", borderRadius: "var(--a-radius-control)", background: "var(--a-color-surface-muted)" }}
      aria-label={title}
    >
      <span
        className="flex size-[44px] items-center justify-center"
        style={{ borderRadius: "50%", background: "var(--a-color-surface-inverse)" }}
        aria-hidden
      >
        <Lock size={20} strokeWidth={1.8} style={{ color: "var(--a-color-on-inverse)" }} />
      </span>
      <span className="flex flex-col gap-[4px]">
        <strong className="text-[15px] leading-[18px] font-bold" style={{ color: "var(--a-color-text-primary)" }}>{title}</strong>
        <span className="text-[12px] leading-[16px] font-normal break-keep" style={secondary}>
          {guide}
        </span>
      </span>

      {unsupported ? (
        <p role="alert" className="m-0 text-[12px] leading-[16px]" style={{ color: "var(--a-color-danger)" }}>{unsupported}</p>
      ) : step === "first" ? (
        <form className="flex w-full flex-col items-center gap-[8px]" onSubmit={(e) => { e.preventDefault(); submitPassword(password, email); }}>
          {needsEmail && (
            <TextField
              label="학교 이메일"
              placeholder="학교 이메일 (student@bu.ac.kr)"
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              error={email.trim() && !emailOk ? "학교 이메일(@bu.ac.kr)을 입력해주세요." : null}
            />
          )}
          <TextField
            label="비밀번호"
            placeholder="비밀번호"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <PrimaryButton type="submit" loading={busy} disabled={!password || (needsEmail && !emailOk)}>학교 이메일로 코드 받기</PrimaryButton>
          <button type="button" onClick={askForCode} className={linkClass} style={secondary}>이미 받은 코드가 있어요</button>
        </form>
      ) : step === "code" ? (
        <form className="flex w-full flex-col items-center gap-[8px]" onSubmit={(e) => { e.preventDefault(); submitCode(code); }}>
          <TextField
            label="6자리 코드"
            placeholder="6자리 코드"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
          />
          <PrimaryButton type="submit" loading={busy} disabled={code.length !== 6}>코드 확인</PrimaryButton>
          {/* 첫 기기인데 메일을 보내지 않았거나 못 보냈으면 위 안내에 이미 관리자 이야기가 있다 */}
          {(!isFirstDevice || codeSentTo) && (
            <span className="text-[12px] leading-[16px] break-keep" style={secondary}>
              {isFirstDevice
                ? "코드를 받지 못했다면 관리자에게 본인 확인을 받고 코드를 요청해주세요."
                : "등록한 기기를 잃어버렸거나 내가 등록한 적이 없다면 설정 > 건의사항으로 초기화를 요청해주세요."}
            </span>
          )}
          <button type="button" onClick={backToUnlock} className={linkClass} style={secondary}>
            {isFirstDevice ? "코드 다시 받기" : "지문·Face ID로 다시 열기"}
          </button>
        </form>
      ) : (
        <>
          <PrimaryButton onClick={unlock} loading={busy} disabled={!support}>
            {!busy && <Icon size={18} strokeWidth={1.8} aria-hidden />}
            {step === "ready" ? "이 기기 등록하고 열기" : label}
          </PrimaryButton>
          {!step && !viaPhone && (
            <button type="button" onClick={askForCode} className={linkClass} style={secondary}>처음 쓰는 기기예요</button>
          )}
        </>
      )}
      {message && (
        <p role="status" className="m-0 text-[12px] leading-[16px]" style={secondary}>{message}</p>
      )}
    </section>
  );
}
