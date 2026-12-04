import { useState } from "react";
import { ScreenHeader } from "@/aplan/components/ScreenHeader";
import { BlockedUsersList } from "@/aplan/screens/BlockedUsersScreen";
import { MyReportsList } from "@/aplan/screens/InquiryScreen";
import "@/styles/aplan-tokens.css";
import { useSwipeBack } from "@/aplan/hooks/useSwipeBack";

type Tab = "blocked" | "reports";
const TABS: { key: Tab; label: string }[] = [
  { key: "blocked", label: "차단 내역" },
  { key: "reports", label: "신고 내역" },
];

// 설정 > 차단·신고 내역: 차단 목록과 내 신고 목록을 탭으로 나눠 한 화면에서 본다
export function SafetyHistoryScreen({ onBack, initialTab = "blocked" }: { onBack: () => void; initialTab?: Tab }) {
  useSwipeBack(onBack);
  const [tab, setTab] = useState<Tab>(initialTab);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ScreenHeader title="차단·신고 내역" onBack={onBack} />
      <div role="tablist" aria-label="차단·신고 내역" className="mb-[12px] flex w-full shrink-0 border-0 border-b border-solid px-[20px]" style={{ borderColor: "var(--a-color-border)" }}>
        {TABS.map((t) => {
          const active = tab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(t.key)}
              className="flex-1 appearance-none border-0 border-b-2 border-solid bg-transparent px-0 pt-[8px] pb-[10px] text-[15px] leading-[18px]"
              style={{
                borderColor: active ? "var(--a-color-text-primary)" : "transparent",
                color: active ? "var(--a-color-text-primary)" : "var(--a-color-text-secondary)",
                fontWeight: active ? 700 : 400,
                marginBottom: -1,
              }}
            >
              {t.label}
            </button>
          );
        })}
      </div>
      {tab === "blocked" ? <BlockedUsersList /> : <MyReportsList />}
    </div>
  );
}
