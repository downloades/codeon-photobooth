import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import PasswordInput from "../components/ui/PasswordInput";
import { createBackdropClickHandler, handleBackdropPointerDown } from "../utils/modalBackdrop";
import {
  BarChart3,
  Frame as FrameIcon,
  LayoutDashboard,
  LogOut,
  Mail,
  Menu,
  Package,
  Printer,
  Settings,
  ShieldCheck,
  Ticket as TicketIcon,
  Wrench,
  X,
} from "lucide-react";
import { apiFetch, ApiError, setCsrfToken } from "../api/client";
import { AdminUser } from "../components/admin/AdminTypes";
import ClaimAndRecordsTab from "../components/admin/ClaimAndRecordsTab";
import DashboardTab from "../components/admin/DashboardTab";
import InventoryTab from "../components/admin/InventoryTab";
import PrintQueueTab from "../components/admin/PrintQueueTab";
import StatsTab from "../components/admin/StatsTab";
import InquiriesTab from "../components/admin/InquiriesTab";
import { EquipmentAndErrorsSubTab, FramesSubTab, SettingsAndStatsSubTab, SystemResetSubTab } from "../components/admin/SystemOpsTab";
import TicketsTab from "../components/admin/TicketsTab";

type MenuKey = "dashboard" | "tickets" | "claim" | "print" | "inventory" | "frames" | "stats" | "inquiries" | "ops";

const MENU_ITEMS: { key: MenuKey; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { key: "dashboard", label: "대시보드", icon: LayoutDashboard },
  { key: "tickets", label: "티켓 관리", icon: TicketIcon },
  { key: "claim", label: "촬영 · 수령 관리", icon: ShieldCheck },
  { key: "print", label: "인화 관리", icon: Printer },
  { key: "inventory", label: "재고 관리", icon: Package },
  { key: "frames", label: "프레임 관리", icon: FrameIcon },
  { key: "stats", label: "통계 리포트", icon: BarChart3 },
  { key: "inquiries", label: "문의 내역", icon: Mail },
  { key: "ops", label: "점검 · 설정", icon: Settings },
];

const ADMIN_TAB_KEY = "codeon_admin_tab_active";

export default function AdminPage() {
  const [admin, setAdmin] = useState<AdminUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<MenuKey>("dashboard");
  const [opsSubTab, setOpsSubTab] = useState<"equipment" | "errors" | "logs" | "settings" | "reset">("equipment");
  const [tabVisitNonce, setTabVisitNonce] = useState(0);
  const [selectedTicketId, setSelectedTicketId] = useState<number | null>(null);
  const [inquiryUnreadCount, setInquiryUnreadCount] = useState<number>(0);
  const [brandEnName, setBrandEnName] = useState<string>("CODEON PHOTOBOOTH");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [pendingNav, setPendingNav] = useState<(() => void) | null>(null);
  const [savingBeforeNav, setSavingBeforeNav] = useState(false);
  const saveSettingsRef = useRef<(() => Promise<boolean>) | null>(null);
  const registerSaveHandler = useCallback((fn: (() => Promise<boolean>) | null) => {
    saveSettingsRef.current = fn;
  }, []);
  const guardNavigation = useCallback(
    (action: () => void) => {
      if (activeTab === "ops" && opsSubTab === "settings" && settingsDirty) {
        setPendingNav(() => action);
        return;
      }
      action();
    },
    [activeTab, opsSubTab, settingsDirty],
  );
  const [isCompact, setIsCompact] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.innerWidth < 1024 || window.innerHeight >= window.innerWidth : false
  );

  useEffect(() => {
    apiFetch<{ site_tab_title?: string; brand_en_name?: string }>("/api/share/info")
      .then((info) => {
        if (info.site_tab_title) document.title = info.site_tab_title;
        if (info.brand_en_name) setBrandEnName(info.brand_en_name);
      })
      .catch(() => {});
  }, [activeTab]);

  useEffect(() => {
    const updateLayout = () => {
      const compact = window.innerWidth < 1024 || window.innerHeight >= window.innerWidth;
      setIsCompact(compact);
      if (!compact) setMobileMenuOpen(false);
    };
    window.addEventListener("resize", updateLayout);
    window.addEventListener("orientationchange", updateLayout);
    return () => {
      window.removeEventListener("resize", updateLayout);
      window.removeEventListener("orientationchange", updateLayout);
    };
  }, []);

  useEffect(() => {
    if (!admin) return;
    const loadUnread = () => {
      apiFetch<{ unread_count: number }>("/api/admin/inquiries/unread-count")
        .then((res) => setInquiryUnreadCount(res.unread_count ?? 0))
        .catch(() => {});
    };
    loadUnread();
    const t = window.setInterval(() => {
      if (document.visibilityState === "visible") loadUnread();
    }, 3000);
    return () => window.clearInterval(t);
  }, [admin]);

  useEffect(() => {
    const onUnauthorized = (ev: Event) => {
      const msg = (ev as CustomEvent<{ detail?: string }>).detail?.detail;
      sessionStorage.removeItem(ADMIN_TAB_KEY);
      setAdmin(null);
      setCsrfToken(null);
      if (msg) setLoginError(msg);
    };
    window.addEventListener("codeon:admin-unauthorized", onUnauthorized);
    return () => window.removeEventListener("codeon:admin-unauthorized", onUnauthorized);
  }, []);

  useEffect(() => {
    apiFetch<AdminUser>("/api/auth/me")
      .then((u) => {
        sessionStorage.setItem(ADMIN_TAB_KEY, "1");
        setAdmin(u);
        setCsrfToken(u.csrf_token);
      })
      .catch(() => {
        sessionStorage.removeItem(ADMIN_TAB_KEY);
        setAdmin(null);
        setCsrfToken(null);
      })
      .finally(() => setLoading(false));
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    try {
      const u = await apiFetch<AdminUser>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ username, password }),
      });
      sessionStorage.setItem(ADMIN_TAB_KEY, "1");
      setCsrfToken(u.csrf_token);
      setAdmin(u);
      setPassword("");
    } catch (err) {
      setLoginError(err instanceof ApiError ? err.detail : "로그인에 실패했습니다.");
    }
  };

  const handleLogout = async () => {
    sessionStorage.removeItem(ADMIN_TAB_KEY);
    await apiFetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    setCsrfToken(null);
    setAdmin(null);
  };

  if (loading) {
    return <div className="min-h-screen flex items-center justify-center text-stone-500">인증 상태 확인 중...</div>;
  }

  if (!admin) {
    return (
      <div className="min-h-screen bg-stone-100 flex items-center justify-center p-4">
        <form onSubmit={handleLogin} className="w-full max-w-sm bg-white border border-stone-200 rounded-xl p-7 space-y-5">
          <div>
            <p className="text-xs font-semibold tracking-wider text-stone-500">{brandEnName}</p>
            <h1 className="text-2xl font-bold mt-1">운영진 로그인</h1>
          </div>
          {loginError && <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-xs">{loginError}</div>}
          <div className="space-y-3">
            <input
              type="text"
              required
              placeholder="아이디"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="w-full px-3.5 py-2.5 border border-stone-300 rounded-lg text-sm"
            />
            <PasswordInput
              required
              placeholder="비밀번호"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full px-3.5 py-2.5 border border-stone-300 rounded-lg text-sm"
            />
          </div>
          <button type="submit" className="w-full py-3 bg-stone-900 text-white rounded-lg font-semibold text-sm hover:bg-stone-800">
            로그인
          </button>
        </form>
      </div>
    );
  }

  const activeMenuLabel = MENU_ITEMS.find((m) => m.key === activeTab)?.label ?? "CODEON 관리자";

  return (
    <div className={`min-h-dvh bg-stone-100 text-stone-900 flex break-keep ${isCompact ? "flex-col" : "flex-row"}`}>
      {/* Compact / Portrait / Tablet Header with Hamburger (3-line) Menu */}
      {isCompact && (
        <header className="sticky top-0 z-30 bg-white border-b border-stone-200 px-4 py-3 flex items-center justify-between">
          <button
            type="button"
            aria-label="메뉴 열기"
            onClick={() => setMobileMenuOpen((v) => !v)}
            className="p-2 rounded-lg border border-stone-200 hover:bg-stone-50"
          >
            {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
          <span className="font-bold text-sm truncate px-2">CODEON 관리자 · {activeMenuLabel}</span>
          <button type="button" onClick={handleLogout} className="p-2 text-stone-500 hover:text-stone-900" title="로그아웃">
            <LogOut className="w-4 h-4" />
          </button>
        </header>
      )}

      {/* Backdrop for compact drawer */}
      {isCompact && mobileMenuOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/35"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Sidebar (fixed drawer on compact/portrait, static column on wide desktop) */}
      <aside
        className={
          isCompact
            ? `fixed inset-y-0 left-0 z-40 w-64 bg-white border-r border-stone-200 flex flex-col justify-between overflow-y-auto shadow-xl transition-transform duration-200 ${
                mobileMenuOpen ? "translate-x-0" : "-translate-x-full"
              }`
            : "w-60 bg-white border-r border-stone-200 shrink-0 flex flex-col justify-between sticky top-0 h-dvh overflow-y-auto"
        }
      >
        <div className="p-4 space-y-5">
          <div className="flex items-center justify-between pb-3 border-b border-stone-100">
            <div>
              <p className="text-[11px] font-semibold tracking-wider text-stone-400">{brandEnName}</p>
              <h1 className="font-bold text-base mt-0.5">운영 관리 시스템</h1>
            </div>
            {isCompact && (
              <button type="button" onClick={() => setMobileMenuOpen(false)} className="p-1.5 rounded border border-stone-200">
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <nav className="space-y-1">
            {MENU_ITEMS.map(({ key, label, icon: Icon }) => (
              <button
                key={key}
                onClick={() =>
                  guardNavigation(() => {
                    setActiveTab(key);
                    setOpsSubTab("equipment");
                    setSelectedTicketId(null);
                    setTabVisitNonce((n) => n + 1);
                    setMobileMenuOpen(false);
                  })
                }
                className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg text-sm font-medium transition ${
                  activeTab === key ? "bg-stone-900 text-white" : "text-stone-700 hover:bg-stone-100"
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{label}</span>
                </span>
                {key === "inquiries" && (
                  <span
                    className={`min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-bold flex items-center justify-center shrink-0 ${
                      inquiryUnreadCount > 0
                        ? activeTab === key
                          ? "bg-white text-stone-900"
                          : "bg-red-600 text-white"
                        : activeTab === key
                        ? "bg-white/20 text-white"
                        : "bg-stone-200 text-stone-600"
                    }`}
                  >
                    {inquiryUnreadCount}
                  </span>
                )}
              </button>
            ))}
          </nav>
        </div>

        <div className="p-4 border-t border-stone-100 text-xs space-y-2">
          <div className="flex items-center gap-1.5 text-stone-700 font-semibold">
            <ShieldCheck className="w-4 h-4 text-emerald-700" />
            <span>{admin.display_name}</span>
            <span className="text-stone-400">({admin.role === "super_admin" ? "총괄" : "운영"})</span>
          </div>
          <button onClick={handleLogout} className="w-full py-1.5 border border-stone-300 rounded text-stone-600 hover:bg-stone-50 flex items-center justify-center gap-1">
            <LogOut className="w-3.5 h-3.5" /> 로그아웃
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main key={`${activeTab}-${tabVisitNonce}`} className="flex-1 min-w-0 p-3 sm:p-4 lg:p-8 overflow-x-auto overflow-y-auto">
        {activeTab === "dashboard" && <DashboardTab admin={admin} />}
        {activeTab === "tickets" && (
          <TicketsTab
            admin={admin}
            onSelectTicket={(id) => {
              setSelectedTicketId(id);
              setActiveTab("claim");
            }}
          />
        )}
        {activeTab === "claim" && (
          <ClaimAndRecordsTab admin={admin} selectedTicketId={selectedTicketId} onSelectTicket={setSelectedTicketId} />
        )}
        {activeTab === "print" && <PrintQueueTab admin={admin} />}
        {activeTab === "inventory" && <InventoryTab admin={admin} />}
        {activeTab === "frames" && <FramesSubTab admin={admin} />}
        {activeTab === "stats" && <StatsTab />}
        {activeTab === "inquiries" && (
          <InquiriesTab
            onUnreadCountChange={setInquiryUnreadCount}
            onSelectTicket={(id) => {
              setSelectedTicketId(id);
              setActiveTab("claim");
            }}
          />
        )}
        {activeTab === "ops" && (
          <div className="space-y-6">
            <div className="flex flex-wrap gap-2">
              {[
                ["equipment", "장비 점검", Wrench],
                ["settings", "설정 · 통계 · 전광판 토큰", Settings],
                ["errors", "오류 관리", ShieldCheck],
                ["logs", "활동 로그 · 개인정보 파기", ShieldCheck],
                ...(admin.role === "super_admin" ? [["reset", "초기화", ShieldCheck]] : []),
              ].map(([k, lbl]) => (
                <button
                  key={String(k)}
                  onClick={() => guardNavigation(() => setOpsSubTab(k as typeof opsSubTab))}
                  className={`px-3.5 py-2 rounded-lg text-xs font-semibold border whitespace-nowrap ${
                    opsSubTab === k
                      ? k === "reset"
                        ? "bg-red-700 text-white border-red-700"
                        : "bg-stone-900 text-white border-stone-900"
                      : k === "reset"
                      ? "bg-red-50 border-red-200 text-red-700 hover:bg-red-100"
                      : "bg-white border-stone-300 text-stone-700"
                  }`}
                >
                  {String(lbl)}
                </button>
              ))}
            </div>
            {opsSubTab === "equipment" && <EquipmentAndErrorsSubTab mode="equipment" />}
            {opsSubTab === "errors" && <EquipmentAndErrorsSubTab mode="errors" />}
            {opsSubTab === "logs" && <EquipmentAndErrorsSubTab mode="logs" />}
            {opsSubTab === "settings" && (
              <SettingsAndStatsSubTab
                admin={admin}
                onDirtyChange={setSettingsDirty}
                registerSaveHandler={registerSaveHandler}
              />
            )}
            {opsSubTab === "reset" && <SystemResetSubTab admin={admin} />}
          </div>
        )}
      </main>

      {pendingNav &&
        createPortal(
          <div
            onPointerDown={handleBackdropPointerDown}
            onClick={createBackdropClickHandler(() => {
              if (!savingBeforeNav) setPendingNav(null);
            })}
            className="fixed inset-0 w-screen h-dvh z-50 bg-black/50 flex items-center justify-center p-4"
          >
            <div className="w-full max-w-sm bg-white border border-stone-200 rounded-xl p-6 space-y-4 shadow-xl">
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-base">변경 사항 저장 확인</h3>
                <button
                  type="button"
                  disabled={savingBeforeNav}
                  onClick={() => setPendingNav(null)}
                  className="text-stone-400 hover:text-stone-700 disabled:opacity-40"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <p className="text-xs text-stone-600 leading-relaxed">
                수정된 주요 설정이 아직 저장되지 않았습니다. 저장하고 이동할까요?
              </p>
              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  disabled={savingBeforeNav}
                  onClick={() => {
                    const next = pendingNav;
                    setPendingNav(null);
                    setSettingsDirty(false);
                    next?.();
                  }}
                  className="flex-1 py-2 border border-stone-300 rounded-lg text-sm font-semibold hover:bg-stone-50 disabled:opacity-40"
                >
                  취소
                </button>
                <button
                  type="button"
                  disabled={savingBeforeNav}
                  onClick={async () => {
                    setSavingBeforeNav(true);
                    try {
                      const ok = saveSettingsRef.current ? await saveSettingsRef.current() : true;
                      if (ok) {
                        const next = pendingNav;
                        setPendingNav(null);
                        setSettingsDirty(false);
                        next?.();
                      }
                    } finally {
                      setSavingBeforeNav(false);
                    }
                  }}
                  className="flex-1 py-2 bg-stone-900 text-white rounded-lg text-sm font-semibold hover:bg-stone-800 disabled:opacity-50"
                >
                  {savingBeforeNav ? "저장 중..." : "저장"}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
