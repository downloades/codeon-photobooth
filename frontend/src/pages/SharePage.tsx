import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertCircle,
  ArrowLeft,
  CalendarClock,
  Download,
  ExternalLink,
  Image as ImageIcon,
  Instagram,
  Mail,
  MessageCircle,
  Phone,
  ShieldCheck,
  UserCheck,
} from "lucide-react";
import { apiFetch, ApiError } from "../api/client";
import { useFeedback } from "../components/ui/FeedbackProvider";
import { validatePhone, validateRecipientName, validateStudentId } from "../utils/recipientValidation";
import { isSafeContactUrl, ShareContactChannel, ShareContactChannelType } from "../utils/shareContact";
import { createBackdropClickHandler, handleBackdropPointerDown } from "../utils/modalBackdrop";

type ShareStep = "welcome" | "lookup" | "gallery";

interface ShareInfo {
  share_enabled?: boolean;
  event_name: string;
  school_name: string;
  club_name: string;
  site_tab_title?: string;
  brand_en_name?: string;
  brand_ko_title?: string;
  event_date: string;
  retention_days: number;
  contact_notice?: string;
  contact_channels?: ShareContactChannel[];
}

interface SharePhotoItem {
  ticket_id: number;
  management_no: string;
  frame_name: string;
  created_at: string;
  retention_until: string | null;
  image_url: string;
  download_url: string;
}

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

function getKstDayIndex(date: Date): number {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
  const [y, m, d] = parts.split("-").map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
}

function formatDdayBadge(retentionUntil: string | null): string | null {
  if (!retentionUntil) return null;
  const target = new Date(retentionUntil);
  if (Number.isNaN(target.getTime())) return null;
  const diff = getKstDayIndex(target) - getKstDayIndex(new Date());
  if (diff > 0) return `D-${diff}`;
  if (diff === 0) return "D-Day";
  return "만료됨";
}

function ContactChannelIcon({ type }: { type: ShareContactChannelType }) {
  switch (type) {
    case "instagram":
      return <Instagram className="w-3.5 h-3.5 shrink-0" />;
    case "kakao":
      return <MessageCircle className="w-3.5 h-3.5 shrink-0" />;
    case "class_info":
      return <UserCheck className="w-3.5 h-3.5 shrink-0" />;
    case "email":
      return <Mail className="w-3.5 h-3.5 shrink-0" />;
    case "phone":
      return <Phone className="w-3.5 h-3.5 shrink-0" />;
    default:
      return <MessageCircle className="w-3.5 h-3.5 shrink-0" />;
  }
}

function ShareContactSection({
  notice,
  channels,
}: {
  notice?: string;
  channels?: ShareContactChannel[];
}) {
  if (!channels || channels.length === 0) return null;
  return (
    <div className="space-y-3 text-left">
      <p className="text-sm text-stone-600 leading-relaxed">
        {notice || "사진 조회가 안 되거나 오류가 있으면 아래 창구로 문의해 주세요."}
      </p>
      <div className="space-y-2">
        {channels.map((ch) => {
          const hasLink = isSafeContactUrl(ch.url);
          const content = (
            <>
              <div className="flex items-center gap-3 min-w-0">
                <span className="w-9 h-9 rounded-lg bg-stone-100 text-stone-700 flex items-center justify-center shrink-0">
                  <ContactChannelIcon type={ch.type} />
                </span>
                <div className="min-w-0">
                  {ch.label && <div className="text-xs font-semibold text-stone-500 truncate">{ch.label}</div>}
                  <div className="text-sm font-bold text-stone-900 truncate">{ch.value || ch.url}</div>
                </div>
              </div>
              {hasLink && <ExternalLink className="w-4 h-4 text-stone-400 shrink-0" />}
            </>
          );

          if (hasLink) {
            return (
              <a
                key={ch.id}
                href={ch.url}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl border border-stone-200 bg-stone-50/70 hover:bg-stone-100 hover:border-stone-300 transition"
              >
                {content}
              </a>
            );
          }
          return (
            <div
              key={ch.id}
              className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl border border-stone-200 bg-stone-50/70"
            >
              {content}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default function SharePage() {
  const { webAlert } = useFeedback();
  const [step, setStep] = useState<ShareStep>("welcome");
  const [info, setInfo] = useState<ShareInfo | null>(null);
  const [name, setName] = useState("");
  const [studentId, setStudentId] = useState("");
  const [phone, setPhone] = useState("");
  const [touched, setTouched] = useState<{ name: boolean; studentId: boolean; phone: boolean }>({
    name: false,
    studentId: false,
    phone: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<SharePhotoItem[]>([]);
  const [zoomItem, setZoomItem] = useState<SharePhotoItem | null>(null);
  const [clientUuid] = useState<string>(() => getOrCreateClientUuid());
  const [savingAll, setSavingAll] = useState(false);
  const [cooldownLeft, setCooldownLeft] = useState<number>(0);
  const [contactOpen, setContactOpen] = useState(false);
  const [inquiryUnread, setInquiryUnread] = useState<number>(0);

  useEffect(() => {
    if (cooldownLeft <= 0) return;
    const t = window.setInterval(() => {
      setCooldownLeft((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(t);
  }, [cooldownLeft]);

  useEffect(() => {
    apiFetch<ShareInfo>("/api/share/info")
      .then(setInfo)
      .catch(() => {});
    apiFetch<{ unread_count: number }>(`/api/inquiry/badge?client_uuid=${encodeURIComponent(clientUuid)}`)
      .then((res) => setInquiryUnread(res.unread_count ?? 0))
      .catch(() => {});
  }, [clientUuid]);

  const nameErr = validateRecipientName(name);
  const studentIdErr = validateStudentId(studentId);
  const phoneErr = validatePhone(phone);
  const formValid = !nameErr && !studentIdErr && !phoneErr;

  const handleLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    setTouched({ name: true, studentId: true, phone: true });
    if (!formValid || cooldownLeft > 0) {
      if (!formValid) setError("입력 형식을 다시 확인해 주세요.");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const res = await apiFetch<{ items: SharePhotoItem[]; expired_count?: number }>("/api/share/lookup", {
        method: "POST",
        headers: { "X-Client-UUID": clientUuid },
        body: JSON.stringify({
          name: name.trim(),
          student_id: studentId.trim(),
          phone: phone.trim(),
          client_uuid: clientUuid,
        }),
      });
      if (!res.items || res.items.length === 0) {
        const contactSummary =
          info?.contact_channels && info.contact_channels.length > 0
            ? "\n문의: " +
              info.contact_channels
                .map((ch) => [ch.label, ch.value || ch.url].filter(Boolean).join(" "))
                .join(" / ")
            : "";
        if ((res.expired_count ?? 0) > 0) {
          await webAlert(
            `보관 기한이 지나 조회 및 다운로드할 수 없습니다.\n자세한 내용은 부스 운영진에게 문의해 주세요.${contactSummary}`,
            "보관 기한 만료"
          );
        } else {
          await webAlert(
            `입력하신 이름·학번·전화번호와 일치하는 사진 정보가 없습니다.\n촬영 시 입력한 정보와 동일한지 다시 확인해 주세요.${contactSummary}`,
            "일치하는 정보 없음"
          );
        }
        return;
      }
      setItems(res.items);
      setStep("gallery");
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        const m = err.detail.match(/(\d+)초/);
        const sec = m ? Number(m[1]) : 60;
        setCooldownLeft(sec);
        setError(null);
      } else {
        setError(err instanceof ApiError ? err.detail : "사진 조회 중 오류가 발생했습니다.");
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDownload = async (item: SharePhotoItem) => {
    const dlUrl = `${item.download_url}&client_uuid=${encodeURIComponent(clientUuid)}`;
    try {
      const res = await fetch(dlUrl, { headers: { "X-Client-UUID": clientUuid } });
      if (!res.ok) throw new Error("다운로드 실패");
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objUrl;
      a.download = `CODEON_${item.management_no}_4cut.jpg`;
      a.click();
      URL.revokeObjectURL(objUrl);
    } catch {
      window.open(dlUrl, "_blank");
    }
  };

  const handleDownloadAll = async () => {
    if (savingAll || items.length === 0) return;
    setSavingAll(true);
    try {
      for (const item of items) {
        await handleDownload(item);
        await new Promise((r) => setTimeout(r, 350));
      }
    } finally {
      setSavingAll(false);
    }
  };

  const retentionDays = info?.retention_days ?? 16;

  useEffect(() => {
    if (info?.site_tab_title) {
      document.title = info.site_tab_title;
    }
  }, [info?.site_tab_title]);

  return (
    <div className="min-h-dvh bg-stone-100 text-stone-900 flex flex-col break-keep">
      <header className="bg-white border-b border-stone-200 px-5 py-3.5 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <img src="/icon.svg" alt="CODEON" className="w-8 h-8 rounded" />
          <div>
            <p className="text-xs font-semibold tracking-wider text-stone-500">
              {info?.brand_en_name || "CODEON PHOTOBOOTH"}
            </p>
            <h1 className="text-sm font-bold text-stone-900">
              {info?.brand_ko_title?.trim() ||
                `${info?.school_name ? `${info.school_name} ` : ""}${info?.club_name || "코드온"} 포토부스`}
            </h1>
          </div>
        </div>
      </header>

      <main className="flex-1 flex items-start sm:items-center justify-center p-4 pb-20 sm:p-6 overflow-y-auto">
        {info?.share_enabled === false ? (
          <div className="my-auto w-full max-w-lg bg-white border border-stone-200 rounded-xl p-6 sm:p-8 text-center space-y-5">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-50 border border-amber-200 text-xs font-semibold text-amber-800">
              접속 제한 안내
            </div>
            <h1 className="text-2xl font-extrabold text-stone-900">
              현재 사진 다운로드 페이지가 비공개 상태입니다
            </h1>
            <p className="text-sm text-stone-600 leading-relaxed">
              현재 시스템 점검으로 <code>/share</code> 자동 조회가 일시 중단되었습니다.
              <br />
              사진 전달이 필요하신 경우 아래 <strong>1:1 문의하기</strong>로 대략적인 촬영 시간과 이름·학번·전화번호를 남겨주시면 확인 후 전달해 드리겠습니다.
            </p>
            <Link
              to="/inquiry"
              className="w-full py-3.5 rounded-xl bg-stone-900 text-white font-bold text-sm hover:bg-stone-800 transition flex items-center justify-center gap-2"
            >
              <Mail className="w-4 h-4" />
              <span>1:1 문의하기로 사진 요청하기</span>
            </Link>
          </div>
        ) : (
        <>
        {step === "welcome" && (
          <div className="my-auto w-full max-w-2xl bg-white border border-stone-200 rounded-xl p-6 sm:p-8 md:p-12 text-center space-y-6">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-stone-100 border border-stone-200 text-xs font-semibold text-stone-700">
              {info?.event_date || "2026-12-24"} · {info?.event_name || "2026 동아리 발표회"}
            </div>
            <h1 className="text-3xl md:text-4xl font-extrabold tracking-tight text-stone-900">
              내 네컷 사진 다운받기
            </h1>
            <p className="text-sm sm:text-base text-stone-600 max-w-md mx-auto leading-relaxed">
              포토부스에서 촬영하고 프레임을 적용한 완성본 사진을
              <br />
              기기에 저장할 수 있습니다.
            </p>

            <div className="max-w-md mx-auto p-4 rounded-xl bg-stone-50 border border-stone-200 text-left space-y-1.5 text-xs text-stone-600">
              <div className="flex items-center gap-1.5 font-bold text-stone-800 text-sm">
                <CalendarClock className="w-4 h-4 shrink-0" />
                <span>보관 및 다운로드 기한 안내</span>
              </div>
              <p className="leading-relaxed">
                촬영일로부터 <strong className="text-stone-900">{retentionDays}일 동안</strong>만 조회 및 다운로드가 가능하며, 기한이 지나면 개인정보 보호를 위해 자동 파기됩니다.
              </p>
            </div>

            <button
              type="button"
              onClick={() => {
                setError(null);
                setStep("lookup");
              }}
              className="w-full max-w-sm mx-auto py-5 px-8 rounded-xl bg-stone-900 text-white text-xl font-bold hover:bg-stone-800 active:scale-[0.99] transition flex items-center justify-center gap-3"
            >
              <Download className="w-6 h-6" />
              <span>다운받기</span>
            </button>

            <div className="pt-4 border-t border-stone-100 grid grid-cols-3 gap-3 text-xs text-stone-500">
              <div>01. 대표자 정보 입력</div>
              <div>02. 완성본 사진 확인</div>
              <div>03. 기기 저장</div>
            </div>
          </div>
        )}

        {step === "lookup" && (
          <form
            onSubmit={handleLookup}
            className="my-auto w-full max-w-lg bg-white border border-stone-200 rounded-xl p-6 sm:p-8 space-y-5"
          >
            <div>
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setStep("welcome");
                }}
                className="inline-flex items-center gap-1 text-xs font-semibold text-stone-500 hover:text-stone-900 mb-2"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> 처음으로
              </button>
              <h2 className="text-2xl font-bold">대표 수령인 정보 입력</h2>
              <p className="text-sm text-stone-600 mt-1">
                촬영 시 입력했던 대표자 이름·학번·전화번호를 입력하면 본인 팀의 완성본 사진을 모두 불러옵니다.
              </p>
              <p className="text-xs text-stone-500 mt-1.5">
                <span className="text-red-500 font-semibold">*</span> 표시는 필수 입력 항목입니다.
              </p>
            </div>

            {error && (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-sm flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-semibold mb-1.5">
                  대표자 이름 <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value.replace(/[^가-힣ㄱ-ㅎㅏ-ㅣa-zA-Z\s]/g, ""))}
                  onBlur={() => setTouched((t) => ({ ...t, name: true }))}
                  placeholder="예: 홍길동 (한글/영문 2~10자)"
                  className={`w-full px-4 py-3 border rounded-lg focus:outline-none ${
                    touched.name && nameErr ? "border-red-500 focus:border-red-600" : "border-stone-300 focus:border-stone-900"
                  }`}
                />
                {touched.name && nameErr && <p className="text-xs text-red-600 mt-1">{nameErr}</p>}
              </div>
              <div>
                <label className="block text-sm font-semibold mb-1.5">
                  학번 <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  inputMode="numeric"
                  maxLength={5}
                  value={studentId}
                  onChange={(e) => setStudentId(e.target.value.replace(/\D/g, "").slice(0, 5))}
                  onBlur={() => setTouched((t) => ({ ...t, studentId: true }))}
                  placeholder="예: 10305 (5자리 숫자)"
                  className={`w-full px-4 py-3 border rounded-lg focus:outline-none ${
                    touched.studentId && studentIdErr ? "border-red-500 focus:border-red-600" : "border-stone-300 focus:border-stone-900"
                  }`}
                />
                {touched.studentId && studentIdErr && <p className="text-xs text-red-600 mt-1">{studentIdErr}</p>}
              </div>
              <div>
                <label className="block text-sm font-semibold mb-1.5">
                  전화번호 <span className="text-red-500">*</span>
                </label>
                <input
                  type="tel"
                  required
                  inputMode="numeric"
                  value={phone}
                  onChange={(e) => setPhone(formatPhoneInput(e.target.value))}
                  onBlur={() => setTouched((t) => ({ ...t, phone: true }))}
                  placeholder="010-0000-0000"
                  className={`w-full px-4 py-3 border rounded-lg focus:outline-none ${
                    touched.phone && phoneErr ? "border-red-500 focus:border-red-600" : "border-stone-300 focus:border-stone-900"
                  }`}
                />
                {touched.phone && phoneErr && <p className="text-xs text-red-600 mt-1">{phoneErr}</p>}
              </div>
            </div>

            <div className="p-3 rounded-lg bg-stone-50 border border-stone-200 flex items-center gap-2 text-xs text-stone-600">
              <ShieldCheck className="w-4 h-4 shrink-0 text-stone-700" />
              <span>프레임이 적용된 최종 4컷 완성본만 조회되며, 보관 기한({retentionDays}일) 이후 자동 삭제됩니다.</span>
            </div>

            {cooldownLeft > 0 && (
              <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-sm font-semibold flex items-center gap-2">
                <CalendarClock className="w-4 h-4 shrink-0" />
                <span>조회 시도가 너무 많습니다. {cooldownLeft}초 후 다시 시도할 수 있습니다.</span>
              </div>
            )}

            <button
              type="submit"
              disabled={busy || cooldownLeft > 0}
              className="w-full py-4 rounded-xl bg-stone-900 text-white font-bold text-lg hover:bg-stone-800 disabled:opacity-50"
            >
              {cooldownLeft > 0 ? `${cooldownLeft}초 후 다시 시도 가능` : busy ? "사진 조회 중..." : "내 사진 조회하기"}
            </button>
          </form>
        )}

        {step === "gallery" && (
          <div className="my-auto w-full max-w-4xl bg-white border border-stone-200 rounded-xl p-5 sm:p-7 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-xl sm:text-2xl font-bold flex items-center gap-2">
                  <ImageIcon className="w-5 h-5" /> 내 완성본 사진 ({items.length}장)
                </h2>
                <p className="text-xs sm:text-sm text-stone-500 mt-0.5">
                  {name} ({studentId}) · 사진을 눌러 크게 보거나 저장 버튼으로 다운로드하세요.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {items.length > 1 && (
                  <button
                    type="button"
                    disabled={savingAll}
                    onClick={handleDownloadAll}
                    className="px-3.5 py-2 bg-stone-900 text-white rounded-lg text-xs font-bold hover:bg-stone-800 disabled:opacity-50 flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" />
                    {savingAll ? "저장 중..." : `모두 저장하기 (${items.length}장)`}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setItems([]);
                    setError(null);
                    setStep("lookup");
                  }}
                  className="px-3.5 py-2 border border-stone-300 rounded-lg text-xs font-semibold hover:bg-stone-50"
                >
                  다시 조회하기
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {items.map((item) => {
                const dday = formatDdayBadge(item.retention_until);
                return (
                <div key={item.ticket_id} className="border border-stone-200 rounded-xl overflow-hidden bg-stone-50 flex flex-col">
                  <button
                    type="button"
                    onClick={() => setZoomItem(item)}
                    className="relative aspect-[2/3] w-full bg-stone-200 overflow-hidden"
                  >
                    <img src={item.image_url} alt={item.management_no} className="w-full h-full object-contain hover:scale-[1.01] transition" />
                    {dday && (
                      <span className="absolute top-2.5 right-2.5 px-2.5 py-1 rounded-full bg-stone-900/85 text-white text-xs font-extrabold shadow">
                        {dday}
                      </span>
                    )}
                  </button>
                  <div className="p-3.5 bg-white space-y-2.5 flex-1 flex flex-col justify-between">
                    <div className="space-y-0.5">
                      <div className="flex items-center justify-between text-xs font-bold text-stone-900">
                        <span>{item.frame_name}</span>
                        <span className="text-stone-500">{item.management_no}</span>
                      </div>
                      <p className="text-[11px] text-stone-500">
                        촬영: {new Date(item.created_at).toLocaleString("ko-KR")}
                      </p>
                      {item.retention_until && (
                        <p className="text-[11px] text-stone-500">
                          보관 기한: ~ {new Date(item.retention_until).toLocaleDateString("ko-KR")} {dday ? `(${dday})` : ""}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDownload(item)}
                      className="w-full py-2.5 rounded-lg bg-stone-900 text-white text-sm font-bold hover:bg-stone-800 flex items-center justify-center gap-1.5"
                    >
                      <Download className="w-4 h-4" /> 사진 저장하기
                    </button>
                  </div>
                </div>
                );
              })}
            </div>
          </div>
        )}
        </>
        )}
      </main>

      {contactOpen && info?.contact_channels && info.contact_channels.length > 0 && (
        <div
          onPointerDown={handleBackdropPointerDown}
          onClick={createBackdropClickHandler(() => setContactOpen(false))}
          className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
        >
          <div className="max-w-md w-full bg-white rounded-2xl overflow-hidden shadow-2xl border border-stone-200 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-stone-900 flex items-center gap-2">
                <MessageCircle className="w-4 h-4" />
                <span>포토부스 문의하기</span>
              </h3>
              <button
                type="button"
                onClick={() => setContactOpen(false)}
                className="text-xs px-2.5 py-1.5 border border-stone-300 rounded-lg hover:bg-stone-50 font-semibold"
              >
                닫기
              </button>
            </div>
            <ShareContactSection
              notice={info?.contact_notice}
              channels={info?.contact_channels}
            />
          </div>
        </div>
      )}

      {zoomItem && (
        <div
          onPointerDown={handleBackdropPointerDown}
          onClick={createBackdropClickHandler(() => setZoomItem(null))}
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
        >
          <div className="max-w-lg w-full bg-white rounded-xl overflow-hidden shadow-2xl">
            <div className="px-4 py-3 border-b border-stone-200 flex items-center justify-between gap-2">
              <span className="font-bold text-sm">{zoomItem.frame_name} · {zoomItem.management_no}</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleDownload(zoomItem)}
                  className="text-xs px-3 py-1.5 bg-stone-900 text-white rounded-lg font-semibold flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" /> 저장
                </button>
                <button
                  type="button"
                  onClick={() => setZoomItem(null)}
                  className="text-xs px-2.5 py-1.5 border border-stone-300 rounded-lg hover:bg-stone-50"
                >
                  닫기
                </button>
              </div>
            </div>
            <div className="p-4 bg-stone-950 flex items-center justify-center max-h-[80dvh]">
              <img src={zoomItem.image_url} alt={zoomItem.management_no} className="max-h-[74dvh] w-auto object-contain rounded" />
            </div>
          </div>
        </div>
      )}

      <Link
        to="/inquiry"
        aria-label="문의하기"
        title="문의하기"
        className="fixed bottom-5 right-5 z-40 px-4 py-3 rounded-full bg-stone-900 text-white shadow-lg hover:bg-stone-800 active:scale-95 transition inline-flex items-center gap-2 text-sm font-bold"
      >
        <Mail className="w-5 h-5 shrink-0" />
        <span>문의하기</span>
        {inquiryUnread > 0 && (
          <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-red-600 text-white text-[11px] font-bold flex items-center justify-center shadow">
            {inquiryUnread}
          </span>
        )}
      </Link>
    </div>
  );
}
