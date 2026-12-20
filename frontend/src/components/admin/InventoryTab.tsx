import { useCallback, useEffect, useState } from "react";
import { apiFetch, ApiError } from "../../api/client";
import { useFeedback } from "../ui/FeedbackProvider";
import AdminSectionHeader from "./AdminSectionHeader";
import { AdminUser } from "./AdminTypes";

interface InventoryData {
  initial_quantity: number;
  added_quantity: number;
  total_acquired: number;
  emergency_reserve: number;
  temp_reserved: number;
  confirmed_reserved: number;
  total_reserved: number;
  actual_used: number;
  test_used: number;
  defective_used: number;
  actual_remaining: number;
  available_for_new: number;
  low_warning_threshold: number;
  critical_warning_threshold: number;
  warning_level: string;
  cartridge_replacements: number;
  cartridge_capacity: number;
  cartridge_used_since_replace: number;
  cartridge_remaining_est: number;
  transactions: { id: number; tx_type: string; delta: number; note: string | null; ticket_id: number | null; created_at: string }[];
}

export default function InventoryTab({ admin }: { admin: AdminUser }) {
  const { toast, webConfirm } = useFeedback();
  const [inv, setInv] = useState<InventoryData | null>(null);
  const [restockQty, setRestockQty] = useState(108);
  const [defectiveQty, setDefectiveQty] = useState(1);
  const [defectiveNote, setDefectiveNote] = useState("");
  const [initQty, setInitQty] = useState(200);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  const [initLoaded, setInitLoaded] = useState(false);

  const load = useCallback(async () => {
    const res = await apiFetch<InventoryData>("/api/admin/inventory");
    setInv(res);
    setLastUpdated(new Date());
    if (!initLoaded) {
      setInitQty(res.initial_quantity);
      setInitLoaded(true);
    }
  }, [initLoaded]);

  useEffect(() => {
    load();
    const t = window.setInterval(() => {
      if (document.visibilityState === "visible") load();
    }, 3000);
    return () => window.clearInterval(t);
  }, [load]);

  const handleRestock = async () => {
    try {
      await apiFetch("/api/admin/inventory/restock", { method: "POST", body: JSON.stringify({ quantity: restockQty }) });
      toast(`인화지 ${restockQty}매가 입고되었습니다.`, "success");
      load();
    } catch (e) {
      toast(e instanceof ApiError ? e.detail : "입고 실패", "error");
    }
  };

  const handleDefective = async () => {
    try {
      await apiFetch("/api/admin/inventory/defective", { method: "POST", body: JSON.stringify({ quantity: defectiveQty, note: defectiveNote }) });
      setDefectiveNote("");
      toast(`불량/폐기 ${defectiveQty}매가 기록되었습니다.`, "success");
      load();
    } catch (e) {
      toast(e instanceof ApiError ? e.detail : "기록 실패", "error");
    }
  };

  const handleCartridge = async () => {
    if (!(await webConfirm("잉크 카트리지 교체를 기록할까요?", "카트리지 교체"))) return;
    await apiFetch("/api/admin/inventory/cartridge", { method: "POST" });
    toast("카트리지 교체가 기록되었습니다.", "success");
    load();
  };

  const handleSaveSettings = async () => {
    await apiFetch("/api/admin/inventory/settings", {
      method: "PUT",
      body: JSON.stringify({ initial_quantity: initQty, emergency_reserve: 0 }),
    });
    toast("재고 설정이 저장되었습니다.", "success");
    load();
  };

  if (!inv) return <div className="p-6 text-stone-500">재고 정보 불러오는 중...</div>;

  return (
    <div className="space-y-6">
      <AdminSectionHeader
        title="인화지 재고 관리 (Canon RP-108)"
        description="인화지 잔여 수량, 추가 입고, 불량·폐기 차감 및 잉크 카트리지 교체 이력을 관리합니다."
        lastUpdated={lastUpdated}
        intervalLabel="3초"
      />

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="bg-white border border-stone-200 rounded-xl p-4">
          <div className="text-xs text-stone-500">총 확보 수량</div>
          <div className="text-2xl font-bold mt-1">{inv.total_acquired}매</div>
        </div>
        <div className="bg-white border border-stone-200 rounded-xl p-4">
          <div className="text-xs text-stone-500">실제 남은 인화지</div>
          <div className="text-2xl font-bold mt-1">{inv.actual_remaining}매</div>
        </div>
        <div className="bg-white border border-stone-200 rounded-xl p-4">
          <div className="text-xs text-stone-500">예약 중 (임시+확정)</div>
          <div className="text-2xl font-bold mt-1">{inv.total_reserved}매</div>
          <div className="text-xs text-stone-400">임시 {inv.temp_reserved} / 확정 {inv.confirmed_reserved}</div>
        </div>
        <div className="bg-white border border-stone-200 rounded-xl p-4">
          <div className="text-xs text-stone-500">추가 신청 가능</div>
          <div className={`text-2xl font-bold mt-1 ${inv.available_for_new <= 20 ? "text-red-600" : ""}`}>{inv.available_for_new}매</div>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {admin.role === "super_admin" && (
          <div className="bg-white border border-stone-200 rounded-xl p-5 space-y-3">
            <h3 className="font-bold text-sm">추가 입고</h3>
            <div className="flex gap-2">
              <input type="number" min={1} value={restockQty} onChange={(e) => setRestockQty(Math.max(1, Math.floor(Number(e.target.value) || 1)))} className="w-full px-3 py-2 border border-stone-300 rounded-lg text-sm" />
              <button onClick={handleRestock} className="px-4 py-2 bg-stone-900 text-white rounded-lg text-sm font-semibold shrink-0">입고</button>
            </div>
            <div className="pt-2 border-t border-stone-100 space-y-2">
              <div className="text-xs font-semibold text-stone-500">초기 수량 설정</div>
              <div className="flex gap-2 items-center text-xs">
                <span>초기</span>
                <input type="number" min={0} value={initQty} onChange={(e) => setInitQty(Math.max(0, Math.floor(Number(e.target.value) || 0)))} className="w-24 px-2 py-1 border border-stone-300 rounded" />
                <button onClick={handleSaveSettings} className="px-2.5 py-1 bg-stone-800 text-white rounded">저장</button>
              </div>
            </div>
          </div>
        )}

        <div className="bg-white border border-stone-200 rounded-xl p-5 space-y-3">
          <h3 className="font-bold text-sm">불량 및 폐기 기록</h3>
          <div className="flex gap-2">
            <input type="number" min={1} value={defectiveQty} onChange={(e) => setDefectiveQty(Math.max(1, Math.floor(Number(e.target.value) || 1)))} className="w-20 px-3 py-2 border border-stone-300 rounded-lg text-sm" />
            <input type="text" placeholder="사유 (용지 걸림 등)" value={defectiveNote} onChange={(e) => setDefectiveNote(e.target.value)} className="flex-1 px-3 py-2 border border-stone-300 rounded-lg text-sm" />
          </div>
          <button onClick={handleDefective} className="w-full py-2 bg-red-700 text-white rounded-lg text-sm font-semibold">불량 차감 기록</button>
        </div>

        <div className="bg-white border border-stone-200 rounded-xl p-5 space-y-3">
          <h3 className="font-bold text-sm">사용량 & 잉크 카트리지</h3>
          <div className="text-xs text-stone-600 space-y-1">
            <div>실제 인화: {inv.actual_used}매 · 테스트: {inv.test_used}매 · 불량: {inv.defective_used}매</div>
            <div>카트리지 교체: {inv.cartridge_replacements}회 · 예상 잔여: <strong>{inv.cartridge_remaining_est}매</strong></div>
          </div>
          <button onClick={handleCartridge} className="w-full py-2 border border-stone-300 rounded-lg text-sm font-semibold hover:bg-stone-50">
            카트리지 교체 기록
          </button>
        </div>
      </div>

      <div className="bg-white border border-stone-200 rounded-xl p-5">
        <h3 className="font-bold text-sm mb-3">최근 재고 변동 내역</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="border-b border-stone-200 text-stone-500">
              <tr>
                <th className="py-2 pr-3">유형</th>
                <th className="py-2 pr-3">변동</th>
                <th className="py-2 pr-3">비고</th>
                <th className="py-2">일시</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {inv.transactions.map((tx) => (
                <tr key={tx.id}>
                  <td className="py-2 pr-3 font-mono">{tx.tx_type}</td>
                  <td className={`py-2 pr-3 font-bold ${tx.delta >= 0 ? "text-emerald-700" : "text-red-700"}`}>
                    {tx.delta >= 0 ? `+${tx.delta}` : tx.delta}
                  </td>
                  <td className="py-2 pr-3 text-stone-700">{tx.note}</td>
                  <td className="py-2 text-stone-400">{new Date(tx.created_at).toLocaleString("ko-KR")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
