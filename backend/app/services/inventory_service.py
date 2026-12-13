from __future__ import annotations

from typing import Any, Dict, Optional

from fastapi import HTTPException, status
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models import InventoryReservation, InventoryTransaction, PrintInventory
from app.services.settings_service import get_setting


def get_inventory_summary(db: Session) -> Dict[str, Any]:
    inv = db.query(PrintInventory).filter(PrintInventory.id == 1).first()
    if not inv:
        inv = PrintInventory(id=1)
        db.add(inv)
        db.flush()

    total_acquired = inv.initial_quantity + inv.added_quantity
    total_consumed = inv.actual_used + inv.test_used + inv.defective_used
    actual_remaining = max(0, total_acquired - total_consumed)

    temp_reserved = (
        db.query(func.coalesce(func.sum(InventoryReservation.reserved_qty - InventoryReservation.consumed_qty), 0))
        .filter(InventoryReservation.status == "temp_reserved")
        .scalar()
        or 0
    )
    confirmed_reserved = (
        db.query(func.coalesce(func.sum(InventoryReservation.reserved_qty - InventoryReservation.consumed_qty), 0))
        .filter(InventoryReservation.status == "confirmed_reserved")
        .scalar()
        or 0
    )
    total_reserved = int(temp_reserved) + int(confirmed_reserved)
    available_for_new = max(0, actual_remaining - total_reserved - inv.emergency_reserve)

    max_print_copies = int(get_setting(db, "max_print_copies", 4))
    warning_level = "normal"
    if available_for_new <= 0:
        warning_level = "exhausted"
    elif available_for_new < max_print_copies:
        warning_level = "limited"
    elif actual_remaining <= inv.critical_warning_threshold:
        warning_level = "critical"
    elif actual_remaining <= inv.low_warning_threshold:
        warning_level = "low"

    cartridge_remaining = max(0, inv.cartridge_capacity - inv.cartridge_used_since_replace)

    return {
        "initial_quantity": inv.initial_quantity,
        "added_quantity": inv.added_quantity,
        "total_acquired": total_acquired,
        "emergency_reserve": inv.emergency_reserve,
        "temp_reserved": int(temp_reserved),
        "confirmed_reserved": int(confirmed_reserved),
        "total_reserved": total_reserved,
        "actual_used": inv.actual_used,
        "test_used": inv.test_used,
        "defective_used": inv.defective_used,
        "actual_remaining": actual_remaining,
        "available_for_new": available_for_new,
        "low_warning_threshold": inv.low_warning_threshold,
        "critical_warning_threshold": inv.critical_warning_threshold,
        "warning_level": warning_level,
        "cartridge_replacements": inv.cartridge_replacements,
        "cartridge_capacity": inv.cartridge_capacity,
        "cartridge_used_since_replace": inv.cartridge_used_since_replace,
        "cartridge_remaining_est": cartridge_remaining,
    }


def reserve_initial_for_ticket(db: Session, ticket_id: int, qty: int = 1) -> InventoryReservation:
    existing = db.query(InventoryReservation).filter(InventoryReservation.ticket_id == ticket_id).first()
    if existing:
        if existing.status in ("temp_reserved", "confirmed_reserved") and existing.reserved_qty >= qty:
            return existing
        if existing.status == "released":
            summary = get_inventory_summary(db)
            if summary["available_for_new"] < qty:
                raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="인화지 재고가 부족하여 촬영을 시작할 수 없습니다.")
            existing.reserved_qty = qty
            existing.consumed_qty = 0
            existing.status = "temp_reserved"
            db.add(InventoryTransaction(tx_type="temp_reserve", delta=qty, ticket_id=ticket_id, note="촬영 시작 임시 예약(재활성)"))
            db.flush()
            return existing
        return existing

    summary = get_inventory_summary(db)
    if summary["available_for_new"] < qty:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="인화지 재고가 부족하여 신규 촬영을 접수할 수 없습니다.")

    res = InventoryReservation(ticket_id=ticket_id, reserved_qty=qty, consumed_qty=0, status="temp_reserved")
    db.add(res)
    db.add(InventoryTransaction(tx_type="temp_reserve", delta=qty, ticket_id=ticket_id, note="촬영 시작 임시 예약"))
    db.flush()
    return res


def confirm_reservation_for_order(db: Session, ticket_id: int, desired_copies: int) -> InventoryReservation:
    res = db.query(InventoryReservation).filter(InventoryReservation.ticket_id == ticket_id).first()
    summary = get_inventory_summary(db)
    already_reserved = 0
    if res and res.status in ("temp_reserved", "confirmed_reserved"):
        already_reserved = max(0, res.reserved_qty - res.consumed_qty)

    additional_needed = max(0, desired_copies - already_reserved)
    if summary["available_for_new"] < additional_needed:
        max_allowed = already_reserved + summary["available_for_new"]
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"남은 인화지가 부족합니다. 현재 최대 {max_allowed}장까지 신청할 수 있습니다.",
        )

    if not res:
        res = InventoryReservation(ticket_id=ticket_id, reserved_qty=desired_copies, consumed_qty=0, status="confirmed_reserved")
        db.add(res)
    else:
        res.reserved_qty = max(res.reserved_qty, desired_copies)
        res.status = "confirmed_reserved"

    if additional_needed > 0:
        db.add(
            InventoryTransaction(
                tx_type="confirm_reserve",
                delta=additional_needed,
                ticket_id=ticket_id,
                note=f"인화 신청 확정 추가 예약 (+{additional_needed}매, 총 {desired_copies}매)",
            )
        )
    db.flush()
    return res


def release_reservation(db: Session, ticket_id: int, note: str = "세션 취소/만료 반환") -> None:
    res = db.query(InventoryReservation).filter(InventoryReservation.ticket_id == ticket_id).first()
    if not res or res.status not in ("temp_reserved", "confirmed_reserved"):
        return
    unconsumed = max(0, res.reserved_qty - res.consumed_qty)
    res.status = "released"
    res.reserved_qty = res.consumed_qty
    if unconsumed > 0:
        db.add(InventoryTransaction(tx_type="release", delta=-unconsumed, ticket_id=ticket_id, note=note))
    db.flush()


def consume_printed_sheets(
    db: Session,
    *,
    count: int,
    ticket_id: Optional[int] = None,
    is_test: bool = False,
    is_defective: bool = False,
    admin_id: Optional[int] = None,
    note: Optional[str] = None,
) -> None:
    if count <= 0:
        return
    inv = db.query(PrintInventory).filter(PrintInventory.id == 1).first()
    if not inv:
        inv = PrintInventory(id=1)
        db.add(inv)
        db.flush()

    if is_defective:
        inv.defective_used += count
        tx_type = "defective"
    elif is_test:
        inv.test_used += count
        tx_type = "test_use"
    else:
        inv.actual_used += count
        tx_type = "consume"

    inv.cartridge_used_since_replace += count

    if ticket_id is not None and not is_defective:
        res = db.query(InventoryReservation).filter(InventoryReservation.ticket_id == ticket_id).first()
        if res and res.status in ("temp_reserved", "confirmed_reserved"):
            res.consumed_qty += count
            if res.consumed_qty >= res.reserved_qty:
                res.status = "consumed"

    db.add(
        InventoryTransaction(
            tx_type=tx_type,
            delta=-count,
            ticket_id=ticket_id,
            admin_id=admin_id,
            note=note or f"인화 소모 {count}매",
        )
    )
    db.flush()
