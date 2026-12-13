import React from "react";

interface AdminSectionHeaderProps {
  title: string;
  description: string;
  lastUpdated: Date | null;
  intervalLabel?: string;
  extraMeta?: React.ReactNode;
  actions?: React.ReactNode;
}

export default function AdminSectionHeader({
  title,
  description,
  lastUpdated,
  intervalLabel = "1초",
  extraMeta,
  actions,
}: AdminSectionHeaderProps) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div>
        <h2 className="text-xl font-bold text-stone-900">{title}</h2>
        <p className="text-xs text-stone-500 mt-0.5">
          마지막 갱신: {lastUpdated ? lastUpdated.toLocaleTimeString("ko-KR", { timeZone: "Asia/Seoul" }) : "-"} · 자동 갱신 ({intervalLabel})
          {extraMeta ? <> · {extraMeta}</> : null}
        </p>
        <p className="text-xs text-stone-600 mt-1">{description}</p>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
