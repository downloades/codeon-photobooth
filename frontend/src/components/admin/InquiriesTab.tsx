import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { CheckCircle2, Clock, Mail, Search, Send, Settings, Ticket as TicketIcon, X } from "lucide-react";
import { apiFetch, ApiError } from "../../api/client";
import { useFeedback } from "../ui/FeedbackProvider";
import AdminSectionHeader from "./AdminSectionHeader";
import EmailSplitInput from "../ui/EmailSplitInput";
import { createBackdropClickHandler, handleBackdropPointerDown } from "../../utils/modalBackdrop";

interface InquiryAttachment {
  filename: string;
  original_name: string;
  size: number;
  url: string;
}

interface InquiryMessageItem {
  id: number;
  sender_type: "student" | "admin";
  sender_name: string;
  body: string;
  attachments: InquiryAttachment[];
  created_at: string;
}

interface InquiryItem {
  id: number;
  inquiry_no: string;
  category: string;
  name: string;
  student_id: string;
  phone: string;
  email: string;
  title: string;
  status: "pending" | "answered" | "closed";
  last_admin_reply_at: string | null;
  created_at: string;
  updated_at: string;
  messages: InquiryMessageItem[];
}

interface RelatedTicket {
  ticket_id: number;
  management_no: string;
  display_queue_no: string | null;
  capture_status: string;
  recipient_name: string;
  phone_last4: string;
}

const CATEGORY_LABELS: Record<string, string> = {
  photo_lookup: "사진 미조회",
  wrong_photo: "타인 사진",
  print_issue: "인화·수령",
  etc: "기타",
};

const STATUS_META: Record<string, { label: string; cls: string }> = {
  pending: { label: "답변 대기", cls: "bg-amber-50 text-amber-800 border-amber-200" },
  answered: { label: "답변 완료", cls: "bg-emerald-50 text-emerald-800 border-emerald-200" },
  closed: { label: "종료", cls: "bg-stone-100 text-stone-600 border-stone-200" },
};

export default function InquiriesTab({
  onSelectTicket,
  onUnreadCountChange,
}: {
  onSelectTicket?: (ticketId: number) => void;
  onUnreadCountChange?: (count: number) => void;
}) {
  const { toast } = useFeedback();
  const [statusFilter, setStatusFilter] = useState<"all" | "pending" | "answered">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [items, setItems] = useState<InquiryItem[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [pendingCount, setPendingCount] = useState(0);
  const [answeredCount, setAnsweredCount] = useState(0);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [relatedTickets, setRelatedTickets] = useState<RelatedTicket[]>([]);
  const [replyBody, setReplyBody] = useState("");
  const [sendEmail, setSendEmail] = useState(true);
  const [replying, setReplying] = useState(false);
  const [zoomUrl, setZoomUrl] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [showNotifyModal, setShowNotifyModal] = useState(false);
  const [notifyEmails, setNotifyEmails] = useState<[string, string]>(["", ""]);
  const [adminEmailSubject, setAdminEmailSubject] = useState("");
  const [adminEmailBody, setAdminEmailBody] = useState("");
  const [replyEmailSubject, setReplyEmailSubject] = useState("");
  const [replyEmailBody, setReplyEmailBody] = useState("");
  const [savingNotify, setSavingNotify] = useState(false);

  const DEFAULT_ADMIN_SUBJECT = "[{club_name} 관리자] {kind_tag} 도착 ({inquiry_no} · {student_id} {student_name})";
  const DEFAULT_ADMIN_BODY =
    "[{kind_tag} 알림]\n\n문의 번호: {inquiry_no}\n문의 유형: {category_label}\n작성자: {student_name} ({student_id})\n학생 이메일: {student_email}\n제목: {inquiry_title}\n\n[내용]\n{message_body}\n\n관리자 페이지에서 답변하기:\n{admin_url}";
  const DEFAULT_REPLY_SUBJECT = "[{club_name} 포토부스] {inquiry_no} 문의에 답변이 도착했습니다";
  const DEFAULT_REPLY_BODY =
    "{student_name}님, 안녕하세요.\n{club_name} 포토부스 운영진입니다.\n\n접수해 주신 1:1 문의에 운영진 답변이 등록되어 안내드립니다.\n\n[문의 정보]\n- 문의 번호: {inquiry_no}\n- 문의 제목: {inquiry_title}\n\n[운영진 답변 내용]\n{reply_body}\n\n추가로 궁금한 점이나 해결되지 않은 부분이 있다면 아래 링크에 접속해 기존 문의 내역에서 추가 문의를 남겨주세요.\n(다른 기기에서도 이름·학번·전화번호로 내 문의를 다시 조회할 수 있습니다.)\n\n전체 대화 확인 및 추가 문의하기:\n{inquiry_url}";

  const ADMIN_VARS: [string, string][] = [
    ["{club_name}", "동아리명"],
    ["{kind_tag}", "새/추가 문의"],
    ["{inquiry_no}", "문의번호"],
    ["{category_label}", "문의유형"],
    ["{student_name}", "학생이름"],
    ["{student_id}", "학번"],
    ["{student_email}", "학생이메일"],
    ["{inquiry_title}", "문의제목"],
    ["{message_body}", "문의내용"],
    ["{admin_url}", "관리자링크"],
  ];

  const REPLY_VARS: [string, string][] = [
    ["{club_name}", "동아리명"],
    ["{student_name}", "학생이름"],
    ["{inquiry_no}", "문의번호"],
    ["{inquiry_title}", "문의제목"],
    ["{reply_body}", "답변내용"],
    ["{inquiry_url}", "문의페이지링크"],
  ];

  const SAMPLE_CONTEXT: Record<string, string> = {
    club_name: "코드온",
    kind_tag: "새 1:1 문의",
    inquiry_no: "INQ-20261230-001",
    category_label: "사진 미조회",
    student_name: "홍길동",
    student_id: "10305",
    student_email: "student@gmail.com",
    inquiry_title: "방금 찍었는데 사진이 안 보여요",
    message_body: "12시 10분쯤 찍었는데 조회가 안 됩니다.",
    admin_url: "https://photo.cdoeroom.cloud/admin",
    reply_body: "확인 후 사진 연결을 완료했습니다! 다시 조회해 보세요.",
    inquiry_url: "https://photo.cdoeroom.cloud/inquiry",
  };

  const renderPreview = (tpl: string) =>
    tpl.replace(/\{([a-zA-Z0-9_]+)\}/g, (full, key) => SAMPLE_CONTEXT[key] ?? full);

  const openNotifySettings = async () => {
    try {
      const cfg = await apiFetch<{
        admin_notify_emails?: string[];
        inquiry_admin_email_subject?: string;
        inquiry_admin_email_body?: string;
        inquiry_reply_email_subject?: string;
        inquiry_reply_email_body?: string;
      }>("/api/admin/settings");
      const arr = Array.isArray(cfg.admin_notify_emails) ? cfg.admin_notify_emails : [];
      setNotifyEmails([arr[0] || "", arr[1] || ""]);
      setAdminEmailSubject(cfg.inquiry_admin_email_subject || DEFAULT_ADMIN_SUBJECT);
      setAdminEmailBody(cfg.inquiry_admin_email_body || DEFAULT_ADMIN_BODY);
      setReplyEmailSubject(cfg.inquiry_reply_email_subject || DEFAULT_REPLY_SUBJECT);
      setReplyEmailBody(cfg.inquiry_reply_email_body || DEFAULT_REPLY_BODY);
      setShowNotifyModal(true);
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "알림 설정을 불러오지 못했습니다.", "error");
    }
  };

  const saveNotifySettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const primary = notifyEmails[0].trim();
    if (!primary) {
      toast("알림 이메일 1은 필수 입력 항목입니다.", "error");
      return;
    }
    const list = notifyEmails.map((x) => x.trim()).filter(Boolean);
    for (const em of list) {
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) {
        toast(`올바른 이메일 형식이 아닙니다: ${em}`, "error");
        return;
      }
    }
    setSavingNotify(true);
    try {
      await apiFetch("/api/admin/settings", {
        method: "PUT",
        body: JSON.stringify({
          admin_notify_emails: list,
          inquiry_admin_email_subject: adminEmailSubject.trim() || DEFAULT_ADMIN_SUBJECT,
          inquiry_admin_email_body: adminEmailBody.trim() || DEFAULT_ADMIN_BODY,
          inquiry_reply_email_subject: replyEmailSubject.trim() || DEFAULT_REPLY_SUBJECT,
          inquiry_reply_email_body: replyEmailBody.trim() || DEFAULT_REPLY_BODY,
        }),
      });
      toast("이메일 및 알림 설정이 저장되었습니다.", "success");
      setShowNotifyModal(false);
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "저장 실패 (총괄 관리자만 변경 가능)", "error");
    } finally {
      setSavingNotify(false);
    }
  };

  const loadList = useCallback(async () => {
    try {
      const res = await apiFetch<{
        total_count?: number;
        pending_count: number;
        answered_count?: number;
        items: InquiryItem[];
      }>(`/api/admin/inquiries?status=${statusFilter}`);
      setItems(res.items);
      setTotalCount(res.total_count ?? res.items.length);
      setPendingCount(res.pending_count);
      setAnsweredCount(res.answered_count ?? res.items.filter((x) => x.status === "answered").length);
      onUnreadCountChange?.(res.pending_count);
      setLastUpdated(new Date());
      setSelectedId((prev) => (prev && res.items.some((x) => x.id === prev) ? prev : null));
    } catch {
      // ignore transient polling error
    }
  }, [statusFilter, onUnreadCountChange]);

  useEffect(() => {
    loadList();
    const t = window.setInterval(() => {
      if (document.visibilityState === "visible") loadList();
    }, 3000);
    return () => window.clearInterval(t);
  }, [loadList]);

  useEffect(() => {
    if (!selectedId) {
      setRelatedTickets([]);
      return;
    }
    apiFetch<{ inquiry: InquiryItem; related_tickets: RelatedTicket[] }>(
      `/api/admin/inquiries/${selectedId}`,
    )
      .then((res) => {
        setRelatedTickets(res.related_tickets || []);
      })
      .catch(() => setRelatedTickets([]));
  }, [selectedId]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (inq) =>
        inq.inquiry_no.toLowerCase().includes(q) ||
        inq.title.toLowerCase().includes(q) ||
        inq.name.toLowerCase().includes(q) ||
        inq.student_id.toLowerCase().includes(q) ||
        inq.phone.toLowerCase().includes(q) ||
        inq.email.toLowerCase().includes(q),
    );
  }, [items, searchQuery]);

  const selected = filteredItems.find((i) => i.id === selectedId) ?? items.find((i) => i.id === selectedId) ?? null;

  const handleReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected || !replyBody.trim() || replying) return;
    setReplying(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        email_sent: boolean;
        email_message: string;
        inquiry: InquiryItem;
      }>(`/api/admin/inquiries/${selected.id}/reply`, {
        method: "POST",
        body: JSON.stringify({ body: replyBody.trim(), send_email: sendEmail }),
      });
      setReplyBody("");
      toast(
        res.email_sent
          ? "답변을 등록하고 학생 이메일로 발송했습니다."
          : `답변이 등록되었습니다. (${res.email_message})`,
        "success",
      );
      await loadList();
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "답변 등록 실패", "error");
    } finally {
      setReplying(false);
    }
  };

  const handleStatusChange = async (nextStatus: "pending" | "answered" | "closed") => {
    if (!selected) return;
    try {
      await apiFetch(`/api/admin/inquiries/${selected.id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status: nextStatus }),
      });
      toast("문의 상태를 변경했습니다.", "success");
      await loadList();
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "상태 변경 실패", "error");
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <AdminSectionHeader
          title="문의 내역 (/inquiry)"
          description="학생들이 /share 및 /inquiry에서 남긴 1:1 문의를 확인하고 답변(이메일 알림 포함)을 보냅니다."
          lastUpdated={lastUpdated}
          intervalLabel="3초"
        />
        <button
          type="button"
          onClick={openNotifySettings}
          className="px-3.5 py-2 border border-stone-300 bg-white hover:bg-stone-50 rounded-lg text-xs font-semibold flex items-center gap-1.5 shrink-0"
        >
          <Settings className="w-3.5 h-3.5" /> 이메일 · 알림 설정
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[360px_1fr] gap-6">
        {/* Left: Search & List (matching 촬영 · 수령 관리) */}
        <div className="bg-white border border-stone-200 rounded-xl p-4 space-y-3 h-fit">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-bold text-base shrink-0">문의 검색</h2>
            <select
              aria-label="문의 상태 필터"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
              className="px-2.5 py-1.5 border border-stone-300 rounded-lg text-xs font-semibold bg-white text-stone-700"
            >
              <option value="all">전체 ({totalCount})</option>
              <option value="pending">답변 대기 ({pendingCount})</option>
              <option value="answered">답변 완료 ({answeredCount})</option>
            </select>
          </div>
          <div className="relative">
            <Search className="w-4 h-4 absolute left-3 top-2.5 text-stone-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="문의번호, 제목, 이름, 학번..."
              className="w-full pl-9 pr-3 py-2 border border-stone-300 rounded-lg text-sm"
            />
          </div>
          <div className="divide-y divide-stone-100 max-h-[65vh] overflow-y-auto">
            {filteredItems.length === 0 ? (
              <div className="py-8 text-center text-xs text-stone-400">
                해당 조건의 문의가 없습니다.
              </div>
            ) : (
              filteredItems.map((inq) => {
                const meta = STATUS_META[inq.status] ?? STATUS_META.pending;
                const isSelected = selected?.id === inq.id;
                return (
                  <button
                    key={inq.id}
                    type="button"
                    onClick={() => setSelectedId(inq.id)}
                    className={`w-full text-left p-3 hover:bg-stone-50 transition ${
                      isSelected ? "bg-stone-100" : ""
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-sm truncate">
                        {inq.inquiry_no} · {inq.title}
                      </span>
                      <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border shrink-0 ${meta.cls}`}>
                        {meta.label}
                      </span>
                    </div>
                    <div className="text-xs text-stone-500 mt-0.5 flex justify-between items-center gap-2">
                      <span>
                        {inq.name} ({inq.student_id})
                      </span>
                      <span className="shrink-0">
                        {CATEGORY_LABELS[inq.category] || inq.category}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Right: Detail or Empty Prompt */}
        {!selected ? (
          <div className="bg-white border border-stone-200 rounded-xl p-12 text-center text-sm text-stone-400 h-fit">
            왼쪽 목록에서 문의를 선택하거나 문의번호·제목·이름·학번으로 검색하세요.
          </div>
        ) : (
          <div className="bg-white border border-stone-200 rounded-xl p-5 space-y-4">
              <div className="pb-3 border-b border-stone-100 flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 text-xs text-stone-500">
                    <span className="font-mono font-bold text-stone-700">{selected.inquiry_no}</span>
                    <span>·</span>
                    <span>{CATEGORY_LABELS[selected.category] || selected.category}</span>
                  </div>
                  <h3 className="text-lg font-bold mt-1">{selected.title}</h3>
                  <div className="text-xs text-stone-600 mt-1 space-y-0.5">
                    <div>
                      작성자: <strong>{selected.name}</strong> ({selected.student_id}) · 전화: {selected.phone}
                    </div>
                    <div className="flex items-center gap-1 text-stone-500">
                      <Mail className="w-3.5 h-3.5" /> {selected.email}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5 text-xs">
                  {(["pending", "answered"] as const).map((st) => (
                    <button
                      key={st}
                      type="button"
                      disabled={selected.status === st}
                      onClick={() => handleStatusChange(st)}
                      className={`px-2.5 py-1 rounded-lg border font-semibold disabled:opacity-40 ${
                        selected.status === st
                          ? "bg-stone-900 text-white border-stone-900"
                          : "border-stone-300 hover:bg-stone-50"
                      }`}
                    >
                      {STATUS_META[st].label}
                    </button>
                  ))}
                </div>
              </div>

              {relatedTickets.length > 0 && (
                <div className="p-3 rounded-lg bg-stone-50 border border-stone-200 text-xs space-y-1.5">
                  <div className="font-bold text-stone-700 flex items-center gap-1.5">
                    <TicketIcon className="w-3.5 h-3.5" /> 같은 학번({selected.student_id})으로 조회된 티켓
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {relatedTickets.map((rt) => (
                      <button
                        key={rt.ticket_id}
                        type="button"
                        onClick={() => onSelectTicket?.(rt.ticket_id)}
                        className="px-2.5 py-1 rounded border border-stone-300 bg-white hover:bg-stone-100 font-medium"
                      >
                        {rt.management_no} ({rt.recipient_name} · 뒷자리 {rt.phone_last4})
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-3">
                {selected.messages.map((m) => (
                  <div
                    key={m.id}
                    className={`p-4 rounded-xl border text-sm space-y-2 ${
                      m.sender_type === "admin"
                        ? "bg-emerald-50/60 border-emerald-200"
                        : "bg-stone-50 border-stone-200"
                    }`}
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-stone-900 flex items-center gap-1">
                        {m.sender_type === "admin" ? (
                          <>
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" /> RE: {m.sender_name}
                          </>
                        ) : (
                          <>
                            <Clock className="w-3.5 h-3.5 text-stone-500" /> {m.sender_name}
                          </>
                        )}
                      </span>
                      <span className="text-stone-400">
                        {new Date(m.created_at).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })}
                      </span>
                    </div>
                    <p className="whitespace-pre-wrap text-stone-800 leading-relaxed">{m.body}</p>
                    {m.attachments && m.attachments.length > 0 && (
                      <div className="flex flex-wrap gap-2 pt-1">
                        {m.attachments.map((att) =>
                          /\.(png|jpe?g|webp)$/i.test(att.filename) ? (
                            <button
                              key={att.filename}
                              type="button"
                              onClick={() => setZoomUrl(att.url)}
                              className="border border-stone-200 rounded-lg overflow-hidden bg-white hover:opacity-90"
                            >
                              <img src={att.url} alt={att.original_name} className="w-24 h-24 object-cover" />
                            </button>
                          ) : (
                            <a
                              key={att.filename}
                              href={att.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              download={att.original_name}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-stone-300 bg-white hover:bg-stone-50 text-xs font-semibold text-stone-800"
                            >
                              <span>{att.original_name}</span>
                            </a>
                          ),
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>

              <form onSubmit={handleReply} className="pt-3 border-t border-stone-100 space-y-3">
                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-stone-600">RE: 관리자 답변 작성</span>
                  <textarea
                    rows={4}
                    required
                    maxLength={2000}
                    value={replyBody}
                    onChange={(e) => setReplyBody(e.target.value)}
                    placeholder="학생에게 전달할 답변 내용을 입력하세요."
                    className="w-full px-3 py-2 border border-stone-300 rounded-lg text-sm resize-y"
                  />
                </label>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-2 text-xs text-stone-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={sendEmail}
                      onChange={(e) => setSendEmail(e.target.checked)}
                    />
                    <span>답변 등록 시 학생 이메일({selected.email})로 알림 발송</span>
                  </label>
                  <button
                    type="submit"
                    disabled={replying}
                    className="px-4 py-2 bg-stone-900 text-white rounded-lg text-xs font-bold hover:bg-stone-800 disabled:opacity-50 flex items-center gap-1.5"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{replying ? "전송 중..." : "RE: 답장 보내기"}</span>
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>

      {zoomUrl && (
        <div
          onPointerDown={handleBackdropPointerDown}
          onClick={createBackdropClickHandler(() => setZoomUrl(null))}
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
        >
          <div className="max-w-2xl w-full bg-white rounded-xl overflow-hidden shadow-2xl">
            <div className="px-4 py-3 border-b border-stone-200 flex items-center justify-between">
              <span className="font-bold text-sm">첨부 이미지</span>
              <button
                type="button"
                onClick={() => setZoomUrl(null)}
                className="text-xs px-2.5 py-1.5 border border-stone-300 rounded-lg hover:bg-stone-50"
              >
                닫기
              </button>
            </div>
            <div className="p-4 bg-stone-950 flex items-center justify-center max-h-[80dvh]">
              <img src={zoomUrl} alt="첨부 이미지" className="max-h-[74dvh] w-auto object-contain rounded" />
            </div>
          </div>
        </div>
      )}

      {showNotifyModal && createPortal(
        <div
          onPointerDown={handleBackdropPointerDown}
          onClick={createBackdropClickHandler(() => setShowNotifyModal(false))}
          className="fixed inset-0 w-screen h-dvh z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto"
        >
          <form onSubmit={saveNotifySettings} className="my-auto w-full max-w-3xl max-h-[90dvh] flex flex-col overflow-hidden bg-white border border-stone-200 rounded-xl shadow-xl">
            <div className="flex items-center justify-between px-6 py-4 border-b border-stone-200 shrink-0">
              <h3 className="font-bold text-base flex items-center gap-2">
                <Mail className="w-4 h-4" /> 이메일 · 알림 설정
              </h3>
              <button
                type="button"
                onClick={() => setShowNotifyModal(false)}
                className="text-stone-400 hover:text-stone-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-6 space-y-5">
            <p className="text-xs text-stone-500 leading-relaxed">
              관리자 알림 수신 이메일(최대 2개, 최소 1개 필수)과 발송 메일 제목·본문 양식을 직접 수정할 수 있습니다. (Gmail SMTP 설정 필요)
              <span className="block mt-1 text-[11px]">
                <span className="text-red-500 font-semibold">*</span> 표시는 필수 입력 항목입니다.
              </span>
            </p>
            <div className="space-y-3 border border-stone-200 rounded-lg p-3.5 bg-stone-50/50">
              <div className="text-xs font-bold text-stone-800">1. 관리자 알림 받을 이메일 (최대 2개 · 1개 필수)</div>
              <div className="space-y-1">
                <span className="block text-xs font-semibold text-stone-600">
                  알림 이메일 1 <span className="text-red-500">*</span>
                </span>
                <EmailSplitInput
                  value={notifyEmails[0]}
                  onChange={(v) => setNotifyEmails([v, notifyEmails[1]])}
                />
              </div>
              <div className="space-y-1">
                <span className="block text-xs font-semibold text-stone-600">알림 이메일 2 (선택)</span>
                <EmailSplitInput
                  value={notifyEmails[1]}
                  onChange={(v) => setNotifyEmails([notifyEmails[0], v])}
                />
              </div>
            </div>

            <div className="space-y-3 border border-stone-200 rounded-lg p-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <span className="text-xs font-bold text-stone-800">2. 관리자 알림 메일 양식 (/admin 수신용)</span>
                  <p className="text-[11px] text-stone-500 mt-0.5">
                    학생이 문의를 남길 때 관리자에게 오는 메일입니다. 아래 변수 버튼을 누르면 본문 끝에 자동 추가됩니다.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setAdminEmailSubject(DEFAULT_ADMIN_SUBJECT);
                    setAdminEmailBody(DEFAULT_ADMIN_BODY);
                  }}
                  className="text-[11px] px-2.5 py-1 border border-stone-300 rounded hover:bg-stone-50 font-semibold text-stone-600 shrink-0"
                >
                  기본값 복원
                </button>
              </div>
              <div className="space-y-1">
                <span className="block text-[11px] font-semibold text-stone-600">메일 제목</span>
                <input
                  type="text"
                  value={adminEmailSubject}
                  onChange={(e) => setAdminEmailSubject(e.target.value)}
                  placeholder="메일 제목"
                  className="w-full px-3 py-2 border border-stone-300 rounded-lg text-xs"
                />
              </div>
              <div className="space-y-1">
                <span className="block text-[11px] font-semibold text-stone-600">메일 본문</span>
                <textarea
                  rows={6}
                  value={adminEmailBody}
                  onChange={(e) => setAdminEmailBody(e.target.value)}
                  placeholder="메일 본문"
                  className="w-full px-3 py-2 border border-stone-300 rounded-lg text-xs font-mono leading-relaxed resize-y"
                />
              </div>
              <div className="flex flex-wrap gap-1.5">
                {ADMIN_VARS.map(([token, label]) => (
                  <button
                    key={token}
                    type="button"
                    onClick={() => setAdminEmailBody((prev) => (prev ? `${prev}\n${token}` : token))}
                    className="px-2 py-0.5 rounded bg-stone-100 hover:bg-stone-200 border border-stone-200 text-[11px] text-stone-700"
                  >
                    <span className="font-semibold">{label}</span>{" "}
                    <span className="font-mono text-stone-500">{token}</span>
                  </button>
                ))}
              </div>
              <div className="rounded-lg bg-stone-50 border border-stone-200 p-3 space-y-1.5">
                <div className="text-[11px] font-bold text-stone-600">실제 발송 미리보기 (예시)</div>
                <div className="text-xs font-bold text-stone-900">
                  제목: {renderPreview(adminEmailSubject || DEFAULT_ADMIN_SUBJECT)}
                </div>
                <pre className="text-[11px] text-stone-700 whitespace-pre-wrap font-sans leading-relaxed">
                  {renderPreview(adminEmailBody || DEFAULT_ADMIN_BODY)}
                </pre>
              </div>
            </div>

            <div className="space-y-3 border border-stone-200 rounded-lg p-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <span className="text-xs font-bold text-stone-800">3. 학생 답변 알림 메일 양식 (/inquiry 발송용)</span>
                  <p className="text-[11px] text-stone-500 mt-0.5">
                    관리자가 답변을 등록할 때 학생 이메일로 발송되는 메일입니다. 변수 버튼을 누르면 본문에 추가됩니다.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setReplyEmailSubject(DEFAULT_REPLY_SUBJECT);
                    setReplyEmailBody(DEFAULT_REPLY_BODY);
                  }}
                  className="text-[11px] px-2.5 py-1 border border-stone-300 rounded hover:bg-stone-50 font-semibold text-stone-600 shrink-0"
                >
                  기본값 복원
                </button>
              </div>
              <div className="space-y-1">
                <span className="block text-[11px] font-semibold text-stone-600">메일 제목</span>
                <input
                  type="text"
                  value={replyEmailSubject}
                  onChange={(e) => setReplyEmailSubject(e.target.value)}
                  placeholder="메일 제목"
                  className="w-full px-3 py-2 border border-stone-300 rounded-lg text-xs"
                />
              </div>
              <div className="space-y-1">
                <span className="block text-[11px] font-semibold text-stone-600">메일 본문</span>
                <textarea
                  rows={6}
                  value={replyEmailBody}
                  onChange={(e) => setReplyEmailBody(e.target.value)}
                  placeholder="메일 본문"
                  className="w-full px-3 py-2 border border-stone-300 rounded-lg text-xs font-mono leading-relaxed resize-y"
                />
              </div>
              <div className="flex flex-wrap gap-1.5">
                {REPLY_VARS.map(([token, label]) => (
                  <button
                    key={token}
                    type="button"
                    onClick={() => setReplyEmailBody((prev) => (prev ? `${prev}\n${token}` : token))}
                    className="px-2 py-0.5 rounded bg-stone-100 hover:bg-stone-200 border border-stone-200 text-[11px] text-stone-700"
                  >
                    <span className="font-semibold">{label}</span>{" "}
                    <span className="font-mono text-stone-500">{token}</span>
                  </button>
                ))}
              </div>
              <div className="rounded-lg bg-stone-50 border border-stone-200 p-3 space-y-1.5">
                <div className="text-[11px] font-bold text-stone-600">실제 발송 미리보기 (예시)</div>
                <div className="text-xs font-bold text-stone-900">
                  제목: {renderPreview(replyEmailSubject || DEFAULT_REPLY_SUBJECT)}
                </div>
                <pre className="text-[11px] text-stone-700 whitespace-pre-wrap font-sans leading-relaxed">
                  {renderPreview(replyEmailBody || DEFAULT_REPLY_BODY)}
                </pre>
              </div>
            </div>

            </div>

            <div className="flex gap-2 px-6 py-4 border-t border-stone-200 bg-stone-50/60 shrink-0">
              <button
                type="button"
                onClick={() => setShowNotifyModal(false)}
                className="flex-1 py-2 bg-white border border-stone-300 rounded-lg text-sm font-semibold hover:bg-stone-50"
              >
                취소
              </button>
              <button
                type="submit"
                disabled={savingNotify}
                className="flex-1 py-2 bg-stone-900 text-white rounded-lg text-sm font-semibold hover:bg-stone-800 disabled:opacity-50"
              >
                {savingNotify ? "저장 중..." : "설정 저장"}
              </button>
            </div>
          </form>
        </div>,
        document.body,
      )}
    </div>
  );
}
