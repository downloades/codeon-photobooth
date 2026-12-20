import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Download, RefreshCw, ShieldAlert, Trash2, Upload } from "lucide-react";
import { apiFetch, ApiError, emitDbResetState } from "../../api/client";
import { useFeedback } from "../ui/FeedbackProvider";
import AdminSectionHeader from "./AdminSectionHeader";
import PasswordInput from "../ui/PasswordInput";
import { AdminUser } from "./AdminTypes";

export function FramesSubTab({ admin }: { admin: AdminUser }) {
  const { toast, webConfirm, webPrompt, withLoading } = useFeedback();
  const [frames, setFrames] = useState<{ id: number; name: string; slug: string; is_active: boolean; sort_order: number; thumb_url: string | null; slots: { x: number; y: number; w: number; h: number }[] }[]>([]);
  const [name, setName] = useState("");
  const [bgFile, setBgFile] = useState<File | null>(null);
  const [ovFile, setOvFile] = useState<File | null>(null);
  const [fileInputKey, setFileInputKey] = useState(0);
  const [previewFrameId, setPreviewFrameId] = useState<number | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [editFrame, setEditFrame] = useState<{ id: number; name: string; sort_order: number; slots: { x: number; y: number; w: number; h: number }[] } | null>(null);

  const load = useCallback(async () => {
    setFrames(await apiFetch("/api/admin/frames"));
    setLastUpdated(new Date());
  }, []);

  useEffect(() => {
    load();
    const t = window.setInterval(() => {
      if (document.visibilityState === "visible") load();
    }, 2000);
    return () => window.clearInterval(t);
  }, [load]);

  const toggleActive = async (id: number, cur: boolean) => {
    await apiFetch(`/api/admin/frames/${id}`, { method: "PATCH", body: JSON.stringify({ is_active: !cur }) });
    load();
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bgFile) {
      toast("배경 PNG 파일을 선택하세요.", "error");
      return;
    }
    try {
      await withLoading("프레임을 등록하는 중입니다...", async () => {
        const fd = new FormData();
        fd.append("name", name);
        fd.append("bg_file", bgFile);
        if (ovFile) fd.append("overlay_file", ovFile);
        const created = await apiFetch<{ id: number }>("/api/admin/frames", { method: "POST", body: fd });
        setName("");
        setBgFile(null);
        setOvFile(null);
        setFileInputKey((k) => k + 1);
        setPreviewFrameId(created.id);
        await load();
      });
      toast("새 프레임이 등록되었습니다.", "success");
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "프레임 등록 실패", "error");
    }
  };

  const handleDeleteFrame = async (id: number, fname: string) => {
    if (!(await webConfirm(`프레임 '${fname}'을(를) 삭제할까요?`, "프레임 삭제"))) return;
    const pw = await webPrompt("프레임 삭제를 위해 총괄 관리자 비밀번호를 입력하세요:", "", "비밀번호 재인증", true);
    if (!pw) return;
    try {
      await apiFetch("/api/auth/reauth", { method: "POST", body: JSON.stringify({ password: pw }) });
      await apiFetch(`/api/admin/frames/${id}`, { method: "DELETE" });
      if (previewFrameId === id) setPreviewFrameId(null);
      toast("프레임을 삭제했습니다.", "success");
      load();
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "프레임 삭제 실패", "error");
    }
  };

  const handleSaveSlots = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editFrame) return;
    await apiFetch(`/api/admin/frames/${editFrame.id}`, {
      method: "PATCH",
      body: JSON.stringify({ name: editFrame.name, sort_order: editFrame.sort_order, slots: editFrame.slots }),
    });
    setPreviewFrameId(editFrame.id);
    setEditFrame(null);
    load();
  };

  const handleAutoDetectSlots = async () => {
    if (!editFrame) return;
    try {
      const res = await apiFetch<{ ok: boolean; slots: { x: number; y: number; w: number; h: number }[] }>(
        `/api/admin/frames/${editFrame.id}/auto-slots`,
        { method: "POST" },
      );
      setEditFrame({ ...editFrame, slots: res.slots });
      setPreviewFrameId(editFrame.id);
      toast("프레임의 4컷 영역을 자동으로 맞췄습니다.", "success");
      load();
    } catch (e) {
      toast(e instanceof ApiError ? e.detail : "자동 영역 감지에 실패했습니다.", "error");
    }
  };

  return (
    <div className="space-y-6">
      <AdminSectionHeader
        title="프레임 관리"
        description="키오스크에 표시되는 2×2 네컷 프레임을 등록하고 배경·오버레이·사진 영역 좌표를 관리합니다."
        lastUpdated={lastUpdated}
        intervalLabel="2초"
      />

      {previewFrameId && (
        <div className="bg-white border border-stone-300 rounded-xl p-4 flex flex-wrap items-center gap-4">
          <img
            src={`/api/admin/frames/${previewFrameId}/preview-sample?ts=${Date.now()}`}
            alt="예시 4컷 미리보기"
            className="w-40 aspect-[2/3] rounded border border-stone-200 object-cover"
          />
          <div className="space-y-2 text-sm">
            <div className="font-bold">예시 사진 4장 합성 미리보기</div>
            <p className="text-xs text-stone-500">업로드·수정한 배경/오버레이 PNG와 4컷 좌표가 정상 적용되었는지 확인하세요.</p>
            <button onClick={() => setPreviewFrameId(null)} className="px-3 py-1 border border-stone-300 rounded text-xs">닫기</button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {frames.map((f) => (
          <div key={f.id} className="bg-white border border-stone-200 rounded-xl p-4 space-y-3">
            {f.thumb_url && <img src={f.thumb_url} alt={f.name} className="w-full aspect-[2/3] object-cover rounded border border-stone-200" />}
            <div className="flex items-center justify-between">
              <div>
                <div className="font-bold">{f.name}</div>
                <div className="text-xs text-stone-500 font-mono">{f.slug} (순서 {f.sort_order})</div>
              </div>
              {admin.role === "super_admin" && (
                <button
                  onClick={() => toggleActive(f.id, f.is_active)}
                  className={`px-2.5 py-1 rounded text-xs font-semibold ${f.is_active ? "bg-emerald-50 text-emerald-700" : "bg-stone-100 text-stone-500"}`}
                >
                  {f.is_active ? "활성" : "비활성"}
                </button>
              )}
            </div>
            <div className="flex gap-2 text-xs">
              <button onClick={() => setPreviewFrameId(f.id)} className="flex-1 py-1.5 border border-stone-300 rounded">예시 미리보기</button>
              {admin.role === "super_admin" && (
                <>
                  <button onClick={() => setEditFrame({ id: f.id, name: f.name, sort_order: f.sort_order, slots: f.slots })} className="flex-1 py-1.5 border border-stone-300 rounded">
                    영역 편집
                  </button>
                  <button onClick={() => handleDeleteFrame(f.id, f.name)} className="px-2 py-1.5 border border-red-200 text-red-600 rounded hover:bg-red-50" title="프레임 삭제">
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
            </div>
          </div>
        ))}
      </div>

      {editFrame && (
        <form onSubmit={handleSaveSlots} className="bg-white border border-stone-300 rounded-xl p-5 space-y-3 text-xs">
          <h3 className="font-bold text-sm">프레임 영역(X/Y/W/H) 및 순서 편집</h3>
          <div className="flex gap-3">
            <input type="text" value={editFrame.name} onChange={(e) => setEditFrame({ ...editFrame, name: e.target.value })} className="px-2.5 py-1.5 border border-stone-300 rounded" />
            <input type="number" min={0} value={editFrame.sort_order} onChange={(e) => setEditFrame({ ...editFrame, sort_order: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} className="w-24 px-2.5 py-1.5 border border-stone-300 rounded" />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {editFrame.slots.map((s, idx) => (
              <div key={idx} className="flex items-center gap-1.5 p-2 bg-stone-50 rounded">
                <span className="font-bold w-10">{idx + 1}컷</span>
                {(["x", "y", "w", "h"] as const).map((k) => {
                  const minSlotVal = k === "w" || k === "h" ? 1 : 0;
                  return (
                  <label key={k} className="flex items-center gap-1">
                    {k.toUpperCase()}
                    <input
                      type="number"
                      min={minSlotVal}
                      value={s[k]}
                      onChange={(e) => {
                        const next = [...editFrame.slots];
                        next[idx] = { ...next[idx], [k]: Math.max(minSlotVal, Math.floor(Number(e.target.value) || minSlotVal)) };
                        setEditFrame({ ...editFrame, slots: next });
                      }}
                      className="w-16 px-1.5 py-1 border border-stone-300 rounded bg-white"
                    />
                  </label>
                  );
                })}
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => setEditFrame(null)} className="px-3 py-1.5 border border-stone-300 rounded">취소</button>
            <button type="button" onClick={handleAutoDetectSlots} className="px-3 py-1.5 border border-emerald-600 text-emerald-700 bg-emerald-50 hover:bg-emerald-100 rounded font-semibold">
              영역 자동 맞추기
            </button>
            <button type="submit" className="px-3 py-1.5 bg-stone-900 text-white rounded font-semibold">저장 및 미리보기</button>
            {(() => {
              const curActive = frames.find((fr) => fr.id === editFrame.id)?.is_active ?? true;
              return (
                <div className="flex items-center gap-1.5 ml-0 sm:ml-4">
                  <button
                    type="button"
                    disabled={curActive}
                    onClick={() => toggleActive(editFrame.id, false)}
                    className="px-3 py-1.5 rounded font-semibold border border-emerald-600 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    활성
                  </button>
                  <button
                    type="button"
                    disabled={!curActive}
                    onClick={() => toggleActive(editFrame.id, true)}
                    className="px-3 py-1.5 rounded font-semibold border border-stone-300 bg-stone-100 text-stone-700 hover:bg-stone-200 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    비활성
                  </button>
                </div>
              );
            })()}
          </div>
        </form>
      )}

      {admin.role === "super_admin" && (
        <form onSubmit={handleCreate} className="bg-white border border-stone-200 rounded-xl p-5 space-y-3">
          <div>
            <h3 className="font-bold text-sm flex items-center gap-1.5"><Upload className="w-4 h-4" /> 새 프레임 추가 (1200×1800 PNG)</h3>
            <p className="text-xs text-stone-500 mt-1">
              · <strong>배경 PNG</strong>: 사진 4장 <strong>뒤(맨 아래)</strong>에 깔리는 바탕 이미지 (테두리/배경색) ·{" "}
              <strong>오버레이 PNG</strong>: 사진 4장 <strong>위(맨 앞)</strong>에 겹쳐지는 투명 PNG (로고·날짜·스티커 등, 선택사항)
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-sm" key={fileInputKey}>
            <input type="text" required placeholder="프레임 이름" value={name} onChange={(e) => setName(e.target.value)} className="px-3 py-2 border border-stone-300 rounded-lg" />
            <label className="text-xs">배경 PNG <input type="file" accept="image/png" onChange={(e) => setBgFile(e.target.files?.[0] || null)} className="mt-1 block w-full" /></label>
            <label className="text-xs">오버레이 PNG <input type="file" accept="image/png" onChange={(e) => setOvFile(e.target.files?.[0] || null)} className="mt-1 block w-full" /></label>
          </div>
          <button type="submit" className="px-4 py-2 bg-stone-900 text-white rounded-lg text-sm font-semibold">프레임 등록</button>
        </form>
      )}
    </div>
  );
}

export function EquipmentAndErrorsSubTab({ mode }: { mode: "equipment" | "errors" | "logs" }) {
  const { toast, webConfirm, webPrompt } = useFeedback();
  const [equip, setEquip] = useState<Record<string, unknown> | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const [errors, setErrors] = useState<{ id: number; source: string; severity: string; code: string; message: string; resolved: boolean; created_at: string }[]>([]);
  const [audits, setAudits] = useState<{ id: number; actor_type: string; action: string; target_id: string | null; detail_json: string | null; created_at: string }[]>([]);
  const [expiredCount, setExpiredCount] = useState(0);
  const [testSummary, setTestSummary] = useState<{ test_tickets_count: number; pending_test_or_mock_jobs: number; cleanable_count?: number; test_used_sheets_preserved: number } | null>(null);
  const [activeSessions, setActiveSessions] = useState<{ session_id: number; management_no: string; status: string; is_expired: boolean; last_heartbeat_at: string }[]>([]);

  const load = useCallback(async () => {
    if (mode === "equipment") {
      const [eq, ts, cs] = await Promise.all([
        apiFetch<Record<string, unknown>>("/api/admin/equipment-check"),
        apiFetch<{ test_tickets_count: number; pending_test_or_mock_jobs: number; test_used_sheets_preserved: number }>("/api/admin/test-summary"),
        apiFetch<{ session_id: number; management_no: string; status: string; is_expired: boolean; last_heartbeat_at: string }[]>("/api/admin/capture-sessions"),
      ]);
      setEquip(eq);
      setTestSummary(ts);
      setActiveSessions(cs);
    }
    if (mode === "errors") setErrors(await apiFetch("/api/admin/logs/errors"));
    if (mode === "logs") {
      setAudits(await apiFetch("/api/admin/logs/audit"));
      try {
        const exp = await apiFetch<unknown[]>("/api/admin/privacy/expired");
        setExpiredCount(exp.length);
      } catch {
        // operator cannot view expired PII list
      }
    }
    setLastUpdated(new Date());
  }, [mode]);

  useEffect(() => {
    load();
    if (mode === "errors" || mode === "equipment" || mode === "logs") {
      const intervalMs = mode === "equipment" ? 2000 : 3000;
      const t = window.setInterval(() => {
        if (document.visibilityState === "visible") load();
      }, intervalMs);
      return () => window.clearInterval(t);
    }
  }, [load, mode]);

  if (mode === "equipment") {
    return (
      <div className="space-y-4">
        <AdminSectionHeader
          title="장비 및 시스템 점검"
          description="DB·저장공간·프레임·Print Agent·프린터 연결 상태 및 진행 중인 촬영 세션을 점검합니다."
          lastUpdated={lastUpdated}
          intervalLabel="2초"
          actions={
            <button
              onClick={async () => {
                setManualRefreshing(true);
                try {
                  await load();
                  toast("장비 점검을 새로고침했습니다.", "success");
                } finally {
                  setManualRefreshing(false);
                }
              }}
              disabled={manualRefreshing}
              className="px-3 py-1.5 bg-stone-900 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${manualRefreshing ? "animate-spin" : ""}`} />
              {manualRefreshing ? "점검 중" : "다시 점검"}
            </button>
          }
        />
        {equip && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
            {[
              ["데이터베이스 (SQLite WAL)", Boolean(equip.database_ok)],
              [`저장공간 (여유 ${equip.storage_free_gb} GB)`, Boolean(equip.storage_ok)],
              [`프레임 파일 (${equip.frames_count}종)`, Boolean(equip.frames_ok)],
              ["Print Agent 연결", Boolean(equip.agent_online)],
              [`프린터 상태 (${equip.printer_status})`, equip.printer_status === "connected"],
              [`미해결 오류 (${equip.unresolved_errors}건)`, Number(equip.unresolved_errors) === 0],
            ].map(([label, ok]) => (
              <div key={String(label)} className="bg-white border border-stone-200 rounded-xl p-4 flex items-center justify-between">
                <span className="font-medium">{String(label)}</span>
                {ok ? <CheckCircle2 className="w-5 h-5 text-emerald-600" /> : <AlertTriangle className="w-5 h-5 text-amber-600" />}
              </div>
            ))}
          </div>
        )}

        {testSummary && (
          <div className="bg-white border border-stone-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3 text-sm">
            <div>
              <div className="font-bold">행사 시작 전 테스트 정리</div>
              <div className="text-xs text-stone-500 mt-0.5">
                테스트 티켓 {testSummary.test_tickets_count}건 · 대기 중 테스트/모의 작업 {testSummary.pending_test_or_mock_jobs}건 · 테스트 실소모 이력 {testSummary.test_used_sheets_preserved}매(보존됨)
              </div>
            </div>
            <button
              disabled={(testSummary.cleanable_count ?? testSummary.pending_test_or_mock_jobs) === 0}
              onClick={async () => {
                if (!(await webConfirm("테스트 티켓·촬영 사진·대기 중인 테스트/모의 작업을 모두 정리할까요?\n(실제 행사 데이터와 테스트 실소모 이력은 유지됩니다)", "테스트 데이터 일괄 정리"))) return;
                const res = await apiFetch<{ cancelled_jobs: number; deleted_tickets?: number }>("/api/admin/test-cleanup", { method: "POST" });
                toast(`테스트 데이터 정리 완료 (${res.cancelled_jobs}건 처리됨)`, "success");
                load();
              }}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold ${
                (testSummary.cleanable_count ?? testSummary.pending_test_or_mock_jobs) === 0
                  ? "bg-stone-200 text-stone-400 cursor-not-allowed"
                  : "bg-stone-900 text-white hover:bg-stone-800"
              }`}
            >
              {(testSummary.cleanable_count ?? testSummary.pending_test_or_mock_jobs) === 0 ? "정리할 테스트 없음" : "테스트 데이터 일괄 정리"}
            </button>
          </div>
        )}

        {activeSessions.length > 0 && (
          <div className="bg-white border border-stone-200 rounded-xl p-4 space-y-2 text-xs">
            <div className="font-bold text-sm">진행 중 / 방치된 촬영 세션 ({activeSessions.length}건)</div>
            {activeSessions.map((s) => (
              <div key={s.session_id} className="flex items-center justify-between p-2 bg-stone-50 rounded">
                <span>
                  <strong>{s.management_no}</strong> · 단계: {s.status} · 마지막 활동: {new Date(s.last_heartbeat_at).toLocaleTimeString("ko-KR", { timeZone: "Asia/Seoul" })}
                  {s.is_expired && <span className="ml-1 text-red-600 font-semibold">(만료됨)</span>}
                </span>
                <button
                  onClick={async () => {
                    if (!(await webConfirm(`${s.management_no} 촬영 세션을 강제 종료하고 임시 예약을 반환할까요?`, "촬영 세션 종료"))) return;
                    await apiFetch(`/api/admin/capture-sessions/${s.session_id}/terminate`, { method: "POST" });
                    toast(`${s.management_no} 세션을 종료했습니다.`, "success");
                    load();
                  }}
                  className="px-2.5 py-1 border border-red-300 text-red-700 bg-white rounded"
                >
                  세션 종료
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (mode === "errors") {
    return (
      <div className="space-y-4">
        <AdminSectionHeader
          title="오류 관리"
          description="촬영 업로드·이미지 합성·인화 과정에서 발생한 오류 기록을 확인하고 해결 처리합니다."
          lastUpdated={lastUpdated}
          intervalLabel="3초"
          actions={
            errors.length > 0 ? (
              <button
                onClick={async () => {
                  if (!(await webConfirm("기록된 모든 오류 로그를 한꺼번에 삭제할까요?", "오류 로그 모두 지우기"))) return;
                  await apiFetch("/api/admin/logs/errors/clear-all", { method: "POST" });
                  toast("오류 로그를 모두 삭제했습니다.", "success");
                  load();
                }}
                className="px-3.5 py-2 border border-red-300 bg-red-50 text-red-700 hover:bg-red-100 rounded-lg text-xs font-semibold flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" /> 모두 지우기
              </button>
            ) : undefined
          }
        />
        <div className="bg-white border border-stone-200 rounded-xl divide-y divide-stone-100">
          {errors.map((e) => (
            <div key={e.id} className="p-4 flex flex-wrap items-center justify-between gap-2 text-sm">
              <div>
                <span className={`px-2 py-0.5 rounded text-xs font-semibold mr-2 ${e.resolved ? "bg-stone-100 text-stone-500" : "bg-red-50 text-red-700"}`}>
                  {e.source} / {e.code}
                </span>
                <span>{e.message}</span>
                <div className="text-xs text-stone-400 mt-0.5">{new Date(e.created_at).toLocaleString("ko-KR")}</div>
              </div>
              {!e.resolved && (
                <button
                  onClick={async () => {
                    await apiFetch(`/api/admin/logs/errors/${e.id}/resolve`, { method: "POST" });
                    load();
                  }}
                  className="px-3 py-1 bg-stone-900 text-white rounded text-xs"
                >
                  해결 처리
                </button>
              )}
            </div>
          ))}
          {errors.length === 0 && <div className="p-8 text-center text-stone-500 text-sm">기록된 오류가 없습니다.</div>}
        </div>
      </div>
    );
  }

  const handlePurge = async () => {
    if (!(await webConfirm("보관 기간이 만료된 개인정보 및 사진을 영구 파기할까요?", "개인정보 영구 파기"))) return;
    try {
      const res = await apiFetch<{ purged_count: number }>("/api/admin/privacy/purge", { method: "POST" });
      toast(`${res.purged_count}건의 만료 데이터를 파기했습니다.`, "success");
      load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 428) {
        const pw = await webPrompt("총괄 관리자 비밀번호 재인증이 필요합니다:", "", "비밀번호 재인증", true);
        if (pw) {
          await apiFetch("/api/auth/reauth", { method: "POST", body: JSON.stringify({ password: pw }) });
          const res = await apiFetch<{ purged_count: number }>("/api/admin/privacy/purge", { method: "POST" });
          toast(`${res.purged_count}건의 만료 데이터를 파기했습니다.`, "success");
          load();
        }
      }
    }
  };

  return (
    <div className="space-y-4">
      <AdminSectionHeader
        title="활동 감사 로그 & 개인정보 파기"
        description="운영자·시스템 활동 감사 로그를 조회하고 보관 기간이 만료된 개인정보와 사진을 파기합니다."
        lastUpdated={lastUpdated}
        intervalLabel="3초"
        actions={
          <div className="flex flex-wrap gap-2">
            {expiredCount > 0 && (
              <button onClick={handlePurge} className="px-3.5 py-2 bg-red-700 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4" /> 만료 개인정보 파기 ({expiredCount}건)
              </button>
            )}
            {audits.length > 0 && (
              <button
                onClick={async () => {
                  if (!(await webConfirm("모든 활동 감사 로그를 한꺼번에 삭제할까요?", "감사 로그 모두 지우기"))) return;
                  const pw = await webPrompt("감사 로그 삭제를 위해 총괄 관리자 비밀번호를 입력하세요:", "", "비밀번호 재인증", true);
                  if (!pw) return;
                  try {
                    await apiFetch("/api/auth/reauth", { method: "POST", body: JSON.stringify({ password: pw }) });
                    await apiFetch("/api/admin/logs/audit/clear-all", { method: "POST" });
                    toast("감사 로그를 모두 삭제했습니다.", "success");
                    load();
                  } catch (err) {
                    toast(err instanceof ApiError ? err.detail : "총괄 관리자만 삭제할 수 있습니다.", "error");
                  }
                }}
                className="px-3.5 py-2 border border-red-300 bg-red-50 text-red-700 hover:bg-red-100 rounded-lg text-xs font-semibold flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" /> 모두 지우기
              </button>
            )}
          </div>
        }
      />
      <div className="bg-white border border-stone-200 rounded-xl divide-y divide-stone-100 text-xs">
        {audits.map((a) => (
          <div key={a.id} className="p-3 flex flex-wrap justify-between gap-2">
            <div>
              <strong className="text-stone-900">{a.action}</strong> ({a.actor_type}) {a.target_id ? `#${a.target_id}` : ""} {a.detail_json || ""}
            </div>
            <span className="text-stone-400">{new Date(a.created_at).toLocaleString("ko-KR")}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function SettingsAndStatsSubTab({ admin }: { admin: AdminUser }) {
  const { toast, webConfirm, webPrompt } = useFeedback();
  const [settings, setSettings] = useState<Record<string, unknown> | null>(null);
  const [stats, setStats] = useState<Record<string, unknown> | null>(null);
  const [includeTestStats, setIncludeTestStats] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [curPw, setCurPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [koVoices, setKoVoices] = useState<string[]>([]);
  const [edgeVoices, setEdgeVoices] = useState<{ id: string; name: string }[]>([]);
  const [previewPlaying, setPreviewPlaying] = useState(false);

  useEffect(() => {
    apiFetch<Record<string, unknown>>("/api/admin/settings").then(setSettings);
    apiFetch<{ voices: { id: string; name: string }[] }>("/api/admin/display/voices")
      .then((res) => setEdgeVoices(res.voices || []))
      .catch(() => {});
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      const loadVoices = () => {
        const list = window.speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith("ko")).map((v) => v.name);
        setKoVoices(list);
      };
      loadVoices();
      window.speechSynthesis.onvoiceschanged = loadVoices;
    }
  }, []);

  useEffect(() => {
    const loadStatsAndToken = () => {
      apiFetch<Record<string, unknown>>(`/api/admin/stats?include_test=${includeTestStats}`)
        .then((s) => {
          setStats(s);
          setLastUpdated(new Date());
        })
        .catch(() => {});
      apiFetch<Record<string, unknown>>("/api/admin/settings")
        .then((latest) => {
          setSettings((prev) =>
            prev ? { ...prev, display_device_token: latest.display_device_token } : latest
          );
        })
        .catch(() => {});
    };
    loadStatsAndToken();
    const t = window.setInterval(() => {
      if (document.visibilityState === "visible") loadStatsAndToken();
    }, 2000);
    return () => window.clearInterval(t);
  }, [includeTestStats]);

  const handleChangePw = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch("/api/auth/change-password", {
        method: "POST",
        body: JSON.stringify({ current_password: curPw, new_password: newPw }),
      });
      setCurPw("");
      setNewPw("");
      toast("비밀번호가 변경되었습니다.", "success");
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "비밀번호 변경 실패", "error");
    }
  };

  const handleSave = async () => {
    if (!settings) return;
    try {
      const saved = await apiFetch<Record<string, unknown>>("/api/admin/settings", { method: "PUT", body: JSON.stringify(settings) });
      setSettings(saved);
      toast("설정이 저장되었습니다.", "success");
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "설정 저장 실패", "error");
    }
  };

  const handleResetSettings = async () => {
    if (!(await webConfirm("시스템 주요 설정을 기본값으로 초기화할까요?\n(전광판 인증 토큰은 유지됩니다)", "설정 기본값 초기화"))) return;
    const pw = await webPrompt("설정 초기화를 위해 총괄 관리자 비밀번호를 입력하세요:", "", "비밀번호 재인증", true);
    if (!pw) return;
    try {
      await apiFetch("/api/auth/reauth", { method: "POST", body: JSON.stringify({ password: pw }) });
      const reset = await apiFetch<Record<string, unknown>>("/api/admin/settings/reset", { method: "POST" });
      setSettings(reset);
      toast("설정이 기본값으로 초기화되었습니다.", "success");
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "설정 초기화 실패", "error");
    }
  };

  const handleExport = async (fmt: "xlsx" | "csv", includePii: boolean) => {
    try {
      const blob = await apiFetch<Blob>(`/api/admin/export?fmt=${fmt}&include_pii=${includePii}&include_test=${includeTestStats}`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `codeon-photobooth-export.${fmt}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      if (err instanceof ApiError && err.status === 428) {
        const pw = await webPrompt("개인정보 포함 내보내기를 위해 비밀번호를 입력하세요:", "", "비밀번호 재인증", true);
        if (pw) {
          await apiFetch("/api/auth/reauth", { method: "POST", body: JSON.stringify({ password: pw }) });
          handleExport(fmt, includePii);
        }
      } else {
        toast(err instanceof ApiError ? err.detail : "내보내기 실패", "error");
      }
    }
  };

  return (
    <div className="space-y-6">
      <AdminSectionHeader
        title="설정 · 통계 · 백업"
        description="행사 정보, 촬영 컷 수, 전광판 음성, 백업 및 개인정보·운영 통계를 설정하고 관리합니다."
        lastUpdated={lastUpdated}
        intervalLabel="2초"
      />

      {stats && (
        <div className="bg-white border border-stone-200 rounded-xl p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-3">
              <h3 className="font-bold text-sm">행사 운영 통계</h3>
              <label className="flex items-center gap-1.5 text-xs text-stone-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeTestStats}
                  onChange={(e) => setIncludeTestStats(e.target.checked)}
                  className="accent-stone-900"
                />
                <span>테스트 포함 (Excel 별도 시트 분리)</span>
              </label>
            </div>
            <div className="flex gap-2 text-xs">
              <button onClick={() => handleExport("xlsx", false)} className="px-3 py-1.5 border border-stone-300 rounded flex items-center gap-1">
                <Download className="w-3.5 h-3.5" /> Excel (비식별)
              </button>
              {admin.role === "super_admin" && (
                <button onClick={() => handleExport("xlsx", true)} className="px-3 py-1.5 bg-stone-900 text-white rounded flex items-center gap-1">
                  <Download className="w-3.5 h-3.5" /> Excel (개인정보 포함)
                </button>
              )}
            </div>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
            <div>발급 티켓: <strong>{String(stats.issued_tickets)}</strong></div>
            <div>사용 티켓: <strong>{String(stats.used_tickets)}</strong></div>
            <div>재촬영 건수: <strong>{String(stats.retake_count)}</strong></div>
            <div>인화 완료: <strong>{String(stats.confirmed_copies)}매</strong></div>
          </div>
        </div>
      )}

      {settings && admin.role === "super_admin" && (
        <div className="bg-white border border-stone-200 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-bold text-sm">시스템 주요 설정</h3>
            <div className="flex flex-wrap gap-2">
              <button onClick={handleResetSettings} className="px-3 py-1.5 border border-stone-300 rounded-lg text-xs font-semibold hover:bg-stone-50">
                기본값 초기화
              </button>
              <button onClick={handleSave} className="px-4 py-1.5 bg-stone-900 text-white rounded-lg text-xs font-semibold hover:bg-stone-800">
                설정 저장
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            {(
              [
                ["event_name", "행사명", "text", undefined],
                ["school_name", "학교명", "text", undefined],
                ["club_name", "동아리명", "text", undefined],
                ["countdown_seconds", "카운트다운(초)", "number", 1],
                ["shot_interval_seconds", "다음 컷 자동 전환 대기(초, 1컷→2컷)", "number", 0],
                ["capture_shot_count", "촬영 시도 횟수 (컷 수)", "number", 4],
                ["max_retakes", "재촬영 허용 횟수 (0=미사용)", "number", 0],
                ["max_print_copies", "최대 인화 매수", "number", 1],
                ["pending_sheets_warning_threshold", "대기 매수 경고 기준(매)", "number", 1],
                ["cost_per_sheet", "장당 인화 단가(원)", "number", 0],
                ["retention_days", "개인정보 보관일수", "number", 1],
                ["reauth_ttl_seconds", "재인증 유효시간(초)", "number", 1],
                ["auto_return_seconds", "완료 후 자동 복귀(초)", "number", 1],
                ["idle_timeout_seconds", "키오스크 무응답 자동 복귀(초, 0=미사용)", "number", 0],
                ["display_callout_seconds", "전광판 완료 알림 유지(초)", "number", 1],
                ["display_ready_keep_minutes", "전광판 완료 번호 유지(분, 0=무제한)", "number", 0],
              ] as [string, string, "text" | "number", number | undefined][]
            ).map(([key, label, type, minVal]) => (
              <label key={key} className="block space-y-1">
                <span className="font-semibold text-stone-600">{label}</span>
                <input
                  type={type}
                  min={minVal}
                  value={String(settings[key] ?? "")}
                  onChange={(e) => {
                    if (type === "number") {
                      const raw = e.target.value;
                      if (raw === "") {
                        setSettings((prev) => (prev ? { ...prev, [key]: minVal ?? 0 } : prev));
                        return;
                      }
                      const parsed = Math.max(minVal ?? 0, Math.floor(Number(raw)));
                      setSettings((prev) => (prev ? { ...prev, [key]: Number.isNaN(parsed) ? (minVal ?? 0) : parsed } : prev));
                    } else {
                      setSettings((prev) => (prev ? { ...prev, [key]: e.target.value } : prev));
                    }
                  }}
                  className="w-full px-3 py-2 border border-stone-300 rounded-lg text-sm"
                />
              </label>
            ))}
            <label className="block space-y-1">
              <span className="font-semibold text-stone-600">행사 자동 마감 시각 (비우면 미사용)</span>
              <input
                type="time"
                value={String(settings.auto_close_time ?? "")}
                onChange={(e) => setSettings((prev) => (prev ? { ...prev, auto_close_time: e.target.value } : prev))}
                className="w-full px-3 py-2 border border-stone-300 rounded-lg text-sm"
              />
            </label>
            <label className="block space-y-1">
              <span className="font-semibold text-stone-600">자동 마감 시 전환 상태</span>
              <select
                value={String(settings.auto_close_action ?? "closed")}
                onChange={(e) => setSettings((prev) => (prev ? { ...prev, auto_close_action: e.target.value } : prev))}
                className="w-full px-3 py-2 border border-stone-300 rounded-lg text-sm bg-white"
              >
                <option value="closed">촬영 종료</option>
                <option value="paused">일시정지</option>
              </select>
            </label>
          </div>

          <div className="flex flex-wrap gap-5 pt-2 text-sm">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(settings.sound_enabled)}
                onChange={(e) => setSettings((s) => (s ? { ...s, sound_enabled: e.target.checked } : s))}
              />
              <span>촬영 효과음 활성화</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(settings.mock_print_mode)}
                onChange={(e) => setSettings((s) => (s ? { ...s, mock_print_mode: e.target.checked } : s))}
              />
              <span>모의 인쇄 모드 (실제 프린터 출력 안 함)</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(settings.auto_pause_on_printer_error)}
                onChange={(e) => setSettings((s) => (s ? { ...s, auto_pause_on_printer_error: e.target.checked } : s))}
              />
              <span>프린터·에이전트 장애 시 신규 촬영 자동 일시정지</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(settings.display_hide_on_claim ?? true)}
                onChange={(e) => setSettings((s) => (s ? { ...s, display_hide_on_claim: e.target.checked } : s))}
              />
              <span>수령 완료 시 전광판 즉시 제거</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(settings.display_show_test_orders ?? true)}
                onChange={(e) => setSettings((s) => (s ? { ...s, display_show_test_orders: e.target.checked } : s))}
              />
              <span>테스트·모의 인화 건도 전광판에 표시</span>
            </label>
          </div>
          <div className="pt-2 text-xs">
            <label className="block space-y-1 max-w-md">
              <span className="font-semibold text-stone-600">전광판 음성 안내 목소리 (한국어 · 무료 AI / 브라우저)</span>
              <div className="flex gap-2">
                <select
                  value={String(settings.display_voice_name ?? "")}
                  onChange={(e) => setSettings((s) => (s ? { ...s, display_voice_name: e.target.value } : s))}
                  className="flex-1 px-3 py-2 border border-stone-300 rounded-lg text-sm bg-white"
                >
                  <option value="">기본 AI 음성 (선희 · 한국어 여성)</option>
                  {edgeVoices.map((ev) => (
                    <option key={ev.id} value={ev.id}>{ev.name}</option>
                  ))}
                  {koVoices.map((vn) => (
                    <option key={vn} value={vn}>[브라우저] {vn}</option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={previewPlaying}
                  onClick={async () => {
                    const selected = String(settings.display_voice_name ?? "");
                    if (!selected || selected.startsWith("edge:")) {
                      setPreviewPlaying(true);
                      try {
                        const voiceParam = encodeURIComponent(selected || "edge:ko-KR-SunHiNeural");
                        const blob = await apiFetch<Blob>(`/api/admin/tts/preview?voice=${voiceParam}`);
                        const url = URL.createObjectURL(blob);
                        const audio = new Audio(url);
                        audio.onended = () => {
                          URL.revokeObjectURL(url);
                          setPreviewPlaying(false);
                        };
                        audio.onerror = () => {
                          URL.revokeObjectURL(url);
                          setPreviewPlaying(false);
                        };
                        await audio.play();
                      } catch {
                        setPreviewPlaying(false);
                        toast("음성 미리듣기에 실패했습니다.", "error");
                      }
                    } else if ("speechSynthesis" in window) {
                      window.speechSynthesis.cancel();
                      const u = new SpeechSynthesisUtterance("12번 완료되었습니다.");
                      u.lang = "ko-KR";
                      const v = window.speechSynthesis.getVoices().find((x) => x.name === selected);
                      if (v) u.voice = v;
                      window.speechSynthesis.speak(u);
                    }
                  }}
                  className="px-3 py-2 border border-stone-300 rounded-lg text-xs font-semibold hover:bg-stone-50 shrink-0 disabled:opacity-50"
                >
                  {previewPlaying ? "재생 중..." : "미리듣기"}
                </button>
              </div>
            </label>
          </div>
        </div>
      )}

      {settings && admin.role === "super_admin" && (
        <div className="bg-white border border-stone-200 rounded-xl p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-bold text-sm">인화 현황 전광판(/display) 인증 토큰</h3>
              <p className="text-xs text-stone-500 mt-0.5">전광판 화면 접속 시 입력하는 운영 기기 전용 토큰입니다.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={async () => {
                  const res = await apiFetch<{ timeline: string }>("/api/admin/display/test-sequence", { method: "POST" });
                  toast(`전광판 테스트 시작: ${res.timeline}`, "success");
                }}
                className="px-3 py-1.5 border border-stone-300 bg-stone-50 hover:bg-stone-100 rounded-lg text-xs font-semibold"
              >
                전광판 테스트 실행 (TEST번)
              </button>
              <button
                type="button"
                onClick={async () => {
                  if (!(await webConfirm("전광판 인증 토큰을 새로 발급할까요? 기존 토큰으로 연결된 전광판은 새 토큰을 다시 입력해야 합니다.", "전광판 토큰 재발급"))) return;
                  const pw = await webPrompt("전광판 토큰 재발급을 위해 총괄 관리자 비밀번호를 입력하세요:", "", "비밀번호 재인증", true);
                  if (!pw) return;
                  try {
                    await apiFetch("/api/auth/reauth", { method: "POST", body: JSON.stringify({ password: pw }) });
                    const res = await apiFetch<{ display_device_token: string }>("/api/admin/display-token/regenerate", { method: "POST" });
                    setSettings((prev) => (prev ? { ...prev, display_device_token: res.display_device_token } : prev));
                    toast("전광판 토큰이 재발급되었습니다.", "success");
                  } catch (err) {
                    toast(err instanceof ApiError ? err.detail : "토큰 재발급 실패", "error");
                  }
                }}
                className="px-3 py-1.5 bg-stone-900 text-white rounded-lg text-xs font-semibold"
              >
                토큰 재발급
              </button>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <code className="flex-1 p-2.5 bg-stone-50 border border-stone-200 rounded-lg font-mono text-xs break-all select-all">
              {String(settings.display_device_token ?? "")}
            </code>
            <button
              type="button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(String(settings.display_device_token ?? ""));
                  toast("전광판 토큰이 복사되었습니다.", "success");
                } catch {
                  toast("클립보드 복사에 실패했습니다. 직접 선택해 복사해주세요.", "error");
                }
              }}
              className="px-3.5 py-2.5 border border-stone-300 bg-white hover:bg-stone-50 rounded-lg text-xs font-semibold shrink-0"
            >
              복사
            </button>
          </div>
          <p className="text-xs text-stone-500">
            · <strong>전광판 테스트 동작</strong>: 클릭 시 <code>TEST번</code>이 <strong>0~3초 [인화 대기] → 3~6초 [인화 중] → 6~12초 [수령 가능 + 대형 오버레이·음성 안내] → 12초 후 자동 제거</strong> 순서로 진행됩니다. (실제 티켓·재고·통계에 영향 없음)
          </p>
        </div>
      )}

      <form onSubmit={handleChangePw} className="bg-white border border-stone-200 rounded-xl p-5 space-y-3">
        <h3 className="font-bold text-sm">내 계정 비밀번호 변경 ({admin.username})</h3>
        <div className="flex flex-wrap gap-3 text-sm items-center">
          <div className="w-64">
            <PasswordInput
              required
              placeholder="현재 비밀번호"
              value={curPw}
              onChange={(e) => setCurPw(e.target.value)}
              className="w-full px-3 py-2 border border-stone-300 rounded-lg"
            />
          </div>
          <div className="w-72">
            <PasswordInput
              required
              minLength={8}
              placeholder="새 비밀번호 (8자 이상)"
              value={newPw}
              onChange={(e) => setNewPw(e.target.value)}
              className="w-full px-3 py-2 border border-stone-300 rounded-lg"
            />
          </div>
          <button type="submit" className="px-4 py-2 bg-stone-900 text-white rounded-lg font-semibold">
            비밀번호 변경
          </button>
        </div>
      </form>
    </div>
  );
}

export function SystemResetSubTab({ admin }: { admin: AdminUser }) {
  const { toast, webConfirm, webPrompt } = useFeedback();
  const [opts, setOpts] = useState({
    reset_all: false,
    tickets: false,
    print_queue: false,
    inventory: false,
    logs: false,
    frames: false,
    settings: false,
  });
  const [busy, setBusy] = useState(false);
  const [keepCodeBusy, setKeepCodeBusy] = useState(false);
  const [batches, setBatches] = useState<Array<{ id: number; name: string; total_count: number }>>([]);
  const [selectedBatchId, setSelectedBatchId] = useState<string>("all");

  useEffect(() => {
    if (admin.role !== "super_admin") return;
    apiFetch<Array<{ id: number; name: string; total_count: number }>>("/api/admin/tickets/batches")
      .then((list) => setBatches(list.filter((b) => b.name !== "__SYSTEM_TEST_PRINT__")))
      .catch(() => {});
  }, [admin.role]);

  if (admin.role !== "super_admin") {
    return (
      <div className="bg-white border border-stone-200 rounded-xl p-6 text-sm text-stone-500">
        시스템 초기화는 총괄 관리자만 실행할 수 있습니다.
      </div>
    );
  }

  const handleResetTicketsKeepCodes = async () => {
    if (keepCodeBusy || busy) return;
    const targetBatch = selectedBatchId === "all" ? null : Number(selectedBatchId);
    const targetLabel =
      targetBatch === null
        ? "전체 티켓"
        : `선택 배치 (${batches.find((b) => b.id === targetBatch)?.name ?? targetBatch})`;
    const ok = await webConfirm(
      `${targetLabel}의 촬영코드·QR·배부상태는 그대로 유지하고,\n내부 데이터(촬영본·최종사진·수령인정보·인화주문·수령기록·메모·연락기록)만 삭제합니다.\n\n• 인화되지 않은 예약 인화지는 재고로 반환됩니다.\n• 이미 실제 인화된 수량은 재고에서 그대로 유지됩니다.\n\n계속할까요?`,
      "티켓 내부 데이터 초기화 (촬영코드 유지)"
    );
    if (!ok) return;

    const pw = await webPrompt("초기화를 실행하려면 총괄 관리자 비밀번호를 입력하세요:", "", "비밀번호 재인증", true);
    if (!pw) return;

    setKeepCodeBusy(true);
    try {
      await apiFetch("/api/auth/reauth", { method: "POST", body: JSON.stringify({ password: pw }) });
      emitDbResetState(true);
      const res = await apiFetch<{ ok: boolean; reset_count: number }>("/api/admin/system/reset-tickets-keep-codes", {
        method: "POST",
        body: JSON.stringify({ batch_id: targetBatch }),
      });
      toast(`${res.reset_count}건의 티켓 내부 데이터를 초기화했습니다. (촬영코드 유지)`, "success");
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "티켓 내부 초기화 실패", "error");
    } finally {
      emitDbResetState(false);
      setKeepCodeBusy(false);
    }
  };

  const toggleAll = (checked: boolean) => {
    setOpts({
      reset_all: checked,
      tickets: checked,
      print_queue: checked,
      inventory: checked,
      logs: checked,
      frames: checked,
      settings: checked,
    });
  };

  const toggleOne = (key: keyof Omit<typeof opts, "reset_all">, checked: boolean) => {
    setOpts((prev) => {
      const next = { ...prev, [key]: checked };
      next.reset_all =
        next.tickets && next.print_queue && next.inventory && next.logs && next.frames && next.settings;
      return next;
    });
  };

  const anySelected =
    opts.reset_all || opts.tickets || opts.print_queue || opts.inventory || opts.logs || opts.frames || opts.settings;

  const handleReset = async () => {
    if (!anySelected || busy) return;
    const labels: string[] = [];
    if (opts.reset_all) {
      labels.push("전체 데이터 (티켓·인화·재고·로그·프레임·설정)");
    } else {
      if (opts.tickets) labels.push("티켓 관리 및 촬영/합성 사진");
      if (opts.print_queue) labels.push("인화 대기열·작업 이력");
      if (opts.inventory) labels.push("소모품·재고");
      if (opts.logs) labels.push("오류·활동 로그");
      if (opts.frames) labels.push("프레임 (기본 프레임만 복구)");
      if (opts.settings) labels.push("시스템 설정");
    }

    const ok = await webConfirm(
      `다음 항목을 초기 상태로 영구 초기화합니다.\n\n• ${labels.join("\n• ")}\n\n초기화 진행 중에는 전체 서비스가 일시 중단되며 되돌릴 수 없습니다. 계속할까요?`,
      "시스템 데이터베이스 초기화 확인"
    );
    if (!ok) return;

    const pw = await webPrompt("초기화를 실행하려면 총괄 관리자 비밀번호를 입력하세요:", "", "비밀번호 재인증", true);
    if (!pw) return;

    setBusy(true);
    try {
      await apiFetch("/api/auth/reauth", { method: "POST", body: JSON.stringify({ password: pw }) });
      emitDbResetState(true);
      await apiFetch("/api/admin/system/reset", {
        method: "POST",
        body: JSON.stringify(opts),
      });
      toast("선택한 시스템 데이터가 초기 상태로 초기화되었습니다.", "success");
      toggleAll(false);
    } catch (err) {
      toast(err instanceof ApiError ? err.detail : "시스템 초기화 실패", "error");
    } finally {
      emitDbResetState(false);
      setBusy(false);
    }
  };

  const items: Array<{ key: keyof Omit<typeof opts, "reset_all">; title: string; desc: string }> = [
    { key: "tickets", title: "티켓 관리 초기화", desc: "모든 티켓 배치·티켓·수령인·촬영 사진·최종 합성 사진·메모·연락 기록을 삭제합니다." },
    { key: "print_queue", title: "인화 대기열·작업 이력 초기화", desc: "모든 인화 주문·작업·스풀러 단위·수령 기록 및 등록된 인화 기기(프린트 에이전트)를 삭제·초기화합니다." },
    { key: "inventory", title: "소모품·재고 초기화", desc: "인화지 수량(초기 200매)·사용량·카트리지 기록·입출고 내역을 초기화합니다." },
    { key: "logs", title: "오류·활동 로그 초기화", desc: "오류 관리 기록과 관리자 활동 감사 로그를 모두 삭제합니다." },
    { key: "frames", title: "프레임 초기화", desc: "등록된 프레임과 이미지 파일을 정리하고 기본 프레임만 남깁니다." },
    { key: "settings", title: "시스템 설정 초기화", desc: "행사명·촬영·전광판 등 모든 시스템 설정을 기본값으로 되돌립니다. (관리자 계정은 유지)" },
  ];

  return (
    <div className="space-y-4">
      <AdminSectionHeader
        title="티켓 내부 데이터 초기화 (촬영코드 유지)"
        description="발급된 티켓의 촬영코드·QR·배부상태는 유지하고, 촬영 사진·개인정보·인화/수령 이력만 비워 재사용 가능한 상태로 되돌립니다."
        lastUpdated={null}
      />

      <div className="bg-white border border-blue-200 rounded-xl p-5 space-y-3">
        <div className="p-3.5 rounded-lg bg-blue-50 border border-blue-200 text-xs text-blue-900 leading-relaxed">
          <strong>재고 처리 안내:</strong> 인화 전 단계에서 임시 예약만 된 인화지는 사용 가능 재고로 자동 반환되며, 이미 실제 인화가 완료된 매수는 소비된 재고 그대로 유지됩니다.
        </div>
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
          <div className="flex items-center gap-2 text-sm">
            <span className="font-semibold text-stone-700 whitespace-nowrap">대상 범위:</span>
            <select
              value={selectedBatchId}
              onChange={(e) => setSelectedBatchId(e.target.value)}
              className="px-3 py-2 border border-stone-300 rounded-lg text-sm bg-white"
            >
              <option value="all">전체 티켓</option>
              {batches.map((b) => (
                <option key={b.id} value={String(b.id)}>
                  {b.name} ({b.total_count}매)
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            disabled={keepCodeBusy || busy}
            onClick={handleResetTicketsKeepCodes}
            className="px-5 py-2.5 bg-blue-700 text-white rounded-lg text-sm font-bold hover:bg-blue-800 disabled:opacity-40"
          >
            {keepCodeBusy ? "초기화 진행 중..." : "촬영코드 유지 티켓 초기화 실행"}
          </button>
        </div>
      </div>

      <AdminSectionHeader
        title="시스템 초기화"
        description="행사 전후로 데이터를 전체 또는 항목별로 선택해 초기 상태로 되돌립니다. 초기화 중에는 전체 사이트가 잠깁니다."
        lastUpdated={null}
      />

      <div className="bg-white border border-red-200 rounded-xl p-5 space-y-4">
        <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900 leading-relaxed">
          <strong>주의:</strong> 초기화된 데이터와 촬영 사진 파일은 복구할 수 없습니다. 초기화가 진행되는 동안에는 키오스크·전광판·관리자 모든 화면이
          흰색 잠금 화면으로 전환되어 다른 요청을 차단합니다.
        </div>

        {/* First checkbox: 전체 초기화 with clear spacing below */}
        <div className="pb-4 mb-2 border-b border-stone-200">
          <label className="flex items-start gap-3 p-3.5 rounded-lg border-2 border-stone-900 bg-stone-50 cursor-pointer">
            <input
              type="checkbox"
              className="mt-0.5 w-4 h-4 accent-stone-900"
              checked={opts.reset_all}
              onChange={(e) => toggleAll(e.target.checked)}
            />
            <div>
              <div className="text-sm font-extrabold text-stone-900">전체 초기화 (모든 데이터 일괄 초기화)</div>
              <div className="text-xs text-stone-600 mt-0.5">
                아래 티켓 관리부터 시스템 설정까지 모든 항목을 한 번에 선택해 초기 상태로 되돌립니다. (관리자 계정은 유지)
              </div>
            </div>
          </label>
        </div>

        {/* Individual checkboxes starting from 티켓 관리 */}
        <div className="space-y-2.5">
          {items.map((item) => (
            <label
              key={item.key}
              className="flex items-start gap-3 p-3 rounded-lg border border-stone-200 hover:bg-stone-50 cursor-pointer"
            >
              <input
                type="checkbox"
                className="mt-0.5 w-4 h-4 accent-stone-900"
                checked={opts[item.key]}
                onChange={(e) => toggleOne(item.key, e.target.checked)}
              />
              <div>
                <div className="text-sm font-bold text-stone-800">{item.title}</div>
                <div className="text-xs text-stone-500 mt-0.5">{item.desc}</div>
              </div>
            </label>
          ))}
        </div>

        <div className="pt-2 flex justify-end">
          <button
            type="button"
            disabled={!anySelected || busy}
            onClick={handleReset}
            className="px-5 py-2.5 bg-red-700 text-white rounded-lg text-sm font-bold hover:bg-red-800 disabled:opacity-40"
          >
            {busy ? "초기화 진행 중..." : "선택 항목 초기화 실행"}
          </button>
        </div>
      </div>
    </div>
  );
}
