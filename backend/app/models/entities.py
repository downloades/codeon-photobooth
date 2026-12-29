from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import (
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Admin(Base):
    __tablename__ = "admins"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    username: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)
    display_name: Mapped[str] = mapped_column(String(64), nullable=False)
    role: Mapped[str] = mapped_column(String(24), nullable=False, default="operator")  # super_admin | operator
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    last_login_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)


class AdminSession(Base):
    __tablename__ = "admin_sessions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    admin_id: Mapped[int] = mapped_column(ForeignKey("admins.id", ondelete="CASCADE"), nullable=False, index=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)
    csrf_token: Mapped[str] = mapped_column(String(64), nullable=False)
    reauth_until: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    ip_address: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    user_agent: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)

    admin: Mapped[Admin] = relationship("Admin")


class TicketBatch(Base):
    __tablename__ = "ticket_batches"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    quantity: Mapped[int] = mapped_column(Integer, nullable=False)
    is_test: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    memo: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_by_id: Mapped[Optional[int]] = mapped_column(ForeignKey("admins.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class RetiredIdentifier(Base):
    __tablename__ = "retired_identifiers"
    __table_args__ = (UniqueConstraint("kind", "value", name="uq_retired_kind_value"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    kind: Mapped[str] = mapped_column(String(32), nullable=False)  # qr_token | capture_code | management_no
    value: Mapped[str] = mapped_column(String(128), nullable=False, index=True)
    retired_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class Ticket(Base):
    __tablename__ = "tickets"
    __table_args__ = (
        Index("ix_tickets_status_capture", "status", "capture_status"),
        Index("ix_tickets_batch_created", "batch_id", "created_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    batch_id: Mapped[int] = mapped_column(ForeignKey("ticket_batches.id", ondelete="RESTRICT"), nullable=False, index=True)
    qr_token: Mapped[str] = mapped_column(String(128), unique=True, nullable=False, index=True)
    capture_code: Mapped[str] = mapped_column(String(16), unique=True, nullable=False, index=True)
    management_no: Mapped[str] = mapped_column(String(16), unique=True, nullable=False, index=True)
    queue_number: Mapped[Optional[int]] = mapped_column(Integer, unique=True, nullable=True, index=True)
    display_queue_no: Mapped[Optional[str]] = mapped_column(String(16), nullable=True, index=True)

    status: Mapped[str] = mapped_column(String(16), nullable=False, default="normal")  # normal | used | void
    distribution_status: Mapped[str] = mapped_column(String(20), nullable=False, default="undistributed")  # undistributed | distributed
    distributed_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    capture_status: Mapped[str] = mapped_column(String(20), nullable=False, default="not_started")  # not_started | in_progress | completed | needs_check

    is_test: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    is_claim_only: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    reissued_from_id: Mapped[Optional[int]] = mapped_column(ForeignKey("tickets.id", ondelete="SET NULL"), nullable=True)

    void_reason: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    void_by_id: Mapped[Optional[int]] = mapped_column(ForeignKey("admins.id", ondelete="SET NULL"), nullable=True)
    void_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    used_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)

    is_important: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    is_lost: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    contact_status: Mapped[str] = mapped_column(String(24), nullable=False, default="none")  # none | needed | contacted | unreachable | scheduled | claimed
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)

    batch: Mapped[TicketBatch] = relationship("TicketBatch")
    recipient: Mapped[Optional["Recipient"]] = relationship("Recipient", back_populates="ticket", uselist=False, cascade="all, delete-orphan")
    capture_session: Mapped[Optional["CaptureSession"]] = relationship("CaptureSession", back_populates="ticket", uselist=False, cascade="all, delete-orphan")
    final_photo: Mapped[Optional["FinalPhoto"]] = relationship("FinalPhoto", back_populates="ticket", uselist=False, cascade="all, delete-orphan")
    print_order: Mapped[Optional["PrintOrder"]] = relationship("PrintOrder", back_populates="ticket", uselist=False, cascade="all, delete-orphan")
    claim_record: Mapped[Optional["ClaimRecord"]] = relationship("ClaimRecord", back_populates="ticket", uselist=False, cascade="all, delete-orphan")


class TicketReissue(Base):
    __tablename__ = "ticket_reissues"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    old_ticket_id: Mapped[int] = mapped_column(ForeignKey("tickets.id", ondelete="CASCADE"), nullable=False, index=True)
    new_ticket_id: Mapped[int] = mapped_column(ForeignKey("tickets.id", ondelete="CASCADE"), nullable=False, index=True)
    reason: Mapped[str] = mapped_column(String(255), nullable=False)
    is_claim_only: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    reissued_by_id: Mapped[Optional[int]] = mapped_column(ForeignKey("admins.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class TicketPrintConfig(Base):
    __tablename__ = "ticket_print_configs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    layout_type: Mapped[str] = mapped_column(String(8), unique=True, nullable=False)  # "4" | "6" | "10"
    duplex_mode: Mapped[str] = mapped_column(String(16), nullable=False, default="long_edge")  # long_edge | short_edge
    back_offset_x_mm: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    back_offset_y_mm: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    margin_top_mm: Mapped[float] = mapped_column(Float, nullable=False, default=8.0)
    margin_bottom_mm: Mapped[float] = mapped_column(Float, nullable=False, default=8.0)
    margin_left_mm: Mapped[float] = mapped_column(Float, nullable=False, default=8.0)
    margin_right_mm: Mapped[float] = mapped_column(Float, nullable=False, default=8.0)
    cut_gap_mm: Mapped[float] = mapped_column(Float, nullable=False, default=4.0)
    show_cut_lines: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)


class Recipient(Base):
    __tablename__ = "recipients"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    ticket_id: Mapped[int] = mapped_column(ForeignKey("tickets.id", ondelete="CASCADE"), unique=True, nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    student_id: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    phone: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    consent_agreed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    consent_version: Mapped[str] = mapped_column(String(32), nullable=False, default="2026.1")
    consent_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    retention_until: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    pii_deleted_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)

    ticket: Mapped[Ticket] = relationship("Ticket", back_populates="recipient")


class Frame(Base):
    __tablename__ = "frames"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    slug: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)
    description: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    bg_filename: Mapped[str] = mapped_column(String(255), nullable=False)
    overlay_filename: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    thumbnail_filename: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    slots_json: Mapped[str] = mapped_column(Text, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)


class CaptureSession(Base):
    __tablename__ = "capture_sessions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    ticket_id: Mapped[int] = mapped_column(ForeignKey("tickets.id", ondelete="CASCADE"), unique=True, nullable=False, index=True)
    session_token_hash: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)
    frame_id: Mapped[Optional[int]] = mapped_column(ForeignKey("frames.id", ondelete="SET NULL"), nullable=True)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="auth_verified")
    retake_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    max_retakes: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    current_attempt: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    device_label: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    last_heartbeat_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)

    ticket: Mapped[Ticket] = relationship("Ticket", back_populates="capture_session")
    frame: Mapped[Optional[Frame]] = relationship("Frame")


class CapturedPhoto(Base):
    __tablename__ = "captured_photos"
    __table_args__ = (
        UniqueConstraint("session_id", "attempt_no", "slot_index", name="uq_capture_attempt_slot"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    session_id: Mapped[int] = mapped_column(ForeignKey("capture_sessions.id", ondelete="CASCADE"), nullable=False, index=True)
    attempt_no: Mapped[int] = mapped_column(Integer, nullable=False)
    slot_index: Mapped[int] = mapped_column(Integer, nullable=False)  # 1..4
    file_path: Mapped[str] = mapped_column(String(255), nullable=False)
    width: Mapped[int] = mapped_column(Integer, nullable=False)
    height: Mapped[int] = mapped_column(Integer, nullable=False)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    is_selected: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class FinalPhoto(Base):
    __tablename__ = "final_photos"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    ticket_id: Mapped[int] = mapped_column(ForeignKey("tickets.id", ondelete="CASCADE"), unique=True, nullable=False, index=True)
    session_id: Mapped[int] = mapped_column(ForeignKey("capture_sessions.id", ondelete="CASCADE"), nullable=False)
    frame_id: Mapped[Optional[int]] = mapped_column(ForeignKey("frames.id", ondelete="SET NULL"), nullable=True)
    file_path: Mapped[str] = mapped_column(String(255), nullable=False)
    width: Mapped[int] = mapped_column(Integer, nullable=False, default=1200)
    height: Mapped[int] = mapped_column(Integer, nullable=False, default=1800)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    file_size: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)

    ticket: Mapped[Ticket] = relationship("Ticket", back_populates="final_photo")


class PrintAgent(Base):
    __tablename__ = "print_agents"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(64), nullable=False)
    device_name: Mapped[str] = mapped_column(String(120), nullable=False)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)
    is_approved: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="offline")  # online | offline | paused
    version: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    selected_printer: Mapped[Optional[str]] = mapped_column(String(160), nullable=True)
    printer_status: Mapped[str] = mapped_column(String(24), nullable=False, default="unknown")
    paper_status: Mapped[str] = mapped_column(String(32), nullable=False, default="unknown")
    ink_status: Mapped[str] = mapped_column(String(32), nullable=False, default="unknown")
    auto_print_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    last_seen_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    last_error: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class PrintOrder(Base):
    __tablename__ = "print_orders"
    __table_args__ = (Index("ix_print_orders_status_priority", "status", "priority", "created_at"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    ticket_id: Mapped[int] = mapped_column(ForeignKey("tickets.id", ondelete="CASCADE"), unique=True, nullable=False, index=True)
    final_photo_id: Mapped[Optional[int]] = mapped_column(ForeignKey("final_photos.id", ondelete="SET NULL"), nullable=True)
    requested_copies: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    confirmed_copies: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    failed_copies: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="queued")
    is_mock: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    is_test: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    priority: Mapped[int] = mapped_column(Integer, nullable=False, default=100)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    started_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    completed_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)

    ticket: Mapped[Ticket] = relationship("Ticket", back_populates="print_order")
    jobs: Mapped[list["PrintJob"]] = relationship("PrintJob", back_populates="order", cascade="all, delete-orphan")


class PrintJob(Base):
    __tablename__ = "print_jobs"
    __table_args__ = (Index("ix_print_jobs_status_created", "status", "created_at"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    order_id: Mapped[int] = mapped_column(ForeignKey("print_orders.id", ondelete="CASCADE"), nullable=False, index=True)
    agent_id: Mapped[Optional[int]] = mapped_column(ForeignKey("print_agents.id", ondelete="SET NULL"), nullable=True, index=True)
    job_type: Mapped[str] = mapped_column(String(20), nullable=False, default="auto")  # auto | manual | reprint | test
    copies_requested: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    copies_sent_to_spooler: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    copies_confirmed: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    copies_failed: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="queued")
    reason: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    error_message: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    locked_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    started_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    completed_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)

    order: Mapped[PrintOrder] = relationship("PrintOrder", back_populates="jobs")
    agent: Mapped[Optional[PrintAgent]] = relationship("PrintAgent")
    units: Mapped[list["PrintJobUnit"]] = relationship("PrintJobUnit", back_populates="job", cascade="all, delete-orphan")


class PrintJobUnit(Base):
    __tablename__ = "print_job_units"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    job_id: Mapped[int] = mapped_column(ForeignKey("print_jobs.id", ondelete="CASCADE"), nullable=False, index=True)
    unit_index: Mapped[int] = mapped_column(Integer, nullable=False)
    unit_uid: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="pending")  # pending | sent_to_spooler | confirmed | failed | uncertain
    error_message: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)

    job: Mapped[PrintJob] = relationship("PrintJob", back_populates="units")


class PrintJobEvent(Base):
    __tablename__ = "print_job_events"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    job_id: Mapped[int] = mapped_column(ForeignKey("print_jobs.id", ondelete="CASCADE"), nullable=False, index=True)
    agent_id: Mapped[Optional[int]] = mapped_column(ForeignKey("print_agents.id", ondelete="SET NULL"), nullable=True)
    event_type: Mapped[str] = mapped_column(String(32), nullable=False)
    message: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class PrintInventory(Base):
    __tablename__ = "print_inventory"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)
    initial_quantity: Mapped[int] = mapped_column(Integer, nullable=False, default=200)
    added_quantity: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    emergency_reserve: Mapped[int] = mapped_column(Integer, nullable=False, default=10)
    actual_used: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    test_used: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    defective_used: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    low_warning_threshold: Mapped[int] = mapped_column(Integer, nullable=False, default=50)
    critical_warning_threshold: Mapped[int] = mapped_column(Integer, nullable=False, default=20)
    cartridge_replacements: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    cartridge_capacity: Mapped[int] = mapped_column(Integer, nullable=False, default=54)
    cartridge_used_since_replace: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)


class InventoryReservation(Base):
    __tablename__ = "inventory_reservations"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    ticket_id: Mapped[int] = mapped_column(ForeignKey("tickets.id", ondelete="CASCADE"), unique=True, nullable=False, index=True)
    reserved_qty: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    consumed_qty: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="temp_reserved")  # temp_reserved | confirmed_reserved | consumed | released
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)


class InventoryTransaction(Base):
    __tablename__ = "inventory_transactions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    tx_type: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    delta: Mapped[int] = mapped_column(Integer, nullable=False)
    note: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    ticket_id: Mapped[Optional[int]] = mapped_column(ForeignKey("tickets.id", ondelete="SET NULL"), nullable=True)
    admin_id: Mapped[Optional[int]] = mapped_column(ForeignKey("admins.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class ClaimRecord(Base):
    __tablename__ = "claim_records"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    ticket_id: Mapped[int] = mapped_column(ForeignKey("tickets.id", ondelete="CASCADE"), unique=True, nullable=False, index=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="unclaimed")  # unclaimed | partial | claimed
    delivered_copies: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    claimed_by_info: Mapped[Optional[str]] = mapped_column(String(120), nullable=True)
    handled_by_id: Mapped[Optional[int]] = mapped_column(ForeignKey("admins.id", ondelete="SET NULL"), nullable=True)
    claimed_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)

    ticket: Mapped[Ticket] = relationship("Ticket", back_populates="claim_record")


class AdminNote(Base):
    __tablename__ = "admin_notes"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    ticket_id: Mapped[int] = mapped_column(ForeignKey("tickets.id", ondelete="CASCADE"), nullable=False, index=True)
    author_id: Mapped[Optional[int]] = mapped_column(ForeignKey("admins.id", ondelete="SET NULL"), nullable=True)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    is_important: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)


class ContactRecord(Base):
    __tablename__ = "contact_records"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    ticket_id: Mapped[int] = mapped_column(ForeignKey("tickets.id", ondelete="CASCADE"), nullable=False, index=True)
    contact_status: Mapped[str] = mapped_column(String(24), nullable=False)
    note: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    handled_by_id: Mapped[Optional[int]] = mapped_column(ForeignKey("admins.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class SystemSetting(Base):
    __tablename__ = "system_settings"

    key: Mapped[str] = mapped_column(String(80), primary_key=True)
    value_json: Mapped[str] = mapped_column(Text, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)


class AuditLog(Base):
    __tablename__ = "audit_logs"
    __table_args__ = (Index("ix_audit_logs_created", "created_at"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    actor_type: Mapped[str] = mapped_column(String(24), nullable=False)
    actor_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    action: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    target_type: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    target_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    detail_json: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    ip_address: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class ErrorLog(Base):
    __tablename__ = "error_logs"
    __table_args__ = (Index("ix_error_logs_resolved_created", "resolved", "created_at"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    source: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    severity: Mapped[str] = mapped_column(String(16), nullable=False, default="error")
    code: Mapped[str] = mapped_column(String(64), nullable=False)
    message: Mapped[str] = mapped_column(Text, nullable=False)
    ticket_id: Mapped[Optional[int]] = mapped_column(ForeignKey("tickets.id", ondelete="SET NULL"), nullable=True)
    job_id: Mapped[Optional[int]] = mapped_column(ForeignKey("print_jobs.id", ondelete="SET NULL"), nullable=True)
    resolved: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    resolved_by_id: Mapped[Optional[int]] = mapped_column(ForeignKey("admins.id", ondelete="SET NULL"), nullable=True)
    resolved_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class Inquiry(Base):
    __tablename__ = "inquiries"
    __table_args__ = (
        Index("ix_inquiries_status_updated", "status", "updated_at"),
        Index("ix_inquiries_student_lookup", "student_id", "phone_digits"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    inquiry_no: Mapped[str] = mapped_column(String(24), unique=True, nullable=False, index=True)
    category: Mapped[str] = mapped_column(String(40), nullable=False, default="photo_lookup")
    name: Mapped[str] = mapped_column(String(64), nullable=False)
    student_id: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    phone: Mapped[str] = mapped_column(String(32), nullable=False)
    phone_digits: Mapped[str] = mapped_column(String(20), nullable=False, index=True)
    email: Mapped[str] = mapped_column(String(160), nullable=False)
    title: Mapped[str] = mapped_column(String(120), nullable=False)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="pending")  # pending | answered | closed
    client_uuid: Mapped[Optional[str]] = mapped_column(String(64), nullable=True, index=True)
    student_has_unread: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    last_admin_reply_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)

    messages: Mapped[list["InquiryMessage"]] = relationship(
        back_populates="inquiry",
        cascade="all, delete-orphan",
        order_by="InquiryMessage.id.asc()",
    )


class InquiryMessage(Base):
    __tablename__ = "inquiry_messages"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    inquiry_id: Mapped[int] = mapped_column(ForeignKey("inquiries.id", ondelete="CASCADE"), nullable=False, index=True)
    sender_type: Mapped[str] = mapped_column(String(16), nullable=False)  # student | admin
    sender_name: Mapped[str] = mapped_column(String(64), nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    attachments_json: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)

    inquiry: Mapped[Inquiry] = relationship(back_populates="messages")
