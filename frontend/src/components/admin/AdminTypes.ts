export interface AdminUser {
  id: number;
  username: string;
  display_name: string;
  role: "super_admin" | "operator";
  csrf_token: string;
  reauth_active: boolean;
  reauth_until: string | null;
}

export interface TicketRow {
  id: number;
  batch_id: number;
  batch_name?: string | null;
  capture_code: string;
  management_no: string;
  queue_number: number | null;
  display_queue_no: string | null;
  status: string;
  distribution_status: string;
  capture_status: string;
  is_test: boolean;
  is_claim_only: boolean;
  is_important: boolean;
  is_lost: boolean;
  contact_status: string;
  retake_count: number;
  frame_id: number | null;
  frame_name: string | null;
  has_final_photo: boolean;
  recipient_masked: {
    name: string | null;
    student_id: string | null;
    phone: string | null;
    pii_deleted: boolean;
    retention_until?: string | null;
  } | null;
  print_order: {
    id: number;
    requested_copies: number;
    confirmed_copies: number;
    failed_copies: number;
    status: string;
    is_mock: boolean;
  } | null;
  claim: {
    status: string;
    delivered_copies: number;
    deliverable_copies: number;
    claimed_at: string | null;
  };
  notes_count: number;
  has_important_note?: boolean;
  has_error: boolean;
  void_reason: string | null;
  created_at: string;
  used_at: string | null;
}
