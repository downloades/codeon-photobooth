import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AlertCircle, CheckCircle2, Info, Loader2, X } from "lucide-react";
import PasswordInput from "./PasswordInput";
import { createBackdropClickHandler, handleBackdropPointerDown } from "../../utils/modalBackdrop";

type ToastType = "info" | "success" | "error";

interface ToastItem {
  id: number;
  message: string;
  type: ToastType;
}

interface ConfirmState {
  title: string;
  message: string;
  resolve: (val: boolean) => void;
}

interface PromptState {
  title: string;
  message: string;
  defaultValue: string;
  isPassword: boolean;
  value: string;
  resolve: (val: string | null) => void;
}

interface FeedbackContextValue {
  toast: (message: string, type?: ToastType) => void;
  webAlert: (message: string, title?: string) => Promise<void>;
  webConfirm: (message: string, title?: string) => Promise<boolean>;
  webPrompt: (message: string, defaultValue?: string, title?: string, isPassword?: boolean) => Promise<string | null>;
  withLoading: <T>(message: string, task: () => Promise<T>) => Promise<T>;
}

const FeedbackContext = createContext<FeedbackContextValue | null>(null);

export function useFeedback(): FeedbackContextValue {
  const ctx = useContext(FeedbackContext);
  if (!ctx) throw new Error("FeedbackProvider missing");
  return ctx;
}

export function FeedbackProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [alertState, setAlertState] = useState<{ title: string; message: string; resolve: () => void } | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [promptState, setPromptState] = useState<PromptState | null>(null);
  const [dbResetting, setDbResetting] = useState(false);
  const [loadingMsg, setLoadingMsg] = useState<string | null>(null);

  useEffect(() => {
    const handler = (e: Event) => {
      const ce = e as CustomEvent<{ resetting?: boolean }>;
      setDbResetting(Boolean(ce.detail?.resetting));
    };
    window.addEventListener("codeon:db-reset", handler);
    return () => window.removeEventListener("codeon:db-reset", handler);
  }, []);

  useEffect(() => {
    let active = true;
    const checkResetStatus = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const res = await fetch("/api/system/reset-status", { cache: "no-store" });
        if (!res.ok || !active) return;
        const data = (await res.json()) as { resetting?: boolean };
        setDbResetting(Boolean(data.resetting));
      } catch {
        // ignore while server is busy
      }
    };
    checkResetStatus();
    const timer = window.setInterval(checkResetStatus, 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const toast = useCallback((message: string, type: ToastType = "info") => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev.slice(-3), { id, message, type }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3200);
  }, []);

  const webAlert = useCallback((message: string, title = "알림"): Promise<void> => {
    return new Promise((resolve) => {
      setAlertState({ title, message, resolve });
    });
  }, []);

  const webConfirm = useCallback((message: string, title = "확인"): Promise<boolean> => {
    return new Promise((resolve) => {
      setConfirmState({ title, message, resolve });
    });
  }, []);

  const webPrompt = useCallback(
    (message: string, defaultValue = "", title = "입력", isPassword = false): Promise<string | null> => {
      return new Promise((resolve) => {
        setPromptState({ title, message, defaultValue, isPassword, value: defaultValue, resolve });
      });
    },
    []
  );

  const withLoading = useCallback(async <T,>(message: string, task: () => Promise<T>): Promise<T> => {
    setLoadingMsg(message);
    try {
      return await task();
    } finally {
      setLoadingMsg(null);
    }
  }, []);

  return (
    <FeedbackContext.Provider value={{ toast, webAlert, webConfirm, webPrompt, withLoading }}>
      {children}

      {/* Top-center floating web toast banner */}
      <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[100] flex flex-col gap-2 w-full max-w-md px-4 pointer-events-none">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`pointer-events-auto flex items-center justify-between gap-2.5 px-4 py-3 rounded-xl border shadow-lg text-sm font-semibold ${
              t.type === "error"
                ? "bg-red-950 text-red-100 border-red-800"
                : t.type === "success"
                ? "bg-emerald-950 text-emerald-100 border-emerald-800"
                : "bg-stone-900 text-white border-stone-700"
            }`}
          >
            <div className="flex items-center gap-2">
              {t.type === "error" ? (
                <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
              ) : t.type === "success" ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              ) : (
                <Info className="w-4 h-4 text-stone-300 shrink-0" />
              )}
              <span>{t.message}</span>
            </div>
            <button onClick={() => setToasts((prev) => prev.filter((x) => x.id !== t.id))} className="text-stone-400 hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
        ))}
      </div>

      {/* Web Alert Modal */}
      {alertState && createPortal(
        <div
          onPointerDown={handleBackdropPointerDown}
          onClick={createBackdropClickHandler(() => {
            alertState.resolve();
            setAlertState(null);
          })}
          className="fixed inset-0 w-screen h-dvh z-[115] bg-black/50 flex items-center justify-center p-4 overflow-y-auto"
        >
          <div className="my-auto w-full max-w-md bg-white border border-stone-200 rounded-xl p-6 space-y-4 shadow-xl">
            <h3 className="text-base font-bold text-stone-900">{alertState.title}</h3>
            <p className="text-sm text-stone-700 whitespace-pre-line">{alertState.message}</p>
            <div className="pt-2">
              <button
                onClick={() => {
                  alertState.resolve();
                  setAlertState(null);
                }}
                className="w-full py-2.5 bg-stone-900 text-white rounded-lg text-sm font-semibold hover:bg-stone-800"
              >
                확인
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Web Confirm Modal */}
      {confirmState && createPortal(
        <div
          onPointerDown={handleBackdropPointerDown}
          onClick={createBackdropClickHandler(() => {
            confirmState.resolve(false);
            setConfirmState(null);
          })}
          className="fixed inset-0 w-screen h-dvh z-[110] bg-black/50 flex items-center justify-center p-4 overflow-y-auto"
        >
          <div className="my-auto w-full max-w-md bg-white border border-stone-200 rounded-xl p-6 space-y-4 shadow-xl">
            <h3 className="text-base font-bold text-stone-900">{confirmState.title}</h3>
            <p className="text-sm text-stone-700 whitespace-pre-line">{confirmState.message}</p>
            <div className="flex gap-2 pt-2">
              <button
                onClick={() => {
                  confirmState.resolve(false);
                  setConfirmState(null);
                }}
                className="flex-1 py-2.5 border border-stone-300 rounded-lg text-sm font-semibold text-stone-700 hover:bg-stone-50"
              >
                취소
              </button>
              <button
                onClick={() => {
                  confirmState.resolve(true);
                  setConfirmState(null);
                }}
                className="flex-1 py-2.5 bg-stone-900 text-white rounded-lg text-sm font-semibold hover:bg-stone-800"
              >
                확인
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Web Prompt Modal */}
      {promptState && createPortal(
        <div
          onPointerDown={handleBackdropPointerDown}
          onClick={createBackdropClickHandler(() => {
            promptState.resolve(null);
            setPromptState(null);
          })}
          className="fixed inset-0 w-screen h-dvh z-[110] bg-black/50 flex items-center justify-center p-4 overflow-y-auto"
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              promptState.resolve(promptState.value);
              setPromptState(null);
            }}
            className="my-auto w-full max-w-md bg-white border border-stone-200 rounded-xl p-6 space-y-4 shadow-xl"
          >
            <h3 className="text-base font-bold text-stone-900">{promptState.title}</h3>
            <p className="text-sm text-stone-700 whitespace-pre-line">{promptState.message}</p>
            {promptState.isPassword ? (
              <PasswordInput
                autoFocus
                value={promptState.value}
                onChange={(e) => setPromptState({ ...promptState, value: e.target.value })}
                className="w-full px-3.5 py-2.5 border border-stone-300 rounded-lg text-sm focus:outline-none focus:border-stone-900"
              />
            ) : (
              <input
                autoFocus
                type="text"
                value={promptState.value}
                onChange={(e) => setPromptState({ ...promptState, value: e.target.value })}
                className="w-full px-3.5 py-2.5 border border-stone-300 rounded-lg text-sm focus:outline-none focus:border-stone-900"
              />
            )}
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  promptState.resolve(null);
                  setPromptState(null);
                }}
                className="flex-1 py-2.5 border border-stone-300 rounded-lg text-sm font-semibold text-stone-700 hover:bg-stone-50"
              >
                취소
              </button>
              <button type="submit" className="flex-1 py-2.5 bg-stone-900 text-white rounded-lg text-sm font-semibold hover:bg-stone-800">
                확인
              </button>
            </div>
          </form>
        </div>,
        document.body
      )}

      {/* Global Action Loading Spinner Overlay */}
      {loadingMsg && !dbResetting && createPortal(
        <div className="fixed inset-0 w-screen h-dvh z-[9990] bg-black/45 backdrop-blur-[1px] flex items-center justify-center p-4 select-none">
          <div className="bg-white border border-stone-200 rounded-2xl shadow-2xl px-8 py-6 max-w-sm w-full flex flex-col items-center text-center gap-3">
            <Loader2 className="w-10 h-10 text-stone-900 animate-spin" />
            <div className="text-base font-bold text-stone-900">{loadingMsg}</div>
            <div className="text-xs text-stone-500">잠시만 기다려 주세요.</div>
          </div>
        </div>,
        document.body
      )}

      {/* Global Full-Screen White DB Reset Overlay */}
      {dbResetting && createPortal(
        <div className="fixed inset-0 w-screen h-dvh z-[9999] bg-white flex flex-col items-center justify-center p-6 text-center select-none">
          <Loader2 className="w-12 h-12 text-stone-900 animate-spin mb-5" />
          <h2 className="text-xl sm:text-2xl font-extrabold text-stone-900">
            포토부스 시스템 데이터베이스 초기화 중입니다
          </h2>
          <p className="text-sm text-stone-500 mt-2 max-w-md leading-relaxed">
            초기화가 완료될 때까지 페이지를 닫거나 이동하지 마세요.
            <br />
            초기화 진행 중에는 모든 서비스 이용이 일시 제한됩니다.
          </p>
        </div>,
        document.body
      )}
    </FeedbackContext.Provider>
  );
}
