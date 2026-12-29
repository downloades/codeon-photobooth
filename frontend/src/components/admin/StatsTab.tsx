import { useCallback, useEffect, useRef, useState } from "react";
import { BarChart3, Clock, Download, Frame as FrameIcon, Mail, Monitor, QrCode, RefreshCw, Smartphone } from "lucide-react";
import { apiFetch, ApiError } from "../../api/client";
import AdminSectionHeader from "./AdminSectionHeader";

interface ConnectedDeviceInfo {
  device_type: "kiosk" | "display";
  device_id: string;
  ip: string;
  internal_ip: string;
  device_label: string;
  step: string;
  is_online: boolean;
  uptime_seconds: number;
  connected_at: string;
  last_seen_at: string;
}

function formatDurationKo(totalSeconds: number): string {
  const sec = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}시간 ${m}분 ${s}초`;
  if (m > 0) return `${m}분 ${s}초`;
  return `${s}초`;
}

interface StatsReport {
  completed_captures?: number;
  summary: {
    issued_tickets: number;
    used_tickets: number;
    retake_count: number;
    requested_copies: number;
    confirmed_copies: number;
    defective_used: number;
    test_used: number;
    claimed_count: number;
    unclaimed_count: number;
    cost_per_sheet: number;
    estimated_cost: number;
    actual_cost: number;
  };
  frames: { frame_name: string; count: number; percentage: number; sheets: number }[];
  hourly: { hour: string; captures: number; sheets: number }[];
  share: {
    lookup_count: number;
    lookup_matched_count: number;
    download_count: number;
    recent_downloads: {
      management_no: string;
      ip?: string;
      internal_ip?: string;
      forwarded_for?: string;
      client_uuid?: string;
      created_at: string;
    }[];
    recent_lookups?: {
      student_id: string;
      name?: string;
      phone?: string;
      matched_count: number;
      ip?: string;
      internal_ip?: string;
      forwarded_for?: string;
      client_uuid?: string;
      created_at: string;
    }[];
  };
  devices?: {
    kiosks: ConnectedDeviceInfo[];
    displays: ConnectedDeviceInfo[];
  };
  inquiries?: {
    total_count: number;
    pending_count: number;
    answered_count: number;
    closed_count: number;
    recent: {
      id: number;
      inquiry_no: string;
      category: string;
      name: string;
      student_id: string;
      title: string;
      status: string;
      created_at: string;
      updated_at: string;
    }[];
  };
  error_count: number;
}

export default function StatsTab() {
  const [includeTest, setIncludeTest] = useState(false);
  const [report, setReport] = useState<StatsReport | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const inFlightRef = useRef(false);

  const load = useCallback(
    async (manual = false) => {
      if (inFlightRef.current && !manual) return;
      inFlightRef.current = true;
      if (manual) setRefreshing(true);
      try {
        const res = await apiFetch<StatsReport>(`/api/admin/stats/report?include_test=${includeTest}`);
        setReport(res);
        setLastUpdated(new Date());
        setLoadError(null);
      } catch (err) {
        setLoadError(err instanceof ApiError ? err.detail : "통계 데이터를 불러오지 못했습니다.");
      } finally {
        inFlightRef.current = false;
        if (manual) setRefreshing(false);
      }
    },
    [includeTest]
  );

  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    const loop = async () => {
      if (!active) return;
      if (document.visibilityState === "visible") {
        await load(false);
      }
      if (active) {
        timer = window.setTimeout(loop, 1000);
      }
    };
    loop();
    const onVis = () => {
      if (document.visibilityState === "visible") {
        void load(false);
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [load]);

  const s = report?.summary;
  const completedCount = report?.completed_captures ?? report?.frames.reduce((acc, f) => acc + f.count, 0) ?? 0;
  const hasEnoughForChart = completedCount >= 8;
  const usageRate = s && s.issued_tickets > 0 ? Math.round((s.used_tickets / s.issued_tickets) * 100) : 0;
  const claimRate = s && s.used_tickets > 0 ? Math.round((s.claimed_count / s.used_tickets) * 100) : 0;
  const maxHourly = Math.max(1, ...(report?.hourly.map((h) => h.captures) ?? [1]));

  return (
    <div className="space-y-6">
      <AdminSectionHeader
        title="통계 리포트"
        description="행사 운영 현황, 프레임별 인기, 시간대별 추이 및 QR 웹 다운로드(/share) 통계를 상세히 확인합니다."
        lastUpdated={lastUpdated}
        intervalLabel="1초"
        actions={
          <div className="flex items-center gap-2">
            <label className="inline-flex items-center gap-1.5 text-xs font-medium text-stone-700 bg-white border border-stone-300 rounded-lg px-3 py-2 cursor-pointer">
              <input type="checkbox" checked={includeTest} onChange={(e) => setIncludeTest(e.target.checked)} />
              테스트 건 포함
            </label>
            <button
              type="button"
              onClick={() => load(true)}
              disabled={refreshing}
              className="px-3 py-2 bg-white border border-stone-300 rounded-lg text-xs font-semibold hover:bg-stone-50 disabled:opacity-50 inline-flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
              <span>{refreshing ? "갱신 중..." : "새로고침"}</span>
            </button>
          </div>
        }
      />

      {!report ? (
        loadError ? (
          <div className="bg-red-50 border border-red-200 rounded-xl p-8 text-center text-red-800 text-sm space-y-2">
            <div className="font-semibold">{loadError}</div>
            <button
              type="button"
              onClick={() => load(true)}
              className="px-3 py-1.5 bg-white border border-red-300 rounded-lg text-xs font-semibold text-red-700 hover:bg-red-50"
            >
              다시 시도
            </button>
          </div>
        ) : (
          <div className="bg-white border border-stone-200 rounded-xl p-12 text-center text-stone-500 text-sm">
            통계 데이터를 불러오는 중...
          </div>
        )
      ) : (
        <>
          {/* KPI Grid */}
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
            <div className="bg-white border border-stone-200 rounded-xl p-4 space-y-1">
              <div className="text-xs text-stone-500 font-medium">발급 티켓</div>
              <div className="text-2xl font-extrabold">{s?.issued_tickets ?? 0}매</div>
            </div>
            <div className="bg-white border border-stone-200 rounded-xl p-4 space-y-1">
              <div className="text-xs text-stone-500 font-medium">사용 티켓</div>
              <div className="text-2xl font-extrabold">{s?.used_tickets ?? 0}매</div>
              <div className="text-[11px] text-stone-500">사용률 {usageRate}%</div>
            </div>
            <div className="bg-white border border-stone-200 rounded-xl p-4 space-y-1">
              <div className="text-xs text-stone-500 font-medium">수령 완료</div>
              <div className="text-2xl font-extrabold text-emerald-700">{s?.claimed_count ?? 0}건</div>
              <div className="text-[11px] text-stone-500">수령률 {claimRate}% · 미수령 {s?.unclaimed_count ?? 0}</div>
            </div>
            <div className="bg-white border border-stone-200 rounded-xl p-4 space-y-1">
              <div className="text-xs text-stone-500 font-medium">총 인화 신청</div>
              <div className="text-2xl font-extrabold">{s?.requested_copies ?? 0}매</div>
              <div className="text-[11px] text-stone-500">확인 {s?.confirmed_copies ?? 0}매 · 불량 {s?.defective_used ?? 0}매</div>
            </div>
            <div className="bg-white border border-stone-200 rounded-xl p-4 space-y-1">
              <div className="text-xs text-stone-500 font-medium">/share 다운로드</div>
              <div className="text-2xl font-extrabold text-sky-700">{report.share.download_count}회</div>
              <div className="text-[11px] text-stone-500">조회 {report.share.lookup_count}회</div>
            </div>
            <div className="bg-white border border-stone-200 rounded-xl p-4 space-y-1">
              <div className="text-xs text-stone-500 font-medium">예상 인화 원가</div>
              <div className="text-2xl font-extrabold">{(s?.estimated_cost ?? 0).toLocaleString()}원</div>
              <div className="text-[11px] text-stone-500">장당 {s?.cost_per_sheet ?? 0}원 · 재촬영 {s?.retake_count ?? 0}건</div>
            </div>
          </div>

          {/* Frame Popularity & Hourly Trend */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div className="bg-white border border-stone-200 rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-base flex items-center gap-2">
                  <FrameIcon className="w-4 h-4" /> 프레임별 인기 통계
                </h3>
                <span className="text-xs text-stone-500">누적 {completedCount}건</span>
              </div>
              {completedCount === 0 ? (
                <p className="text-sm text-stone-500 py-6 text-center">
                  아직 촬영 완료된 기록이 없습니다.
                  {!includeTest && (
                    <span className="block text-xs text-stone-400 mt-1">
                      (테스트 티켓으로 촬영한 경우 우측 상단 &apos;테스트 건 포함&apos;을 체크해 주세요)
                    </span>
                  )}
                </p>
              ) : !hasEnoughForChart ? (
                <div className="space-y-3">
                  <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs">
                    데이터가 부족합니다. 현재 <strong>{completedCount}건</strong>이 집계되었으며, <strong>최소 8건 이상</strong> 촬영 시 비율 그래프가 산출됩니다.
                  </div>
                  <div className="space-y-1.5 text-xs">
                    {report.frames.map((f, idx) => (
                      <div key={f.frame_name} className="flex items-center justify-between px-3 py-2 rounded-lg bg-stone-50 border border-stone-200">
                        <span className="font-semibold">{idx + 1}. {f.frame_name}</span>
                        <span className="text-stone-600">{f.count}팀 · {f.sheets}매</span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  {report.frames.map((f, idx) => (
                    <div key={f.frame_name} className="space-y-1">
                      <div className="flex items-center justify-between text-xs font-semibold">
                        <span>
                          {idx + 1}. {f.frame_name}
                        </span>
                        <span className="text-stone-600">
                          {f.count}팀 ({f.percentage}%) · {f.sheets}매
                        </span>
                      </div>
                      <div className="h-3 bg-stone-100 rounded-full overflow-hidden">
                        <div className="h-full bg-stone-900 rounded-full transition-all" style={{ width: `${f.percentage}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="bg-white border border-stone-200 rounded-xl p-5 flex flex-col gap-4">
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-base flex items-center gap-2">
                  <Clock className="w-4 h-4" /> 시간대별 촬영 추이
                </h3>
                <span className="text-xs text-stone-500">한국 시간(KST) 기준</span>
              </div>
              {completedCount === 0 ? (
                <p className="text-sm text-stone-500 py-6 text-center">
                  시간대별 촬영 데이터가 없습니다.
                  {!includeTest && (
                    <span className="block text-xs text-stone-400 mt-1">
                      (테스트 촬영 건을 보려면 &apos;테스트 건 포함&apos;을 체크해 주세요)
                    </span>
                  )}
                </p>
              ) : !hasEnoughForChart ? (
                <div className="space-y-3">
                  <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs">
                    데이터가 부족합니다. 현재 <strong>{completedCount}건</strong>이 집계되었으며, <strong>최소 8건 이상</strong> 촬영 시 추이 그래프가 산출됩니다.
                  </div>
                  <div className="space-y-1.5 text-xs">
                    {report.hourly.map((h) => (
                      <div key={h.hour} className="flex items-center justify-between px-3 py-2 rounded-lg bg-stone-50 border border-stone-200">
                        <span className="font-semibold">{h.hour}</span>
                        <span className="text-stone-600">{h.captures}팀 · {h.sheets}매</span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="flex-1 flex flex-col gap-3">
                  <div className="relative flex-1 min-h-[160px] border-b border-stone-200">
                    <div className="absolute inset-0 flex items-end gap-2 pt-5 pb-1 px-2">
                      {report.hourly.map((h) => {
                        const pct = Math.max(8, Math.round((h.captures / maxHourly) * 100));
                        return (
                          <div key={h.hour} className="flex-1 flex flex-col items-center justify-end gap-1 h-full">
                            <span className="text-[11px] font-bold text-stone-700">{h.captures}</span>
                            <div
                              className="w-full max-w-[36px] bg-emerald-600 rounded-t-md transition-all"
                              style={{ height: `${pct}%` }}
                              title={`${h.hour}: ${h.captures}팀 (${h.sheets}매)`}
                            />
                          </div>
                        );
                      })}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 px-2 shrink-0">
                    {report.hourly.map((h) => (
                      <div key={h.hour} className="flex-1 text-center text-[11px] font-semibold text-stone-500">
                        {h.hour}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* /share QR Download Stats */}
          <div className="bg-white border border-stone-200 rounded-xl p-5 space-y-4">
            <h3 className="font-bold text-base flex items-center gap-2">
              <QrCode className="w-4 h-4" /> QR 웹 사진 다운로드 (/share) 상세 현황
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="p-3.5 rounded-lg bg-stone-50 border border-stone-200">
                <div className="text-xs text-stone-500">총 조회 시도</div>
                <div className="text-xl font-bold mt-0.5">{report.share.lookup_count}회</div>
              </div>
              <div className="p-3.5 rounded-lg bg-stone-50 border border-stone-200">
                <div className="text-xs text-stone-500">조회 성공 (본인 확인 일치)</div>
                <div className="text-xl font-bold mt-0.5 text-emerald-700">{report.share.lookup_matched_count}회</div>
              </div>
              <div className="p-3.5 rounded-lg bg-stone-50 border border-stone-200">
                <div className="text-xs text-stone-500">실제 이미지 저장(다운로드)</div>
                <div className="text-xl font-bold mt-0.5 text-sky-700 flex items-center gap-1.5">
                  <Download className="w-4 h-4" /> {report.share.download_count}회
                </div>
              </div>
            </div>

            {report.share.recent_downloads.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-semibold text-stone-500">최근 다운로드 기록 (IP · 내부 IP · 브라우저 UUID)</div>
                <div className="overflow-x-auto border border-stone-200 rounded-lg">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-stone-50 border-b border-stone-200 text-stone-500">
                      <tr>
                        <th className="px-3 py-2">관리번호</th>
                        <th className="px-3 py-2">접속 IP</th>
                        <th className="px-3 py-2">내부/프록시 IP</th>
                        <th className="px-3 py-2">클라이언트 UUID</th>
                        <th className="px-3 py-2">일시</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {report.share.recent_downloads.map((d, idx) => (
                        <tr key={`${d.management_no}-${idx}`}>
                          <td className="px-3 py-2 font-bold text-stone-800 whitespace-nowrap">{d.management_no}</td>
                          <td className="px-3 py-2 font-mono text-stone-700 whitespace-nowrap">{d.ip || "-"}</td>
                          <td className="px-3 py-2 font-mono text-stone-500 whitespace-nowrap">{d.internal_ip || "-"}</td>
                          <td className="px-3 py-2 font-mono text-[11px] text-stone-600">{d.client_uuid || "-"}</td>
                          <td className="px-3 py-2 text-stone-500 whitespace-nowrap">{new Date(d.created_at).toLocaleString("ko-KR")}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {report.share.recent_lookups && report.share.recent_lookups.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-semibold text-stone-500">
                  최근 조회 시도 기록 ({report.share.recent_lookups.length}건 · IP · 내부 IP · 브라우저 UUID)
                </div>
                <div className="overflow-x-auto max-h-[420px] overflow-y-auto border border-stone-200 rounded-lg">
                  <table className="w-full text-xs text-left">
                    <thead className="sticky top-0 bg-stone-50 border-b border-stone-200 text-stone-500">
                      <tr>
                        <th className="px-3 py-2 whitespace-nowrap">입력 학번</th>
                        <th className="px-3 py-2 whitespace-nowrap">입력 이름</th>
                        <th className="px-3 py-2 whitespace-nowrap">입력 전화번호</th>
                        <th className="px-3 py-2 whitespace-nowrap">결과</th>
                        <th className="px-3 py-2 whitespace-nowrap">접속 IP</th>
                        <th className="px-3 py-2 whitespace-nowrap">내부/프록시 IP</th>
                        <th className="px-3 py-2 whitespace-nowrap">클라이언트 UUID</th>
                        <th className="px-3 py-2 whitespace-nowrap">일시</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {report.share.recent_lookups.map((l, idx) => (
                        <tr key={`${l.student_id}-${idx}`}>
                          <td className="px-3 py-2 font-semibold text-stone-800 whitespace-nowrap">{l.student_id}</td>
                          <td className="px-3 py-2 font-semibold text-stone-800 whitespace-nowrap">{l.name || "-"}</td>
                          <td className="px-3 py-2 font-mono text-stone-700 whitespace-nowrap">{l.phone || "-"}</td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            {l.matched_count > 0 ? (
                              <span className="text-emerald-700 font-semibold">{l.matched_count}건 일치</span>
                            ) : (
                              <span className="text-stone-400">일치 없음</span>
                            )}
                          </td>
                          <td className="px-3 py-2 font-mono text-stone-700 whitespace-nowrap">{l.ip || "-"}</td>
                          <td className="px-3 py-2 font-mono text-stone-500 whitespace-nowrap">{l.internal_ip || "-"}</td>
                          <td className="px-3 py-2 font-mono text-[11px] text-stone-600">{l.client_uuid || "-"}</td>
                          <td className="px-3 py-2 text-stone-500 whitespace-nowrap">{new Date(l.created_at).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>

          {/* Connected Kiosk & Display Devices */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {[
              {
                title: "촬영 기기 (키오스크 /) 실시간 연결",
                icon: Smartphone,
                list: report.devices?.kiosks ?? [],
              },
              {
                title: "전광판 기기 (/display) 실시간 연결",
                icon: Monitor,
                list: report.devices?.displays ?? [],
              },
            ].map(({ title, icon: DevIcon, list }) => {
              const onlineCnt = list.filter((d) => d.is_online).length;
              return (
                <div key={title} className="bg-white border border-stone-200 rounded-xl p-5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-bold text-base flex items-center gap-2">
                      <DevIcon className="w-4 h-4" /> {title}
                    </h3>
                    <span
                      className={`text-xs font-bold px-2.5 py-0.5 rounded-full border ${
                        onlineCnt > 0
                          ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                          : "bg-stone-100 text-stone-500 border-stone-200"
                      }`}
                    >
                      연결 중 {onlineCnt}대
                    </span>
                  </div>
                  {list.length === 0 ? (
                    <p className="text-xs text-stone-500 py-4 text-center">
                      현재 접속 기록이 없습니다. 기기에서 페이지를 열면 자동으로 표시됩니다.
                    </p>
                  ) : (
                    <div className="space-y-2 max-h-64 overflow-y-auto">
                      {list.map((d) => (
                        <div
                          key={d.device_id}
                          className={`p-3 rounded-lg border text-xs space-y-1 ${
                            d.is_online ? "border-emerald-200 bg-emerald-50/40" : "border-stone-200 bg-stone-50 opacity-75"
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-bold text-stone-900 flex items-center gap-1.5">
                              <span
                                className={`w-2 h-2 rounded-full ${
                                  d.is_online ? "bg-emerald-600" : "bg-stone-400"
                                }`}
                              />
                              {d.is_online ? "연결 중" : "오프라인"} · {d.device_label}
                            </span>
                            <span className="font-mono font-bold text-stone-800">
                              연결 {formatDurationKo(d.uptime_seconds)}
                            </span>
                          </div>
                          <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-stone-600 font-mono">
                            <span>IP: {d.ip}</span>
                            <span>내부: {d.internal_ip}</span>
                            <span>상태: {d.step}</span>
                            <span>마지막: {new Date(d.last_seen_at).toLocaleTimeString("ko-KR", { timeZone: "Asia/Seoul" })}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* 1:1 Inquiry Summary */}
          {report.inquiries && (
            <div className="bg-white border border-stone-200 rounded-xl p-5 space-y-4">
              <h3 className="font-bold text-base flex items-center gap-2">
                <Mail className="w-4 h-4" /> 1:1 문의함 (/inquiry) 현황
              </h3>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3.5 rounded-lg bg-stone-50 border border-stone-200">
                  <div className="text-xs text-stone-500">전체 문의</div>
                  <div className="text-xl font-extrabold mt-0.5">{report.inquiries.total_count}건</div>
                </div>
                <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200">
                  <div className="text-xs text-amber-800">답변 대기</div>
                  <div className="text-xl font-extrabold mt-0.5 text-amber-900">{report.inquiries.pending_count}건</div>
                </div>
                <div className="p-3.5 rounded-lg bg-emerald-50 border border-emerald-200">
                  <div className="text-xs text-emerald-800">답변 완료</div>
                  <div className="text-xl font-extrabold mt-0.5 text-emerald-900">{report.inquiries.answered_count}건</div>
                </div>
                <div className="p-3.5 rounded-lg bg-stone-50 border border-stone-200">
                  <div className="text-xs text-stone-500">종료</div>
                  <div className="text-xl font-extrabold mt-0.5">{report.inquiries.closed_count}건</div>
                </div>
              </div>
              {report.inquiries.recent.length > 0 && (
                <div className="overflow-x-auto max-h-60 overflow-y-auto border border-stone-200 rounded-lg">
                  <table className="w-full text-xs text-left">
                    <thead className="sticky top-0 bg-stone-50 border-b border-stone-200 text-stone-500">
                      <tr>
                        <th className="px-3 py-2 whitespace-nowrap">문의번호</th>
                        <th className="px-3 py-2 whitespace-nowrap">학번 · 이름</th>
                        <th className="px-3 py-2">제목</th>
                        <th className="px-3 py-2 whitespace-nowrap">상태</th>
                        <th className="px-3 py-2 whitespace-nowrap">갱신 일시</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {report.inquiries.recent.map((inq) => (
                        <tr key={inq.id}>
                          <td className="px-3 py-2 font-mono font-bold whitespace-nowrap">{inq.inquiry_no}</td>
                          <td className="px-3 py-2 whitespace-nowrap">{inq.student_id} · {inq.name}</td>
                          <td className="px-3 py-2 text-stone-800">{inq.title}</td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            {inq.status === "pending" ? (
                              <span className="text-amber-700 font-semibold">답변 대기</span>
                            ) : inq.status === "answered" ? (
                              <span className="text-emerald-700 font-semibold">답변 완료</span>
                            ) : (
                              <span className="text-stone-400">종료</span>
                            )}
                          </td>
                          <td className="px-3 py-2 text-stone-500 whitespace-nowrap">
                            {new Date(inq.updated_at).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          <div className="p-3.5 rounded-xl bg-stone-50 border border-stone-200 text-xs text-stone-600 flex items-center justify-between">
            <span className="flex items-center gap-1.5">
              <BarChart3 className="w-4 h-4 text-stone-500" />
              누적 오류 로그 건수: <strong>{report.error_count}건</strong>
            </span>
            <span>Excel 내보내기(비식별/개인정보 포함)는 점검 · 설정 탭에서 이용할 수 있습니다.</span>
          </div>
        </>
      )}
    </div>
  );
}
