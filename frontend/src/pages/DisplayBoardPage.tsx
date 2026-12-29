import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Clock, Maximize2, Printer, RefreshCw, Volume2, VolumeX, WifiOff } from "lucide-react";
import { apiFetch, ApiError, formatSecondsKo } from "../api/client";
import PasswordInput from "../components/ui/PasswordInput";

interface DisplayData {
  operation_status: string;
  queue_paused: boolean;
  print_ready: boolean;
  is_delayed: boolean;
  delay_message: string | null;
  ready: string[];
  printing: string[];
  queued: string[];
  pending_sheets: number;
  sec_per_sheet?: number;
  estimated_wait_seconds: number | null;
  poll_ms?: number;
  callout_seconds?: number;
  voice_name?: string;
  site_tab_title?: string;
  brand_en_name?: string;
  brand_ko_title?: string;
  school_name?: string;
  club_name?: string;
  server_time: string;
}

const TOKEN_KEY = "codeon_display_token";

export default function DisplayBoardPage() {
  const [token, setToken] = useState<string>(() => {
    localStorage.removeItem(TOKEN_KEY);
    return sessionStorage.getItem(TOKEN_KEY) || "";
  });
  const [tokenInput, setTokenInput] = useState("");
  const [authed, setAuthed] = useState<boolean>(() => Boolean(sessionStorage.getItem(TOKEN_KEY)));
  const [data, setData] = useState<DisplayData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [audioUnlocked, setAudioUnlocked] = useState(false);
  const [announceQueue, setAnnounceQueue] = useState<string[]>([]);
  const [activeAnnounce, setActiveAnnounce] = useState<string | null>(null);
  const knownReadyRef = useRef<Set<string> | null>(null);
  const inFlightRef = useRef<boolean>(false);
  const announcedAtRef = useRef<Map<string, number>>(new Map());
  const lastSpokenRef = useRef<{ qno: string; at: number }>({ qno: "", at: 0 });

  const speakText = useCallback(async (text: string) => {
    const targetVoiceName = data?.voice_name || "";
    const useEdge = !targetVoiceName || targetVoiceName.startsWith("edge:");

    if (useEdge && token) {
      try {
        const voiceParam = encodeURIComponent(targetVoiceName || "edge:ko-KR-SunHiNeural");
        const blob = await apiFetch<Blob>(`/api/display/tts?text=${encodeURIComponent(text)}&voice=${voiceParam}`, {
          displayToken: token,
        });
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        audio.onended = () => URL.revokeObjectURL(url);
        audio.onerror = () => URL.revokeObjectURL(url);
        await audio.play();
        return;
      } catch {
        // Fallback to browser SpeechSynthesis if Edge TTS fails
      }
    }

    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = "ko-KR";
      utter.rate = 0.95;
      utter.pitch = 1.0;
      if (targetVoiceName && !targetVoiceName.startsWith("edge:")) {
        const matched = window.speechSynthesis.getVoices().find((v) => v.name === targetVoiceName);
        if (matched) utter.voice = matched;
      }
      window.speechSynthesis.speak(utter);
    } catch {
      // ignore speech synthesis errors
    }
  }, [data?.voice_name, token]);

  const speakReadyNumber = useCallback(async (qno: string) => {
    if (!soundEnabled) return;
    await speakText(`${qno} 완료되었습니다.`);
  }, [soundEnabled, speakText]);

  const fetchStatus = useCallback(async (isManual = false) => {
    if (!token) return;
    if (inFlightRef.current && !isManual) return;
    inFlightRef.current = true;
    if (isManual) setManualRefreshing(true);
    let displayUuid = "display-local";
    try {
      const existing = localStorage.getItem("codeon_display_client_uuid");
      if (existing) {
        displayUuid = existing;
      } else {
        displayUuid =
          typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
            ? crypto.randomUUID()
            : `display-${Math.random().toString(36).slice(2, 10)}`;
        localStorage.setItem("codeon_display_client_uuid", displayUuid);
      }
    } catch {
      // ignore storage errors
    }
    try {
      const res = await apiFetch<DisplayData>("/api/display/status", {
        displayToken: token,
        headers: { "X-Client-UUID": displayUuid },
      });
      setData(res);
      setError(null);
      setLastUpdated(new Date());
      setAuthed(true);

      // Detect newly added ready numbers (skip initial load so existing numbers aren't re-announced)
      const nowMs = Date.now();
      if (knownReadyRef.current === null) {
        knownReadyRef.current = new Set(res.ready);
      } else {
        const newlyReady = res.ready.filter((q) => {
          if (knownReadyRef.current!.has(q)) return false;
          const prevAt = announcedAtRef.current.get(q);
          return !prevAt || nowMs - prevAt > 60000;
        });
        knownReadyRef.current = new Set(res.ready);
        if (newlyReady.length > 0) {
          newlyReady.forEach((q) => announcedAtRef.current.set(q, nowMs));
          setAnnounceQueue((prev) => {
            const existing = new Set(prev);
            const uniqueNew = newlyReady.filter((q) => !existing.has(q));
            return uniqueNew.length > 0 ? [...prev, ...uniqueNew] : prev;
          });
        }
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        sessionStorage.removeItem(TOKEN_KEY);
        localStorage.removeItem(TOKEN_KEY);
        setToken("");
        setData(null);
        setAnnounceQueue([]);
        setActiveAnnounce(null);
        knownReadyRef.current = null;
        setAuthed(false);
        setError("전광판 인증 토큰이 재발급되었거나 올바르지 않습니다. 새 토큰을 입력해주세요.");
      } else {
        setError("서버 연결이 원활하지 않습니다. 네트워크를 확인해주세요.");
      }
    } finally {
      inFlightRef.current = false;
      if (isManual) setManualRefreshing(false);
    }
  }, [token]);

  useEffect(() => {
    if (!token) return;
    fetchStatus();
    const ms = Math.max(800, data?.poll_ms ?? 1000);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        fetchStatus();
      }
    }, ms);
    return () => window.clearInterval(timer);
  }, [token, fetchStatus, data?.poll_ms]);

  const speakRef = useRef(speakReadyNumber);
  speakRef.current = speakReadyNumber;
  const calloutSecondsRef = useRef<number>(5);
  calloutSecondsRef.current = Math.max(1, data?.callout_seconds ?? 5);

  // Dequeue next ready number when no callout is currently visible
  useEffect(() => {
    if (activeAnnounce || announceQueue.length === 0) return;
    const [next, ...rest] = announceQueue;
    setActiveAnnounce(next);
    setAnnounceQueue(rest);
  }, [activeAnnounce, announceQueue]);

  // Speak & auto-dismiss callout overlay after callout_seconds (default 5s) without mouse interaction
  useEffect(() => {
    if (!activeAnnounce) return;
    const nowMs = Date.now();
    if (lastSpokenRef.current.qno !== activeAnnounce || nowMs - lastSpokenRef.current.at > 2000) {
      lastSpokenRef.current = { qno: activeAnnounce, at: nowMs };
      speakRef.current(activeAnnounce);
    }
    const ms = calloutSecondsRef.current * 1000;
    const t = window.setTimeout(() => {
      setActiveAnnounce(null);
    }, ms);
    return () => window.clearTimeout(t);
  }, [activeAnnounce]);

  const handleSaveToken = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = tokenInput.trim();
    if (!trimmed) return;
    sessionStorage.setItem(TOKEN_KEY, trimmed);
    setToken(trimmed);
  };

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  };

  useEffect(() => {
    if (data?.site_tab_title) {
      document.title = data.site_tab_title;
    }
  }, [data?.site_tab_title]);

  if (!authed) {
    return (
      <div className="min-h-screen bg-stone-950 text-stone-100 flex items-center justify-center p-6">
        <form onSubmit={handleSaveToken} className="w-full max-w-lg bg-stone-900 border border-stone-800 rounded-xl p-8 space-y-5">
          <div>
            <p className="text-xs uppercase tracking-widest text-stone-400">CODEON PHOTOBOOTH</p>
            <h1 className="text-2xl font-bold mt-1">인화 현황 전광판 기기 인증</h1>
            <p className="text-sm text-stone-400 mt-2">운영 기기 전용 토큰을 입력하면 실시간 인화 현황이 표시됩니다.</p>
          </div>
          {error && (
            <div className="flex items-center gap-2 text-sm text-red-400 bg-red-950/50 border border-red-900 rounded-lg p-3">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
          <PasswordInput
            dark
            required
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            placeholder="전광판 기기 토큰 입력"
            className="w-full px-4 py-3 bg-stone-950 border border-stone-700 rounded-lg text-white focus:outline-none focus:border-stone-400"
          />
          <button
            type="submit"
            className="w-full py-3 bg-white text-stone-950 font-semibold rounded-lg hover:bg-stone-200 transition"
          >
            전광판 연결
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="min-h-dvh bg-stone-950 text-stone-100 flex flex-col p-4 sm:p-6 md:p-10 select-none break-keep">
      <header className="flex flex-wrap items-center justify-between gap-4 pb-6 border-b border-stone-800">
        <div>
          <p className="text-xs font-semibold tracking-widest text-stone-400">
            {data?.brand_en_name || "CODEON PHOTOBOOTH"}
            {data?.school_name ? ` · ${data.school_name}` : ""}
          </p>
          <h1 className="text-3xl md:text-4xl font-bold tracking-tight mt-1">
            {data?.brand_ko_title?.trim() || `${data?.club_name || "코드온"} 포토부스`} 인화 현황
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {data?.is_delayed && (
            <span className="px-4 py-2 rounded-lg bg-amber-950 border border-amber-700 text-amber-200 text-sm font-semibold">
              {data.delay_message || "인화가 지연되고 있어요. 안내는 운영진에게 문의해 주세요."}
            </span>
          )}
          <div className="flex items-center gap-2 px-4 py-2 bg-stone-900 border border-stone-800 rounded-lg text-sm">
            <Clock className="w-4 h-4 text-emerald-400" />
            <span className="text-stone-400">예상 대기</span>
            <span className="font-bold text-white">
              {!data
                ? "-"
                : data.is_delayed
                ? "인화 지연 (확인 중)"
                : data.pending_sheets > 0 && data.estimated_wait_seconds !== null && data.estimated_wait_seconds > 0
                ? `${formatSecondsKo(data.estimated_wait_seconds)} (${data.pending_sheets}장)`
                : "0분 (바로 인화)"}
            </span>
          </div>
          <div className="text-right text-xs text-stone-400">
            <div className="flex items-center gap-1.5 justify-end">
              {error ? <WifiOff className="w-3.5 h-3.5 text-amber-400" /> : <RefreshCw className="w-3.5 h-3.5 text-emerald-400" />}
              <span>{error ? "연결 확인 중" : "실시간 연결"}</span>
            </div>
            <div>마지막 갱신: {lastUpdated ? lastUpdated.toLocaleTimeString("ko-KR", { timeZone: "Asia/Seoul" }) : "-"}</div>
          </div>
          <button
            onClick={() => setSoundEnabled((v) => !v)}
            title={soundEnabled ? "음성 안내 끄기" : "음성 안내 켜기"}
            className={`p-2.5 rounded-lg border ${
              soundEnabled ? "bg-emerald-950 border-emerald-700 text-emerald-300" : "bg-stone-900 border-stone-800 text-stone-500"
            }`}
          >
            {soundEnabled ? <Volume2 className="w-5 h-5" /> : <VolumeX className="w-5 h-5" />}
          </button>
          <button
            onClick={() => fetchStatus(true)}
            disabled={manualRefreshing}
            title="수동 재갱신"
            className="p-2.5 rounded-lg bg-stone-900 border border-stone-800 hover:bg-stone-800 text-stone-300"
          >
            <RefreshCw className={`w-5 h-5 ${manualRefreshing ? "animate-spin" : ""}`} />
          </button>
          <button
            onClick={toggleFullscreen}
            title="전체 화면"
            className="p-2.5 rounded-lg bg-stone-900 border border-stone-800 hover:bg-stone-800 text-stone-300"
          >
            <Maximize2 className="w-5 h-5" />
          </button>
        </div>
      </header>

      {error && (
        <div className="mt-4 flex items-center gap-2 px-4 py-3 rounded-lg bg-red-950/60 border border-red-800 text-red-200 text-sm">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error} (표시된 목록은 마지막으로 수신된 상태입니다)</span>
        </div>
      )}

      {data && (data.operation_status === "paused" || data.operation_status === "closed") && (
        <div
          className={`mt-4 px-5 py-3.5 rounded-xl border text-center font-bold text-base md:text-lg ${
            data.operation_status === "closed"
              ? "bg-red-950/70 border-red-700 text-red-100"
              : "bg-amber-950/70 border-amber-700 text-amber-100"
          }`}
        >
          {data.operation_status === "closed"
            ? "오늘 포토부스 신규 촬영 접수가 종료되었습니다. (이미 인화된 사진은 계속 수령 가능합니다)"
            : "잠시 포토부스 운영 준비 중입니다. 안내 방송 또는 운영진의 안내를 기다려 주세요."}
        </div>
      )}

      <main className="flex-1 grid grid-cols-1 md:grid-cols-3 gap-6 mt-8">
        {/* 수령 가능 */}
        <section className="bg-stone-900 border border-emerald-800/70 rounded-xl p-6 flex flex-col">
          <div className="flex items-center justify-between pb-4 border-b border-stone-800">
            <div className="flex items-center gap-2.5">
              <CheckCircle2 className="w-6 h-6 text-emerald-400" />
              <h2 className="text-2xl font-bold text-emerald-400">수령 가능</h2>
            </div>
            <span className="text-sm font-semibold text-stone-400">{data?.ready.length ?? 0}건</span>
          </div>
          <p className="text-sm font-semibold text-emerald-200 mt-3 bg-emerald-950/70 border border-emerald-800/80 rounded-lg px-3 py-2">
            실물 티켓 뒷면 관리번호를 운영진에게 보여주세요.
          </p>
          <div className="mt-5 grid grid-cols-2 gap-3 content-start">
            {(data?.ready || []).map((qno) => (
              <div
                key={qno}
                className="py-4 px-3 text-center rounded-lg bg-emerald-950/60 border border-emerald-700/60 text-3xl md:text-4xl font-extrabold tracking-tight text-emerald-200"
              >
                {qno}
              </div>
            ))}
            {data && data.ready.length === 0 && (
              <p className="col-span-2 text-center text-stone-500 py-12">수령 대기 중인 사진이 없습니다.</p>
            )}
          </div>
        </section>

        {/* 인화 중 */}
        <section className="bg-stone-900 border border-blue-800/70 rounded-xl p-6 flex flex-col">
          <div className="flex items-center justify-between pb-4 border-b border-stone-800">
            <div className="flex items-center gap-2.5">
              <Printer className="w-6 h-6 text-blue-400" />
              <h2 className="text-2xl font-bold text-blue-400">인화 중</h2>
            </div>
            <span className="text-sm font-semibold text-stone-400">{data?.printing.length ?? 0}건</span>
          </div>
          <p className="text-xs text-stone-400 mt-3">사진 인화기에서 출력이 진행 중입니다.</p>
          <div className="mt-5 grid grid-cols-2 gap-3 content-start">
            {(data?.printing || []).map((qno) => (
              <div
                key={qno}
                className="py-4 px-3 text-center rounded-lg bg-blue-950/60 border border-blue-700/60 text-3xl md:text-4xl font-extrabold tracking-tight text-blue-200"
              >
                {qno}
              </div>
            ))}
            {data && data.printing.length === 0 && (
              <p className="col-span-2 text-center text-stone-500 py-12">현재 인화 중인 작업이 없습니다.</p>
            )}
          </div>
        </section>

        {/* 인화 대기 */}
        <section className="bg-stone-900 border border-stone-800 rounded-xl p-6 flex flex-col">
          <div className="flex items-center justify-between pb-4 border-b border-stone-800">
            <div className="flex items-center gap-2.5">
              <Clock className="w-6 h-6 text-stone-300" />
              <h2 className="text-2xl font-bold text-stone-200">인화 대기</h2>
            </div>
            <span className="text-sm font-semibold text-stone-400">{data?.queued.length ?? 0}건</span>
          </div>
          <p className="text-xs text-stone-400 mt-3">접수 순서대로 자동 인화가 진행됩니다.</p>
          <div className="mt-5 grid grid-cols-2 gap-3 content-start">
            {(data?.queued || []).map((qno) => (
              <div
                key={qno}
                className="py-4 px-3 text-center rounded-lg bg-stone-800/80 border border-stone-700 text-3xl md:text-4xl font-extrabold tracking-tight text-stone-100"
              >
                {qno}
              </div>
            ))}
            {data && data.queued.length === 0 && (
              <p className="col-span-2 text-center text-stone-500 py-12">대기 중인 작업이 없습니다.</p>
            )}
          </div>
        </section>
      </main>

      <footer className="mt-5 px-5 py-3 rounded-xl bg-stone-900 border border-stone-800 flex flex-wrap items-center justify-between gap-2 text-xs md:text-sm text-stone-300">
        <span>📢 사진 수령 시 <strong className="text-white">실물 티켓</strong>을 운영진에게 보여주세요.</span>
        <span>완성본 사진 파일 저장: <strong className="text-emerald-300">photo.cdoeroom.cloud/share</strong></span>
      </footer>

      {/* Initial startup notice to unlock Chrome autoplay speechSynthesis */}
      {!audioUnlocked && (
        <div className="fixed inset-0 !mt-0 z-50 bg-black/80 flex items-center justify-center p-6">
          <div className="w-full max-w-md bg-stone-900 border border-stone-700 rounded-2xl p-7 space-y-5 text-center">
            <Volume2 className="w-12 h-12 mx-auto text-emerald-400" />
            <h2 className="text-2xl font-bold text-white">전광판 음성 안내 및 운영 시작</h2>
            <div className="text-sm text-stone-300 space-y-2 text-left bg-stone-950/60 border border-stone-800 rounded-xl p-4">
              <p>· 브라우저 정책상 아래 <strong>확인 버튼</strong>을 한 번 눌러야 인화 완료 시 음성 안내가 자동으로 나옵니다.</p>
              <p>· 전광판은 1초마다 자동 갱신되며 수령 완료된 번호는 자동으로 사라집니다.</p>
              <p>· 창을 닫거나 음소거하지 않은 상태로 전체 화면(우측 상단)을 유지해 주세요.</p>
            </div>
            <button
              onClick={() => {
                setAudioUnlocked(true);
                speakText("전광판 음성 안내를 시작합니다.");
              }}
              className="w-full py-3.5 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-xl text-base"
            >
              확인 및 음성 안내 시작
            </button>
          </div>
        </div>
      )}

      {/* Darkened completion callout overlay */}
      {activeAnnounce && (
        <div
          onClick={() => setActiveAnnounce(null)}
          className="fixed inset-0 !mt-0 z-50 bg-black/80 flex flex-col items-center justify-center p-6 text-center cursor-pointer"
        >
          <div className="bg-stone-900 border-2 border-emerald-500 rounded-2xl px-14 py-12 shadow-2xl">
            <div className="text-8xl md:text-9xl font-black tracking-tight text-emerald-300">
              {activeAnnounce}
            </div>
            <div className="text-xl md:text-2xl font-semibold text-stone-200 mt-4">
              완료되었습니다
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
