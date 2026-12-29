import { useCallback, useEffect, useRef, useState } from "react";
import jsQR from "jsqr";
import { createBackdropClickHandler, handleBackdropPointerDown } from "../utils/modalBackdrop";
import {
  AlertCircle,
  ArrowLeft,
  Camera,
  CheckCircle2,
  FlipHorizontal,
  Grid3x3,
  Image as ImageIcon,
  Maximize2,
  Pause,
  Play,
  Printer,
  QrCode,
  RefreshCw,
  RotateCw,
  ShieldCheck,
  WifiOff,
} from "lucide-react";
import { apiFetch, ApiError, formatSecondsKo } from "../api/client";
import { useFeedback } from "../components/ui/FeedbackProvider";
import { validatePhone, validateRecipientName, validateStudentId } from "../utils/recipientValidation";

type Step = "welcome" | "verify" | "recipient" | "frame" | "capture" | "select" | "review" | "copies" | "complete";

interface FrameInfo {
  id: number;
  name: string;
  slug: string;
  description: string | null;
  slots?: { x: number; y: number; w: number; h: number }[];
  bg_url: string;
  overlay_url: string | null;
  thumb_url: string | null;
}

interface KioskStatus {
  operation_status: "accepting" | "paused" | "closed";
  can_accept_new: boolean;
  inventory_exhausted: boolean;
  warning_level: string;
  max_selectable_copies: number;
  event: {
    event_name: string;
    club_name: string;
    school_name: string;
    site_tab_title?: string;
    brand_en_name?: string;
    brand_ko_title?: string;
    event_date: string;
    user_notice: string;
    claim_notice: string;
  };
  capture: {
    countdown_seconds: number;
    shot_interval_seconds: number;
    sound_enabled: boolean;
    capture_orientation: string;
    default_camera_facing: string;
    mirror_preview: boolean;
    capture_shot_count?: number;
    max_retakes?: number;
    auto_return_seconds: number;
    idle_timeout_seconds?: number;
    student_id_hint: string;
    privacy_notice: string;
    consent_version: string;
    retention_days: number;
  };
  print: {
    default_print_copies: number;
    max_print_copies: number;
    estimated_seconds_per_sheet: number;
  };
  frames: FrameInfo[];
}

interface VerifyResponse {
  session_token: string;
  ticket_id: number;
  is_test: boolean;
  session_status: string;
  has_recipient: boolean;
  frame_id: number | null;
  retake_count: number;
  max_retakes: number;
  current_attempt: number;
  capture_shot_count?: number;
  uploaded_slots: number[];
  has_final_photo: boolean;
  max_selectable_copies: number;
}

const SESSION_KEY = "codeon_kiosk_session";
const CAM_PREFS_KEY = "codeon_cam_prefs";

function playBeep(freq: number, durationMs: number, volume = 0.25) {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.value = volume;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + durationMs / 1000);
    setTimeout(() => ctx.close().catch(() => {}), durationMs + 100);
  } catch {
    // ignore
  }
}

function formatPhoneInput(raw: string): string {
  const d = raw.replace(/\D/g, "").slice(0, 11);
  if (d.length <= 3) return d;
  if (d.length <= 7) return `${d.slice(0, 3)}-${d.slice(3)}`;
  return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
}

function normalizeCodeInput(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9]/g, "").toUpperCase().slice(0, 8);
  if (cleaned.length > 4) return `${cleaned.slice(0, 4)}-${cleaned.slice(4)}`;
  return cleaned;
}

export default function KioskPage() {
  const { toast, webConfirm } = useFeedback();
  const [statusData, setStatusData] = useState<KioskStatus | null>(null);
  const [networkError, setNetworkError] = useState(false);

  const [step, setStep] = useState<Step>("welcome");
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [ticketInfo, setTicketInfo] = useState<VerifyResponse | null>(null);
  const [selectedFrameId, setSelectedFrameId] = useState<number | null>(null);
  const [retakeCount, setRetakeCount] = useState(0);
  const [maxRetakes, setMaxRetakes] = useState(0);
  const [currentAttempt, setCurrentAttempt] = useState(1);
  const [maxCopies, setMaxCopies] = useState(4);
  const [isPortrait, setIsPortrait] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.innerHeight >= window.innerWidth : true
  );

  // Verify step
  const [codeInput, setCodeInput] = useState("");
  const [qrScanning, setQrScanning] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Recipient step (never persisted to localStorage/SW)
  const [recName, setRecName] = useState("");
  const [recStudentId, setRecStudentId] = useState("");
  const [recPhone, setRecPhone] = useState("");
  const [consentAgreed, setConsentAgreed] = useState(false);
  const [recError, setRecError] = useState<string | null>(null);
  const [recTouched, setRecTouched] = useState<{ name: boolean; studentId: boolean; phone: boolean }>({
    name: false,
    studentId: false,
    phone: false,
  });

  // Camera state
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const qrCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [camPermission, setCamPermission] = useState<"prompt" | "granted" | "denied">("prompt");
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [camPrefs, setCamPrefs] = useState<{
    deviceId: string;
    mirror: boolean;
    rotation: number;
    width: number;
    height: number;
    shootOrientation?: "auto" | "portrait" | "landscape";
  }>(() => {
    try {
      const saved = localStorage.getItem(CAM_PREFS_KEY);
      if (saved) return JSON.parse(saved);
    } catch {
      // ignore
    }
    return { deviceId: "", mirror: true, rotation: 0, width: 1280, height: 960, shootOrientation: "auto" };
  });
  const [camError, setCamError] = useState<string | null>(null);
  const [videoSize, setVideoSize] = useState<{ w: number; h: number } | null>(null);

  // Capture sequence state
  const [capturingActive, setCapturingActive] = useState(false);
  const [capturePaused, setCapturePaused] = useState(false);
  const capturePausedRef = useRef(false);
  const resumeResolverRef = useRef<(() => void) | null>(null);
  const [showGrid, setShowGrid] = useState(false);
  const [filterMode, setFilterMode] = useState<"none" | "bright" | "bw">("none");
  const [currentSlot, setCurrentSlot] = useState(1);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [intervalCountdown, setIntervalCountdown] = useState<number | null>(null);
  const [flashOn, setFlashOn] = useState(false);
  const [capturedSlots, setCapturedSlots] = useState<number[]>([]);
  const [capturedPhotoUrls, setCapturedPhotoUrls] = useState<Record<number, string>>({});
  const [selectedSlots, setSelectedSlots] = useState<(number | null)[]>([null, null, null, null]);
  const [captureError, setCaptureError] = useState<string | null>(null);

  // Review & Completion
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [printCopies, setPrintCopies] = useState(1);
  const [orderResult, setOrderResult] = useState<{ display_queue_no: string; requested_copies: number; estimated_wait_seconds: number | null; is_mock: boolean } | null>(null);
  const [autoReturnLeft, setAutoReturnLeft] = useState<number | null>(null);
  const [idleWarningLeft, setIdleWarningLeft] = useState<number | null>(null);
  const lastActivityRef = useRef<number>(Date.now());
  const stepRef = useRef<Step>(step);
  stepRef.current = step;
  const kioskUuidRef = useRef<string>("");
  if (!kioskUuidRef.current) {
    try {
      const existing = localStorage.getItem("codeon_kiosk_client_uuid");
      if (existing) {
        kioskUuidRef.current = existing;
      } else {
        const gen =
          typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
            ? crypto.randomUUID()
            : `kiosk-${Math.random().toString(36).slice(2, 10)}`;
        localStorage.setItem("codeon_kiosk_client_uuid", gen);
        kioskUuidRef.current = gen;
      }
    } catch {
      kioskUuidRef.current = "kiosk-local";
    }
  }

  const loadStatus = useCallback(async () => {
    try {
      const data = await apiFetch<KioskStatus>("/api/kiosk/status", {
        headers: {
          "X-Client-UUID": kioskUuidRef.current,
          "X-Kiosk-Step": stepRef.current,
        },
      });
      setStatusData(data);
      setNetworkError(false);
    } catch {
      setNetworkError(true);
    }
  }, []);

  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    const loop = async () => {
      if (!active) return;
      if (document.visibilityState === "visible") {
        await loadStatus();
      }
      if (active) {
        timer = window.setTimeout(loop, 1000);
      }
    };
    loop();
    const onVis = () => {
      if (document.visibilityState === "visible") {
        void loadStatus();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [loadStatus]);

  // Track device portrait/landscape orientation
  useEffect(() => {
    const onResize = () => setIsPortrait(window.innerHeight >= window.innerWidth);
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onResize);
    };
  }, []);

  // Persist non-PII session state for rotation/refresh recovery
  useEffect(() => {
    if (sessionToken && step !== "welcome" && step !== "complete") {
      sessionStorage.setItem(
        SESSION_KEY,
        JSON.stringify({ sessionToken, step, selectedFrameId, retakeCount, maxRetakes, currentAttempt, maxCopies, selectedSlots })
      );
    }
  }, [sessionToken, step, selectedFrameId, retakeCount, maxRetakes, currentAttempt, maxCopies, selectedSlots]);

  // Save camera prefs per device
  useEffect(() => {
    localStorage.setItem(CAM_PREFS_KEY, JSON.stringify(camPrefs));
  }, [camPrefs]);

  const loadCapturedPhotos = useCallback(async (token: string, slots: number[]) => {
    const entries = await Promise.all(
      slots.map(async (s) => {
        const blob = await apiFetch<Blob>(`/api/kiosk/session/photos/${s}`, { captureSession: token });
        return [s, URL.createObjectURL(blob)] as const;
      })
    );
    setCapturedPhotoUrls((prev) => {
      Object.values(prev).forEach((u) => URL.revokeObjectURL(u));
      return Object.fromEntries(entries);
    });
  }, []);

  // Restore session on mount or ?t= QR token
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const t = params.get("t");
    if (t) {
      window.history.replaceState({}, "", "/");
      handleVerifyTicket(t);
      return;
    }
    const restore = async () => {
      try {
        const saved = sessionStorage.getItem(SESSION_KEY);
        if (!saved) return;
        const parsed = JSON.parse(saved);
        if (!parsed.sessionToken) return;
        const st = await apiFetch<VerifyResponse>("/api/kiosk/session/state", {
          captureSession: parsed.sessionToken,
        });
        setSessionToken(parsed.sessionToken);
        setTicketInfo({ ...st, session_token: parsed.sessionToken });
        setRetakeCount(st.retake_count);
        setMaxRetakes(st.max_retakes);
        setCurrentAttempt(st.current_attempt);
        setMaxCopies(st.max_selectable_copies);
        setCapturedSlots(st.uploaded_slots);
        if (st.frame_id) setSelectedFrameId(st.frame_id);
        if (Array.isArray(parsed.selectedSlots) && parsed.selectedSlots.length === 4) {
          setSelectedSlots(parsed.selectedSlots);
        }

        const totalShots = st.capture_shot_count ?? 6;
        if (st.has_final_photo && st.session_status === "reviewing") {
          await fetchPreviewBlob(parsed.sessionToken);
          setStep(parsed.step === "copies" ? "copies" : "review");
        } else if (st.frame_id && st.uploaded_slots.length >= totalShots) {
          await loadCapturedPhotos(parsed.sessionToken, st.uploaded_slots);
          setStep("select");
        } else if (st.frame_id) {
          setStep("capture");
        } else if (st.has_recipient) {
          setStep("frame");
        } else {
          setStep("recipient");
        }
      } catch {
        sessionStorage.removeItem(SESSION_KEY);
      }
    };
    restore();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Heartbeat while session active
  useEffect(() => {
    if (!sessionToken || step === "welcome" || step === "complete") return;
    const t = window.setInterval(() => {
      apiFetch("/api/kiosk/session/heartbeat", { method: "POST", captureSession: sessionToken }).catch(() => {});
    }, 15000);
    return () => window.clearInterval(t);
  }, [sessionToken, step]);

  // Stop camera cleanly
  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((tr) => tr.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setVideoSize(null);
  }, []);

  const startCamera = useCallback(
    async (overrideDeviceId?: string) => {
      setCamError(null);
      stopCamera();
      try {
        const targetId = overrideDeviceId ?? camPrefs.deviceId;
        const isMobileDevice = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
        // On Android/iOS, camera sensors report landscape 4:3 (1280x960) and Chrome rotates
        // the stream automatically to match device orientation; requesting 960x1280 forces crop/zoom.
        const idealW = isMobileDevice ? 1280 : 960;
        const idealH = isMobileDevice ? 960 : 1280;
        const idealAspect = isMobileDevice ? 4 / 3 : 3 / 4;
        const videoConstraints: MediaTrackConstraints = {
          deviceId: targetId ? { exact: targetId } : undefined,
          facingMode: targetId ? undefined : (statusData?.capture.default_camera_facing || "user"),
          width: { ideal: idealW },
          height: { ideal: idealH },
          aspectRatio: { ideal: idealAspect },
        };
        const constraints: MediaStreamConstraints = {
          audio: false, // Never request microphone
          video: videoConstraints,
        };
        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        streamRef.current = stream;
        setCamPermission("granted");

        const videoTrack = stream.getVideoTracks()[0];
        if (videoTrack) {
          videoTrack.onended = () => {
            setCamError("카메라 연결이 끊어졌습니다. 다시 연결해주세요.");
          };
          try {
            const caps = videoTrack.getCapabilities?.() as
              | (MediaTrackCapabilities & { zoom?: { min?: number } })
              | undefined;
            if (caps?.zoom && typeof caps.zoom.min === "number") {
              await videoTrack.applyConstraints({
                advanced: [{ zoom: caps.zoom.min } as MediaTrackConstraintSet],
              });
            }
          } catch {
            // Ignore if zoom constraint is unsupported
          }
        }

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }

        const devs = await navigator.mediaDevices.enumerateDevices();
        setCameras(devs.filter((d) => d.kind === "videoinput"));
      } catch (err) {
        setCamPermission("denied");
        setCamError(err instanceof Error ? `카메라를 시작할 수 없습니다: ${err.message}` : "카메라 권한이 필요합니다.");
      }
    },
    [camPrefs.deviceId, statusData?.capture.default_camera_facing, stopCamera]
  );

  // Start/stop camera automatically when needed
  useEffect(() => {
    if ((step === "verify" && qrScanning) || step === "capture") {
      if (camPermission === "granted" || (step === "verify" && qrScanning)) {
        startCamera();
      }
    } else {
      stopCamera();
    }
    return () => {
      if (step !== "capture" && !(step === "verify" && qrScanning)) {
        stopCamera();
      }
    };
  }, [step, qrScanning, camPermission, startCamera, stopCamera]);

  // QR Scanning loop
  useEffect(() => {
    if (step !== "verify" || !qrScanning) return;
    let rafId = 0;
    let active = true;

    const scanFrame = () => {
      if (!active) return;
      const v = videoRef.current;
      const c = qrCanvasRef.current;
      if (v && c && v.readyState === v.HAVE_ENOUGH_DATA && v.videoWidth > 0) {
        c.width = v.videoWidth;
        c.height = v.videoHeight;
        const ctx = c.getContext("2d", { willReadFrequently: true });
        if (ctx) {
          // Scan generous center region (85%) with attemptBoth for fast & reliable QR recognition
          const boxSize = Math.max(160, Math.round(Math.min(v.videoWidth, v.videoHeight) * 0.85));
          const sx = Math.round((v.videoWidth - boxSize) / 2);
          const sy = Math.round((v.videoHeight - boxSize) / 2);
          c.width = boxSize;
          c.height = boxSize;
          ctx.drawImage(v, sx, sy, boxSize, boxSize, 0, 0, boxSize, boxSize);
          const imgData = ctx.getImageData(0, 0, boxSize, boxSize);
          const code = jsQR(imgData.data, imgData.width, imgData.height, { inversionAttempts: "attemptBoth" });
          if (code?.data) {
            setQrScanning(false);
            stopCamera();
            handleVerifyTicket(code.data);
            return;
          }
        }
      }
      rafId = window.requestAnimationFrame(scanFrame);
    };
    rafId = window.requestAnimationFrame(scanFrame);
    return () => {
      active = false;
      window.cancelAnimationFrame(rafId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, qrScanning]);

  const resetToWelcome = useCallback(() => {
    setQrScanning(false);
    stopCamera();
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
    setCapturedPhotoUrls((prev) => {
      Object.values(prev).forEach((u) => URL.revokeObjectURL(u));
      return {};
    });
    setSelectedSlots([null, null, null, null]);
    sessionStorage.removeItem(SESSION_KEY);
    setSessionToken(null);
    setTicketInfo(null);
    setSelectedFrameId(null);
    setRetakeCount(0);
    setCurrentAttempt(1);
    setCapturedSlots([]);
    setRecName("");
    setRecStudentId("");
    setRecPhone("");
    setConsentAgreed(false);
    setRecError(null);
    setCodeInput("");
    setVerifyError(null);
    setCamError(null);
    setCaptureError(null);
    setOrderResult(null);
    setPrintCopies(1);
    setAutoReturnLeft(null);
    setStep("welcome");
    loadStatus();
    // Apply deferred PWA Service Worker update safely ONLY when returning to idle welcome screen (7.3)
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.getRegistration().then((reg) => {
        if (reg?.waiting) {
          reg.waiting.postMessage({ type: "SKIP_WAITING" });
        }
      }).catch(() => {});
    }
  }, [loadStatus, previewUrl, stopCamera]);

  const handleBackFromRecipient = useCallback(async () => {
    if (busy) return;
    if (sessionToken) {
      try {
        await apiFetch("/api/kiosk/session/abort", {
          method: "POST",
          headers: { "X-Capture-Session": sessionToken },
        });
      } catch {
        // ignore if already expired
      }
    }
    sessionStorage.removeItem(SESSION_KEY);
    setSessionToken(null);
    setTicketInfo(null);
    setRecName("");
    setRecStudentId("");
    setRecPhone("");
    setConsentAgreed(false);
    setRecError(null);
    setCodeInput("");
    setVerifyError(null);
    setPrintCopies(1);
    setStep("verify");
  }, [busy, sessionToken]);

  // Hardware back button handling (QA-04)
  useEffect(() => {
    const onPopState = () => {
      if (step === "verify" && !sessionToken) {
        resetToWelcome();
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [step, sessionToken, resetToWelcome]);

  // Auto-return countdown on complete screen
  useEffect(() => {
    if (step !== "complete") return;
    const secs = statusData?.capture.auto_return_seconds ?? 25;
    setAutoReturnLeft(secs);
    const t = window.setInterval(() => {
      setAutoReturnLeft((prev) => {
        if (prev === null || prev <= 1) {
          window.clearInterval(t);
          resetToWelcome();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(t);
  }, [step, statusData?.capture.auto_return_seconds, resetToWelcome]);

  // Idle timeout auto-reset when user abandons mid-flow
  useEffect(() => {
    const idleLimit = statusData?.capture.idle_timeout_seconds ?? 120;
    if (step === "welcome" || step === "complete" || capturingActive || idleLimit <= 0) {
      setIdleWarningLeft(null);
      return;
    }
    lastActivityRef.current = Date.now();
    const markActive = () => {
      lastActivityRef.current = Date.now();
      setIdleWarningLeft(null);
    };
    const events = ["pointerdown", "keydown", "touchstart", "input", "scroll"] as const;
    events.forEach((ev) => window.addEventListener(ev, markActive, { passive: true }));

    const timer = window.setInterval(() => {
      const elapsedSec = Math.floor((Date.now() - lastActivityRef.current) / 1000);
      if (elapsedSec >= idleLimit + 15) {
        window.clearInterval(timer);
        setIdleWarningLeft(null);
        if (sessionToken) {
          apiFetch("/api/kiosk/session/abort", { method: "POST", captureSession: sessionToken }).catch(() => {});
        }
        resetToWelcome();
      } else if (elapsedSec >= idleLimit) {
        setIdleWarningLeft(idleLimit + 15 - elapsedSec);
      } else {
        setIdleWarningLeft(null);
      }
    }, 1000);

    return () => {
      events.forEach((ev) => window.removeEventListener(ev, markActive));
      window.clearInterval(timer);
    };
  }, [step, capturingActive, statusData?.capture.idle_timeout_seconds, sessionToken, resetToWelcome]);

  const handleVerifyTicket = async (codeOrToken: string) => {
    const val = codeOrToken.trim();
    if (!val) {
      setVerifyError("촬영 코드를 입력하거나 QR을 스캔해주세요.");
      return;
    }
    setBusy(true);
    setVerifyError(null);
    try {
      const res = await apiFetch<VerifyResponse>("/api/kiosk/tickets/verify", {
        method: "POST",
        body: JSON.stringify({ code_or_token: val }),
      });
      setSessionToken(res.session_token);
      setTicketInfo(res);
      setRetakeCount(res.retake_count);
      setMaxRetakes(res.max_retakes);
      setCurrentAttempt(res.current_attempt);
      setMaxCopies(res.max_selectable_copies);
      setCapturedSlots(res.uploaded_slots);
      if (res.frame_id) setSelectedFrameId(res.frame_id);

      const totalShots = res.capture_shot_count ?? statusData?.capture.capture_shot_count ?? 6;
      if (res.has_final_photo && res.session_status === "reviewing") {
        await fetchPreviewBlob(res.session_token);
        setStep("review");
      } else if (res.frame_id && res.uploaded_slots.length >= totalShots) {
        await loadCapturedPhotos(res.session_token, res.uploaded_slots);
        setSelectedSlots([null, null, null, null]);
        setStep("select");
      } else if (res.frame_id) {
        setStep("capture");
      } else if (res.has_recipient) {
        setStep("frame");
      } else {
        setStep("recipient");
      }
    } catch (err) {
      setVerifyError(err instanceof ApiError ? err.detail : "티켓 확인 중 오류가 발생했습니다.");
    } finally {
      setBusy(false);
    }
  };

  const recNameErr = validateRecipientName(recName);
  const recStudentIdErr = validateStudentId(recStudentId);
  const recPhoneErr = validatePhone(recPhone);
  const recFormValid = !recNameErr && !recStudentIdErr && !recPhoneErr;

  const handleSaveRecipient = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessionToken) return;
    setRecTouched({ name: true, studentId: true, phone: true });
    if (!recFormValid) {
      setRecError("입력 형식을 다시 확인해 주세요.");
      return;
    }
    setRecError(null);
    setBusy(true);
    try {
      await apiFetch("/api/kiosk/session/recipient", {
        method: "POST",
        captureSession: sessionToken,
        body: JSON.stringify({
          name: recName.trim(),
          student_id: recStudentId.trim(),
          phone: recPhone.trim(),
          consent_agreed: consentAgreed,
        }),
      });
      setStep("frame");
    } catch (err) {
      setRecError(err instanceof ApiError ? err.detail : "정보 저장에 실패했습니다.");
    } finally {
      setBusy(false);
    }
  };

  const handleSelectFrame = async (frameId: number) => {
    if (!sessionToken) return;
    setBusy(true);
    try {
      await apiFetch("/api/kiosk/session/frame", {
        method: "POST",
        captureSession: sessionToken,
        body: JSON.stringify({ frame_id: frameId }),
      });
      setSelectedFrameId(frameId);
      setStep("capture");
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "프레임 선택에 실패했습니다.", "error");
    } finally {
      setBusy(false);
    }
  };

  const captureSingleShotBlob = async (): Promise<Blob> => {
    const v = videoRef.current;
    if (!v || v.videoWidth === 0 || v.videoHeight === 0) {
      throw new Error("카메라 영상이 준비되지 않았습니다.");
    }
    const vw = v.videoWidth;
    const vh = v.videoHeight;

    const canvas = document.createElement("canvas");
    const rot = camPrefs.rotation % 360;
    const swap = rot === 90 || rot === 270;
    const outW = swap ? vh : vw;
    const outH = swap ? vw : vh;
    // Keep captured photos in portrait even if device is rotated horizontally
    const finalW = outW > outH ? Math.round((outH * 3) / 4) : outW;
    const finalH = outH;

    canvas.width = finalW;
    canvas.height = finalH;

    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("캔버스 생성 실패");

    ctx.save();
    ctx.filter =
      filterMode === "bright"
        ? "brightness(1.14) contrast(1.04) saturate(1.05)"
        : filterMode === "bw"
        ? "grayscale(1) contrast(1.08)"
        : "none";
    ctx.translate(finalW / 2, finalH / 2);
    if (rot) ctx.rotate((rot * Math.PI) / 180);
    if (camPrefs.mirror) ctx.scale(-1, 1);
    ctx.drawImage(v, 0, 0, vw, vh, -vw / 2, -vh / 2, vw, vh);
    ctx.restore();

    return new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("이미지 인코딩 실패"))),
        "image/jpeg",
        0.92
      );
    });
  };

  const fetchPreviewBlob = async (token: string) => {
    const blob = await apiFetch<Blob>("/api/kiosk/session/preview", { captureSession: token });
    setPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return URL.createObjectURL(blob);
    });
  };

  const totalShots = statusData?.capture.capture_shot_count ?? ticketInfo?.capture_shot_count ?? 6;
  const cdSec = statusData?.capture.countdown_seconds ?? 3;
  const gapSec = statusData?.capture.shot_interval_seconds ?? 5;

  const pauseCapture = () => {
    capturePausedRef.current = true;
    setCapturePaused(true);
    setCountdown(null);
    setIntervalCountdown(null);
  };

  const resumeCapture = () => {
    capturePausedRef.current = false;
    setCapturePaused(false);
    if (resumeResolverRef.current) {
      const resolve = resumeResolverRef.current;
      resumeResolverRef.current = null;
      resolve();
    }
  };

  const waitWhilePaused = async () => {
    if (!capturePausedRef.current) return;
    await new Promise<void>((resolve) => {
      resumeResolverRef.current = resolve;
    });
  };

  const sleepCheckPause = async (ms: number): Promise<boolean> => {
    const stepMs = 100;
    let elapsed = 0;
    while (elapsed < ms) {
      if (capturePausedRef.current) return false;
      await new Promise((r) => setTimeout(r, Math.min(stepMs, ms - elapsed)));
      elapsed += stepMs;
    }
    return !capturePausedRef.current;
  };

  const runCaptureSequence = async () => {
    if (!sessionToken || capturingActive) return;
    capturePausedRef.current = false;
    setCapturePaused(false);
    setCapturingActive(true);
    setCaptureError(null);
    let wakeLock: { release: () => Promise<void> } | null = null;
    try {
      if ("wakeLock" in navigator) {
        wakeLock = await (navigator as unknown as { wakeLock: { request: (t: string) => Promise<{ release: () => Promise<void> }> } }).wakeLock.request("screen").catch(() => null);
      }

      const soundOn = statusData?.capture.sound_enabled ?? false;
      const uploaded: number[] = [];

      for (let slot = 1; slot <= totalShots; slot++) {
        setCurrentSlot(slot);
        while (true) {
          await waitWhilePaused();
          let completedCountdown = true;
          for (let s = cdSec; s >= 1; s--) {
            if (capturePausedRef.current) {
              completedCountdown = false;
              break;
            }
            setCountdown(s);
            if (soundOn) playBeep(s === 1 ? 880 : 660, 120, 0.2);
            const ok = await sleepCheckPause(1000);
            if (!ok) {
              completedCountdown = false;
              break;
            }
          }
          if (completedCountdown && !capturePausedRef.current) {
            break;
          }
          setCountdown(null);
        }
        setCountdown(null);
        setFlashOn(true);
        if (soundOn) playBeep(1100, 180, 0.35);
        setTimeout(() => setFlashOn(false), 180);

        const blob = await captureSingleShotBlob();
        const fd = new FormData();
        fd.append("slot_index", String(slot));
        fd.append("attempt_no", String(currentAttempt));
        fd.append("file", blob, `cut_${slot}.jpg`);

        await apiFetch("/api/kiosk/session/upload", {
          method: "POST",
          captureSession: sessionToken,
          body: fd,
        });
        uploaded.push(slot);
        setCapturedSlots([...uploaded]);

        if (slot < totalShots && gapSec > 0) {
          for (let g = gapSec; g >= 1; g--) {
            if (capturePausedRef.current) {
              setIntervalCountdown(null);
              await waitWhilePaused();
              break;
            }
            setIntervalCountdown(g);
            const ok = await sleepCheckPause(1000);
            if (!ok) {
              setIntervalCountdown(null);
              await waitWhilePaused();
              break;
            }
          }
          setIntervalCountdown(null);
        }
      }

      await loadCapturedPhotos(sessionToken, uploaded);
      setSelectedSlots([null, null, null, null]);
      stopCamera();
      setStep("select");
    } catch (err) {
      setCaptureError(err instanceof ApiError ? err.detail : err instanceof Error ? err.message : "촬영 중 오류가 발생했습니다.");
    } finally {
      capturePausedRef.current = false;
      setCapturePaused(false);
      resumeResolverRef.current = null;
      setCapturingActive(false);
      setCountdown(null);
      setIntervalCountdown(null);
      wakeLock?.release().catch(() => {});
    }
  };

  const handleFinalizeSelected = async () => {
    if (!sessionToken) return;
    if (selectedSlots.some((s) => s === null)) {
      toast("4개의 사진을 모두 선택해주세요.", "error");
      return;
    }
    setBusy(true);
    try {
      await apiFetch("/api/kiosk/session/finalize", {
        method: "POST",
        captureSession: sessionToken,
        body: JSON.stringify({ selected_slots: selectedSlots }),
      });
      await fetchPreviewBlob(sessionToken);
      setStep("review");
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "사진 합성에 실패했습니다.", "error");
    } finally {
      setBusy(false);
    }
  };

  const handleRetake = async () => {
    if (!sessionToken || retakeCount >= maxRetakes) return;
    setBusy(true);
    try {
      const res = await apiFetch<{ retake_count: number; current_attempt: number }>("/api/kiosk/session/retake", {
        method: "POST",
        captureSession: sessionToken,
      });
      setRetakeCount(res.retake_count);
      setCurrentAttempt(res.current_attempt);
      setCapturedSlots([]);
      setStep("capture");
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "재촬영 요청에 실패했습니다.", "error");
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmCopies = async () => {
    if (!sessionToken) return;
    setBusy(true);
    try {
      const res = await apiFetch<{
        display_queue_no: string;
        requested_copies: number;
        estimated_wait_seconds: number | null;
        is_mock: boolean;
      }>("/api/kiosk/session/print-order", {
        method: "POST",
        captureSession: sessionToken,
        body: JSON.stringify({ copies: printCopies }),
      });
      setOrderResult(res);
      sessionStorage.removeItem(SESSION_KEY);
      setStep("complete");
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "인화 신청에 실패했습니다.", "error");
    } finally {
      setBusy(false);
    }
  };

  const opBlocked = statusData && !statusData.can_accept_new && step === "welcome";

  useEffect(() => {
    if (statusData?.event.site_tab_title) {
      document.title = statusData.event.site_tab_title;
    }
  }, [statusData?.event.site_tab_title]);

  return (
    <div className="min-h-dvh bg-stone-100 text-stone-900 flex flex-col break-keep">
      {/* Top minimal bar */}
      <header className="bg-white border-b border-stone-200 px-5 py-3.5 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <img src="/icon.svg" alt="CODEON" className="w-8 h-8 rounded" />
          <div>
            <p className="text-xs font-semibold tracking-wider text-stone-500">
              {statusData?.event.brand_en_name || "CODEON PHOTOBOOTH"}
            </p>
            <h1 className="text-sm font-bold text-stone-900">
              {statusData?.event.brand_ko_title?.trim() ||
                `${statusData?.event.school_name ? `${statusData.event.school_name} ` : ""}${statusData?.event.club_name || "코드온"} 포토부스`}
            </h1>
          </div>
        </div>
        <div className="flex items-center gap-3 text-xs">
          {ticketInfo?.is_test && (
            <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300 font-semibold">
              테스트 모드
            </span>
          )}
          {networkError && (
            <span className="flex items-center gap-1 px-2.5 py-1 rounded bg-red-50 text-red-700 border border-red-200 font-medium">
              <WifiOff className="w-3.5 h-3.5" /> 오프라인
            </span>
          )}
          <button
            type="button"
            onClick={() => {
              if (!document.fullscreenElement) {
                document.documentElement.requestFullscreen().catch(() => {});
              } else {
                document.exitFullscreen().catch(() => {});
              }
            }}
            title="전체 화면"
            className="min-h-[38px] p-2 rounded-lg border border-stone-300 text-stone-700 hover:bg-stone-100"
          >
            <Maximize2 className="w-4 h-4" />
          </button>
          {step !== "welcome" && step !== "complete" && (
            <button
              onClick={async () => {
                if (!sessionToken) {
                  resetToWelcome();
                  return;
                }
                if (await webConfirm("촬영을 중단하고 처음 화면으로 돌아갈까요?\n(임시 예약된 인화지는 반환됩니다)", "촬영 중단")) {
                  await apiFetch("/api/kiosk/session/abort", { method: "POST", captureSession: sessionToken }).catch(() => {});
                  resetToWelcome();
                }
              }}
              className="min-h-[44px] min-w-[44px] px-4 py-2.5 rounded-lg border border-stone-300 text-stone-700 hover:bg-stone-100 font-semibold text-sm"
            >
              처음으로
            </button>
          )}
        </div>
      </header>

      <main className="flex-1 flex items-start sm:items-center justify-center p-3 sm:p-6 overflow-y-auto">
        {/* 1. WELCOME */}
        {step === "welcome" && (
          <div className="my-auto w-full max-w-2xl bg-white border border-stone-200 rounded-xl p-6 sm:p-8 md:p-12 text-center space-y-6">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-stone-100 border border-stone-200 text-xs font-semibold text-stone-700">
              {statusData?.event.event_date || "2026.12.24"} · {statusData?.event.event_name || "동아리 발표회"}
            </div>
            <h2 className="text-3xl md:text-5xl font-extrabold tracking-tight text-stone-900">
              코드온 네컷 포토부스
            </h2>
            <p className="text-base md:text-lg text-stone-600 max-w-md mx-auto">
              {statusData?.event.user_notice || "실물 티켓 앞면의 QR 코드를 스캔하거나 촬영 코드를 입력해 주세요."}
            </p>

            {opBlocked ? (
              <div className="p-5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 font-medium">
                {statusData?.inventory_exhausted
                  ? "인화지가 모두 소진되어 신규 촬영을 마감했습니다."
                  : statusData?.operation_status === "paused"
                  ? "잠시 운영 준비 중입니다. 운영진의 안내를 기다려주세요."
                  : statusData?.operation_status === "closed"
                  ? "오늘 포토부스 촬영 접수가 종료되었습니다."
                  : "프린터 점검 중으로 잠시 접수를 일시정지했습니다."}
              </div>
            ) : (
              <button
                onClick={() => {
                  window.history.pushState({ step: "verify" }, "", "/");
                  setStep("verify");
                }}
                className="w-full max-w-sm mx-auto py-5 px-8 rounded-xl bg-stone-900 text-white text-xl font-bold hover:bg-stone-800 active:scale-[0.99] transition flex items-center justify-center gap-3"
              >
                <Camera className="w-6 h-6" />
                <span>촬영 시작하기</span>
              </button>
            )}

            <div className="pt-4 border-t border-stone-100 space-y-2">
              <div className="grid grid-cols-3 gap-4 text-xs text-stone-500">
                <div>01. 티켓 인증</div>
                <div>02. {totalShots}컷 촬영 · 4컷 선택</div>
                <div>03. 자동 인화 및 수령</div>
              </div>
              <p className="text-[11px] text-stone-400">
                촬영 카운트다운 {cdSec}초 · 컷 사이 대기 {gapSec}초
              </p>
            </div>
          </div>
        )}

        {/* 2. VERIFY TICKET */}
        {step === "verify" && (
          <div className="w-full max-w-xl bg-white border border-stone-200 rounded-xl p-6 md:p-8 space-y-6">
            <div>
              {!sessionToken && (
                <button
                  type="button"
                  onClick={resetToWelcome}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-stone-500 hover:text-stone-900 mb-2"
                >
                  <ArrowLeft className="w-3.5 h-3.5" /> 이전
                </button>
              )}
              <span className="block text-xs font-semibold text-stone-500">STEP 1 / 5</span>
              <h2 className="text-2xl font-bold mt-1">티켓 인증</h2>
              <p className="text-sm text-stone-600 mt-1">티켓 앞면의 촬영용 QR을 스캔하거나 촬영 코드를 입력해주세요.</p>
            </div>

            {verifyError && (
              <div className="flex items-start gap-2.5 p-3.5 rounded-lg bg-red-50 border border-red-200 text-red-800 text-sm">
                <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
                <span>{verifyError}</span>
              </div>
            )}

            <div className="space-y-3">
              <button
                type="button"
                onClick={() => setQrScanning((v) => !v)}
                className="w-full py-4 px-5 rounded-lg border-2 border-stone-900 bg-stone-50 hover:bg-stone-100 font-bold flex items-center justify-center gap-2.5 text-stone-900"
              >
                <QrCode className="w-5 h-5" />
                <span>{qrScanning ? "QR 스캔 카메라 닫기" : "카메라로 촬영용 QR 스캔하기"}</span>
              </button>

              {qrScanning && (
                <div className="relative rounded-xl overflow-hidden bg-black aspect-square w-full max-w-[320px] mx-auto border border-stone-300">
                  <video ref={videoRef} playsInline muted className="w-full h-full object-cover" />
                  <canvas ref={qrCanvasRef} className="hidden" />
                  <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                    <div className="w-44 h-44 sm:w-52 sm:h-52 border-2 border-white/85 rounded-lg" />
                  </div>
                </div>
              )}
            </div>

            <div className="relative flex items-center py-1">
              <div className="flex-grow border-t border-stone-200" />
              <span className="px-3 text-xs text-stone-400">또는 촬영 코드 직접 입력</span>
              <div className="flex-grow border-t border-stone-200" />
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleVerifyTicket(codeInput);
              }}
              className="space-y-4"
            >
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-sm font-semibold text-stone-700">
                    촬영 코드 <span className="text-red-500">*</span>
                  </label>
                  <span className="text-xs text-stone-500">
                    <span className="text-red-500 font-semibold">*</span> 표시는 필수 입력 항목입니다.
                  </span>
                </div>
                <input
                  type="text"
                  required
                  value={codeInput}
                  onChange={(e) => setCodeInput(normalizeCodeInput(e.target.value))}
                  placeholder="예: A7K4-X9P2"
                  maxLength={9}
                  className="w-full px-4 py-4 text-center text-2xl font-mono font-bold tracking-widest border border-stone-300 rounded-lg focus:outline-none focus:border-stone-900 uppercase"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="w-full py-4 rounded-lg bg-stone-900 text-white font-bold text-lg hover:bg-stone-800 disabled:opacity-50"
              >
                {busy ? "확인 중..." : "촬영 코드 확인"}
              </button>
            </form>
          </div>
        )}

        {/* 3. RECIPIENT INFO */}
        {step === "recipient" && (
          <form onSubmit={handleSaveRecipient} className="w-full max-w-xl bg-white border border-stone-200 rounded-xl p-6 md:p-8 space-y-5">
            <div>
              <button
                type="button"
                disabled={busy}
                onClick={handleBackFromRecipient}
                className="inline-flex items-center gap-1 text-xs font-semibold text-stone-500 hover:text-stone-900 mb-2 disabled:opacity-40"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> 이전 (티켓 다시 인증)
              </button>
              <span className="block text-xs font-semibold text-stone-500">STEP 2 / 5</span>
              <h2 className="text-2xl font-bold mt-1">대표 수령인 정보 입력</h2>
              <p className="text-sm text-stone-600 mt-1">인화 오류 또는 미수령 시 연락과 본인 확인을 위해 대표 수령인 1명의 정보를 입력합니다.</p>
              <p className="text-xs text-stone-500 mt-1.5">
                <span className="text-red-500 font-semibold">*</span> 표시는 필수 입력 항목입니다.
              </p>
            </div>

            {recError && (
              <div className="flex items-start gap-2 p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-sm">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{recError}</span>
              </div>
            )}

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-semibold mb-1.5">
                  대표 수령인 이름 <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={recName}
                  onChange={(e) => setRecName(e.target.value.replace(/[^가-힣ㄱ-ㅎㅏ-ㅣa-zA-Z\s]/g, ""))}
                  onBlur={() => setRecTouched((t) => ({ ...t, name: true }))}
                  placeholder="홍길동 (한글/영문 2~10자)"
                  className={`w-full px-4 py-3 border rounded-lg focus:outline-none ${
                    recTouched.name && recNameErr ? "border-red-500 focus:border-red-600" : "border-stone-300 focus:border-stone-900"
                  }`}
                />
                {recTouched.name && recNameErr && <p className="text-xs text-red-600 mt-1">{recNameErr}</p>}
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
                  value={recStudentId}
                  onChange={(e) => setRecStudentId(e.target.value.replace(/\D/g, "").slice(0, 5))}
                  onBlur={() => setRecTouched((t) => ({ ...t, studentId: true }))}
                  placeholder={statusData?.capture.student_id_hint || "예: 10305 (5자리 숫자)"}
                  className={`w-full px-4 py-3 border rounded-lg focus:outline-none ${
                    recTouched.studentId && recStudentIdErr ? "border-red-500 focus:border-red-600" : "border-stone-300 focus:border-stone-900"
                  }`}
                />
                {recTouched.studentId && recStudentIdErr && <p className="text-xs text-red-600 mt-1">{recStudentIdErr}</p>}
              </div>
              <div>
                <label className="block text-sm font-semibold mb-1.5">
                  전화번호 <span className="text-red-500">*</span>
                </label>
                <input
                  type="tel"
                  required
                  inputMode="numeric"
                  value={recPhone}
                  onChange={(e) => setRecPhone(formatPhoneInput(e.target.value))}
                  onBlur={() => setRecTouched((t) => ({ ...t, phone: true }))}
                  placeholder="010-0000-0000"
                  className={`w-full px-4 py-3 border rounded-lg focus:outline-none ${
                    recTouched.phone && recPhoneErr ? "border-red-500 focus:border-red-600" : "border-stone-300 focus:border-stone-900"
                  }`}
                />
                {recTouched.phone && recPhoneErr && <p className="text-xs text-red-600 mt-1">{recPhoneErr}</p>}
              </div>
            </div>

            <div className="p-4 rounded-lg bg-stone-50 border border-stone-200 space-y-2.5 text-xs text-stone-600">
              <div className="flex items-center gap-1.5 font-semibold text-stone-800">
                <ShieldCheck className="w-4 h-4" />
                <span>개인정보 수집·이용 안내 (보관기간: {statusData?.capture.retention_days ?? 16}일)</span>
              </div>
              <p className="leading-relaxed">{statusData?.capture.privacy_notice}</p>
              <label className="flex items-center gap-2.5 pt-1 text-sm font-semibold text-stone-900 cursor-pointer">
                <input
                  type="checkbox"
                  checked={consentAgreed}
                  onChange={(e) => setConsentAgreed(e.target.checked)}
                  className="w-5 h-5 accent-stone-900"
                />
                <span>
                  위 개인정보 수집·이용 및 팀원 촬영 안내에 동의합니다. <span className="text-red-500">*</span>
                </span>
              </label>
            </div>

            <button
              type="submit"
              disabled={busy || !consentAgreed}
              className="w-full py-4 rounded-lg bg-stone-900 text-white font-bold text-lg hover:bg-stone-800 disabled:opacity-40"
            >
              {busy ? "저장 중..." : "다음 (프레임 선택)"}
            </button>
          </form>
        )}

        {/* 4. FRAME SELECTION */}
        {step === "frame" && (
          <div className="my-auto w-full max-w-6xl bg-white border border-stone-200 rounded-xl flex flex-col max-h-[calc(100dvh-110px)] overflow-hidden">
            <div className="shrink-0 px-5 pt-5 pb-3.5 sm:px-7 sm:pt-6 sm:pb-4 border-b border-stone-100 bg-white flex flex-wrap items-end justify-between gap-2">
              <div>
                <span className="text-xs font-semibold text-stone-500">STEP 3 / 6</span>
                <h2 className="text-xl sm:text-2xl font-bold mt-0.5">프레임 선택</h2>
                <p className="text-xs sm:text-sm text-stone-600 mt-0.5">
                  원하는 2×2 네컷 프레임을 선택해주세요. (총 {(statusData?.frames || []).length}종)
                </p>
              </div>
              {(statusData?.frames || []).length > 6 && (
                <span className="text-xs text-stone-500">아래로 스크롤하여 더 많은 프레임을 확인하세요</span>
              )}
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-4 sm:p-6">
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3 sm:gap-4">
                {(statusData?.frames || []).map((f) => (
                  <button
                    key={f.id}
                    disabled={busy}
                    onClick={() => handleSelectFrame(f.id)}
                    className="group text-left border-2 border-stone-200 hover:border-stone-900 active:scale-[0.98] rounded-xl p-2.5 sm:p-3.5 transition bg-stone-50 hover:bg-white flex flex-col"
                  >
                    <div className="aspect-[2/3] w-full rounded-lg overflow-hidden bg-stone-200 border border-stone-200 mb-2.5">
                      {f.thumb_url ? (
                        <img src={f.thumb_url} alt={f.name} loading="lazy" className="w-full h-full object-cover" />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-stone-400">
                          <ImageIcon className="w-8 h-8" />
                        </div>
                      )}
                    </div>
                    <div className="font-bold text-sm sm:text-base text-stone-900 line-clamp-1">{f.name}</div>
                    {f.description && <div className="text-xs text-stone-500 mt-0.5 line-clamp-2">{f.description}</div>}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* 5. CAMERA CAPTURE */}
        {step === "capture" && (
          <div className="my-auto w-full max-w-5xl bg-white border border-stone-200 rounded-xl p-3 sm:p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="text-xs font-semibold text-stone-500">
                  STEP 4 / 6 · {currentAttempt > 1 ? "재촬영" : "사진 촬영"}
                </span>
                <h2 className="text-lg sm:text-xl font-bold">{totalShots}컷 촬영 ({capturedSlots.length}/{totalShots} 완료)</h2>
                <p className="text-xs text-stone-500 mt-0.5">
                  촬영 카운트다운 {cdSec}초 · 다음 컷 대기 {gapSec}초
                </p>
              </div>

              {camPermission === "granted" && !capturingActive && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <select
                    value={camPrefs.deviceId}
                    onChange={(e) => {
                      const id = e.target.value;
                      setCamPrefs((p) => ({ ...p, deviceId: id }));
                      startCamera(id);
                    }}
                    className="min-h-[38px] max-w-[140px] sm:max-w-[180px] px-2.5 py-1.5 border border-stone-300 rounded-lg bg-white truncate"
                  >
                    <option value="">기본 카메라</option>
                    {cameras.map((c, idx) => (
                      <option key={c.deviceId} value={c.deviceId}>
                        {c.label || `카메라 ${idx + 1}`}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => setCamPrefs((p) => ({ ...p, mirror: !p.mirror }))}
                    className={`min-h-[38px] px-2.5 py-1.5 border rounded-lg flex items-center gap-1 whitespace-nowrap ${camPrefs.mirror ? "bg-stone-900 text-white border-stone-900" : "border-stone-300"}`}
                  >
                    <FlipHorizontal className="w-3.5 h-3.5 shrink-0" /> 좌우반전
                  </button>
                  <button
                    type="button"
                    onClick={() => setCamPrefs((p) => ({ ...p, rotation: (p.rotation + 90) % 360 }))}
                    className="min-h-[38px] px-2.5 py-1.5 border border-stone-300 rounded-lg flex items-center gap-1 whitespace-nowrap"
                  >
                    <RotateCw className="w-3.5 h-3.5 shrink-0" /> {camPrefs.rotation}°
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowGrid((g) => !g)}
                    className={`min-h-[38px] px-2.5 py-1.5 border rounded-lg flex items-center gap-1 whitespace-nowrap ${showGrid ? "bg-stone-900 text-white border-stone-900" : "border-stone-300"}`}
                    title="구도 가이드선 표시"
                  >
                    <Grid3x3 className="w-3.5 h-3.5 shrink-0" /> 가이드선
                  </button>
                  <select
                    value={filterMode}
                    onChange={(e) => setFilterMode(e.target.value as "none" | "bright" | "bw")}
                    className="min-h-[38px] px-2.5 py-1.5 border border-stone-300 rounded-lg bg-white"
                    title="촬영 톤 보정"
                  >
                    <option value="none">기본 톤</option>
                    <option value="bright">밝게</option>
                    <option value="bw">흑백</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => startCamera()}
                    className="min-h-[38px] px-2.5 py-1.5 border border-stone-300 rounded-lg flex items-center gap-1 whitespace-nowrap"
                  >
                    <RefreshCw className="w-3.5 h-3.5 shrink-0" /> 재연결
                  </button>
                </div>
              )}
            </div>

            {(camError || captureError) && (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-sm flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{camError || captureError}</span>
              </div>
            )}

            {camPermission !== "granted" ? (
              <div className="py-12 sm:py-16 px-6 text-center bg-stone-50 border border-stone-200 rounded-xl space-y-4">
                <Camera className="w-12 h-12 mx-auto text-stone-700" />
                <p className="text-base sm:text-lg font-semibold">촬영을 위해 이 기기의 카메라 권한이 필요합니다.</p>
                <button
                  onClick={() => startCamera()}
                  className="px-8 py-4 rounded-xl bg-stone-900 text-white font-bold text-lg hover:bg-stone-800"
                >
                  카메라 사용 허용
                </button>
              </div>
            ) : (
              <div
                className={`grid gap-3 sm:gap-4 items-center ${
                  isPortrait ? "grid-cols-1" : "grid-cols-1 sm:grid-cols-[1fr_240px]"
                }`}
              >
                {(() => {
                  const rotSwap = camPrefs.rotation % 180 !== 0;
                  const streamW = videoSize ? (rotSwap ? videoSize.h : videoSize.w) : 3;
                  const streamH = videoSize ? (rotSwap ? videoSize.w : videoSize.h) : 4;
                  const isLandscapeStream = streamW > streamH;
                  const boxW = isLandscapeStream ? 3 : streamW;
                  const boxH = isLandscapeStream ? 4 : streamH;
                  const displayRatio = boxW / boxH;
                  const maxH = "56dvh";
                  return (
                <div
                  className="relative bg-black rounded-xl overflow-hidden mx-auto w-full flex items-center justify-center"
                  style={{
                    aspectRatio: `${boxW} / ${boxH}`,
                    maxHeight: maxH,
                    maxWidth: `calc(${maxH} * ${displayRatio})`,
                  }}
                >
                  <video
                    ref={videoRef}
                    playsInline
                    muted
                    onLoadedMetadata={(e) => {
                      const v = e.currentTarget;
                      if (v.videoWidth > 0 && v.videoHeight > 0) {
                        setVideoSize({ w: v.videoWidth, h: v.videoHeight });
                      }
                    }}
                    onResize={(e) => {
                      const v = e.currentTarget;
                      if (v.videoWidth > 0 && v.videoHeight > 0) {
                        setVideoSize({ w: v.videoWidth, h: v.videoHeight });
                      }
                    }}
                    style={{
                      transform: `${camPrefs.mirror ? "scaleX(-1)" : ""} rotate(${camPrefs.rotation}deg)`,
                      filter:
                        filterMode === "bright"
                          ? "brightness(1.14) contrast(1.04) saturate(1.05)"
                          : filterMode === "bw"
                          ? "grayscale(1) contrast(1.08)"
                          : "none",
                    }}
                    className={`w-full h-full ${isLandscapeStream ? "object-cover" : "object-contain"}`}
                  />

                  {showGrid && (
                    <div className="absolute inset-0 pointer-events-none">
                      <div className="absolute inset-y-0 left-1/3 w-px bg-white/35" />
                      <div className="absolute inset-y-0 left-2/3 w-px bg-white/35" />
                      <div className="absolute inset-x-0 top-1/3 h-px bg-white/35" />
                      <div className="absolute inset-x-0 top-2/3 h-px bg-white/35" />
                      <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-5 h-5 border border-white/60 rounded-full" />
                    </div>
                  )}

                  {capturePaused && (
                    <div className="absolute inset-0 bg-black/55 flex flex-col items-center justify-center gap-2 text-white pointer-events-none">
                      <Pause className="w-10 h-10" />
                      <span className="text-lg font-bold">{currentSlot}번째 컷 일시정지됨</span>
                      <span className="text-xs text-stone-200">계속하기를 누르면 {currentSlot}컷 카운트다운을 다시 시작합니다</span>
                    </div>
                  )}

                  {countdown !== null && (
                    <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                      <span className="text-7xl sm:text-8xl font-black text-white drop-shadow-lg">{countdown}</span>
                    </div>
                  )}

                  {intervalCountdown !== null && (
                    <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                      <div className="px-5 py-2.5 rounded-xl bg-black/70 text-white text-lg sm:text-xl font-bold shadow-lg">
                        다음 컷 준비 중... ({intervalCountdown}초)
                      </div>
                    </div>
                  )}

                  {flashOn && <div className="absolute inset-0 bg-white pointer-events-none" />}
                </div>
                  );
                })()}

                <div className="space-y-3">
                  <div className="p-3 bg-stone-50 border border-stone-200 rounded-lg space-y-2">
                    <div className="text-xs font-semibold text-stone-500">촬영 진행 ({capturedSlots.length}/{totalShots})</div>
                    <div
                      className={`grid gap-1.5 ${
                        isPortrait ? "grid-cols-3 sm:grid-cols-6" : "grid-cols-3 sm:grid-cols-2"
                      }`}
                    >
                      {Array.from({ length: totalShots }, (_, idx) => idx + 1).map((n) => (
                        <div
                          key={n}
                          className={`py-1.5 text-center rounded font-bold text-xs sm:text-sm border ${
                            capturedSlots.includes(n)
                              ? "bg-emerald-50 border-emerald-300 text-emerald-800"
                              : capturingActive && currentSlot === n
                              ? "bg-stone-900 border-stone-900 text-white"
                              : "bg-white border-stone-200 text-stone-400"
                          }`}
                        >
                          {n}컷
                        </div>
                      ))}
                    </div>
                  </div>

                  {!capturingActive ? (
                    <button
                      onClick={runCaptureSequence}
                      className="w-full py-4 rounded-xl bg-stone-900 text-white font-bold text-lg sm:text-xl hover:bg-stone-800"
                    >
                      {totalShots}컷 촬영 시작
                    </button>
                  ) : capturePaused ? (
                    <button
                      type="button"
                      onClick={resumeCapture}
                      className="w-full py-4 px-3 rounded-xl bg-emerald-700 text-white font-bold text-sm sm:text-base hover:bg-emerald-600 flex items-center justify-center gap-1.5 whitespace-nowrap"
                    >
                      <Play className="w-4 h-4 shrink-0" />
                      <span>계속하기 ({currentSlot}컷 재시작)</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={pauseCapture}
                      className="w-full py-4 px-3 rounded-xl bg-amber-600 text-white font-bold text-sm sm:text-base hover:bg-amber-500 flex items-center justify-center gap-1.5 whitespace-nowrap"
                    >
                      <Pause className="w-4 h-4 shrink-0" />
                      <span>잠깐 일시정지</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* 5.5 SELECT 4 FROM N SHOTS WITH FRAME PREVIEW */}
        {step === "select" && (
          <div className="my-auto w-full max-w-5xl bg-white border border-stone-200 rounded-xl p-4 sm:p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="text-xs font-semibold text-stone-500">STEP 5 / 6</span>
                <h2 className="text-xl sm:text-2xl font-bold mt-0.5">네컷 사진 고르기 ({selectedSlots.filter((s) => s !== null).length}/4)</h2>
                <p className="text-xs sm:text-sm text-stone-600 mt-0.5">
                  오른쪽 촬영 사진 중 4장을 순서대로 눌러 프레임에 채워주세요. 프레임 칸을 누르면 취소됩니다.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedSlots([null, null, null, null])}
                className="px-3 py-2 border border-stone-300 rounded-lg text-xs font-semibold hover:bg-stone-50"
              >
                선택 초기화
              </button>
            </div>

            {(() => {
              const activeFrame = statusData?.frames.find((f) => f.id === selectedFrameId) || null;
              const frameSlots = activeFrame?.slots && activeFrame.slots.length === 4
                ? activeFrame.slots
                : [
                    { x: 64, y: 120, w: 516, h: 688 },
                    { x: 620, y: 120, w: 516, h: 688 },
                    { x: 64, y: 848, w: 516, h: 688 },
                    { x: 620, y: 848, w: 516, h: 688 },
                  ];
              return (
                <div className="grid grid-cols-1 md:grid-cols-[300px_1fr] gap-5 items-start">
                  {/* Live Frame Preview */}
                  <div className="mx-auto w-full max-w-[260px] sm:max-w-[300px] space-y-2">
                    <div className="relative aspect-[2/3] w-full rounded-lg overflow-hidden border border-stone-300 bg-stone-100 shadow-sm">
                      {activeFrame?.bg_url && (
                        <img src={activeFrame.bg_url} alt={activeFrame.name} className="absolute inset-0 w-full h-full object-cover pointer-events-none" />
                      )}
                      {frameSlots.map((sl, slotIdx) => {
                        const chosenPhotoIdx = selectedSlots[slotIdx];
                        const photoUrl = chosenPhotoIdx ? capturedPhotoUrls[chosenPhotoIdx] : null;
                        return (
                          <button
                            key={slotIdx}
                            type="button"
                            onClick={() => {
                              if (chosenPhotoIdx === null) return;
                              setSelectedSlots((prev) => prev.map((v, i) => (i === slotIdx ? null : v)));
                            }}
                            style={{
                              left: `${(sl.x / 1200) * 100}%`,
                              top: `${(sl.y / 1800) * 100}%`,
                              width: `${(sl.w / 1200) * 100}%`,
                              height: `${(sl.h / 1800) * 100}%`,
                            }}
                            className="absolute overflow-hidden flex items-center justify-center bg-stone-200/80 border border-dashed border-stone-400 hover:border-stone-900 transition"
                          >
                            {photoUrl ? (
                              <img src={photoUrl} alt={`${slotIdx + 1}번 칸`} className="w-full h-full object-cover" />
                            ) : (
                              <span className="text-xs font-bold text-stone-600 bg-white/80 px-2 py-0.5 rounded">{slotIdx + 1}번 칸</span>
                            )}
                          </button>
                        );
                      })}
                      {activeFrame?.overlay_url && (
                        <img src={activeFrame.overlay_url} alt="" className="absolute inset-0 w-full h-full object-cover pointer-events-none" />
                      )}
                    </div>
                  </div>

                  {/* Captured Photos Grid */}
                  <div className="space-y-4">
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                      {Array.from({ length: totalShots }, (_, idx) => idx + 1).map((shotIdx) => {
                        const url = capturedPhotoUrls[shotIdx];
                        const assignedSlot = selectedSlots.indexOf(shotIdx);
                        const isChosen = assignedSlot !== -1;
                        return (
                          <button
                            key={shotIdx}
                            type="button"
                            disabled={!url}
                            onClick={() => {
                              if (isChosen) {
                                setSelectedSlots((prev) => prev.map((v) => (v === shotIdx ? null : v)));
                              } else {
                                const emptyIdx = selectedSlots.indexOf(null);
                                if (emptyIdx === -1) {
                                  toast("이미 4장을 모두 선택했습니다. 프레임 칸을 눌러 교체하세요.", "info");
                                  return;
                                }
                                setSelectedSlots((prev) => prev.map((v, i) => (i === emptyIdx ? shotIdx : v)));
                              }
                            }}
                            className={`relative aspect-[3/4] rounded-xl overflow-hidden border-2 transition ${
                              isChosen ? "border-stone-900 ring-2 ring-stone-900/20" : "border-stone-200 hover:border-stone-400"
                            }`}
                          >
                            {url ? (
                              <img src={url} alt={`${shotIdx}번째 사진`} className="w-full h-full object-cover" />
                            ) : (
                              <div className="w-full h-full bg-stone-100 flex items-center justify-center text-xs text-stone-400">로딩 중</div>
                            )}
                            <span className="absolute top-2 left-2 px-2 py-0.5 rounded bg-black/60 text-white text-xs font-bold">
                              #{shotIdx}
                            </span>
                            {isChosen && (
                              <span className="absolute top-2 right-2 w-7 h-7 rounded-full bg-stone-900 text-white text-xs font-extrabold flex items-center justify-center shadow">
                                {assignedSlot + 1}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setSelectedSlots((prev) => {
                            const next = [...prev];
                            const used = new Set(next.filter((x): x is number => x !== null));
                            for (let i = 0; i < next.length; i++) {
                              if (next[i] === null) {
                                const candidate = Array.from({ length: totalShots }, (_, idx) => idx + 1).find(
                                  (n) => !used.has(n) && Boolean(capturedPhotoUrls[n])
                                );
                                if (candidate !== undefined) {
                                  next[i] = candidate;
                                  used.add(candidate);
                                }
                              }
                            }
                            return next;
                          });
                        }}
                        className="flex-1 py-2.5 px-3 rounded-lg border border-stone-300 bg-stone-50 text-xs font-semibold text-stone-800 hover:bg-stone-100"
                      >
                        빈 칸 자동 채우기
                      </button>
                      <button
                        type="button"
                        disabled={busy || selectedSlots.every((s) => s === null)}
                        onClick={() => setSelectedSlots([null, null, null, null])}
                        className="py-2.5 px-3 rounded-lg border border-stone-300 bg-white text-xs font-semibold text-stone-600 hover:bg-stone-50 disabled:opacity-40"
                      >
                        선택 초기화
                      </button>
                    </div>

                    <button
                      type="button"
                      disabled={busy || selectedSlots.some((s) => s === null)}
                      onClick={handleFinalizeSelected}
                      className="w-full py-4 rounded-xl bg-stone-900 text-white font-bold text-lg hover:bg-stone-800 disabled:opacity-40"
                    >
                      {busy ? "사진 합성 중..." : `선택 완료 (${selectedSlots.filter((s) => s !== null).length}/4)`}
                    </button>
                  </div>
                </div>
              );
            })()}
          </div>
        )}

        {/* 6. REVIEW & RETAKE */}
        {step === "review" && (
          <div className="w-full max-w-3xl bg-white border border-stone-200 rounded-xl p-6 md:p-8 space-y-6">
            <div className="text-center">
              <span className="text-xs font-semibold text-stone-500">STEP 5 / 5</span>
              <h2 className="text-2xl font-bold mt-1">촬영 결과 확인</h2>
              <p className="text-sm text-stone-600 mt-1">
                {retakeCount < maxRetakes
                  ? "마음에 들지 않으면 최대 1회 재촬영할 수 있습니다."
                  : "최종 사진이 확정되었습니다. 인화 매수를 선택해주세요."}
              </p>
            </div>

            <div className="max-w-sm mx-auto space-y-2">
              <div className="rounded-lg overflow-hidden border border-stone-200 bg-stone-100 aspect-[2/3]">
                {previewUrl && <img src={previewUrl} alt="최종 네컷 미리보기" className="w-full h-full object-contain" />}
              </div>
              <div className="flex justify-end pr-1">
                <div className="inline-flex items-center gap-1.5 text-xs text-stone-600 bg-stone-50 border border-stone-200 rounded-lg px-3 py-1.5">
                  <span className="text-sm leading-none font-bold text-stone-800">↑</span>
                  <span>우측 하단 QR로 완성본 사진 파일을 다운받을 수 있어요</span>
                </div>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-3 max-w-md mx-auto">
              <button
                disabled={busy}
                onClick={() => setStep("copies")}
                className="flex-1 py-4 px-6 rounded-xl bg-stone-900 text-white font-bold text-lg hover:bg-stone-800"
              >
                이 사진으로 결정
              </button>
              {retakeCount < maxRetakes && (
                <button
                  disabled={busy}
                  onClick={handleRetake}
                  className="flex-1 py-4 px-6 rounded-xl border-2 border-stone-300 text-stone-800 font-bold text-lg hover:bg-stone-50"
                >
                  한 번 더 촬영하기
                </button>
              )}
            </div>
          </div>
        )}

        {/* 7. PRINT COPIES */}
        {step === "copies" && (
          <div className="w-full max-w-md bg-white border border-stone-200 rounded-xl p-6 md:p-8 space-y-6 text-center">
            <Printer className="w-12 h-12 mx-auto text-stone-800" />
            <div>
              <h2 className="text-2xl font-bold">몇 장을 인화할까요?</h2>
              <p className="text-sm text-stone-600 mt-1">팀원 수에 맞게 인화 매수를 선택해주세요. (최대 {maxCopies}장)</p>
            </div>

            <select
              value={printCopies}
              onChange={(e) => setPrintCopies(Number(e.target.value))}
              className="w-full px-4 py-4 text-center text-2xl font-bold border-2 border-stone-900 rounded-xl bg-white"
            >
              {Array.from({ length: maxCopies }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>
                  {n}장
                </option>
              ))}
            </select>

            <button
              disabled={busy}
              onClick={handleConfirmCopies}
              className="w-full py-4 rounded-xl bg-stone-900 text-white font-bold text-lg hover:bg-stone-800 disabled:opacity-50"
            >
              {busy ? "저장 및 인화 등록 중..." : "인화 신청 완료"}
            </button>
          </div>
        )}

        {/* 8. COMPLETE */}
        {step === "complete" && orderResult && (
          <div className="w-full max-w-lg bg-white border border-stone-200 rounded-xl p-8 md:p-10 text-center space-y-6">
            <CheckCircle2 className="w-14 h-14 mx-auto text-emerald-600" />
            <h2 className="text-2xl md:text-3xl font-extrabold">촬영이 완료되었습니다!</h2>

            <div className="p-6 rounded-xl bg-stone-900 text-white space-y-2 shadow-sm">
              <p className="text-xs font-semibold tracking-wider text-stone-300">전광판에서 이 번호를 확인하세요</p>
              <p className="text-5xl md:text-6xl font-black tracking-tight text-white">{orderResult.display_queue_no}</p>
              <div className="pt-2 flex flex-wrap items-center justify-center gap-3 text-sm text-stone-200">
                <span>신청 인화 매수: <strong>{orderResult.requested_copies}장</strong></span>
                {orderResult.estimated_wait_seconds !== null && (
                  <span>· 예상 대기시간: <strong className="text-emerald-300">{formatSecondsKo(orderResult.estimated_wait_seconds)}</strong></span>
                )}
              </div>
              {orderResult.is_mock && (
                <p className="text-xs font-semibold text-amber-200 bg-amber-950/60 border border-amber-700 rounded px-2 py-1 inline-block mt-1">
                  모의 인쇄 모드로 접수됨
                </p>
              )}
            </div>

            <p className="text-base font-medium text-stone-700 leading-relaxed">
              현재 인화 대기 중입니다.<br />
              사진 수령 시 <strong>실물 티켓</strong>을 운영진에게 보여주세요.
            </p>

            <button
              onClick={resetToWelcome}
              className="w-full py-4 rounded-xl bg-stone-900 text-white font-bold text-lg hover:bg-stone-800"
            >
              처음으로 돌아가기 {autoReturnLeft !== null ? `(${autoReturnLeft}초)` : ""}
            </button>
          </div>
        )}
      </main>

      {idleWarningLeft !== null && (
        <div
          onPointerDown={handleBackdropPointerDown}
          onClick={createBackdropClickHandler(() => {
            lastActivityRef.current = Date.now();
            setIdleWarningLeft(null);
          })}
          className="fixed inset-0 w-screen h-dvh z-[120] bg-black/60 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md bg-white border border-stone-200 rounded-xl p-6 text-center space-y-4 shadow-xl">
            <h3 className="text-lg font-bold text-stone-900">계속 이용하시겠습니까?</h3>
            <p className="text-sm text-stone-600">
              일정 시간 조작이 없어 <strong className="text-red-600">{idleWarningLeft}초</strong> 후 처음 화면으로 돌아갑니다.
            </p>
            <button
              type="button"
              onClick={() => {
                lastActivityRef.current = Date.now();
                setIdleWarningLeft(null);
              }}
              className="w-full py-3 bg-stone-900 text-white rounded-lg font-bold text-sm hover:bg-stone-800"
            >
              계속 이용하기
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
