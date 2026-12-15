import { useCallback, useEffect, useState } from "react";
import { BarChart3, Clock, Download, Frame as FrameIcon, QrCode, RefreshCw } from "lucide-react";
import { apiFetch } from "../../api/client";
import AdminSectionHeader from "./AdminSectionHeader";

interface StatsReport {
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
      matched_count: number;
      ip?: string;
      internal_ip?: string;
      forwarded_for?: string;
      client_uuid?: string;
      created_at: string;
    }[];
  };
  error_count: number;
}

export default function StatsTab() {
  const [includeTest, setIncludeTest] = useState(false);
  const [report, setReport] = useState<StatsReport | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(
    async (manual = false) => {
      if (manual) setRefreshing(true);
      try {
        const res = await apiFetch<StatsReport>(`/api/admin/stats/report?include_test=${includeTest}`);
        setReport(res);
        setLastUpdated(new Date());
      } finally {
        if (manual) setRefreshing(false);
      }
    },
    [includeTest]
  );

  useEffect(() => {
    load(false);
    const t = window.setInterval(() => {
      if (document.visibilityState === "visible") load(false);
    }, 3000);
    return () => window.clearInterval(t);
  }, [load]);

  const s = report?.summary;
  const usageRate = s && s.issued_tickets > 0 ? Math.round((s.used_tickets / s.issued_tickets) * 100) : 0;
  const claimRate = s && s.used_tickets > 0 ? Math.round((s.claimed_count / s.used_tickets) * 100) : 0;
  const maxHourly = Math.max(1, ...(report?.hourly.map((h) => h.captures) ?? [1]));

  return (
    <div className="space-y-6">
      <AdminSectionHeader
        title="통계 리포트"
        description="행사 운영 현황, 프레임별 인기, 시간대별 추이 및 QR 웹 다운로드(/share) 통계를 상세히 확인합니다."
        lastUpdated={lastUpdated}
        intervalLabel="3초"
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
        <div className="bg-white border border-stone-200 rounded-xl p-12 text-center text-stone-500 text-sm">
          통계 데이터를 불러오는 중...
        </div>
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
              <h3 className="font-bold text-base flex items-center gap-2">
                <FrameIcon className="w-4 h-4" /> 프레임별 인기 통계
              </h3>
              {report.frames.length === 0 ? (
                <p className="text-sm text-stone-500 py-6 text-center">아직 촬영 완료된 프레임 기록이 없습니다.</p>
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
                      <div className="h-2.5 bg-stone-100 rounded-full overflow-hidden">
                        <div className="h-full bg-stone-900 rounded-full transition-all" style={{ width: `${f.percentage}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="bg-white border border-stone-200 rounded-xl p-5 space-y-4">
              <h3 className="font-bold text-base flex items-center gap-2">
                <Clock className="w-4 h-4" /> 시간대별 촬영 추이
              </h3>
              {report.hourly.length === 0 ? (
                <p className="text-sm text-stone-500 py-6 text-center">시간대별 촬영 데이터가 없습니다.</p>
              ) : (
                <div className="space-y-2.5">
                  {report.hourly.map((h) => (
                    <div key={h.hour} className="flex items-center gap-3 text-xs">
                      <span className="w-12 font-semibold text-stone-700 shrink-0">{h.hour}</span>
                      <div className="flex-1 h-2.5 bg-stone-100 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-emerald-600 rounded-full transition-all"
                          style={{ width: `${Math.round((h.captures / maxHourly) * 100)}%` }}
                        />
                      </div>
                      <span className="w-24 text-right font-semibold text-stone-700 shrink-0">
                        {h.captures}팀 · {h.sheets}매
                      </span>
                    </div>
                  ))}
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
                <div className="text-xs font-semibold text-stone-500">최근 조회 시도 기록 (IP · 내부 IP · 브라우저 UUID)</div>
                <div className="overflow-x-auto border border-stone-200 rounded-lg">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-stone-50 border-b border-stone-200 text-stone-500">
                      <tr>
                        <th className="px-3 py-2">입력 학번</th>
                        <th className="px-3 py-2">결과</th>
                        <th className="px-3 py-2">접속 IP</th>
                        <th className="px-3 py-2">내부/프록시 IP</th>
                        <th className="px-3 py-2">클라이언트 UUID</th>
                        <th className="px-3 py-2">일시</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {report.share.recent_lookups.map((l, idx) => (
                        <tr key={`${l.student_id}-${idx}`}>
                          <td className="px-3 py-2 font-semibold text-stone-800 whitespace-nowrap">{l.student_id}</td>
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
                          <td className="px-3 py-2 text-stone-500 whitespace-nowrap">{new Date(l.created_at).toLocaleString("ko-KR")}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>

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
