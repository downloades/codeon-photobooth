import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  ImagePlus,
  Mail,
  MessageSquarePlus,
  Search,
  Send,
  X,
} from "lucide-react";
import { apiFetch, ApiError } from "../api/client";
import { useFeedback } from "../components/ui/FeedbackProvider";
import { validatePhone, validateRecipientName, validateStudentId } from "../utils/recipientValidation";
import { createBackdropClickHandler, handleBackdropPointerDown } from "../utils/modalBackdrop";
import EmailSplitInput from "../components/ui/EmailSplitInput";

type InquiryView = "write" | "list" | "lookup";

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
  student_has_unread: boolean;
  last_admin_reply_at: string | null;
  created_at: string;
  updated_at: string;
  messages: InquiryMessageItem[];
}

interface ShareHeaderInfo {
  school_name: string;
  club_name: string;
  event_name: string;
  site_tab_title?: string;
  brand_en_name?: string;
  brand_ko_title?: string;
}

const CATEGORIES: { value: string; label: string; titlePh: string; bodyPh: string }[] = [
  {
    value: "photo_lookup",
    label: "사진이 조회되지 않아요",
    titlePh: "예: 촬영했는데 내 사진이 조회되지 않아요",
    bodyPh: "촬영한 대략적인 시간, 대표자 이름·학번·전화번호, 티켓 관리번호(아시면) 등을 적어주세요.",
  },
  {
    value: "wrong_photo",
    label: "다른 사람 사진이 나왔어요",
    titlePh: "예: 조회하니 다른 팀 사진이 나와요",
    bodyPh: "본인 학번/이름과 화면에 나온 사진의 관리번호(TK-XXXX)를 적어주시면 빠르게 확인해 드립니다.",
  },
  {
    value: "print_issue",
    label: "인화·수령 관련 문의",
    titlePh: "예: 인화 신청했는데 사진을 못 받았어요",
    bodyPh: "대기번호 또는 티켓 관리번호와 상황을 자세히 적어주세요.",
  },
  {
    value: "etc",
    label: "기타 문의",
    titlePh: "문의 제목을 간단히 입력해 주세요",
    bodyPh: "궁금한 점이나 오류 상황을 자유롭게 적어주세요.",
  },
];

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  pending: { label: "답변 대기", cls: "bg-amber-50 text-amber-800 border-amber-200" },
  answered: { label: "답변 완료", cls: "bg-emerald-50 text-emerald-800 border-emerald-200" },
  closed: { label: "종료", cls: "bg-stone-100 text-stone-600 border-stone-200" },
};

function formatPhoneInput(value: string): string {
  const digits = value.replace(/\D/g, "").slice(0, 11);
  if (digits.length < 4) return digits;
  if (digits.length < 8) return `${digits.slice(0, 3)}-${digits.slice(3)}`;
  return `${digits.slice(0, 3)}-${digits.slice(3, 7)}-${digits.slice(7)}`;
}

function getOrCreateClientUuid(): string {
  const key = "codeon_share_client_uuid";
  try {
    const existing = localStorage.getItem(key);
    if (existing) return existing;
    const generated =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
            const r = (Math.random() * 16) | 0;
            const v = c === "x" ? r : (r & 0x3) | 0x8;
            return v.toString(16);
          });
    localStorage.setItem(key, generated);
    return generated;
  } catch {
    return "unknown";
  }
}

export default function InquiryPage() {
  const { toast, webAlert } = useFeedback();
  const [clientUuid] = useState<string>(() => getOrCreateClientUuid());
  const [headerInfo, setHeaderInfo] = useState<ShareHeaderInfo | null>(null);
  const [view, setView] = useState<InquiryView>("write");
  const [loadingInit, setLoadingInit] = useState(true);
  const [items, setItems] = useState<InquiryItem[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [zoomUrl, setZoomUrl] = useState<string | null>(null);

  // Write form state
  const [category, setCategory] = useState("photo_lookup");
  const [name, setName] = useState("");
  const [studentId, setStudentId] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Cross-device lookup state
  const [lookupName, setLookupName] = useState("");
  const [lookupSid, setLookupSid] = useState("");
  const [lookupPhone, setLookupPhone] = useState("");
  const [lookupBusy, setLookupBusy] = useState(false);
  const [cooldownLeft, setCooldownLeft] = useState(0);
  const [lookupCreds, setLookupCreds] = useState<{ name: string; student_id: string; phone: string } | null>(null);

  // Follow-up reply state
  const [replyBody, setReplyBody] = useState("");
  const [replyFiles, setReplyFiles] = useState<File[]>([]);
  const [replyBusy, setReplyBusy] = useState(false);
  const replyFileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (cooldownLeft <= 0) return;
    const t = window.setInterval(() => {
      setCooldownLeft((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(t);
  }, [cooldownLeft]);

  useEffect(() => {
    apiFetch<ShareHeaderInfo>("/api/share/info").then(setHeaderInfo).catch(() => {});
    apiFetch<{ items: InquiryItem[] }>("/api/inquiry/lookup", {
      method: "POST",
      headers: { "X-Client-UUID": clientUuid },
      body: JSON.stringify({ client_uuid: clientUuid, mark_read: true }),
    })
      .then((res) => {
        if (res.items && res.items.length > 0) {
          setItems(res.items);
          setSelectedId(res.items[0].id);
          setView("list");
        } else {
          setView("write");
        }
      })
      .catch(() => setView("write"))
      .finally(() => setLoadingInit(false));
  }, [clientUuid]);

  const ALLOWED_EXTS = new Set(["png", "jpg", "jpeg", "webp", "pdf", "txt", "hwp", "hwpx", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "csv"]);

  const validateAndMergeFiles = (incoming: FileList | File[], current: File[], setter: (next: File[]) => void) => {
    const arr = Array.from(incoming);
    const next = [...current];
    for (const f of arr) {
      if (next.length >= 3) {
        toast("첨부파일은 최대 3개까지 등록할 수 있습니다.", "error");
        break;
      }
      const ext = (f.name.split(".").pop() || "").toLowerCase();
      if (!ALLOWED_EXTS.has(ext) && !["image/png", "image/jpeg", "image/webp"].includes(f.type)) {
        toast(`'${f.name}': 이미지(PNG/JPG/WEBP) 또는 문서(PDF/HWP/DOCX/XLSX/PPTX/TXT)만 첨부할 수 있습니다.`, "error");
        continue;
      }
      if (f.size > 10 * 1024 * 1024) {
        toast(`'${f.name}': 파일당 최대 10MB까지만 첨부할 수 있습니다.`, "error");
        continue;
      }
      next.push(f);
    }
    setter(next);
  };

  const handleSubmitInquiry = async (e: React.FormEvent) => {
    e.preventDefault();
    const nameErr = validateRecipientName(name);
    const sidErr = validateStudentId(studentId);
    const phoneErr = validatePhone(phone);
    if (nameErr) return toast(nameErr, "error");
    if (sidErr) return toast(sidErr, "error");
    if (phoneErr) return toast(phoneErr, "error");
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) {
      return toast("답변을 받을 이메일 주소를 정확히 입력해 주세요.", "error");
    }
    if (!title.trim() || title.trim().length > 80) {
      return toast("제목은 1~80자 이내로 입력해 주세요.", "error");
    }
    if (!body.trim() || body.trim().length > 1500) {
      return toast("내용은 1~1500자 이내로 입력해 주세요.", "error");
    }

    setSubmitting(true);
    try {
      const fd = new FormData();
      fd.append("category", category);
      fd.append("name", name.trim());
      fd.append("student_id", studentId.trim());
      fd.append("phone", phone.trim());
      fd.append("email", email.trim());
      fd.append("title", title.trim());
      fd.append("body", body.trim());
      fd.append("client_uuid", clientUuid);
      for (const f of files) {
        fd.append("files", f);
      }
      const res = await apiFetch<{ ok: boolean; inquiry: InquiryItem }>("/api/inquiry", {
        method: "POST",
        headers: { "X-Client-UUID": clientUuid },
        body: fd,
      });
      setItems((prev) => [res.inquiry, ...prev.filter((x) => x.id !== res.inquiry.id)]);
      setSelectedId(res.inquiry.id);
      setTitle("");
      setBody("");
      setFiles([]);
      setView("list");
      await webAlert(
        `문의가 정상 접수되었습니다. (${res.inquiry.inquiry_no})\n운영진이 답변을 등록하면 입력하신 이메일(${res.inquiry.email})로 알림이 발송되며, 이 페이지에서도 확인할 수 있습니다.`,
        "문의 접수 완료",
      );
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "문의 접수 중 오류가 발생했습니다.", "error");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCrossDeviceLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cooldownLeft > 0) return;
    const nameErr = validateRecipientName(lookupName);
    const sidErr = validateStudentId(lookupSid);
    const phoneErr = validatePhone(lookupPhone);
    if (nameErr || sidErr || phoneErr) {
      toast(nameErr || sidErr || phoneErr || "입력 형식을 확인해 주세요.", "error");
      return;
    }

    setLookupBusy(true);
    try {
      const res = await apiFetch<{ items: InquiryItem[] }>("/api/inquiry/lookup", {
        method: "POST",
        headers: { "X-Client-UUID": clientUuid },
        body: JSON.stringify({
          name: lookupName.trim(),
          student_id: lookupSid.trim(),
          phone: lookupPhone.trim(),
          client_uuid: clientUuid,
          mark_read: true,
        }),
      });
      if (!res.items || res.items.length === 0) {
        await webAlert(
          "입력하신 이름·학번·전화번호와 일치하는 문의 내역이 없습니다.",
          "문의 내역 없음",
        );
        return;
      }
      setLookupCreds({
        name: lookupName.trim(),
        student_id: lookupSid.trim(),
        phone: lookupPhone.trim(),
      });
      setItems(res.items);
      setSelectedId(res.items[0].id);
      setView("list");
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        const m = err.detail.match(/(\d+)초/);
        setCooldownLeft(m ? Number(m[1]) : 60);
      } else {
        toast(err instanceof ApiError ? err.detail : "문의 조회 중 오류가 발생했습니다.", "error");
      }
    } finally {
      setLookupBusy(false);
    }
  };

  const handleFollowUpReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedInquiry || !replyBody.trim()) return;
    setReplyBusy(true);
    try {
      const fd = new FormData();
      fd.append("body", replyBody.trim());
      fd.append("client_uuid", clientUuid);
      if (lookupCreds) {
        fd.append("name", lookupCreds.name);
        fd.append("student_id", lookupCreds.student_id);
        fd.append("phone", lookupCreds.phone);
      }
      for (const f of replyFiles) {
        fd.append("files", f);
      }
      const res = await apiFetch<{ ok: boolean; inquiry: InquiryItem }>(
        `/api/inquiry/${selectedInquiry.id}/reply`,
        {
          method: "POST",
          headers: { "X-Client-UUID": clientUuid },
          body: fd,
        },
      );
      setItems((prev) => prev.map((x) => (x.id === res.inquiry.id ? res.inquiry : x)));
      setReplyBody("");
      setReplyFiles([]);
      toast("추가 문의가 전송되었습니다.", "success");
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "추가 문의 전송에 실패했습니다.", "error");
    } finally {
      setReplyBusy(false);
    }
  };

  const currentCat = CATEGORIES.find((c) => c.value === category) ?? CATEGORIES[0];
  const selectedInquiry = items.find((i) => i.id === selectedId) ?? items[0] ?? null;

  useEffect(() => {
    if (headerInfo?.site_tab_title) {
      document.title = headerInfo.site_tab_title;
    }
  }, [headerInfo?.site_tab_title]);

  return (
    <div className="min-h-dvh bg-stone-100 text-stone-900 flex flex-col break-keep">
      <header className="bg-white border-b border-stone-200 px-4 sm:px-5 py-3.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-3 min-w-0">
          <img src="/icon.svg" alt="CODEON" className="w-8 h-8 rounded shrink-0" />
          <div className="min-w-0">
            <p className="text-xs font-semibold tracking-wider text-stone-500">
              {headerInfo?.brand_en_name || "CODEON PHOTOBOOTH"}
            </p>
            <h1 className="text-sm font-bold text-stone-900 truncate">
              {headerInfo?.brand_ko_title?.trim() ||
                `${headerInfo?.school_name ? `${headerInfo.school_name} ` : ""}${headerInfo?.club_name || "코드온"} 포토부스`}{" "}
              · 1:1 문의
            </h1>
          </div>
        </div>
        <Link
          to="/share"
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-stone-300 bg-white hover:bg-stone-50 text-xs font-semibold text-stone-700 shrink-0"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>사진 받기</span>
        </Link>
      </header>

      <main className="flex-1 flex items-start justify-center p-4 sm:p-6 overflow-y-auto">
        {loadingInit ? (
          <div className="my-auto text-sm text-stone-500">불러오는 중...</div>
        ) : view === "write" ? (
          <form
            onSubmit={handleSubmitInquiry}
            className="w-full max-w-xl bg-white border border-stone-200 rounded-xl p-4 sm:p-6 space-y-3.5 shadow-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-xl font-bold flex items-center gap-2">
                  <Mail className="w-5 h-5" /> 1:1 문의하기
                </h2>
                <p className="text-xs text-stone-500 mt-1">
                  남겨주신 이메일로 답변 알림이 발송되며, 이 페이지에서도 확인 가능합니다.
                </p>
                <p className="text-[11px] text-stone-500 mt-1">
                  <span className="text-red-500 font-semibold">*</span> 표시는 필수 입력 항목입니다.
                </p>
              </div>
              <div className="flex items-center gap-2">
                {items.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setView("list")}
                    className="px-3 py-1.5 border border-stone-300 rounded-lg text-xs font-semibold hover:bg-stone-50"
                  >
                    내 문의 ({items.length})
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setView("lookup")}
                  className="px-3 py-1.5 border border-stone-300 rounded-lg text-xs font-semibold hover:bg-stone-50 flex items-center gap-1"
                >
                  <Search className="w-3.5 h-3.5" /> 기존 문의 조회
                </button>
              </div>
            </div>

            <div className="space-y-3.5 text-sm">
              <label className="block space-y-1">
                <span className="text-xs font-semibold text-stone-600">문의 유형</span>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="w-full px-3 py-2.5 border border-stone-300 rounded-lg bg-white"
                >
                  {CATEGORIES.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-stone-600">
                    이름 <span className="text-red-500">*</span>
                  </span>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value.replace(/[^가-힣ㄱ-ㅎㅏ-ㅣa-zA-Z\s]/g, ""))}
                    placeholder="예: 홍길동"
                    className="w-full px-3 py-2.5 border border-stone-300 rounded-lg"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-stone-600">
                    학번 <span className="text-red-500">*</span>
                  </span>
                  <input
                    type="text"
                    required
                    inputMode="numeric"
                    maxLength={5}
                    value={studentId}
                    onChange={(e) => setStudentId(e.target.value.replace(/\D/g, "").slice(0, 5))}
                    placeholder="예: 10305 (5자리 숫자)"
                    className="w-full px-3 py-2.5 border border-stone-300 rounded-lg"
                  />
                </label>
              </div>

              <div className="space-y-3">
                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-stone-600">
                    전화번호 <span className="text-red-500">*</span>
                  </span>
                  <input
                    type="tel"
                    required
                    inputMode="numeric"
                    value={phone}
                    onChange={(e) => setPhone(formatPhoneInput(e.target.value))}
                    placeholder="010-0000-0000"
                    className="w-full px-3 py-2 border border-stone-300 rounded-lg"
                  />
                </label>
                <div className="space-y-1">
                  <span className="block text-xs font-semibold text-stone-600">
                    답변 알림 받을 이메일 <span className="text-red-500">*</span>
                  </span>
                  <EmailSplitInput value={email} onChange={setEmail} required />
                </div>
              </div>

              <label className="block space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-stone-600">
                    제목 <span className="text-red-500">*</span>
                  </span>
                  <span className="text-[11px] text-stone-400">{title.length} / 80</span>
                </div>
                <input
                  type="text"
                  required
                  maxLength={80}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={currentCat.titlePh}
                  className="w-full px-3 py-2.5 border border-stone-300 rounded-lg"
                />
              </label>

              <label className="block space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-stone-600">
                    내용 <span className="text-red-500">*</span>
                  </span>
                  <span className="text-[11px] text-stone-400">{body.length} / 1500</span>
                </div>
                <textarea
                  required
                  rows={5}
                  maxLength={1500}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  placeholder={currentCat.bodyPh}
                  className="w-full px-3 py-2.5 border border-stone-300 rounded-lg resize-y"
                />
              </label>

              <div className="space-y-1.5">
                <span className="text-xs font-semibold text-stone-600 block">
                  파일 첨부 (선택 · 최대 3개, 각 10MB 이하 이미지/문서)
                </span>
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOver(true);
                  }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragOver(false);
                    if (e.dataTransfer.files) {
                      validateAndMergeFiles(e.dataTransfer.files, files, setFiles);
                    }
                  }}
                  onClick={() => fileInputRef.current?.click()}
                  className={`p-3 rounded-xl border-2 border-dashed cursor-pointer text-center transition ${
                    dragOver
                      ? "border-stone-900 bg-stone-100"
                      : "border-stone-300 bg-stone-50 hover:bg-stone-100/70"
                  }`}
                >
                  <ImagePlus className="w-5 h-5 mx-auto text-stone-500 mb-1" />
                  <p className="text-xs font-semibold text-stone-700">
                    여기를 누르거나 파일(이미지·문서)을 드래그해서 첨부하세요 ({files.length}/3)
                  </p>
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept="image/png,image/jpeg,image/webp,.pdf,.txt,.hwp,.hwpx,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.csv"
                    onChange={(e) => {
                      if (e.target.files) {
                        validateAndMergeFiles(e.target.files, files, setFiles);
                      }
                      e.target.value = "";
                    }}
                    className="hidden"
                  />
                </div>
                {files.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {files.map((f, idx) => (
                      <div
                        key={`${f.name}-${idx}`}
                        className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg border border-stone-200 bg-stone-50 text-xs"
                      >
                        <span className="max-w-[160px] truncate font-medium">{f.name}</span>
                        <button
                          type="button"
                          onClick={() => setFiles((prev) => prev.filter((_, i) => i !== idx))}
                          className="text-stone-400 hover:text-red-600"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="pt-3">
              <button
                type="submit"
                disabled={submitting}
                className="w-full py-3.5 rounded-xl bg-stone-900 text-white font-bold text-base hover:bg-stone-800 disabled:opacity-50 flex items-center justify-center gap-2"
              >
                <Send className="w-4 h-4" />
                <span>{submitting ? "문의 전송 중..." : "문의 보내기"}</span>
              </button>
            </div>
          </form>
        ) : view === "lookup" ? (
          <form
            onSubmit={handleCrossDeviceLookup}
            className="my-auto w-full max-w-md bg-white border border-stone-200 rounded-xl p-6 space-y-4 shadow-xs"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold">다른 기기에서 내 문의 조회</h2>
              <button
                type="button"
                onClick={() => setView(items.length > 0 ? "list" : "write")}
                className="text-xs px-2.5 py-1.5 border border-stone-300 rounded-lg hover:bg-stone-50 font-semibold"
              >
                돌아가기
              </button>
            </div>
            <p className="text-xs text-stone-500">
              문의 작성 시 입력한 이름·학번·전화번호를 입력하면 다른 기기에서도 답변을 확인할 수 있습니다.
            </p>
            <p className="text-[11px] text-stone-500">
              <span className="text-red-500 font-semibold">*</span> 표시는 필수 입력 항목입니다.
            </p>
            <div className="space-y-3 text-sm">
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">
                  이름 <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={lookupName}
                  onChange={(e) => setLookupName(e.target.value)}
                  placeholder="예: 홍길동"
                  className="w-full px-3 py-2.5 border border-stone-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">
                  학번 5자리 <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  inputMode="numeric"
                  maxLength={5}
                  value={lookupSid}
                  onChange={(e) => setLookupSid(e.target.value.replace(/\D/g, "").slice(0, 5))}
                  placeholder="예: 10305"
                  className="w-full px-3 py-2.5 border border-stone-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">
                  전화번호 <span className="text-red-500">*</span>
                </label>
                <input
                  type="tel"
                  required
                  inputMode="numeric"
                  value={lookupPhone}
                  onChange={(e) => setLookupPhone(formatPhoneInput(e.target.value))}
                  placeholder="010-0000-0000"
                  className="w-full px-3 py-2.5 border border-stone-300 rounded-lg"
                />
              </div>
            </div>
            {cooldownLeft > 0 && (
              <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs font-semibold flex items-center gap-1.5">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{cooldownLeft}초 후 다시 시도해 주세요.</span>
              </div>
            )}
            <button
              type="submit"
              disabled={lookupBusy || cooldownLeft > 0}
              className="w-full py-3 rounded-xl bg-stone-900 text-white font-bold text-sm hover:bg-stone-800 disabled:opacity-50"
            >
              {lookupBusy ? "조회 중..." : "내 문의 불러오기"}
            </button>
          </form>
        ) : (
          <div className="w-full max-w-4xl space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-stone-200 rounded-xl p-4">
              <div>
                <h2 className="text-lg font-bold">내 문의 내역 ({items.length}건)</h2>
                <p className="text-xs text-stone-500">문의 항목을 선택해 관리자 답변을 확인하거나 추가 문의를 남길 수 있습니다.</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setView("lookup")}
                  className="px-3 py-2 border border-stone-300 rounded-lg text-xs font-semibold hover:bg-stone-50 flex items-center gap-1"
                >
                  <Search className="w-3.5 h-3.5" /> 다른 정보로 조회
                </button>
                <button
                  type="button"
                  onClick={() => setView("write")}
                  className="px-3.5 py-2 bg-stone-900 text-white rounded-lg text-xs font-bold hover:bg-stone-800 flex items-center gap-1.5"
                >
                  <MessageSquarePlus className="w-3.5 h-3.5" /> 새 문의 작성
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="space-y-2">
                {items.map((inq) => {
                  const badge = STATUS_BADGE[inq.status] ?? STATUS_BADGE.pending;
                  const active = selectedInquiry?.id === inq.id;
                  return (
                    <button
                      key={inq.id}
                      type="button"
                      onClick={() => setSelectedId(inq.id)}
                      className={`w-full text-left p-3.5 rounded-xl border transition space-y-1.5 ${
                        active
                          ? "bg-white border-stone-900 shadow-xs"
                          : "bg-white border-stone-200 hover:border-stone-300"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-mono text-stone-500">{inq.inquiry_no}</span>
                        <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${badge.cls}`}>
                          {badge.label}
                        </span>
                      </div>
                      <div className="font-bold text-sm text-stone-900 line-clamp-1">{inq.title}</div>
                      <div className="text-[11px] text-stone-400">
                        {new Date(inq.updated_at).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })}
                      </div>
                    </button>
                  );
                })}
              </div>

              {selectedInquiry && (
                <div className="md:col-span-2 bg-white border border-stone-200 rounded-xl p-5 space-y-4">
                  <div className="pb-3 border-b border-stone-100 flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2 text-xs text-stone-500">
                        <span className="font-mono font-semibold">{selectedInquiry.inquiry_no}</span>
                        <span>·</span>
                        <span>{CATEGORIES.find((c) => c.value === selectedInquiry.category)?.label || selectedInquiry.category}</span>
                      </div>
                      <h3 className="text-lg font-bold mt-1">{selectedInquiry.title}</h3>
                      <p className="text-xs text-stone-500 mt-0.5">
                        {selectedInquiry.name} ({selectedInquiry.student_id}) · 답변 알림: {selectedInquiry.email}
                      </p>
                    </div>
                    <span
                      className={`text-xs font-semibold px-2.5 py-1 rounded-full border inline-flex items-center gap-1 ${
                        (STATUS_BADGE[selectedInquiry.status] ?? STATUS_BADGE.pending).cls
                      }`}
                    >
                      {selectedInquiry.status === "answered" ? (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      ) : (
                        <Clock className="w-3.5 h-3.5" />
                      )}
                      {(STATUS_BADGE[selectedInquiry.status] ?? STATUS_BADGE.pending).label}
                    </span>
                  </div>

                  <div className="space-y-3">
                    {selectedInquiry.messages.map((m) => (
                      <div
                        key={m.id}
                        className={`p-4 rounded-xl border text-sm space-y-2 ${
                          m.sender_type === "admin"
                            ? "bg-emerald-50/60 border-emerald-200"
                            : "bg-stone-50 border-stone-200"
                        }`}
                      >
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-bold text-stone-900">
                            {m.sender_type === "admin" ? `RE: ${m.sender_name} (운영진)` : `${m.sender_name}`}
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

                  {selectedInquiry.status !== "closed" && (
                    <form onSubmit={handleFollowUpReply} className="pt-3 border-t border-stone-100 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-stone-600">
                          추가 문의 남기기 <span className="text-red-500">*</span>
                          <span className="ml-1.5 text-[11px] font-normal text-stone-400">(* 필수 입력)</span>
                        </span>
                        <span className="text-[11px] text-stone-400">{replyBody.length} / 1500</span>
                      </div>
                      <textarea
                        rows={3}
                        maxLength={1500}
                        required
                        value={replyBody}
                        onChange={(e) => setReplyBody(e.target.value)}
                        placeholder="추가로 전달할 내용이 있으면 적어주세요."
                        className="w-full px-3 py-2 border border-stone-300 rounded-lg text-sm resize-y"
                      />
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => replyFileInputRef.current?.click()}
                            className="px-3 py-1.5 border border-stone-300 rounded-lg text-xs font-semibold hover:bg-stone-50 flex items-center gap-1"
                          >
                            <ImagePlus className="w-3.5 h-3.5" /> 파일 추가 ({replyFiles.length}/3)
                          </button>
                          <input
                            ref={replyFileInputRef}
                            type="file"
                            multiple
                            accept="image/png,image/jpeg,image/webp,.pdf,.txt,.hwp,.hwpx,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.csv"
                            onChange={(e) => {
                              if (e.target.files) {
                                validateAndMergeFiles(e.target.files, replyFiles, setReplyFiles);
                              }
                              e.target.value = "";
                            }}
                            className="hidden"
                          />
                        </div>
                        <button
                          type="submit"
                          disabled={replyBusy}
                          className="px-4 py-2 bg-stone-900 text-white rounded-lg text-xs font-bold hover:bg-stone-800 disabled:opacity-50 flex items-center gap-1.5"
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>{replyBusy ? "전송 중..." : "추가 문의 보내기"}</span>
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </main>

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
    </div>
  );
}
