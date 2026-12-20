import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Download, FileText, Plus, Printer, RefreshCw, Search, Trash2, X } from "lucide-react";
import { apiFetch, ApiError } from "../../api/client";
import { useFeedback } from "../ui/FeedbackProvider";
import AdminSectionHeader from "./AdminSectionHeader";
import { AdminUser, TicketRow } from "./AdminTypes";

interface Batch {
  id: number;
  name: string;
  quantity: number;
  is_test: boolean;
  memo: string | null;
  created_at: string;
}

interface PrintConfig {
  layout_type: "4" | "6" | "10";
  duplex_mode: "long_edge" | "short_edge";
  front_offset_x_mm: number;
  front_offset_y_mm: number;
  back_offset_x_mm: number;
  back_offset_y_mm: number;
  margin_top_mm: number;
  margin_bottom_mm: number;
  margin_left_mm: number;
  margin_right_mm: number;
  cut_gap_mm: number;
  show_cut_lines: boolean;
}

export default function TicketsTab({ admin, onSelectTicket }: { admin: AdminUser; onSelectTicket: (id: number) => void }) {
  const { toast, webAlert, webConfirm, webPrompt } = useFeedback();
  const [batches, setBatches] = useState<Batch[]>([]);
  const [items, setItems] = useState<TicketRow[]>([]);
  const [total, setTotal] = useState(0);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [manualRefreshing, setManualRefreshing] = useState(false);

  // Filters
  const [q, setQ] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [isTestFilter, setIsTestFilter] = useState("");
  const [sort, setSort] = useState("management_no");
  const [selectedIds, setSelectedIds] = useState<number[]>([]);

  // Batch modal
  const [showIssueModal, setShowIssueModal] = useState(false);
  const [batchMode, setBatchMode] = useState<"preset" | "custom">("preset");
  const [batchName, setBatchName] = useState("2026 동아리 발표회 티켓");
  const [customBatchName, setCustomBatchName] = useState("");
  const [batchQty, setBatchQty] = useState("100");
  const [batchTest, setBatchTest] = useState(false);

  // PDF modal
  const [showPdfPanel, setShowPdfPanel] = useState(false);
  const [pdfScope, setPdfScope] = useState<"batch" | "all" | "selected" | "undistributed" | "test" | "reissued">("batch");
  const [pdfBatchId, setPdfBatchId] = useState<number | "">("");
  const [pdfLayout, setPdfLayout] = useState<"4" | "6" | "10">("4");
  const [pdfMode, setPdfMode] = useState<"duplex" | "front_only" | "back_only">("duplex");
  const [pdfHeaderColor, setPdfHeaderColor] = useState(true);
  const [pdfPreview, setPdfPreview] = useState<{ ticket_count: number; void_count?: number; used_count?: number; sheet_count: number; pdf_page_count: number } | null>(null);
  const [showAlignTest, setShowAlignTest] = useState(false);
  const [configs, setConfigs] = useState<PrintConfig[]>([]);

  const load = useCallback(async (isManual = false) => {
    if (isManual) setManualRefreshing(true);
    try {
      const params = new URLSearchParams({ page: "1", page_size: "2000", sort });
      if (q.trim()) params.set("q", q.trim());
      if (statusFilter) params.set("status", statusFilter);
      if (isTestFilter) params.set("is_test", isTestFilter);

      const [tRes, bRes, cRes] = await Promise.all([
        apiFetch<{ total: number; items: TicketRow[] }>(`/api/admin/tickets?${params}`),
        apiFetch<Batch[]>("/api/admin/tickets/batches"),
        apiFetch<PrintConfig[]>("/api/admin/tickets/print-configs"),
      ]);
      setItems(tRes.items);
      setTotal(tRes.total);
      setLastUpdated(new Date());
      setBatches(bRes);
      setConfigs(cRes);
      if (bRes.length === 0) {
        if (pdfBatchId !== "") setPdfBatchId("");
      } else if (pdfBatchId === "" || !bRes.some((b) => b.id === pdfBatchId)) {
        const preferred = bRes.find((b) => !b.is_test && b.quantity > 0) || bRes.find((b) => b.quantity > 0) || bRes[0];
        setPdfBatchId(preferred.id);
      }
      if (isManual) toast("티켓 목록을 새로고침했습니다.", "success");
    } finally {
      if (isManual) setManualRefreshing(false);
    }
  }, [sort, q, statusFilter, isTestFilter, pdfBatchId, toast]);

  useEffect(() => {
    load(false);
    const t = window.setInterval(() => {
      if (document.visibilityState === "visible") load(false);
    }, 3000);
    return () => window.clearInterval(t);
  }, [load]);

  const handleIssueBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    const resolvedName = batchMode === "custom" ? customBatchName.trim() : batchName;
    if (!resolvedName) {
      toast("배치 이름을 입력해주세요.", "error");
      return;
    }
    const qty = Number(batchQty);
    if (!qty || qty < 1 || qty > 1000) {
      toast("발급 수량은 1~1000 사이의 숫자로 입력해주세요.", "error");
      return;
    }
    try {
      await apiFetch("/api/admin/tickets/batches", {
        method: "POST",
        body: JSON.stringify({ name: resolvedName, quantity: qty, is_test: batchTest }),
      });
      setShowIssueModal(false);
      await load(false);
      await webAlert(`배치명: ${resolvedName}\n발급 수량: ${qty}건\n\n티켓 발급이 완료되었습니다.`, "티켓 발급 완료");
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "티켓 발급 실패", "error");
    }
  };

  const handleVoid = async (t: TicketRow) => {
    const reason = await webPrompt(`${t.management_no} 무효 처리 사유를 입력하세요 (분실/훼손 등):`, "", "티켓 무효 처리");
    if (!reason) return;
    try {
      await apiFetch(`/api/admin/tickets/${t.id}/void`, { method: "POST", body: JSON.stringify({ reason }) });
      toast(`${t.management_no} 무효 처리되었습니다.`, "success");
      load(false);
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "무효 처리 실패", "error");
    }
  };

  const handleReissue = async (t: TicketRow) => {
    const reason = await webPrompt(`${t.management_no} 재발급 사유를 입력하세요:`, "", "티켓 재발급");
    if (!reason) return;
    try {
      const res = await apiFetch<{ management_no: string; is_claim_only: boolean }>(`/api/admin/tickets/${t.id}/reissue`, {
        method: "POST",
        body: JSON.stringify({ reason }),
      });
      toast(`재발급 완료: ${res.management_no} (${res.is_claim_only ? "수령 전용" : "촬영 가능"})`, "success");
      load(false);
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "재발급 실패", "error");
    }
  };

  const handlePermanentDelete = async (t: TicketRow) => {
    const ok = await webConfirm(
      `${t.management_no}의 모든 개인정보·촬영본·최종 사진이 영구 삭제됩니다.\n계속할까요?`,
      "티켓 영구 삭제"
    );
    if (!ok) return;
    const pw = await webPrompt("영구 삭제를 위해 총괄 관리자 비밀번호를 입력하세요:", "", "비밀번호 재인증", true);
    if (!pw) return;
    try {
      await apiFetch("/api/auth/reauth", { method: "POST", body: JSON.stringify({ password: pw }) });
      await apiFetch(`/api/admin/tickets/${t.id}`, {
        method: "DELETE",
        body: JSON.stringify({ confirm_management_no: t.management_no }),
      });
      toast(`${t.management_no} 영구 삭제 완료`, "success");
      load(false);
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "삭제 실패", "error");
    }
  };

  const handleResetTicketData = async (t: TicketRow) => {
    const ok = await webConfirm(
      `${t.management_no} (촬영코드: ${t.capture_code})의 촬영본·개인정보·인화주문·수령기록만 삭제하고\n촬영코드·QR·배부상태는 유지한 채 미사용 상태로 되돌립니다.\n(미인화 예약 인화지는 반환되며, 이미 인화된 수량은 재고에서 유지됩니다)\n계속할까요?`,
      "티켓 내부 데이터 초기화"
    );
    if (!ok) return;
    const pw = await webPrompt("티켓 내부 데이터 초기화를 위해 총괄 관리자 비밀번호를 입력하세요:", "", "비밀번호 재인증", true);
    if (!pw) return;
    try {
      await apiFetch("/api/auth/reauth", { method: "POST", body: JSON.stringify({ password: pw }) });
      await apiFetch(`/api/admin/tickets/${t.id}/reset`, { method: "POST" });
      toast(`${t.management_no} 내부 데이터 초기화 완료 (촬영코드 유지)`, "success");
      load(false);
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "티켓 초기화 실패", "error");
    }
  };

  const handleBulk = async (action: "distribute" | "undistribute" | "claim" | "delete") => {
    if (selectedIds.length === 0) return;
    const msg =
      action === "delete"
        ? `선택한 ${selectedIds.length}건의 티켓·개인정보·촬영본·사진을 영구 삭제할까요?\n이 작업은 되돌릴 수 없습니다.`
        : `선택한 ${selectedIds.length}건에 대해 일괄 작업을 실행할까요?`;
    if (!(await webConfirm(msg, action === "delete" ? "일괄 영구 삭제" : "일괄 작업"))) return;
    if (action === "delete") {
      const pw = await webPrompt("일괄 영구 삭제를 위해 총괄 관리자 비밀번호를 입력하세요:", "", "비밀번호 재인증", true);
      if (!pw) return;
      try {
        await apiFetch("/api/auth/reauth", { method: "POST", body: JSON.stringify({ password: pw }) });
        const res = await apiFetch<{ updated: number }>("/api/admin/tickets/bulk", {
          method: "POST",
          body: JSON.stringify({ ticket_ids: selectedIds, action }),
        });
        setSelectedIds([]);
        toast(`${res.updated}건 일괄 삭제가 완료되었습니다.`, "success");
        load(false);
      } catch (err) {
        toast(err instanceof ApiError ? err.detail : "일괄 삭제 실패", "error");
      }
      return;
    }
    try {
      const res = await apiFetch<{ updated: number }>("/api/admin/tickets/bulk", {
        method: "POST",
        body: JSON.stringify({ ticket_ids: selectedIds, action }),
      });
      setSelectedIds([]);
      toast(`${res.updated}건 일괄 처리가 완료되었습니다.`, "success");
      load(false);
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "일괄 작업 실패", "error");
    }
  };

  const fetchPdfPreview = async () => {
    try {
      const res = await apiFetch<{ ticket_count: number; void_count?: number; used_count?: number; sheet_count: number; pdf_page_count: number }>("/api/admin/tickets/pdf/preview", {
        method: "POST",
        body: JSON.stringify({
          scope: pdfScope,
          batch_id: pdfScope === "batch" ? Number(pdfBatchId) : null,
          ticket_ids: selectedIds,
          layout_type: pdfLayout,
          mode: pdfMode,
          header_color: pdfHeaderColor,
        }),
      });
      setPdfPreview(res);
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "미리보기 실패", "error");
    }
  };

  const downloadPdf = async () => {
    try {
      const blob = await apiFetch<Blob>("/api/admin/tickets/pdf", {
        method: "POST",
        body: JSON.stringify({
          scope: pdfScope,
          batch_id: pdfScope === "batch" ? Number(pdfBatchId) : null,
          ticket_ids: selectedIds,
          layout_type: pdfLayout,
          mode: pdfMode,
          header_color: pdfHeaderColor,
        }),
      });
      const url = URL.createObjectURL(blob);
      const filename = `codeon-tickets-${pdfScope}-${pdfLayout}up-${pdfMode}.pdf`;
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      setShowPdfPanel(false);
      await webAlert(`A4 양면 티켓 PDF 생성 및 다운로드가 완료되었습니다.\n파일명: ${filename}`, "PDF 생성 완료");
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "PDF 생성 실패", "error");
    }
  };

  const activeCfg = configs.find((c) => c.layout_type === pdfLayout);

  const saveCfg = async (updated: PrintConfig) => {
    await apiFetch(`/api/admin/tickets/print-configs/${updated.layout_type}`, {
      method: "PUT",
      body: JSON.stringify(updated),
    });
    toast("인쇄 보정값이 저장되었습니다.", "success");
    load(false);
  };

  return (
    <div className="space-y-6">
      <AdminSectionHeader
        title={`티켓 관리 (${total}건)`}
        description="티켓 일괄 발급, A4 양면 PDF 출력, 배부·무효·재발급 및 티켓별 상태를 관리합니다."
        lastUpdated={lastUpdated}
        intervalLabel="3초"
        actions={
          <>
          {admin.role === "super_admin" && (
            <button
              onClick={() => setShowIssueModal(true)}
              className="px-3.5 py-2 rounded-lg bg-stone-900 text-white text-sm font-semibold flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" /> 티켓 발급
            </button>
          )}
          <button
            onClick={() => setShowPdfPanel(true)}
            className="px-3.5 py-2 rounded-lg border border-stone-300 bg-white text-stone-900 text-sm font-semibold flex items-center gap-1.5 hover:bg-stone-50"
          >
            <Printer className="w-4 h-4" /> A4 양면 티켓 PDF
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

      {/* Ticket Issuance Modal */}
      {showIssueModal && admin.role === "super_admin" && createPortal(
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowIssueModal(false);
          }}
          className="fixed inset-0 w-screen h-dvh z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto"
        >
          <form onSubmit={handleIssueBatch} className="my-auto w-full max-w-lg bg-white border border-stone-200 rounded-xl p-7 space-y-5 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold">티켓 일괄 발급</h3>
              <button type="button" onClick={() => setShowIssueModal(false)} className="text-stone-400 hover:text-stone-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-3 text-sm">
              <div className="space-y-2">
                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-stone-500">배치 이름</span>
                  <select
                    value={batchMode === "custom" ? "__custom__" : batchName}
                    onChange={(e) => {
                      if (e.target.value === "__custom__") {
                        setBatchMode("custom");
                      } else {
                        setBatchMode("preset");
                        setBatchName(e.target.value);
                      }
                    }}
                    className="w-full px-3 py-2 border border-stone-300 rounded-lg bg-white"
                  >
                    <option value="2026 동아리 발표회 티켓">2026 동아리 발표회 티켓</option>
                    <option value="__custom__">직접 입력</option>
                  </select>
                </label>
                <input
                  type="text"
                  disabled={batchMode !== "custom"}
                  required={batchMode === "custom"}
                  value={batchMode === "custom" ? customBatchName : batchName}
                  onChange={(e) => setCustomBatchName(e.target.value)}
                  placeholder="직접 입력 선택 시 배치 이름 입력"
                  className="w-full px-3 py-2 border border-stone-300 rounded-lg disabled:bg-stone-100 disabled:text-stone-400 disabled:cursor-not-allowed"
                />
              </div>
              <label className="block space-y-1">
                <span className="text-xs font-semibold text-stone-500">발급 수량 (장)</span>
                <input
                  type="text"
                  inputMode="numeric"
                  required
                  value={batchQty}
                  onChange={(e) => setBatchQty(e.target.value.replace(/\D/g, ""))}
                  placeholder="예: 100"
                  className="w-full px-3 py-2 border border-stone-300 rounded-lg"
                />
              </label>
              <label className="flex items-center gap-2 cursor-pointer pt-1">
                <input type="checkbox" checked={batchTest} onChange={(e) => setBatchTest(e.target.checked)} className="accent-stone-900" />
                <span>테스트 전용 티켓으로 발급</span>
              </label>
            </div>
            <div className="flex gap-2 pt-2">
              <button type="button" onClick={() => setShowIssueModal(false)} className="flex-1 py-2.5 border border-stone-300 rounded-lg text-sm font-semibold">
                취소
              </button>
              <button type="submit" className="flex-1 py-2.5 bg-stone-900 text-white rounded-lg text-sm font-semibold">
                발급 실행
              </button>
            </div>
          </form>
        </div>,
        document.body
      )}

      {/* A4 Duplex PDF Modal */}
      {showPdfPanel && createPortal(
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowPdfPanel(false);
          }}
          className="fixed inset-0 w-screen h-dvh z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto"
        >
          <div className="my-auto w-full max-w-5xl bg-white border border-stone-300 rounded-xl p-7 sm:p-8 space-y-5 shadow-xl">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-bold text-lg flex items-center gap-2"><FileText className="w-5 h-5" /> A4 양면 티켓 PDF 생성 및 보정</h3>
                <p className="text-xs text-stone-500 mt-0.5">인쇄 시 배율 100%(실제 크기)로 설정하세요.</p>
              </div>
              <button type="button" onClick={() => setShowPdfPanel(false)} className="text-stone-400 hover:text-stone-700">
                <X className="w-5 h-5" />
              </button>
            </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-sm">
            <div>
              <label className="block text-xs font-semibold text-stone-500 mb-1">출력 범위</label>
              <select value={pdfScope} onChange={(e) => setPdfScope(e.target.value as typeof pdfScope)} className="w-full px-3 py-2 border border-stone-300 rounded-lg">
                <option value="batch">특정 발급 배치</option>
                <option value="all">전체 발급 티켓</option>
                <option value="selected">선택한 티켓 ({selectedIds.length}매)</option>
                <option value="undistributed">미배부 정상 티켓</option>
                <option value="test">테스트 티켓</option>
                <option value="reissued">재발급 티켓</option>
              </select>
            </div>
            {pdfScope === "batch" && (
              <div>
                <label className="block text-xs font-semibold text-stone-500 mb-1">배치 선택</label>
                <select value={pdfBatchId} onChange={(e) => setPdfBatchId(e.target.value ? Number(e.target.value) : "")} className="w-full px-3 py-2 border border-stone-300 rounded-lg">
                  {batches.length === 0 ? (
                    <option value="">발급된 배치가 없습니다</option>
                  ) : (
                    batches.map((b) => (
                      <option key={b.id} value={b.id}>
                        #{b.id} {b.name} ({b.quantity}매)
                      </option>
                    ))
                  )}
                </select>
              </div>
            )}
            <div>
              <label className="block text-xs font-semibold text-stone-500 mb-1">한 페이지당 티켓 수</label>
              <select value={pdfLayout} onChange={(e) => setPdfLayout(e.target.value as "4" | "6" | "10")} className="w-full px-3 py-2 border border-stone-300 rounded-lg">
                <option value="4">4매 — 2 × 2 (기본 권장)</option>
                <option value="6">6매 — 2 × 3</option>
                <option value="10">10매 — 2 × 5</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-stone-500 mb-1">출력 방식</label>
              <select value={pdfMode} onChange={(e) => setPdfMode(e.target.value as typeof pdfMode)} className="w-full px-3 py-2 border border-stone-300 rounded-lg">
                <option value="duplex">앞면·뒷면 교차 양면</option>
                <option value="front_only">앞면만 출력</option>
                <option value="back_only">뒷면만 출력</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs text-stone-700">
            <label className="inline-flex items-center gap-1.5 cursor-pointer font-medium">
              <input
                type="checkbox"
                checked={pdfHeaderColor}
                onChange={(e) => setPdfHeaderColor(e.target.checked)}
              />
              상단 연한 파스텔 색상 랜덤 적용
            </label>
          </div>

          {activeCfg && admin.role === "super_admin" && (
            <div className="p-3.5 bg-stone-50 border border-stone-200 rounded-lg flex flex-wrap items-center gap-3 text-xs">
              <span className="font-semibold">{pdfLayout}매 보정:</span>
              <label className={`flex items-center gap-1 ${pdfMode !== "duplex" ? "opacity-45" : ""}`}>
                양면 넘김
                <select
                  disabled={pdfMode !== "duplex"}
                  value={activeCfg.duplex_mode}
                  onChange={(e) => saveCfg({ ...activeCfg, duplex_mode: e.target.value as "long_edge" | "short_edge" })}
                  className="px-2 py-1 border border-stone-300 rounded bg-white disabled:bg-stone-100 disabled:cursor-not-allowed"
                >
                  <option value="long_edge">긴 변 넘김</option>
                  <option value="short_edge">짧은 변 넘김</option>
                </select>
              </label>
              <label className="flex items-center gap-1">
                앞면 X(mm)
                <input
                  type="number"
                  step="0.5"
                  value={activeCfg.front_offset_x_mm ?? 0}
                  onChange={(e) => setConfigs((cs) => cs.map((c) => (c.layout_type === pdfLayout ? { ...c, front_offset_x_mm: Number(e.target.value) } : c)))}
                  className="w-16 px-2 py-1 border border-stone-300 rounded bg-white"
                />
              </label>
              <label className="flex items-center gap-1">
                앞면 Y(mm)
                <input
                  type="number"
                  step="0.5"
                  value={activeCfg.front_offset_y_mm ?? 0}
                  onChange={(e) => setConfigs((cs) => cs.map((c) => (c.layout_type === pdfLayout ? { ...c, front_offset_y_mm: Number(e.target.value) } : c)))}
                  className="w-16 px-2 py-1 border border-stone-300 rounded bg-white"
                />
              </label>
              <label className="flex items-center gap-1">
                뒷면 X(mm)
                <input
                  type="number"
                  step="0.5"
                  value={activeCfg.back_offset_x_mm}
                  onChange={(e) => setConfigs((cs) => cs.map((c) => (c.layout_type === pdfLayout ? { ...c, back_offset_x_mm: Number(e.target.value) } : c)))}
                  className="w-16 px-2 py-1 border border-stone-300 rounded bg-white"
                />
              </label>
              <label className="flex items-center gap-1">
                뒷면 Y(mm)
                <input
                  type="number"
                  step="0.5"
                  value={activeCfg.back_offset_y_mm}
                  onChange={(e) => setConfigs((cs) => cs.map((c) => (c.layout_type === pdfLayout ? { ...c, back_offset_y_mm: Number(e.target.value) } : c)))}
                  className="w-16 px-2 py-1 border border-stone-300 rounded bg-white"
                />
              </label>
              <label className="flex items-center gap-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={activeCfg.show_cut_lines}
                  onChange={(e) => saveCfg({ ...activeCfg, show_cut_lines: e.target.checked })}
                />
                재단선
              </label>
              <button onClick={() => saveCfg(activeCfg)} className="px-2.5 py-1 bg-stone-800 text-white rounded">보정 저장</button>
              <button
                type="button"
                onClick={() => setShowAlignTest(true)}
                className="px-2.5 py-1 border border-stone-300 bg-white rounded hover:bg-stone-100"
              >
                정렬 테스트
              </button>
            </div>
          )}

            <div className="flex flex-wrap items-center gap-3">
              <button onClick={fetchPdfPreview} className="px-4 py-2 border border-stone-300 rounded-lg text-sm font-semibold">
                미리보기 계산
              </button>
              <button onClick={downloadPdf} className="px-4 py-2 bg-stone-900 text-white rounded-lg text-sm font-semibold flex items-center gap-1.5">
                <Download className="w-4 h-4" /> PDF 생성 및 다운로드
              </button>
              {pdfPreview && (
                <span className="text-sm text-stone-700">
                  티켓 <strong>{pdfPreview.ticket_count}매</strong> · 필요 A4 용지 <strong>{pdfPreview.sheet_count}장</strong> · PDF <strong>{pdfPreview.pdf_page_count}페이지</strong>
                  {(pdfPreview.void_count ?? 0) > 0 && (
                    <span className="ml-2 text-xs text-amber-700 font-semibold">(무효 티켓 {pdfPreview.void_count}매 포함)</span>
                  )}
                </span>
              )}
            </div>
            <p className="text-xs text-stone-500">
              · 보정 방법: [정렬 테스트]에서 앞·뒷면 배치와 보정값(X: 우+/좌-, Y: 상+/하-)을 확인한 뒤 [보정 저장]을 누르면 이후 PDF 생성 시 자동 반영됩니다.
            </p>
          </div>
        </div>,
        document.body
      )}

      {/* Visual Alignment Test Modal (No PDF download) */}
      {showAlignTest && activeCfg && createPortal(
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowAlignTest(false);
          }}
          className="fixed inset-0 w-screen h-dvh z-[60] bg-black/60 flex items-center justify-center p-4 overflow-y-auto"
        >
          <div className="my-auto w-full max-w-4xl bg-white border border-stone-300 rounded-xl p-6 sm:p-7 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-bold text-lg">인쇄 정렬 테스트 미리보기 ({pdfLayout}매 · {pdfMode === "duplex" ? (activeCfg.duplex_mode === "long_edge" ? "긴 변 넘김" : "짧은 변 넘김") : pdfMode === "front_only" ? "앞면만" : "뒷면만"})</h3>
                <p className="text-xs text-stone-500 mt-0.5">
                  실제 PDF를 생성하지 않고 현재 앞면({activeCfg.front_offset_x_mm ?? 0}, {activeCfg.front_offset_y_mm ?? 0}mm) / 뒷면({activeCfg.back_offset_x_mm}, {activeCfg.back_offset_y_mm}mm) 보정 위치와 재단선을 시뮬레이션합니다.
                </p>
              </div>
              <button type="button" onClick={() => setShowAlignTest(false)} className="text-stone-400 hover:text-stone-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              {[
                { label: "앞면 (FRONT)", ox: activeCfg.front_offset_x_mm ?? 0, oy: activeCfg.front_offset_y_mm ?? 0, show: pdfMode !== "back_only" },
                { label: "뒷면 (BACK)", ox: activeCfg.back_offset_x_mm, oy: activeCfg.back_offset_y_mm, show: pdfMode !== "front_only" },
              ].map((side) => (
                <div key={side.label} className={`border border-stone-200 rounded-xl p-4 bg-stone-50 space-y-2 ${!side.show ? "opacity-40" : ""}`}>
                  <div className="flex items-center justify-between text-xs font-bold text-stone-700">
                    <span>{side.label}</span>
                    <span>X: {side.ox}mm / Y: {side.oy}mm</span>
                  </div>
                  <div className="relative aspect-[210/297] w-full max-w-[240px] mx-auto bg-white border border-stone-300 shadow-sm overflow-hidden p-2">
                    <div
                      style={{ transform: `translate(${side.ox * 1.2}px, ${-side.oy * 1.2}px)` }}
                      className={`w-full h-full grid gap-1.5 ${pdfLayout === "4" ? "grid-cols-2 grid-rows-2" : pdfLayout === "6" ? "grid-cols-2 grid-rows-3" : "grid-cols-2 grid-rows-5"}`}
                    >
                      {Array.from({ length: Number(pdfLayout) }, (_, idx) => (
                        <div
                          key={idx}
                          className={`relative flex items-center justify-center text-[10px] font-mono text-stone-500 ${
                            activeCfg.show_cut_lines ? "border border-dashed border-stone-400" : "border border-stone-200"
                          }`}
                        >
                          <div className="w-4 h-4 rounded-full border border-stone-500 flex items-center justify-center">+</div>
                          <span className="absolute bottom-0.5 right-1 text-[9px]">#{idx + 1}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={async () => {
                  try {
                    const blob = await apiFetch<Blob>(`/api/admin/tickets/pdf/alignment-test?layout_type=${pdfLayout}`);
                    const url = URL.createObjectURL(blob);
                    const filename = `codeon-alignment-test-${pdfLayout}up.pdf`;
                    const a = document.createElement("a");
                    a.href = url;
                    a.download = filename;
                    a.click();
                    URL.revokeObjectURL(url);
                    toast(`${filename} 다운로드 완료`, "success");
                  } catch (err) {
                    toast(err instanceof ApiError ? err.detail : "PDF 다운로드 실패", "error");
                  }
                }}
                className="px-4 py-2 border border-stone-300 bg-white hover:bg-stone-50 rounded-lg text-sm font-semibold flex items-center gap-1.5"
              >
                <Download className="w-4 h-4" /> PDF 다운로드
              </button>
              <button type="button" onClick={() => setShowAlignTest(false)} className="px-5 py-2 bg-stone-900 text-white rounded-lg text-sm font-semibold">
                확인
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Search & Multi-filter */}
      <div className="bg-white border border-stone-200 rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-4 h-4 absolute left-3 top-2.5 text-stone-400" />
            <input
              type="text"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
              }}
              placeholder="관리번호(TK- 또는 숫자), 촬영코드, 대기번호, 이름, 학번, 전화번호, 메모 검색"
              className="w-full pl-9 pr-3 py-2 border border-stone-300 rounded-lg text-sm"
            />
          </div>
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="px-3 py-2 border border-stone-300 rounded-lg text-sm">
            <option value="">전체 상태</option>
            <option value="normal">정상</option>
            <option value="used">사용완료</option>
            <option value="void">무효</option>
          </select>
          <select value={isTestFilter} onChange={(e) => setIsTestFilter(e.target.value)} className="px-3 py-2 border border-stone-300 rounded-lg text-sm">
            <option value="">행사+테스트</option>
            <option value="false">행사 티켓만</option>
            <option value="true">테스트만</option>
          </select>
          <select value={sort} onChange={(e) => setSort(e.target.value)} className="px-3 py-2 border border-stone-300 rounded-lg text-sm">
            <option value="newest">최신순</option>
            <option value="oldest">오래된순</option>
            <option value="management_no">관리번호순</option>
            <option value="queue_no">대기번호순</option>
          </select>
        </div>

        {selectedIds.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-stone-100 text-xs">
            <span className="font-semibold">{selectedIds.length}건 선택됨:</span>
            <button onClick={() => handleBulk("claim")} className="px-2.5 py-1 border border-stone-300 rounded bg-white">일괄 수령완료</button>
            {admin.role === "super_admin" && (
              <button onClick={() => handleBulk("delete")} className="px-2.5 py-1 border border-red-300 text-red-700 rounded bg-red-50 font-semibold">
                일괄 영구 삭제
              </button>
            )}
          </div>
        )}
      </div>

      {/* Table (Desktop) & Cards (Mobile) */}
      <div className="bg-white border border-stone-200 rounded-xl overflow-hidden">
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-stone-50 border-b border-stone-200 text-xs text-stone-500">
              <tr>
                <th className="p-3 w-8">
                  <input
                    type="checkbox"
                    checked={items.length > 0 && selectedIds.length === items.length}
                    onChange={(e) => setSelectedIds(e.target.checked ? items.map((i) => i.id) : [])}
                  />
                </th>
                <th className="p-3">관리번호 / 대기</th>
                <th className="p-3">배치 이름</th>
                <th className="p-3">촬영코드</th>
                <th className="p-3">상태</th>
                <th className="p-3">수령인 (마스킹)</th>
                <th className="p-3">인화 / 수령</th>
                <th className="p-3 text-right">관리</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {items.map((t) => (
                <tr key={t.id} className="hover:bg-stone-50">
                  <td className="p-3">
                    <input
                      type="checkbox"
                      checked={selectedIds.includes(t.id)}
                      onChange={(e) =>
                        setSelectedIds((prev) => (e.target.checked ? [...prev, t.id] : prev.filter((x) => x !== t.id)))
                      }
                    />
                  </td>
                  <td className="p-3">
                    <button onClick={() => onSelectTicket(t.id)} className="font-bold text-stone-900 hover:underline">
                      {t.management_no}
                    </button>
                    <div className="text-xs text-stone-500 flex flex-wrap items-center gap-1 mt-0.5">
                      <span>{t.display_queue_no && t.display_queue_no !== "TEST" ? `대기 ${t.display_queue_no}` : "-"}</span>
                      {t.is_test && <span className="px-1.5 py-0.5 bg-amber-100 text-amber-800 rounded font-semibold">테스트 전용</span>}
                      {t.is_claim_only && <span className="px-1.5 py-0.5 bg-blue-100 text-blue-800 rounded font-semibold">수령전용</span>}
                      {(t.is_important || t.has_important_note) && (
                        <span className="px-1.5 py-0.5 bg-amber-100 text-amber-900 border border-amber-300 rounded font-semibold">중요</span>
                      )}
                    </div>
                  </td>
                  <td className="p-3 text-xs text-stone-700 font-medium">{t.batch_name || "-"}</td>
                  <td className="p-3 font-mono text-xs">{t.capture_code}</td>
                  <td className="p-3 text-xs">
                    <div className="flex flex-wrap items-center gap-1">
                      <span
                        className={`px-2 py-0.5 rounded font-semibold ${
                          t.status === "normal"
                            ? "bg-emerald-50 text-emerald-700"
                            : t.status === "used"
                            ? "bg-stone-200 text-stone-800"
                            : "bg-red-50 text-red-700"
                        }`}
                      >
                        {t.status === "normal" ? "정상" : t.status === "used" ? "사용완료" : "무효"}
                      </span>
                      {(t.is_important || t.has_important_note) && (
                        <span className="px-1.5 py-0.5 bg-amber-100 text-amber-900 border border-amber-300 rounded font-semibold">중요</span>
                      )}
                    </div>
                  </td>
                  <td className="p-3 text-xs text-stone-600">
                    {t.recipient_masked ? (
                      <>
                        <div>{t.recipient_masked.name} ({t.recipient_masked.student_id})</div>
                        <div>{t.recipient_masked.phone}</div>
                      </>
                    ) : (
                      "-"
                    )}
                  </td>
                  <td className="p-3 text-xs">
                    {t.print_order
                      ? `확인 ${t.print_order.confirmed_copies}매 / 요청 ${t.print_order.requested_copies}매 (${
                          t.print_order.status === "queued"
                            ? "인화 대기"
                            : t.print_order.status === "completed"
                            ? "인화 완료"
                            : t.print_order.status === "needs_check"
                            ? "출력 확인 필요"
                            : t.print_order.status === "printing"
                            ? "인화 중"
                            : t.print_order.status === "failed"
                            ? "인화 실패"
                            : t.print_order.status
                        })`
                      : "인화 미신청"}
                    <div className="text-stone-500">
                      {t.claim.status === "claimed" ? "수령 완료" : t.claim.status === "partial" ? "부분 수령" : "미수령"}
                    </div>
                  </td>
                  <td className="p-3 text-right space-x-1.5 text-xs whitespace-nowrap">
                    <button onClick={() => onSelectTicket(t.id)} className="px-2 py-1 border border-stone-300 rounded">상세</button>
                    {admin.role === "super_admin" && t.status !== "void" && (
                      <>
                        <button onClick={() => handleReissue(t)} className="px-2 py-1 border border-stone-300 rounded">재발급</button>
                        <button onClick={() => handleVoid(t)} className="px-2 py-1 border border-amber-300 text-amber-800 rounded">무효</button>
                      </>
                    )}
                    {admin.role === "super_admin" && (
                      <>
                        <button
                          onClick={() => handleResetTicketData(t)}
                          className="px-2 py-1 border border-blue-300 text-blue-800 hover:bg-blue-50 rounded"
                          title="촬영코드/QR/배부상태를 유지하고 내부 데이터만 초기화"
                        >
                          내부 초기화
                        </button>
                        <button onClick={() => handlePermanentDelete(t)} className="p-1 text-red-600 hover:bg-red-50 rounded" title="영구 삭제">
                          <Trash2 className="w-3.5 h-3.5 inline" />
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Mobile Card View */}
        <div className="md:hidden divide-y divide-stone-100">
          {items.map((t) => (
            <div key={t.id} className="p-4 space-y-2">
              <div className="flex items-center justify-between">
                <button onClick={() => onSelectTicket(t.id)} className="font-bold text-base">
                  {t.management_no} {t.display_queue_no ? `(${t.display_queue_no})` : ""}
                </button>
                <span className="text-xs font-mono text-stone-500">{t.capture_code}</span>
              </div>
              <div className="text-xs text-stone-500">배치: {t.batch_name || "-"}</div>
              <div className="text-xs text-stone-600 flex flex-wrap items-center justify-between gap-1">
                <span className="flex items-center gap-1">
                  상태: {t.status === "normal" ? "정상" : t.status === "used" ? "사용완료" : "무효"}
                  {(t.is_important || t.has_important_note) && (
                    <span className="px-1.5 py-0.5 bg-amber-100 text-amber-900 border border-amber-300 rounded font-semibold">중요</span>
                  )}
                </span>
                <span>{t.claim.status === "claimed" ? "수령완료" : "미수령"}</span>
              </div>
              <div className="flex gap-2 pt-1 text-xs">
                <button onClick={() => onSelectTicket(t.id)} className="flex-1 py-1.5 border border-stone-300 rounded font-medium">상세/수령</button>
                {admin.role === "super_admin" && (
                  <button onClick={() => handleResetTicketData(t)} className="px-3 py-1.5 border border-blue-300 text-blue-800 rounded font-medium">
                    내부 초기화
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="text-xs text-stone-500">전체 {total}건 표시 중 (페이지 구분 없이 전체 스크롤)</div>
    </div>
  );
}
