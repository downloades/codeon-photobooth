import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Check, Download, Pause, Play, Plus, Printer, RefreshCw, RotateCcw, Trash2, X } from "lucide-react";
import { apiFetch, ApiError } from "../../api/client";
import { useFeedback } from "../ui/FeedbackProvider";
import AdminSectionHeader from "./AdminSectionHeader";
import { AdminUser } from "./AdminTypes";
import { createBackdropClickHandler, handleBackdropPointerDown } from "../../utils/modalBackdrop";

interface AgentInfo {
  id: number;
  name: string;
  device_name: string;
  is_approved: boolean;
  is_active: boolean;
  is_online: boolean;
  status: string;
  version: string | null;
  selected_printer: string | null;
  printer_uuid?: string | null;
  ip_address?: string | null;
  local_ip?: string | null;
  printer_status: string;
  auto_print_enabled: boolean;
  last_seen_at: string | null;
  last_error: string | null;
}

interface JobItem {
  job_id: number;
  job_type: string;
  copies_requested: number;
  copies_sent_to_spooler: number;
  copies_confirmed: number;
  copies_failed: number;
  status: string;
  agent_name: string | null;
  error_message: string | null;
  reason: string | null;
}

interface QueueOrder {
  order_id: number;
  ticket_id: number;
  management_no: string;
  display_queue_no: string;
  has_final_photo?: boolean;
  requested_copies: number;
  confirmed_copies: number;
  failed_copies: number;
  remaining_copies?: number;
  status: string;
  is_mock: boolean;
  is_test: boolean;
  priority: number;
  jobs: JobItem[];
}

const STATUS_KO: Record<string, string> = {
  queued: "인화 대기",
  preparing: "인화 준비",
  locked: "작업 할당됨",
  downloading: "이미지 수신 중",
  printing: "인화 중",
  needs_check: "출력 확인 필요",
  completed: "인화 완료",
  failed: "인화 실패",
  paused: "일시정지",
  cancelled: "취소됨",
};

const PRINTER_STATUS_KO: Record<string, string> = {
  connected: "연결됨",
  printing: "인화 중",
  disconnected: "연결 끊김",
  offline: "오프라인",
  error: "오류",
  paused: "일시정지",
  unknown: "상태 알 수 없음",
};

export default function PrintQueueTab({ admin }: { admin: AdminUser }) {
  const { toast, webConfirm, webPrompt, withLoading } = useFeedback();
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [queuePaused, setQueuePaused] = useState(false);
  const [pollMs, setPollMs] = useState(1000);
  const [pendingOrders, setPendingOrders] = useState(0);
  const [pendingSheets, setPendingSheets] = useState(0);
  const [warnThreshold, setWarnThreshold] = useState(30);
  const [orders, setOrders] = useState<QueueOrder[]>([]);
  const [newAgentName, setNewAgentName] = useState("CODEON-PRINT-PC");
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [manualRefreshing, setManualRefreshing] = useState(false);

  // Confirm modal state (QA-02)
  const [confirmModal, setConfirmModal] = useState<{
    job: JobItem;
    queueNo: string;
    manual: boolean;
    addConfirmed: number;
    defective: number;
    note: string;
  } | null>(null);

  const load = useCallback(async (isManual = false) => {
    if (isManual) setManualRefreshing(true);
    try {
      const [aRes, qRes] = await Promise.all([
        apiFetch<AgentInfo[]>("/api/admin/agents"),
        apiFetch<{
          queue_paused: boolean;
          poll_ms?: number;
          total_pending_orders?: number;
          total_pending_sheets?: number;
          pending_sheets_warning_threshold?: number;
          orders: QueueOrder[];
        }>("/api/admin/print-queue"),
      ]);
      setAgents(aRes);
      setQueuePaused(qRes.queue_paused);
      if (qRes.poll_ms) setPollMs(Math.max(800, qRes.poll_ms));
      setPendingOrders(qRes.total_pending_orders ?? 0);
      setPendingSheets(qRes.total_pending_sheets ?? 0);
      setWarnThreshold(qRes.pending_sheets_warning_threshold ?? 5);
      setOrders(qRes.orders);
      setLastUpdated(new Date());
      if (isManual) toast("인화 대기열을 새로고침했습니다.", "success");
    } finally {
      if (isManual) setManualRefreshing(false);
    }
  }, [toast]);

  useEffect(() => {
    load(false);
    const t = window.setInterval(() => {
      if (document.visibilityState === "visible") load(false);
    }, pollMs);
    return () => window.clearInterval(t);
  }, [load, pollMs]);

  const togglePause = async () => {
    if (queuePaused) {
      await apiFetch("/api/admin/print-queue/resume", { method: "POST" });
      toast("인화 대기열을 재개했습니다.", "success");
    } else {
      const reason = await webPrompt("일시정지 사유를 입력하세요:", "용지 교체", "인화 일시정지");
      if (reason === null) return;
      await apiFetch("/api/admin/print-queue/pause", { method: "POST", body: JSON.stringify({ reason: reason || "운영자 일시정지" }) });
      toast("인화 대기열을 일시정지했습니다.", "info");
    }
    load(false);
  };

  const openConfirmModal = (job: JobItem, queueNo: string, manual: boolean) => {
    const unconfirmed = Math.max(0, job.copies_requested - job.copies_confirmed);
    setConfirmModal({
      job,
      queueNo,
      manual,
      addConfirmed: unconfirmed,
      defective: 0,
      note: manual ? "운영자 직접 수동 인화 완료" : "",
    });
  };

  const submitConfirmModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!confirmModal) return;
    try {
      await apiFetch(`/api/admin/print-jobs/${confirmModal.job.job_id}/confirm`, {
        method: "POST",
        body: JSON.stringify({
          add_confirmed_copies: confirmModal.addConfirmed,
          defective_copies: confirmModal.defective,
          manual_confirm: confirmModal.manual,
          note: confirmModal.note.trim() || null,
        }),
      });
      setConfirmModal(null);
      toast("출력 확인이 저장되었습니다.", "success");
      load(false);
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "출력 확인 처리 실패", "error");
    }
  };

  const handleRetryJob = async (jobId: number) => {
    const reason = await webPrompt("재인화 사유를 입력하세요 (예: 용지 걸림으로 1매 재인화):", "", "부분/재인화 요청");
    if (!reason) return;
    const copiesStr = await webPrompt("재인화할 매수를 입력하세요 (비워두면 미완료 잔여 매수):", "", "재인화 매수");
    await apiFetch(`/api/admin/print-jobs/${jobId}/retry`, {
      method: "POST",
      body: JSON.stringify({ copies: copiesStr ? Number(copiesStr) : null, reason }),
    });
    toast("재인화 작업이 등록되었습니다.", "success");
    load(false);
  };

  const handleCancelJob = async (jobId: number) => {
    if (!(await webConfirm("대기 중인 인화 작업을 취소할까요?", "인화 작업 취소"))) return;
    try {
      await apiFetch(`/api/admin/print-jobs/${jobId}/cancel`, { method: "POST" });
      toast("작업을 취소했습니다.", "success");
      load(false);
    } catch (e) {
      toast(e instanceof ApiError ? e.detail : "취소 실패", "error");
      load(false);
    }
  };

  const handleTestPrint = async () => {
    if (!(await webConfirm("Canon SELPHY CP1500으로 테스트 인화(1매, 재고 차감)를 전송할까요?", "테스트 인화"))) return;
    await withLoading("테스트 인화 작업을 생성하는 중입니다...", async () => {
      await apiFetch("/api/admin/print-jobs/test", { method: "POST" });
      await load(false);
    });
    toast("테스트 인화 작업을 등록했습니다.", "success");
  };

  const handleClearAllQueue = async () => {
    if (!(await webConfirm("현재 인화 대기열의 모든 대기·진행 중 작업을 통째로 취소/비우기 할까요?\n(완료된 인화 이력은 유지됩니다)", "대기열 전체 비우기"))) return;
    const pw = await webPrompt("대기열 전체 비우기를 위해 총괄 관리자 비밀번호를 입력하세요:", "", "비밀번호 재인증", true);
    if (!pw) return;
    try {
      await apiFetch("/api/auth/reauth", { method: "POST", body: JSON.stringify({ password: pw }) });
      const res = await apiFetch<{ cancelled_jobs: number; cancelled_orders: number }>("/api/admin/print-queue/clear-all", { method: "POST" });
      toast(`인화 대기열을 비웠습니다. (작업 ${res.cancelled_jobs}건 취소)`, "success");
      load(false);
    } catch (e) {
      toast(e instanceof ApiError ? e.detail : "대기열 비우기 실패", "error");
    }
  };

  const handleRegisterAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await apiFetch<{ agent_token: string }>("/api/admin/agents", {
      method: "POST",
      body: JSON.stringify({ name: newAgentName, device_name: newAgentName }),
    });
    setCreatedToken(res.agent_token);
    toast("새 Print Agent가 등록되었습니다.", "success");
    load(false);
  };

  const handleDeleteAgent = async (agent: AgentInfo) => {
    if (!(await webConfirm(`인화 기기 '${agent.name}'을(를) 삭제할까요?`, "인화 기기 삭제"))) return;
    const pw = await webPrompt("인화 기기 삭제를 위해 총괄 관리자 비밀번호를 입력하세요:", "", "비밀번호 재인증", true);
    if (!pw) return;
    try {
      await apiFetch("/api/auth/reauth", { method: "POST", body: JSON.stringify({ password: pw }) });
      await apiFetch(`/api/admin/agents/${agent.id}`, { method: "DELETE" });
      toast("인화 기기를 삭제했습니다.", "success");
      load(false);
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "삭제 실패", "error");
    }
  };

  const firstQueuedOrderId = orders.find((o) => o.status === "queued" && !o.is_test)?.order_id;

  return (
    <div className="space-y-6">
      <AdminSectionHeader
        title="인화 관리 · Print Agent"
        description="Windows Print Agent 연결 상태, 실시간 인화 대기열 및 일시정지·재인화·전체 비우기를 제어합니다."
        lastUpdated={lastUpdated}
        intervalLabel={`${Math.round(pollMs / 100) / 10}초`}
        extraMeta={
          <>
            대기 {pendingOrders}건 · 남은 대기 매수{" "}
            <strong className={pendingSheets >= warnThreshold ? "text-red-600" : "text-stone-800"}>{pendingSheets}매</strong>
          </>
        }
        actions={
          <>
          <button
            onClick={togglePause}
            className={`px-3.5 py-2 rounded-lg text-sm font-semibold flex items-center gap-1.5 ${
              queuePaused ? "bg-emerald-700 text-white" : "bg-amber-600 text-white"
            }`}
          >
            {queuePaused ? <Play className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
            {queuePaused ? "인화 재개" : "인화 일시정지"}
          </button>
          <button onClick={handleTestPrint} className="px-3.5 py-2 rounded-lg border border-stone-300 bg-white text-sm font-semibold flex items-center gap-1.5">
            <Printer className="w-4 h-4" /> 테스트 인화
          </button>
          <button
            onClick={handleClearAllQueue}
            className="px-3.5 py-2 rounded-lg border border-red-300 bg-red-50 text-red-700 hover:bg-red-100 text-sm font-semibold flex items-center gap-1.5"
          >
            <Trash2 className="w-4 h-4" /> 대기열 전체 비우기
          </button>
          <button
            onClick={() => load(true)}
            disabled={manualRefreshing}
            className="px-3 py-2 rounded-lg border border-stone-300 bg-white text-xs font-semibold flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${manualRefreshing ? "animate-spin" : ""}`} />
            {manualRefreshing ? "새로고침 중" : "새로고침"}
          </button>
          </>
        }
      />

      {pendingSheets >= warnThreshold && (
        <div className="p-3 rounded-lg bg-amber-50 border border-amber-300 text-amber-900 text-xs font-semibold flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
          <span>대기 매수({pendingSheets}매)가 경고 기준({warnThreshold}매) 이상입니다. 최대 인화 매수 축소 또는 접수 일시정지를 검토하세요.</span>
        </div>
      )}

      {/* Print Agents */}
      <div className="bg-white border border-stone-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-bold text-sm">연결된 Windows Print Agent</h3>
              <a
                href="/api/admin/agents/download?variant=self-contained"
                className="px-2.5 py-1 rounded border border-stone-300 bg-stone-50 hover:bg-stone-100 text-xs font-semibold flex items-center gap-1"
              >
                <Download className="w-3.5 h-3.5" /> Windows 설치 파일 (.exe)
              </a>
            </div>
            <p className="text-xs text-stone-500">
              Print Agent는 최대 1대만 등록할 수 있습니다. 다른 기기로 변경하려면 기존 에이전트를 삭제한 뒤 등록해 주세요.
            </p>
          </div>
          {admin.role === "super_admin" && (
            <form onSubmit={handleRegisterAgent} className="flex gap-2">
              <input
                type="text"
                value={newAgentName}
                onChange={(e) => setNewAgentName(e.target.value)}
                disabled={agents.length >= 1}
                placeholder={agents.length >= 1 ? "최대 1대 등록됨" : "에이전트 이름"}
                className="px-3 py-1.5 border border-stone-300 rounded-lg text-xs disabled:bg-stone-100 disabled:text-stone-400"
              />
              <button
                type="submit"
                disabled={agents.length >= 1}
                className="px-3 py-1.5 bg-stone-900 text-white rounded-lg text-xs font-semibold flex items-center gap-1 shrink-0 whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Plus className="w-3.5 h-3.5" /> 에이전트 등록
              </button>
            </form>
          )}
        </div>

        {createdToken && (
          <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs space-y-1.5">
            <div className="font-bold text-emerald-900">새 Print Agent 인증 토큰 (창을 닫으면 다시 볼 수 없습니다):</div>
            <div className="flex items-center gap-2">
              <code className="flex-1 p-2 bg-white border border-emerald-200 rounded font-mono break-all select-all">{createdToken}</code>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(createdToken);
                    toast("Print Agent 토큰이 복사되었습니다.", "success");
                  } catch {
                    toast("클립보드 복사에 실패했습니다. 직접 선택해 복사해주세요.", "error");
                  }
                }}
                className="px-3 py-2 bg-emerald-700 hover:bg-emerald-800 text-white rounded font-semibold shrink-0"
              >
                복사
              </button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {agents.map((a) => (
            <div key={a.id} className="p-4 border border-stone-200 rounded-lg text-sm space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-bold">{a.name}</span>
                <div className="flex items-center gap-1.5">
                  <span className={`px-2 py-0.5 rounded text-xs font-semibold ${a.is_online ? "bg-emerald-50 text-emerald-700" : "bg-stone-100 text-stone-500"}`}>
                    {a.is_online ? "온라인" : "오프라인"}
                  </span>
                  {admin.role === "super_admin" && (
                    <button
                      onClick={() => handleDeleteAgent(a)}
                      title="인화 기기 삭제"
                      className="p-1 text-red-600 hover:bg-red-50 rounded"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
              <div className="text-xs text-stone-600">
                프린터: {a.selected_printer || "미선택"} ({PRINTER_STATUS_KO[a.printer_status] || a.printer_status})
              </div>
              <div className="text-xs text-stone-500 font-mono break-all">
                UUID: {a.printer_uuid || "-"}
              </div>
              <div className="text-xs text-stone-500">
                IP: <span className="font-mono">{a.ip_address || "-"}</span>
                {a.local_ip && a.local_ip !== a.ip_address ? (
                  <span className="ml-1 font-mono text-stone-400">(내부 {a.local_ip})</span>
                ) : null}
              </div>
              <div className="text-xs text-stone-500">
                버전: {a.version || "-"} · 마지막 연결: {a.last_seen_at ? new Date(a.last_seen_at).toLocaleTimeString("ko-KR", { timeZone: "Asia/Seoul" }) : "없음"}
              </div>
              {a.last_error && <div className="text-xs text-red-600">최근 오류: {a.last_error}</div>}
            </div>
          ))}
          {agents.length === 0 && <p className="text-sm text-stone-500">등록된 에이전트가 없습니다.</p>}
        </div>
      </div>

      {/* Print Queue List */}
      <div className="bg-white border border-stone-200 rounded-xl overflow-hidden">
        <div className="divide-y divide-stone-100">
          {orders.map((o) => {
            const isCurrent = o.status === "preparing" || o.status === "printing" || o.status === "needs_check";
            const isNext = o.order_id === firstQueuedOrderId;
            return (
              <div key={o.order_id} className={`p-4 space-y-3 ${isCurrent ? "bg-blue-50/40" : isNext ? "bg-stone-50/70" : ""}`}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    {o.has_final_photo && !o.is_test && (
                      <img
                        src={`/api/admin/tickets/${o.ticket_id}/photo`}
                        alt="썸네일"
                        className="w-10 h-14 object-cover rounded border border-stone-200 bg-stone-100 shrink-0"
                      />
                    )}
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-lg font-extrabold">{o.display_queue_no}</span>
                        <span className="text-xs font-mono text-stone-500">{o.management_no}</span>
                        {isCurrent && <span className="px-2 py-0.5 text-xs font-bold bg-blue-600 text-white rounded">현재 작업</span>}
                        {isNext && <span className="px-2 py-0.5 text-xs font-bold bg-stone-800 text-white rounded">다음 작업</span>}
                        {o.is_test && <span className="px-1.5 py-0.5 text-xs bg-amber-100 text-amber-800 rounded">테스트</span>}
                        {o.is_mock && <span className="px-1.5 py-0.5 text-xs bg-purple-100 text-purple-800 rounded">모의인쇄</span>}
                      </div>
                      <div className="text-xs text-stone-500 mt-0.5">
                        신청 {o.requested_copies}매 · 확인 {o.confirmed_copies}매 · 남은 매수 {Math.max(0, o.requested_copies - o.confirmed_copies)}매
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 text-xs">
                    <span
                      className={`px-2 py-0.5 rounded font-semibold ${
                        o.status === "completed"
                          ? "bg-emerald-50 text-emerald-700"
                          : o.status === "needs_check"
                          ? "bg-amber-100 text-amber-900"
                          : o.status === "failed"
                          ? "bg-red-50 text-red-700"
                          : "bg-stone-100 text-stone-800"
                      }`}
                    >
                      {STATUS_KO[o.status] || o.status}
                    </span>
                    {o.ticket_id && o.has_final_photo && (
                      <a
                        href={`/api/admin/tickets/${o.ticket_id}/photo`}
                        target="_blank"
                        rel="noreferrer"
                        className="px-2 py-1 border border-stone-300 bg-white rounded hover:bg-stone-50"
                      >
                        JPG 다운로드
                      </a>
                    )}
                  </div>
                </div>

                <div className="space-y-1.5 pl-2 border-l-2 border-stone-200">
                  {o.jobs.map((j) => {
                    const canConfirmAuto = j.status === "needs_check" || j.status === "failed" || o.is_mock;
                    const canConfirmManual = false;
                    return (
                      <div key={j.job_id} className="flex flex-wrap items-center justify-between gap-2 text-xs bg-stone-50 p-2.5 rounded">
                        <div>
                          <span className="font-semibold">작업 #{j.job_id}</span> ({j.job_type === "auto" ? "자동" : j.job_type === "reprint" ? "재인화" : j.job_type === "test" ? "테스트" : "수동"}) · 상태:{" "}
                          <strong>{STATUS_KO[j.status] || j.status}</strong> · 전달 {j.copies_sent_to_spooler}매 / 확인 {j.copies_confirmed}매 / 요청 {j.copies_requested}매
                          {j.error_message && <div className="text-red-600 mt-0.5">{j.error_message}</div>}
                        </div>
                        <div className="flex items-center gap-1.5">
                          {j.status !== "completed" && j.status !== "cancelled" && canConfirmAuto && (
                            <button
                              onClick={() => openConfirmModal(j, o.display_queue_no, false)}
                              className="px-2.5 py-1 bg-emerald-700 text-white rounded flex items-center gap-1"
                            >
                              <Check className="w-3 h-3" /> 출력 확인
                            </button>
                          )}
                          {canConfirmManual && (
                            <button
                              onClick={() => openConfirmModal(j, o.display_queue_no, true)}
                              className="px-2.5 py-1 border border-stone-400 bg-white text-stone-800 rounded flex items-center gap-1"
                            >
                              <Check className="w-3 h-3" /> 수동 출력 확인
                            </button>
                          )}
                          <button
                            onClick={() => handleRetryJob(j.job_id)}
                            className="px-2 py-1 border border-stone-300 bg-white rounded flex items-center gap-1"
                          >
                            <RotateCcw className="w-3 h-3" /> 재인화
                          </button>
                          {j.status === "queued" && (
                            <button
                              onClick={() => handleCancelJob(j.job_id)}
                              className="px-2 py-1 border border-red-300 text-red-700 bg-white rounded flex items-center gap-1"
                            >
                              <X className="w-3 h-3" /> 취소
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
          {orders.length === 0 && <div className="p-8 text-center text-stone-500 text-sm">인화 대기열이 비어 있습니다.</div>}
        </div>
      </div>

      {/* QA-02 Unified Confirmation Modal */}
      {confirmModal && (
        <div
          onPointerDown={handleBackdropPointerDown}
          onClick={createBackdropClickHandler(() => setConfirmModal(null))}
          className="fixed inset-0 !mt-0 bg-black/50 flex items-center justify-center p-4 z-50"
        >
          <form onSubmit={submitConfirmModal} className="w-full max-w-md bg-white rounded-xl border border-stone-200 p-6 space-y-4">
            <h3 className="text-lg font-bold">
              {confirmModal.manual ? "수동 출력 확인" : "실물 출력 확인"} — {confirmModal.queueNo} (작업 #{confirmModal.job.job_id})
            </h3>
            <div className="p-3 rounded-lg bg-stone-50 border border-stone-200 text-xs space-y-1 text-stone-700">
              <div>현재 상태: <strong>{STATUS_KO[confirmModal.job.status] || confirmModal.job.status}</strong></div>
              <div>
                요청: <strong>{confirmModal.job.copies_requested}매</strong> · 스풀러 전달: <strong>{confirmModal.job.copies_sent_to_spooler}매</strong> · 이미 확인: <strong>{confirmModal.job.copies_confirmed}매</strong>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 text-sm">
              <label className="block space-y-1">
                <span className="text-xs font-semibold text-stone-600">이번 확인 매수</span>
                <input
                  type="number"
                  min={0}
                  max={Math.max(0, confirmModal.job.copies_requested - confirmModal.job.copies_confirmed)}
                  value={confirmModal.addConfirmed}
                  onChange={(e) => {
                    const maxC = Math.max(0, confirmModal.job.copies_requested - confirmModal.job.copies_confirmed);
                    const val = Math.max(0, Math.min(maxC, Math.floor(Number(e.target.value) || 0)));
                    setConfirmModal({ ...confirmModal, addConfirmed: val });
                  }}
                  className="w-full px-3 py-2 border border-stone-300 rounded-lg"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-semibold text-stone-600">불량·폐기 매수</span>
                <input
                  type="number"
                  min={0}
                  max={20}
                  value={confirmModal.defective}
                  onChange={(e) => {
                    const val = Math.max(0, Math.min(20, Math.floor(Number(e.target.value) || 0)));
                    setConfirmModal({ ...confirmModal, defective: val });
                  }}
                  className="w-full px-3 py-2 border border-stone-300 rounded-lg"
                />
              </label>
            </div>

            <label className="block space-y-1 text-sm">
              <span className="text-xs font-semibold text-stone-600">
                사유 / 메모 {confirmModal.manual && <span className="text-red-600">(수동 확인 시 필수)</span>}
              </span>
              <input
                type="text"
                required={confirmModal.manual}
                value={confirmModal.note}
                onChange={(e) => setConfirmModal({ ...confirmModal, note: e.target.value })}
                placeholder={confirmModal.manual ? "예: 운영자가 직접 출력 완료" : "선택 입력"}
                className="w-full px-3 py-2 border border-stone-300 rounded-lg"
              />
            </label>

            <div className="flex gap-2 pt-2">
              <button type="button" onClick={() => setConfirmModal(null)} className="flex-1 py-2.5 border border-stone-300 rounded-lg text-sm font-semibold">
                취소
              </button>
              <button type="submit" className="flex-1 py-2.5 bg-emerald-700 text-white rounded-lg text-sm font-semibold">
                확인 저장
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
