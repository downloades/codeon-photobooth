import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, PauseCircle, PlayCircle, Printer, RefreshCw, StopCircle } from "lucide-react";
import { apiFetch, ApiError } from "../../api/client";
import { useFeedback } from "../ui/FeedbackProvider";
import AdminSectionHeader from "./AdminSectionHeader";
import { AdminUser } from "./AdminTypes";

interface DashboardData {
  operation_status: "accepting" | "paused" | "closed";
  queue_paused: boolean;
  readiness?: {
    agent_online: boolean;
    printer_status: string;
    printer_ready: boolean;
    auto_print_enabled: boolean;
    queue_paused: boolean;
    print_ready: boolean;
    delay_reason: string | null;
  };
  pending_orders_count?: number;
  pending_sheets_warning_threshold?: number;
  auto_pause_on_printer_error?: boolean;
  tickets: { total: number; distributed: number; normal: number; used: number; void: number };
  capture: { in_progress: number; completed: number; retakes: number };
  print: { requested_copies: number; queued_copies: number; confirmed_copies: number; failed_copies: number; estimated_cost: number; actual_cost: number };
  claim: { claimed: number; unclaimed: number };
  inventory: {
    actual_remaining: number;
    total_reserved: number;
    available_for_new: number;
    warning_level: string;
    cartridge_remaining_est: number;
  };
  agent: {
    name: string;
    is_online: boolean;
    printer: string | null;
    printer_status: string;
    last_seen_at: string | null;
  } | null;
  unresolved_errors: number;
  unresolved_error_items?: Array<{
    id: number;
    source: string;
    code: string;
    severity: string;
    message: string;
    created_at?: string | null;
  }>;
  poll_ms?: number;
  server_time: string;
}

export default function DashboardTab({ admin }: { admin: AdminUser }) {
  const { toast, webConfirm, webPrompt } = useFeedback();
  const [data, setData] = useState<DashboardData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [manualRefreshing, setManualRefreshing] = useState(false);

  const load = useCallback(async (isManual = false) => {
    if (isManual) setManualRefreshing(true);
    try {
      const res = await apiFetch<DashboardData>("/api/admin/dashboard");
      setData(res);
      setErr(null);
      setLastUpdated(new Date());
      if (isManual) toast("대시보드를 새로고침했습니다.", "success");
    } catch (e) {
      setErr(e instanceof ApiError ? e.detail : "대시보드 데이터를 불러오지 못했습니다.");
    } finally {
      if (isManual) setManualRefreshing(false);
    }
  }, [toast]);

  useEffect(() => {
    load(false);
    const ms = Math.max(1000, data?.poll_ms ?? 2000);
    const t = window.setInterval(() => {
      if (document.visibilityState === "visible") load(false);
    }, ms);
    return () => window.clearInterval(t);
  }, [load, data?.poll_ms]);

  const setOpStatus = async (status: "accepting" | "paused" | "closed") => {
    if (status === "closed") {
      if (!(await webConfirm("오늘 포토부스 신규 촬영 접수를 종료할까요?\n기존 인화 대기열은 계속 처리됩니다.", "촬영 종료 확인"))) return;
      const pw = await webPrompt("촬영 종료를 위해 총괄 관리자 비밀번호를 입력하세요:", "", "비밀번호 재인증", true);
      if (!pw) return;
      try {
        await apiFetch("/api/auth/reauth", { method: "POST", body: JSON.stringify({ password: pw }) });
      } catch (e) {
        toast(e instanceof ApiError ? e.detail : "비밀번호 재인증 실패", "error");
        return;
      }
    }
    try {
      await apiFetch("/api/admin/settings", {
        method: "PUT",
        body: JSON.stringify({ operation_status: status }),
      });
      toast("운영 상태를 변경했습니다.", "success");
      load(false);
    } catch (e) {
      toast(e instanceof ApiError ? e.detail : "상태 변경 실패", "error");
    }
  };

  if (!data) {
    return <div className="p-6 text-stone-500">{err || "대시보드 불러오는 중..."}</div>;
  }

  return (
    <div className="space-y-6">
      <AdminSectionHeader
        title="실시간 운영 대시보드"
        description="티켓·촬영·인화·프린터 연결 및 소모품 현황을 실시간으로 확인하고 운영 상태를 전환합니다."
        lastUpdated={lastUpdated}
        intervalLabel={`${Math.round((data.poll_ms ?? 2000) / 100) / 10}초`}
        actions={
          <>
          {admin.role === "super_admin" && (
            <>
              <button
                onClick={() => setOpStatus("accepting")}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border flex items-center gap-1.5 ${
                  data.operation_status === "accepting" ? "bg-emerald-700 text-white border-emerald-700" : "bg-white border-stone-300 text-stone-700"
                }`}
              >
                <PlayCircle className="w-4 h-4" /> 촬영 접수 중
              </button>
              <button
                onClick={() => setOpStatus("paused")}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border flex items-center gap-1.5 ${
                  data.operation_status === "paused" ? "bg-amber-600 text-white border-amber-600" : "bg-white border-stone-300 text-stone-700"
                }`}
              >
                <PauseCircle className="w-4 h-4" /> 일시정지
              </button>
              <button
                onClick={() => setOpStatus("closed")}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border flex items-center gap-1.5 ${
                  data.operation_status === "closed" ? "bg-red-700 text-white border-red-700" : "bg-white border-stone-300 text-stone-700"
                }`}
              >
                <StopCircle className="w-4 h-4" /> 촬영 종료
              </button>
            </>
          )}
          <button
            onClick={() => load(true)}
            disabled={manualRefreshing}
            className="px-2.5 py-1.5 rounded-lg border border-stone-300 bg-white hover:bg-stone-50 text-xs font-semibold flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${manualRefreshing ? "animate-spin" : ""}`} />
            {manualRefreshing ? "새로고침 중" : "새로고침"}
          </button>
          </>
        }
      />

      {err && (
        <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-sm flex items-center gap-2">
          <AlertTriangle className="w-4 h-4" /> {err}
        </div>
      )}

      {data.inventory.available_for_new <= 20 && (
        <div className={`p-3.5 rounded-xl border text-sm font-semibold flex items-center gap-2.5 ${
          data.inventory.available_for_new <= 0
            ? "bg-red-50 border-red-300 text-red-900"
            : "bg-amber-50 border-amber-300 text-amber-900"
        }`}>
          <AlertTriangle className="w-5 h-5 shrink-0" />
          <span>
            {data.inventory.available_for_new <= 0
              ? "인화지가 모두 소진되었습니다! 재고 관리에서 인화지를 추가 입고해주세요."
              : `인화지 잔여 부족 경고: 추가 신청 가능한 인화지가 ${data.inventory.available_for_new}매 남았습니다. 인화지 및 카트리지 교체를 준비하세요.`}
          </span>
        </div>
      )}

      {data.unresolved_errors > 0 && (
        <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-red-900 text-sm space-y-2">
          <div className="font-semibold flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
            <span>확인 필요한 미해결 오류가 {data.unresolved_errors}건 있습니다.</span>
          </div>
          {data.unresolved_error_items && data.unresolved_error_items.length > 0 && (
            <ul className="space-y-1 pl-6 text-xs text-red-800 list-disc">
              {data.unresolved_error_items.map((item) => {
                const srcLabel =
                  item.source === "printer"
                    ? "프린터"
                    : item.source === "agent"
                    ? "Print Agent"
                    : item.source === "system"
                    ? "시스템"
                    : item.source === "composite"
                    ? "이미지 합성"
                    : item.source === "upload"
                    ? "사진 업로드"
                    : item.source === "print"
                    ? "인화"
                    : item.source === "kiosk"
                    ? "촬영 키오스크"
                    : item.source === "display"
                    ? "전광판"
                    : item.source === "inventory"
                    ? "재고·소모품"
                    : item.source === "email"
                    ? "이메일"
                    : item.source === "web"
                    ? "웹 요청"
                    : item.source === "env"
                    ? "환경 설정(.env)"
                    : item.source;
                const timeStr = item.created_at
                  ? new Date(item.created_at.endsWith("Z") || item.created_at.includes("+") ? item.created_at : `${item.created_at}Z`).toLocaleString("ko-KR")
                  : "";
                return (
                  <li key={item.id}>
                    <span className="font-semibold">[{srcLabel} · {item.code}]</span>{" "}
                    {item.message}
                    {timeStr ? <span className="text-red-600/80 ml-1.5">({timeStr})</span> : null}
                  </li>
                );
              })}
            </ul>
          )}
          <p className="pl-6 text-[11px] text-red-700">
            자세한 확인 및 해결/삭제 처리는 왼쪽 <strong>점검 · 설정 → 오류 관리</strong>에서 진행할 수 있습니다.
          </p>
        </div>
      )}

      {/* Main KPI Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-stone-200 rounded-xl p-4">
          <p className="text-xs font-semibold text-stone-500">티켓 현황 (행사)</p>
          <p className="text-2xl font-extrabold mt-1">{data.tickets.used} / {data.tickets.total}</p>
          <p className="text-xs text-stone-500 mt-1">
            미사용 {data.tickets.normal} · 배부 {data.tickets.distributed} · 무효 {data.tickets.void}
          </p>
        </div>

        <div className="bg-white border border-stone-200 rounded-xl p-4">
          <p className="text-xs font-semibold text-stone-500">촬영 진행 / 완료</p>
          <p className="text-2xl font-extrabold mt-1">{data.capture.completed}건</p>
          <p className="text-xs text-stone-500 mt-1">
            진행 중 {data.capture.in_progress}건 · 재촬영 {data.capture.retakes}건
          </p>
        </div>

        <div className="bg-white border border-stone-200 rounded-xl p-4">
          <p className="text-xs font-semibold text-stone-500">인화 현황</p>
          <p className="text-2xl font-extrabold mt-1">
            완료 {data.print.confirmed_copies}매 <span className="text-sm font-medium text-stone-500">/ 요청 {data.print.requested_copies}매</span>
          </p>
          <p className={`text-xs mt-1 ${data.print.queued_copies >= (data.pending_sheets_warning_threshold ?? 5) ? "text-red-600 font-semibold" : "text-stone-500"}`}>
            대기 {data.pending_orders_count ?? 0}건 ({data.print.queued_copies}매) · 실패 {data.print.failed_copies}매 · 수령 {data.claim.claimed}건
          </p>
        </div>

        <div className="bg-white border border-stone-200 rounded-xl p-4">
          <p className="text-xs font-semibold text-stone-500">남은 인화 가능 매수</p>
          <p className={`text-2xl font-extrabold mt-1 ${data.inventory.available_for_new <= 20 ? "text-red-600" : "text-stone-900"}`}>
            {data.inventory.available_for_new}매
          </p>
          <p className="text-xs text-stone-500 mt-1">
            실제 잔여 {data.inventory.actual_remaining}매 · 예약 {data.inventory.total_reserved}매
          </p>
        </div>
      </div>

      {/* Print Agent & Cost */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="bg-white border border-stone-200 rounded-xl p-5 space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="font-bold text-sm flex items-center gap-2">
              <Printer className="w-4 h-4" /> Print Agent 상태
            </h3>
            <span
              className={`px-2 py-0.5 rounded text-xs font-semibold ${
                data.agent?.is_online ? "bg-emerald-50 text-emerald-700 border border-emerald-200" : "bg-stone-100 text-stone-600"
              }`}
            >
              {data.agent?.is_online ? "온라인" : "오프라인 / 미연결"}
            </span>
          </div>
          {data.agent ? (
            <div className="text-sm text-stone-600 space-y-1 pt-1">
              <div>기기: <strong className="text-stone-900">{data.agent.name}</strong></div>
              <div>
                프린터: <strong className="text-stone-900">{data.agent.printer || "미선택"}</strong>{" "}
                <span className={data.readiness?.printer_ready ? "text-emerald-700 font-semibold" : "text-amber-700 font-semibold"}>
                  ({data.readiness?.printer_ready ? "준비됨" : data.agent.printer_status === "unknown" ? "상태 알 수 없음" : data.agent.printer_status})
                </span>
              </div>
              <div>
                자동 인화 설정: <strong>{data.readiness?.auto_print_enabled ? "켜짐" : "꺼짐"}</strong> · 대기열:{" "}
                <strong>{data.queue_paused ? "일시정지" : "대기열 열림"}</strong>
              </div>
              {data.readiness?.delay_reason && (
                <div className="text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1 mt-1">
                  지연 사유: {data.readiness.delay_reason} (장애 시 자동 일시정지: {data.auto_pause_on_printer_error ? "사용" : "경고만"})
                </div>
              )}
            </div>
          ) : (
            <p className="text-sm text-stone-500 pt-1">등록된 Print Agent가 없습니다. 인화 관리에서 에이전트를 등록하세요.</p>
          )}
        </div>

        <div className="bg-white border border-stone-200 rounded-xl p-5 space-y-2">
          <h3 className="font-bold text-sm">소모품 및 비용 현황 <span className="text-xs font-normal text-stone-400">(RP-108 장당 387원 기준)</span></h3>
          <div className="text-sm text-stone-600 space-y-1 pt-1">
            <div>예상 카트리지 잔여: <strong className="text-stone-900">{data.inventory.cartridge_remaining_est}매</strong></div>
            <div>신청 기준 예상 비용: <strong className="text-stone-900">{data.print.estimated_cost.toLocaleString()}원</strong></div>
            <div>실제 소비 기준 비용: <strong className="text-stone-900">{data.print.actual_cost.toLocaleString()}원</strong></div>
            <div>미수령 사진: <strong className="text-stone-900">{data.claim.unclaimed}건</strong></div>
          </div>
        </div>
      </div>
    </div>
  );
}
