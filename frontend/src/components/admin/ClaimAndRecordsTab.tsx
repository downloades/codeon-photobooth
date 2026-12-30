import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, Download, Eye, Flag, Lock, PhoneCall, Search, Trash2 } from "lucide-react";
import { apiFetch, ApiError } from "../../api/client";
import { useFeedback } from "../ui/FeedbackProvider";
import AdminSectionHeader from "./AdminSectionHeader";
import { AdminUser, TicketRow } from "./AdminTypes";
import { createBackdropClickHandler, handleBackdropPointerDown } from "../../utils/modalBackdrop";
import { formatRetentionDday } from "../../utils/retentionDday";

interface CapturedPhotoRow {
  id: number;
  attempt_no: number;
  slot_index: number;
  is_selected: boolean;
  url: string;
}

interface TicketDetail extends TicketRow {
  notes: { id: number; content: string; is_important: boolean; created_at: string }[];
  contacts: { id: number; contact_status: string; note: string | null; created_at: string }[];
  captured_photos?: CapturedPhotoRow[];
}

export default function ClaimAndRecordsTab({
  admin,
  selectedTicketId,
  onSelectTicket,
}: {
  admin: AdminUser;
  selectedTicketId: number | null;
  onSelectTicket: (id: number | null) => void;
}) {
  const { toast, webConfirm, webPrompt } = useFeedback();
  const [q, setQ] = useState("");
  const [statusFilter, setStatusFilter] = useState<
    "all" | "claimable" | "printing" | "claimed" | "capturing" | "pending" | "flagged"
  >("all");
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [results, setResults] = useState<TicketRow[]>([]);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [detail, setDetail] = useState<TicketDetail | null>(null);
  const [unmaskedPii, setUnmaskedPii] = useState<{ name: string; student_id: string; phone: string } | null>(null);
  const [editingRec, setEditingRec] = useState(false);
  const [recFormName, setRecFormName] = useState("");
  const [recFormSid, setRecFormSid] = useState("");
  const [recFormPhone, setRecFormPhone] = useState("");
  const [savingRec, setSavingRec] = useState(false);
  const [claimCopies, setClaimCopies] = useState(1);
  const [noteInput, setNoteInput] = useState("");
  const [contactStatus, setContactStatus] = useState("contacted");
  const [contactNote, setContactNote] = useState("");
  const [zoomPhoto, setZoomPhoto] = useState<{ url: string; title: string; filename: string } | null>(null);

  const downloadImage = async (url: string, filename: string) => {
    try {
      const res = await fetch(url, { credentials: "include" });
      if (!res.ok) throw new Error("다운로드 실패");
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objUrl;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(objUrl);
    } catch {
      toast("사진 다운로드에 실패했습니다.", "error");
    }
  };

  const searchTickets = useCallback(async () => {
    const params = new URLSearchParams({ page: "1", page_size: "300", sort: "management_no" });
    if (q.trim()) params.set("q", q.trim());
    const res = await apiFetch<{ items: TicketRow[] }>(`/api/admin/tickets?${params}`);
    setResults(res.items);
    setLastUpdated(new Date());
  }, [q]);

  const loadDetail = useCallback(async (id: number) => {
    const d = await apiFetch<TicketDetail>(`/api/admin/tickets/${id}`);
    setDetail(d);
    setUnmaskedPii(null);
    setEditingRec(false);
    setClaimCopies(d.claim.deliverable_copies > 0 ? d.claim.deliverable_copies : 0);
  }, []);

  useEffect(() => {
    searchTickets();
    const t = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        searchTickets();
        if (detail?.id) {
          apiFetch<TicketDetail>(`/api/admin/tickets/${detail.id}`)
            .then((d) => setDetail(d))
            .catch(() => {});
        }
      }
    }, 2000);
    return () => window.clearInterval(t);
  }, [searchTickets, detail?.id]);

  useEffect(() => {
    if (selectedTicketId) {
      loadDetail(selectedTicketId);
    }
  }, [selectedTicketId, loadDetail]);

  const handleViewPii = async () => {
    if (!detail) return;
    const pw = await webPrompt("개인정보 원문 조회를 위해 총괄 관리자 비밀번호를 입력하세요:", "", "비밀번호 재인증", true);
    if (!pw) return;
    try {
      await apiFetch("/api/auth/reauth", { method: "POST", body: JSON.stringify({ password: pw }) });
      const pii = await apiFetch<{ name: string; student_id: string; phone: string }>(`/api/admin/tickets/${detail.id}/pii`);
      setUnmaskedPii(pii);
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "재인증 또는 개인정보 조회 실패", "error");
    }
  };

  const handleClaim = async () => {
    if (!detail) return;
    const maxDeliverable = detail.claim.deliverable_copies;
    if (maxDeliverable <= 0) {
      toast("인화 완료가 확인된 전달 가능 매수가 없습니다.", "error");
      return;
    }
    if (claimCopies < 1 || claimCopies > maxDeliverable) {
      toast(`전달 매수는 1매에서 ${maxDeliverable}매 사이여야 합니다.`, "error");
      return;
    }
    try {
      await apiFetch(`/api/admin/tickets/${detail.id}/claim`, {
        method: "POST",
        body: JSON.stringify({ delivered_copies: claimCopies }),
      });
      toast(`${detail.management_no} 수령 처리 완료 (${claimCopies}매)`, "success");
      setQ("");
      setUnmaskedPii(null);
      setDetail(null);
      onSelectTicket(null);
      searchTickets();
      window.setTimeout(() => searchInputRef.current?.focus(), 50);
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "수령 처리 실패", "error");
    }
  };

  const handleAddNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail || !noteInput.trim()) return;
    await apiFetch(`/api/admin/tickets/${detail.id}/notes`, {
      method: "POST",
      body: JSON.stringify({ content: noteInput.trim(), is_important: false }),
    });
    setNoteInput("");
    await Promise.all([loadDetail(detail.id), searchTickets()]);
  };

  const handleToggleImportant = async () => {
    if (!detail) return;
    const nextVal = !detail.is_important;
    try {
      await apiFetch(`/api/admin/tickets/${detail.id}/flags`, {
        method: "PATCH",
        body: JSON.stringify({ is_important: nextVal }),
      });
      setDetail((prev) => (prev ? { ...prev, is_important: nextVal } : prev));
      setResults((prev) => prev.map((r) => (r.id === detail.id ? { ...r, is_important: nextVal } : r)));
      await Promise.all([loadDetail(detail.id), searchTickets()]);
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "상태 변경 실패", "error");
    }
  };

  const handleToggleVoid = async () => {
    if (!detail) return;
    const currentlyVoid = detail.status === "void" || detail.is_lost;
    const nextVoid = !currentlyVoid;
    try {
      if (!nextVoid) {
        const pw = await webPrompt("티켓 무효 상태를 해제하려면 총괄 관리자 비밀번호를 입력하세요:", "", "비밀번호 확인", true);
        if (!pw) return;
        await apiFetch("/api/auth/reauth", { method: "POST", body: JSON.stringify({ password: pw }) });
      }
      await apiFetch(`/api/admin/tickets/${detail.id}/flags`, {
        method: "PATCH",
        body: JSON.stringify({ is_void: nextVoid }),
      });
      const restoredStatus = detail.used_at || detail.capture_status === "completed" ? "used" : "normal";
      const nextStatus = nextVoid ? "void" : restoredStatus;
      setDetail((prev) => (prev ? { ...prev, status: nextStatus, is_lost: false } : prev));
      setResults((prev) =>
        prev.map((r) => (r.id === detail.id ? { ...r, status: nextStatus, is_lost: false } : r))
      );
      toast(nextVoid ? "티켓이 무효 처리되었습니다." : "티켓 무효 상태가 해제되었습니다.", "success");
      await Promise.all([loadDetail(detail.id), searchTickets()]);
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "상태 변경 실패", "error");
    }
  };

  const handleToggleDistribute = async () => {
    if (!detail) return;
    const nextAction = detail.distribution_status === "distributed" ? "undistribute" : "distribute";
    try {
      await apiFetch("/api/admin/tickets/bulk", {
        method: "POST",
        body: JSON.stringify({ ticket_ids: [detail.id], action: nextAction }),
      });
      toast(nextAction === "distribute" ? "배부됨 처리 완료" : "미배부 처리 완료", "success");
      await Promise.all([loadDetail(detail.id), searchTickets()]);
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "배부 상태 변경 실패", "error");
    }
  };

  const handleUpdateTicketFields = async (patch: { status?: string; capture_status?: string; distribution_status?: string }) => {
    if (!detail) return;
    try {
      if (patch.status && patch.status !== "void" && (detail.status === "void" || detail.is_lost)) {
        const pw = await webPrompt("티켓 무효 상태를 해제하려면 총괄 관리자 비밀번호를 입력하세요:", "", "비밀번호 확인", true);
        if (!pw) return;
        await apiFetch("/api/auth/reauth", { method: "POST", body: JSON.stringify({ password: pw }) });
      }
      await apiFetch(`/api/admin/tickets/${detail.id}/flags`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      toast("티켓 상태가 변경되었습니다.", "success");
      await Promise.all([loadDetail(detail.id), searchTickets()]);
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "상태 변경 실패", "error");
    }
  };

  const handleReissueDetail = async () => {
    if (!detail) return;
    const reason = await webPrompt(`${detail.management_no} 재발급 사유를 입력하세요:`, "", "티켓 재발급");
    if (!reason || !reason.trim()) return;
    try {
      const res = await apiFetch<{ management_no: string; is_claim_only: boolean }>(`/api/admin/tickets/${detail.id}/reissue`, {
        method: "POST",
        body: JSON.stringify({ reason: reason.trim() }),
      });
      toast(`재발급 완료: ${res.management_no} (${res.is_claim_only ? "수령 전용" : "촬영 가능"})`, "success");
      await Promise.all([loadDetail(detail.id), searchTickets()]);
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "재발급 실패", "error");
    }
  };

  const handleResetTicketDataDetail = async () => {
    if (!detail) return;
    const ok = await webConfirm(
      `${detail.management_no} (촬영코드: ${detail.capture_code})의 촬영본·개인정보·인화주문·수령기록만 삭제하고\n촬영코드·QR·배부상태는 유지한 채 미사용 상태로 되돌립니다.\n(미인화 예약 인화지는 반환되며, 이미 인화된 수량은 재고에서 유지됩니다)\n계속할까요?`,
      "티켓 내부 데이터 초기화"
    );
    if (!ok) return;
    const pw = await webPrompt("티켓 내부 데이터 초기화를 위해 총괄 관리자 비밀번호를 입력하세요:", "", "비밀번호 재인증", true);
    if (!pw) return;
    try {
      await apiFetch("/api/auth/reauth", { method: "POST", body: JSON.stringify({ password: pw }) });
      await apiFetch(`/api/admin/tickets/${detail.id}/reset`, { method: "POST" });
      toast(`${detail.management_no} 내부 데이터 초기화 완료 (촬영코드 유지)`, "success");
      setUnmaskedPii(null);
      await Promise.all([loadDetail(detail.id), searchTickets()]);
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "티켓 초기화 실패", "error");
    }
  };

  const handlePermanentDeleteDetail = async () => {
    if (!detail) return;
    const ok = await webConfirm(
      `${detail.management_no}의 모든 개인정보·촬영본·최종 사진이 영구 삭제됩니다.\n계속할까요?`,
      "티켓 영구 삭제"
    );
    if (!ok) return;
    const pw = await webPrompt("영구 삭제를 위해 총괄 관리자 비밀번호를 입력하세요:", "", "비밀번호 재인증", true);
    if (!pw) return;
    try {
      await apiFetch("/api/auth/reauth", { method: "POST", body: JSON.stringify({ password: pw }) });
      await apiFetch(`/api/admin/tickets/${detail.id}`, {
        method: "DELETE",
        body: JSON.stringify({ confirm_management_no: detail.management_no }),
      });
      toast(`${detail.management_no} 영구 삭제 완료`, "success");
      setUnmaskedPii(null);
      setDetail(null);
      onSelectTicket(null);
      searchTickets();
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "삭제 실패", "error");
    }
  };

  const handleLogContact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    await apiFetch(`/api/admin/tickets/${detail.id}/contacts`, {
      method: "POST",
      body: JSON.stringify({ contact_status: contactStatus, note: contactNote }),
    });
    setContactNote("");
    loadDetail(detail.id);
  };

  const handleDeleteContact = async (contactId: number) => {
    if (!detail) return;
    const pw = await webPrompt("연락 기록 삭제를 위해 관리자 비밀번호를 입력하세요:", "", "비밀번호 확인", true);
    if (!pw) return;
    try {
      await apiFetch("/api/auth/reauth", { method: "POST", body: JSON.stringify({ password: pw }) });
      await apiFetch(`/api/admin/tickets/${detail.id}/contacts/${contactId}`, { method: "DELETE" });
      toast("연락 기록이 삭제되었습니다.", "success");
      loadDetail(detail.id);
      searchTickets();
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "연락 기록 삭제 실패", "error");
    }
  };

  const handleDeleteNote = async (noteId: number) => {
    if (!detail) return;
    const pw = await webPrompt("운영진 메모 삭제를 위해 관리자 비밀번호를 입력하세요:", "", "비밀번호 확인", true);
    if (!pw) return;
    try {
      await apiFetch("/api/auth/reauth", { method: "POST", body: JSON.stringify({ password: pw }) });
      await apiFetch(`/api/admin/tickets/${detail.id}/notes/${noteId}`, { method: "DELETE" });
      toast("운영진 메모가 삭제되었습니다.", "success");
      loadDetail(detail.id);
      searchTickets();
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "메모 삭제 실패", "error");
    }
  };

  const matchesFilter = useCallback(
    (r: TicketRow, f: typeof statusFilter) => {
      if (f === "all") return true;
      if (f === "claimable") return r.claim.deliverable_copies > 0 && r.claim.status !== "claimed";
      if (f === "claimed") return r.claim.status === "claimed";
      if (f === "printing") {
        return Boolean(r.print_order && ["queued", "preparing", "printing"].includes(r.print_order.status));
      }
      if (f === "capturing") return r.capture_status === "in_progress";
      if (f === "pending") return r.capture_status === "pending" && r.status === "normal";
      if (f === "flagged") {
        return Boolean(
          r.is_important ||
            Boolean(r.has_important_note) ||
            r.status === "void" ||
            r.is_lost ||
            r.has_error ||
            r.print_order?.status === "failed" ||
            r.print_order?.status === "needs_check"
        );
      }
      return true;
    },
    []
  );

  const filterCounts = useMemo(() => {
    return {
      all: results.length,
      claimable: results.filter((r) => matchesFilter(r, "claimable")).length,
      printing: results.filter((r) => matchesFilter(r, "printing")).length,
      claimed: results.filter((r) => matchesFilter(r, "claimed")).length,
      capturing: results.filter((r) => matchesFilter(r, "capturing")).length,
      pending: results.filter((r) => matchesFilter(r, "pending")).length,
      flagged: results.filter((r) => matchesFilter(r, "flagged")).length,
    };
  }, [results, matchesFilter]);

  const filteredResults = useMemo(
    () => results.filter((r) => matchesFilter(r, statusFilter)),
    [results, statusFilter, matchesFilter]
  );

  return (
    <div className="space-y-6">
      <AdminSectionHeader
        title="촬영 · 수령 관리"
        description="관리번호·대기번호·이름·학번으로 티켓을 검색하고 촬영 사진 확인, 수령 처리 및 메모를 관리합니다."
        lastUpdated={lastUpdated}
        intervalLabel="2초"
      />
      <div className="grid grid-cols-1 lg:grid-cols-[360px_1fr] gap-6">
      {/* Left: Fast Search */}
      <div className="bg-white border border-stone-200 rounded-xl p-4 space-y-3 h-fit">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-bold text-base shrink-0">수령 및 촬영 검색</h2>
          <select
            aria-label="상태 필터"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
            className="px-2.5 py-1.5 border border-stone-300 rounded-lg text-xs font-semibold bg-white text-stone-700"
          >
            <option value="all">전체 ({filterCounts.all})</option>
            <option value="claimable">수령 가능 ({filterCounts.claimable})</option>
            <option value="printing">인화 대기·중 ({filterCounts.printing})</option>
            <option value="claimed">수령 완료 ({filterCounts.claimed})</option>
            <option value="capturing">촬영 중 ({filterCounts.capturing})</option>
            <option value="pending">미촬영 ({filterCounts.pending})</option>
            <option value="flagged">중요·무효·오류 ({filterCounts.flagged})</option>
          </select>
        </div>
        <div className="relative">
          <Search className="w-4 h-4 absolute left-3 top-2.5 text-stone-400" />
          <input
            ref={searchInputRef}
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="관리번호(숫자), 대기번호, 이름, 학번..."
            className="w-full pl-9 pr-3 py-2 border border-stone-300 rounded-lg text-sm"
          />
        </div>
        <div className="divide-y divide-stone-100 max-h-[65vh] overflow-y-auto">
          {filteredResults.map((r) => (
            <button
              key={r.id}
              onClick={() => onSelectTicket(r.id)}
              className={`w-full text-left p-3 hover:bg-stone-50 transition ${detail?.id === r.id ? "bg-stone-100" : ""}`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                  <span className="font-bold text-sm">{r.management_no}</span>
                  {(r.status === "void" || r.is_lost) && (
                    <span className="px-1.5 py-0.5 rounded bg-red-50 text-red-700 border border-red-200 text-[10px] font-bold shrink-0">
                      무효
                    </span>
                  )}
                  {(r.is_important || r.has_important_note) && (
                    <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300 text-[10px] font-bold shrink-0">
                      중요
                    </span>
                  )}
                  {r.is_test && (
                    <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200 text-[10px] font-semibold shrink-0">
                      테스트
                    </span>
                  )}
                </div>
                <span className="text-xs font-bold text-stone-700 shrink-0">{r.display_queue_no || "-"}</span>
              </div>
              <div className="text-xs text-stone-500 mt-0.5 flex justify-between items-center gap-2">
                <span className="truncate">
                  {r.recipient_masked
                    ? `${r.recipient_masked.name} (${r.recipient_masked.student_id})`
                    : r.has_final_photo || r.capture_status === "completed"
                    ? "정보 미입력 (촬영완료)"
                    : "미촬영"}
                  {(r.used_at || r.created_at) && (
                    <span className="ml-1.5 text-[11px] text-stone-400">
                      ·{" "}
                      {new Date(r.used_at || r.created_at).toLocaleString("ko-KR", {
                        month: "numeric",
                        day: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  )}
                </span>
                <span className="inline-flex items-center gap-1.5 shrink-0">
                  {(() => {
                    const dday = formatRetentionDday(r.recipient_masked?.retention_until, r.recipient_masked?.pii_deleted);
                    return dday ? (
                      <span className="px-1.5 py-0.5 rounded bg-stone-100 text-stone-600 border border-stone-200 font-mono text-[10px] font-medium">
                        {dday}
                      </span>
                    ) : null;
                  })()}
                  <span className={r.claim.status === "claimed" ? "text-emerald-700 font-semibold" : ""}>
                    {r.claim.status === "claimed" ? "수령완료" : r.claim.status === "partial" ? "부분수령" : "미수령"}
                  </span>
                </span>
              </div>
            </button>
          ))}
          {filteredResults.length === 0 && (
            <div className="p-6 text-center text-xs text-stone-400">해당 조건의 티켓이 없습니다.</div>
          )}
        </div>
      </div>

      {/* Right: Detail & Claim */}
      {detail ? (
        <div className="space-y-5">
          <div className="bg-white border border-stone-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-100 pb-4">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-2xl font-extrabold">{detail.management_no}</h3>
                  {detail.display_queue_no && (
                    <span className="px-2.5 py-0.5 rounded bg-stone-900 text-white text-sm font-bold">{detail.display_queue_no}</span>
                  )}
                  {(detail.status === "void" || detail.is_lost) && (
                    <span className="px-2.5 py-0.5 rounded bg-red-50 text-red-700 border border-red-200 text-xs font-bold">
                      무효
                    </span>
                  )}
                </div>
                <p className="text-xs text-stone-500 mt-1">
                  촬영코드: {detail.capture_code} · 상태:{" "}
                  {detail.status === "normal" ? "정상" : detail.status === "used" ? "사용완료" : "무효"} · 촬영:{" "}
                  {detail.capture_status === "completed"
                    ? "촬영완료"
                    : detail.capture_status === "in_progress"
                    ? "촬영중"
                    : "미촬영"}
                  {(detail.used_at || detail.created_at) && (
                    <> · 촬영일시: {new Date(detail.used_at || detail.created_at).toLocaleString("ko-KR")}</>
                  )}
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5 text-xs">
                <button
                  onClick={handleToggleImportant}
                  className={`px-3 py-1.5 rounded border flex items-center gap-1 ${detail.is_important ? "bg-amber-100 border-amber-400 text-amber-900 font-semibold" : "border-stone-300"}`}
                >
                  <Flag className="w-3.5 h-3.5" /> 중요
                </button>
                <button
                  onClick={handleToggleDistribute}
                  className={`px-3 py-1.5 rounded border ${detail.distribution_status === "distributed" ? "bg-emerald-50 border-emerald-300 text-emerald-800 font-semibold" : "border-stone-300 text-stone-700"}`}
                >
                  {detail.distribution_status === "distributed" ? "배부됨" : "미배부"}
                </button>
                <button
                  onClick={handleToggleVoid}
                  className={`px-3 py-1.5 rounded border ${detail.status === "void" || detail.is_lost ? "bg-red-100 border-red-400 text-red-900 font-semibold" : "border-stone-300"}`}
                >
                  {detail.status === "void" || detail.is_lost ? "티켓 무효됨 (해제)" : "티켓 무효"}
                </button>
                {admin.role === "super_admin" && detail.status !== "void" && (
                  <button
                    onClick={handleReissueDetail}
                    className="px-3 py-1.5 rounded border border-stone-300 hover:bg-stone-50"
                  >
                    재발급
                  </button>
                )}
                {admin.role === "super_admin" && (
                  <>
                    <button
                      onClick={handleResetTicketDataDetail}
                      className="px-3 py-1.5 rounded border border-blue-300 text-blue-800 hover:bg-blue-50 font-semibold"
                      title="촬영코드/QR/배부상태를 유지하고 내부 데이터만 초기화"
                    >
                      내부 초기화
                    </button>
                    <button
                      onClick={handlePermanentDeleteDetail}
                      className="px-2.5 py-1.5 rounded border border-red-300 text-red-700 hover:bg-red-50 flex items-center gap-1"
                      title="영구 삭제"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> 영구 삭제
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Direct Status Controls */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
              <label className="block">
                <span className="text-stone-500 font-semibold block mb-1">티켓 상태</span>
                <select
                  value={detail.status}
                  onChange={(e) => handleUpdateTicketFields({ status: e.target.value })}
                  className="w-full px-2.5 py-1.5 border border-stone-300 rounded-lg bg-white font-medium"
                >
                  <option value="normal">정상 (미사용)</option>
                  <option value="used">사용완료</option>
                  <option value="void">무효</option>
                </select>
              </label>
              <label className="block">
                <span className="text-stone-500 font-semibold block mb-1">촬영 상태</span>
                <select
                  value={detail.capture_status}
                  onChange={(e) => handleUpdateTicketFields({ capture_status: e.target.value })}
                  className="w-full px-2.5 py-1.5 border border-stone-300 rounded-lg bg-white font-medium"
                >
                  <option value="not_started">미촬영</option>
                  <option value="in_progress">촬영중</option>
                  <option value="completed">촬영완료</option>
                  <option value="needs_check">확인필요</option>
                </select>
              </label>
              <label className="block">
                <span className="text-stone-500 font-semibold block mb-1">배부 상태</span>
                <select
                  value={detail.distribution_status}
                  onChange={(e) => handleUpdateTicketFields({ distribution_status: e.target.value })}
                  className="w-full px-2.5 py-1.5 border border-stone-300 rounded-lg bg-white font-medium"
                >
                  <option value="undistributed">미배부</option>
                  <option value="distributed">배부됨</option>
                </select>
              </label>
            </div>

            {/* Recipient PII (Masked by default!) */}
            <div className="p-4 rounded-lg bg-stone-50 border border-stone-200 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-sm space-y-1">
                  <div className="text-xs font-semibold text-stone-500 flex items-center gap-1">
                    <Lock className="w-3.5 h-3.5" /> 대표 수령인 정보 {unmaskedPii ? "(원문 열람 중)" : "(마스킹 보호)"}
                  </div>
                  {unmaskedPii ? (
                    <div className="font-bold text-stone-900">
                      {unmaskedPii.name} · {unmaskedPii.student_id} · {unmaskedPii.phone}
                    </div>
                  ) : detail.recipient_masked ? (
                    <div>
                      {detail.recipient_masked.name} · {detail.recipient_masked.student_id} · {detail.recipient_masked.phone}
                    </div>
                  ) : (
                    <div className="text-stone-400">등록된 수령인 정보 없음</div>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {admin.role === "super_admin" && detail.recipient_masked && !detail.recipient_masked.pii_deleted && !unmaskedPii && (
                    <button onClick={handleViewPii} className="px-3 py-1.5 bg-stone-900 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5">
                      <Eye className="w-3.5 h-3.5" /> 개인정보 보기
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setRecFormName(unmaskedPii?.name || "");
                      setRecFormSid(unmaskedPii?.student_id || "");
                      setRecFormPhone(unmaskedPii?.phone || "");
                      setEditingRec((v) => !v);
                    }}
                    className="px-3 py-1.5 border border-stone-300 bg-white hover:bg-stone-100 rounded-lg text-xs font-semibold"
                  >
                    {detail.recipient_masked ? "수령인 수정" : "수령인 직접 등록"}
                  </button>
                </div>
              </div>
              {editingRec && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!detail) return;
                    setSavingRec(true);
                    try {
                      await apiFetch(`/api/admin/tickets/${detail.id}/recipient`, {
                        method: "PUT",
                        body: JSON.stringify({
                          name: recFormName.trim(),
                          student_id: recFormSid.trim(),
                          phone: recFormPhone.trim(),
                        }),
                      });
                      toast("수령인 정보가 저장되었습니다.", "success");
                      setEditingRec(false);
                      await Promise.all([loadDetail(detail.id), searchTickets()]);
                    } catch (err) {
                      toast(err instanceof ApiError ? err.detail : "수령인 저장 실패", "error");
                    } finally {
                      setSavingRec(false);
                    }
                  }}
                  className="pt-2 border-t border-stone-200 grid grid-cols-1 sm:grid-cols-4 gap-2 text-xs"
                >
                  <input
                    type="text"
                    required
                    value={recFormName}
                    onChange={(e) => setRecFormName(e.target.value)}
                    placeholder="이름 (예: 홍길동)"
                    className="px-2.5 py-1.5 border border-stone-300 rounded bg-white"
                  />
                  <input
                    type="text"
                    required
                    value={recFormSid}
                    onChange={(e) => setRecFormSid(e.target.value)}
                    placeholder="학번 (예: 10305)"
                    className="px-2.5 py-1.5 border border-stone-300 rounded bg-white"
                  />
                  <input
                    type="text"
                    required
                    value={recFormPhone}
                    onChange={(e) => setRecFormPhone(e.target.value)}
                    placeholder="전화번호 (010-0000-0000)"
                    className="px-2.5 py-1.5 border border-stone-300 rounded bg-white"
                  />
                  <div className="flex gap-1.5">
                    <button
                      type="submit"
                      disabled={savingRec}
                      className="flex-1 py-1.5 bg-stone-900 text-white rounded font-semibold disabled:opacity-50"
                    >
                      {savingRec ? "저장 중..." : "저장"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingRec(false)}
                      className="px-2.5 py-1.5 border border-stone-300 bg-white rounded font-semibold"
                    >
                      취소
                    </button>
                  </div>
                </form>
              )}
            </div>

            {/* Photo & Claim */}
            <div className="grid grid-cols-1 md:grid-cols-[200px_1fr] gap-5 items-start">
              <div className="space-y-2">
                <div className="aspect-[2/3] bg-stone-100 border border-stone-200 rounded-lg overflow-hidden flex items-center justify-center">
                  {detail.has_final_photo ? (
                    <img
                      src={`/api/admin/tickets/${detail.id}/photo`}
                      alt="최종 사진"
                      onClick={() =>
                        setZoomPhoto({
                          url: `/api/admin/tickets/${detail.id}/photo`,
                          title: `${detail.management_no} · 완성본 4컷`,
                          filename: `${detail.management_no}_final_4cut.jpg`,
                        })
                      }
                      className="w-full h-full object-contain cursor-pointer hover:opacity-90 transition"
                      title="클릭하여 크게 보기"
                    />
                  ) : (
                    <span className="text-xs text-stone-400">사진 없음</span>
                  )}
                </div>
                {detail.has_final_photo && (
                  <button
                    type="button"
                    onClick={() => downloadImage(`/api/admin/tickets/${detail.id}/photo`, `${detail.management_no}_final_4cut.jpg`)}
                    className="w-full py-1.5 px-2.5 border border-stone-300 rounded-lg text-xs font-semibold text-stone-700 hover:bg-stone-50 flex items-center justify-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" /> 완성본 4컷 다운로드
                  </button>
                )}
              </div>

              <div className="space-y-4">
                <div className="p-4 border border-stone-200 rounded-lg space-y-3">
                  <h4 className="font-bold text-sm flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4" /> 사진 수령 처리
                  </h4>
                  {detail.print_order ? (
                    <>
                      <div className="text-xs text-stone-600 space-y-1">
                        <div>
                          신청: <strong>{detail.print_order.requested_copies}매</strong> · 실물 확인 완료:{" "}
                          <strong>{detail.print_order.confirmed_copies}매</strong> · 이미 전달:{" "}
                          <strong>{detail.claim.delivered_copies}매</strong>
                        </div>
                        <div>
                          현재 전달 가능: <strong className={detail.claim.deliverable_copies > 0 ? "text-emerald-700" : "text-red-700"}>{detail.claim.deliverable_copies}매</strong>
                        </div>
                      </div>
                      {detail.claim.status === "claimed" ? (
                        <p className="text-xs font-semibold text-emerald-700">모든 사진의 수령이 완료되었습니다.</p>
                      ) : detail.claim.deliverable_copies <= 0 ? (
                        <div className="p-2.5 rounded bg-amber-50 border border-amber-200 text-xs text-amber-900">
                          아직 실물 인화 완료가 확인된 매수가 0매이므로 수령 처리할 수 없습니다. 인화 관리에서 출력 확인 후 진행해 주세요.
                        </div>
                      ) : (
                        <div className="flex items-center gap-2">
                          <input
                            type="number"
                            min={1}
                            max={detail.claim.deliverable_copies}
                            value={claimCopies}
                            onChange={(e) => setClaimCopies(Math.max(1, Math.min(detail.claim.deliverable_copies, Number(e.target.value) || 1)))}
                            className="w-20 px-3 py-2 border border-stone-300 rounded-lg text-sm"
                          />
                          <button onClick={handleClaim} className="px-4 py-2 bg-emerald-700 text-white rounded-lg text-sm font-semibold shrink-0 whitespace-nowrap">
                            수령 처리 ({claimCopies}매)
                          </button>
                        </div>
                      )}
                    </>
                  ) : (
                    <p className="text-xs text-stone-500">아직 인화 신청이 완료되지 않았습니다.</p>
                  )}
                </div>

                {/* Contact Log */}
                <form onSubmit={handleLogContact} className="p-4 border border-stone-200 rounded-lg space-y-2">
                  <h4 className="font-bold text-sm flex items-center gap-1.5"><PhoneCall className="w-4 h-4" /> 미수령/오류 연락 기록</h4>
                  <div className="flex gap-2">
                    <select value={contactStatus} onChange={(e) => setContactStatus(e.target.value)} className="px-2.5 py-1.5 border border-stone-300 rounded text-xs">
                      <option value="needed">연락 필요</option>
                      <option value="contacted">연락 완료</option>
                      <option value="unreachable">연락 불가</option>
                      <option value="scheduled">수령 예정</option>
                      <option value="claimed">수령 완료</option>
                    </select>
                    <input type="text" value={contactNote} onChange={(e) => setContactNote(e.target.value)} placeholder="연락 메모" className="flex-1 px-2.5 py-1.5 border border-stone-300 rounded text-xs" />
                    <button type="submit" className="px-3 py-1.5 bg-stone-800 text-white rounded text-xs">저장</button>
                  </div>
                  {detail.contacts.map((c) => (
                    <div key={c.id} className="text-xs text-stone-600 flex items-center justify-between gap-2 py-1 border-b border-stone-100 last:border-0">
                      <span className="min-w-0 break-all">
                        [{c.contact_status}] {c.note} ({new Date(c.created_at).toLocaleString("ko-KR")})
                      </span>
                      <button
                        type="button"
                        onClick={() => handleDeleteContact(c.id)}
                        className="p-1 text-stone-400 hover:text-red-600 hover:bg-red-50 rounded shrink-0"
                        title="연락 기록 삭제"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </form>

                {/* Admin Notes */}
                <form onSubmit={handleAddNote} className="p-4 border border-stone-200 rounded-lg space-y-2.5">
                  <h4 className="font-bold text-sm">운영진 메모</h4>
                  <div className="flex gap-2">
                    <input type="text" value={noteInput} onChange={(e) => setNoteInput(e.target.value)} placeholder="메모 입력..." className="flex-1 px-2.5 py-1.5 border border-stone-300 rounded text-xs" />
                    <button type="submit" className="px-3 py-1.5 bg-stone-900 text-white rounded text-xs font-semibold shrink-0">추가</button>
                  </div>
                  {detail.notes.map((n) => (
                    <div key={n.id} className="text-xs p-2 bg-stone-50 rounded flex items-center justify-between gap-2">
                      <span className="min-w-0 break-all">{n.content}</span>
                      <button
                        type="button"
                        onClick={() => handleDeleteNote(n.id)}
                        className="p-1 text-stone-400 hover:text-red-600 hover:bg-red-50 rounded shrink-0"
                        title="메모 삭제"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </form>
              </div>
            </div>

            {/* Captured Raw Cuts (6-cut etc.) */}
            {detail.captured_photos && detail.captured_photos.length > 0 && (
              <div className="p-4 border border-stone-200 rounded-lg space-y-2.5">
                <div className="flex items-center justify-between">
                  <h4 className="font-bold text-sm">촬영 원본 컷 ({detail.captured_photos.length}컷)</h4>
                  <span className="text-xs text-stone-500">클릭하면 크게 볼 수 있습니다.</span>
                </div>
                <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                  {detail.captured_photos.map((cp) => {
                    const cutFilename = `${detail.management_no}_${cp.attempt_no > 1 ? `try${cp.attempt_no}_` : ""}cut_${cp.slot_index}.jpg`;
                    return (
                      <div
                        key={cp.id}
                        className={`group relative rounded-lg overflow-hidden border text-left transition ${
                          cp.is_selected ? "border-emerald-500 ring-1 ring-emerald-500" : "border-stone-200 hover:border-stone-400"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setZoomPhoto({
                              url: cp.url,
                              title: `${detail.management_no} · ${cp.attempt_no > 1 ? `${cp.attempt_no}차 ` : ""}${cp.slot_index}컷${cp.is_selected ? " (선택됨)" : ""}`,
                              filename: cutFilename,
                            })
                          }
                          className="w-full text-left block"
                        >
                          <div className="aspect-[3/4] bg-stone-100">
                            <img src={cp.url} alt={`${cp.slot_index}컷`} className="w-full h-full object-cover" />
                          </div>
                        </button>
                        <div className="px-1.5 py-1 bg-white text-[11px] font-semibold flex items-center justify-between gap-1">
                          <span className="truncate">
                            {cp.attempt_no > 1 ? `${cp.attempt_no}차 ` : ""}
                            {cp.slot_index}컷{cp.is_selected ? " ✓" : ""}
                          </span>
                          <button
                            type="button"
                            onClick={() => downloadImage(cp.url, cutFilename)}
                            className="p-0.5 rounded text-stone-500 hover:text-stone-900 hover:bg-stone-100 shrink-0"
                            title={`${cp.slot_index}컷 다운로드`}
                          >
                            <Download className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="bg-white border border-stone-200 rounded-xl p-12 text-center text-stone-500 text-sm">
          왼쪽 목록에서 티켓을 선택하거나 관리번호·대기번호로 검색하세요.
        </div>
      )}
      </div>

      {zoomPhoto && (
        <div
          onPointerDown={handleBackdropPointerDown}
          onClick={createBackdropClickHandler(() => setZoomPhoto(null))}
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
        >
          <div className="max-w-2xl w-full bg-white rounded-xl overflow-hidden shadow-2xl">
            <div className="px-4 py-3 border-b border-stone-200 flex items-center justify-between gap-2">
              <span className="font-bold text-sm">{zoomPhoto.title}</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => downloadImage(zoomPhoto.url, zoomPhoto.filename)}
                  className="text-xs px-2.5 py-1 bg-stone-900 text-white rounded hover:bg-stone-800 flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" /> 다운로드
                </button>
                <button type="button" onClick={() => setZoomPhoto(null)} className="text-xs px-2.5 py-1 border border-stone-300 rounded hover:bg-stone-50">
                  닫기
                </button>
              </div>
            </div>
            <div className="p-4 bg-stone-950 flex items-center justify-center max-h-[80dvh]">
              <img src={zoomPhoto.url} alt={zoomPhoto.title} className="max-h-[74dvh] w-auto object-contain rounded" />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
