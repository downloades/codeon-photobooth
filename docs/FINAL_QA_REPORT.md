# CODEON PHOTOBOOTH Final QA Report (QA-01 ~ QA-18 & 7.1 ~ 7.3)

> **[🇺🇸 English](#-english)** | **[🇰🇷 한국어](#-한국어)**

---

## 🇺🇸 English

Date: `2026-12-13`

### 1. QA-01 ~ QA-18 & Additional Safety Verification Matrix

| QA ID | Root Cause / Previous Issue | Fix Summary | Modified Files | Test Method & Result | Final Status | Remaining Checks |
| --- | --- | --- | --- | --- | --- | --- |
| **QA-01** | Claim button/qty enabled even when `confirmed=0` via `max(confirmed, requested)` | Use authoritative `deliverable_copies = max(0, confirmed - delivered)` on server & UI; lock when 0 | `admin_ops.py`, `tickets.py`, `AdminTypes.ts`, `ClaimAndRecordsTab.tsx` | `test_qa01_qa16_claim_guard_and_concurrent_claims` (0-copy 409, partial, concurrent 200/409) | **PASS** | None |
| **QA-02** | `Confirm Print` shown on `queued` jobs; used `window.prompt` | Allow auto-confirm only on `needs_check`/`printing`/`failed`/mock; manual confirm requires reason modal | `print_agent.py`, `PrintQueueTab.tsx` | `test_qa01_qa18_safety.py` (queued 409, manual reason required & 200) | **PASS** | Physical CP1500 print check |
| **QA-03** | Display showed normal ETA & Dashboard showed auto-processing when printer/agent offline | Added shared `get_equipment_readiness()`; hide ETA & show delay notice when not ready | `print_readiness.py`, `admin_ops.py`, `kiosk.py`, `DisplayBoardPage.tsx`, `DashboardTab.tsx` | `test_qa03_qa13_qa15_display_eta_and_auto_pause` | **PASS** | Physical Agent/printer recovery |
| **QA-04** | Home button blocked by `if (sessionToken)` before auth | Call `resetToWelcome()` immediately when `!sessionToken` + clean inputs/camera/`popstate` | `KioskPage.tsx` | Code review & Vite build | **PARTIAL** | Chrome & S6 Lite touch check |
| **QA-05** | `__SYSTEM_TEST_PRINT__` (0-ticket) batch listed and auto-selected | Exclude `__SYSTEM_TEST_PRINT__` from list/auto-select; accurate ticket counts & void warnings | `tickets.py`, `TicketsTab.tsx` | `test_qa05_qa11_pdf_11_tickets_and_batches` (11 tickets → 3 sheets/6 pages) | **PASS** | None |
| **QA-06** | Hardcoded 4s/2.5s polling & missing auto-refresh on some tabs | Queue/Display 1s, Dashboard 1.5s, Agent 1s/5s; preserve inputs & filters | `settings_service.py`, `DashboardTab.tsx`, `PrintQueueTab.tsx`, `TicketsTab.tsx`, `InventoryTab.tsx`, `ClaimAndRecordsTab.tsx` | Code audit & load test (1,100 polls, 0 errors) | **PASS** | Long browser scroll stability |
| **QA-07** | Confusing test badge + queue number (`TESTTEST`) | Separated `display_queue_no="테스트인화"` and clarified `Test Only` badge | `print_agent.py`, `TicketsTab.tsx` | `test_qa05_qa11_pdf_11_tickets_and_batches` | **PASS** | None |
| **QA-08** | Raw English status strings (`queued`, `unclaimed`) & ambiguous `4/6` labels | Korean status mapping, detailed error messages, explicit unit labels | `kiosk.py`, `TicketsTab.tsx`, `PrintQueueTab.tsx`, `DashboardTab.tsx` | `test_photobooth_e2e.py`, `test_qa01_qa18_safety.py` | **PASS** | None |
| **QA-09** | Lack of 4-photo sample preview & slot editor after frame upload | Added `GET /api/admin/frames/{id}/preview-sample`, preview & X/Y/W/H editor | `frames.py`, `SystemOpsTab.tsx` | Vite build & API implemented | **PARTIAL** | Browser PNG upload & slot edit check |
| **QA-10** | Small Home touch target & low contrast on Display ticket notice | Enlarged touch target to `min-h-[44px] min-w-[44px]`, boosted Display notice contrast | `KioskPage.tsx`, `DisplayBoardPage.tsx` | Vite build passed | **HARDWARE REQUIRED** | S6 Lite & Display legibility |
| **QA-11** | No pen-writing box for `Public Queue No` on ticket back | Added `공개 대기번호` writing box on 4/6/10-up duplex PDF without overlap | `pdf_service.py` | `test_qa05_qa11_pdf_11_tickets_and_batches` | **HARDWARE REQUIRED** | A4 100% print & 10-up pen test |
| **QA-12** | No UI/API to inspect or terminate abandoned capture sessions | Auto-release reservation on expire; added admin abandoned-session list & force-end | `kiosk.py`, `admin_ops.py`, `SystemOpsTab.tsx` | `test_qa12_7_1_session_ownership_and_expiration` | **PASS** | None |
| **QA-13** | No auto-pause policy on printer failure | Added `auto_pause_on_printer_error` setting (separate from manual `closed`) | `settings_service.py`, `kiosk.py`, `SystemOpsTab.tsx` | `test_qa03_qa13_qa15_display_eta_and_auto_pause` | **PASS** | Physical USB disconnect test |
| **QA-14** | No `Current` vs `Next` distinction or photo thumbnails in queue | Added `Current`/`Next` badges and order photo thumbnails | `PrintQueueTab.tsx`, `print_agent.py` | Vite build & API verified | **HARDWARE REQUIRED** | CP1500 continuous print order check |
| **QA-15** | Need unified pending-sheets warning threshold & formula | Added `pending_sheets_warning_threshold` and excluded confirmed copies | `print_agent.py`, `admin_ops.py`, `PrintQueueTab.tsx`, `DashboardTab.tsx` | `test_qa03_qa13_qa15_display_eta_and_auto_pause` | **PASS** | Verify 41s/sheet CP1500 timing |
| **QA-16** | Search box not cleared/refocused after claim completion | Clear previous photo/PII/query and refocus search input on claim | `ClaimAndRecordsTab.tsx` | `test_qa01_qa16_claim_guard_and_concurrent_claims` | **PASS** | None |
| **QA-17** | Excel export timestamp timezone consistency | Keep UTC on server, render `Asia/Seoul` in UI, export KST in Excel | `admin_ops.py`, `DashboardTab.tsx`, `PrintQueueTab.tsx`, `DisplayBoardPage.tsx` | `test_photobooth_e2e.py` | **PASS** | None |
| **QA-18** | Pre-event cleanup of pending test jobs | Added `/api/admin/test-summary` and `/api/admin/test-cleanup` | `admin_ops.py`, `SystemOpsTab.tsx` | `test_qa18_pre_event_test_cleanup` | **PASS** | None |
| **7.1** | Risk of another device hijacking active capture session by code | Added `kiosk_owner` HttpOnly cookie + `CaptureSession.device_label` hash check | `kiosk.py` | `test_qa12_7_1_session_ownership_and_expiration` (409 on other device) | **PASS** | 2-profile Chrome browser check |
| **7.2** | Prevent duplicate Print Agent instances & duplicate printing | Single-instance Mutex (`Program.cs`), `ProcessedUnitStore` (`processed_units.json`), server `immediate_tx` lock, `needs_check` state | `Program.cs`, `AgentConfig.cs`, `MainForm.cs`, `AgentLogger.cs`, `print_agent.py` | `test_7_2_multi_agent_exclusive_job_lock` PASSED + `dotnet publish` 2 builds | **PARTIAL** | Dual-launch & mid-print power-off test |
| **7.3** | Prevent PWA SW update from interrupting active capture | Removed `skipWaiting()` in `sw.js`; trigger `SKIP_WAITING` only on `welcome` | `sw.js`, `KioskPage.tsx` | Vite build passed | **PARTIAL** | Installed Chrome PWA update test |

### 2. Automated & Load Test Summary

- **Backend `pytest -v`**: **11 passed (20.60s)**
- **Frontend `npm run build`**: `tsc -b && vite build` passed (0 errors)
- **Windows Print Agent Builds**: `framework-dependent/CodeonPrintAgent.exe` & `self-contained/CodeonPrintAgent.exe`
- **100-Team / 200-Print Load Test**:
  - Before fixes: `46.25s`, 0 errors, composite avg `294.0ms`, TX avg `25.8ms`, polling avg `21.0ms`.
  - After fixes: `90.93s`, **0 team errors**, **0 polling errors (856 polls)**, **0 SQLite lock errors**, composite avg `573.0ms`, TX avg `55.9ms`, polling avg `40.6ms`, storage `18.59 MB`, DB `560.0 KB`.

### 3. Three Final Verification Highlights

1. **Duplicate Execution & Print Prevention (7.2)**: Single-instance `Mutex` in `Program.cs`, atomic `immediate_tx(db)` lock in `print_agent.py`, and `ProcessedUnitStore` (`processed_units.json`) + `needs_check` status in `MainForm.cs`.
2. **Real-Time Polling Intervals**: Queue `1000ms`, Display `1000ms`, Dashboard `1500ms`, Print Agent poll `1000ms`, Print Agent heartbeat `5000ms`.

---

## 🇰🇷 한국어

작성 일시: 2026-12-13

### 1. QA-01 ~ QA-18 및 추가 안전성 검증 결과표

| QA ID | 기존 문제 및 원인 | 수정 내용 | 변경 파일 | 테스트 방법 및 결과 | 기존 기능 재사용 | 최종 상태 | 남은 확인 사항 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **QA-01** | `confirmed=0` 인화 대기 상태에서도 `max(confirmed, requested)` 계산으로 수령 버튼·수량(3) 활성화 | 서버·UI 모두 `deliverable_copies = max(0, confirmed - delivered)` 권위값 사용, 0매 시 잠금 및 사유 안내 | `admin_ops.py`, `tickets.py`, `AdminTypes.ts`, `ClaimAndRecordsTab.tsx` | `test_qa01_qa16_claim_guard_and_concurrent_claims` (0매 409, 부분전달, 동시전달 200/409) | 기존 `ClaimRecord` 재사용 | **PASS** | 없음 |
| **QA-02** | `queued` 작업에 `출력 확인` 노출 및 `window.prompt` 사용 | 자동 `출력 확인`은 `needs_check`/`printing`/`failed`/모의만 허용, `queued`는 `수동 출력 확인`(사유 필수), 통합 모달 적용 | `print_agent.py`, `PrintQueueTab.tsx` | `test_qa01_qa18_safety.py` (queued 자동확인 409, 수동확인 사유필수 및 200) | 기존 `PrintJob` 재사용 | **PASS** | 실물 CP1500 출력 확인 |
| **QA-03** | 프린터 미연결·Agent 오프라인인데 전광판 정상 ETA 및 대시보드 `자동 처리 중` 표시 | 공통 `get_equipment_readiness()` 도입, 비준비 시 ETA 숨김 및 지연 안내 문구 표시 | `print_readiness.py`, `admin_ops.py`, `kiosk.py`, `DisplayBoardPage.tsx`, `DashboardTab.tsx` | `test_qa03_qa13_qa15_display_eta_and_auto_pause` | 기존 `PrintAgent` 상태 재사용 | **PASS** | 실물 Agent/프린터 복구 연동 |
| **QA-04** | 인증 전 `처음으로` 버튼이 `if (sessionToken)` 조건에 막혀 무반응 | `!sessionToken`일 때 즉시 `resetToWelcome()` 호출 + 입력/오류/카메라 정리 + `popstate` 처리 | `KioskPage.tsx` | 코드 수정 및 Vite 빌드 검증 | 기존 `resetToWelcome` 확장 | **PARTIAL** | Chrome·S6 Lite 실기기 터치 확인 |
| **QA-05** | `__SYSTEM_TEST_PRINT__` (0매) 배치가 목록에 노출되어 기본값 선택됨 | `__SYSTEM_TEST_PRINT__` 배치 목록/자동선택 제외, 실제 티켓 수 기준 일관 계산, 무효 티켓 경고 표시 | `tickets.py`, `TicketsTab.tsx` | `test_qa05_qa11_pdf_11_tickets_and_batches` (11매→3장/6쪽 확인) | 기존 `TicketBatch` 재사용 | **PASS** | 없음 |
| **QA-06** | 대시보드 4초/대기열 2.5초 하드코딩 및 일부 탭 자동 갱신 누락 | 대기열/전광판 1초, 대시보드 1.5초, 에이전트 1초/5초 반영 및 입력값·필터 유지 | `settings_service.py`, `DashboardTab.tsx`, `PrintQueueTab.tsx`, `TicketsTab.tsx`, `InventoryTab.tsx`, `ClaimAndRecordsTab.tsx` | 코드 검수 및 부하테스트(1,100회 폴링 오류 0건) | 기존 `SystemSetting` 재사용 | **PASS** | 브라우저 장시간 스크롤 유지 확인 |
| **QA-07** | 테스트 배지+대기번호(`TESTTEST`) 혼동 표기 | `display_queue_no="테스트인화"` 분리 및 `테스트 전용` 배지 명확화 | `print_agent.py`, `TicketsTab.tsx` | `test_qa05_qa11_pdf_11_tickets_and_batches` | 기존 `is_test` 플래그 재사용 | **PASS** | 없음 |
| **QA-08** | 일부 영문 상태값(`queued`, `unclaimed` 등) 및 모호한 `4/6매` 표기 | 한국어 상태 매핑, 코드 길이/관리번호/사용완료/미존재 오류 문구 구체화, 단위 분리 표기 | `kiosk.py`, `TicketsTab.tsx`, `PrintQueueTab.tsx`, `DashboardTab.tsx` | `test_photobooth_e2e.py`, `test_qa01_qa18_safety.py` | 기존 에러 응답 구조 재사용 | **PASS** | 없음 |
| **QA-09** | 프레임 업로드 직후 예시 사진 4장 미리보기 및 영역 편집 접근 부족 | `GET /api/admin/frames/{id}/preview-sample` 추가, 프레임 관리 화면 내 예시 미리보기 및 X/Y/W/H 편집기 연결 | `frames.py`, `SystemOpsTab.tsx` | Vite 빌드 및 API 구현 완료 | 기존 `Frame` CRUD 재사용 | **PARTIAL** | 브라우저에서 PNG 업로드·좌표 편집 시각 확인 |
| **QA-10** | `처음으로` 터치 영역 협소 및 전광판 티켓 안내 대비 부족 | `min-h-[44px] min-w-[44px]` 터치 영역 확대, 전광판 수령 안내 문구 크기·대비 상향 | `KioskPage.tsx`, `DisplayBoardPage.tsx` | Vite 빌드 완료 | 기존 레이아웃 유지 | **HARDWARE REQUIRED** | S6 Lite 및 전광판 모니터 시인성 확인 |
| **QA-11** | 티켓 뒷면 `공개 대기번호` 볼펜 필기 공간 부재 | 4·6·10매 뒷면 PDF에 `공개 대기번호` 필기 박스 추가, 관리번호·안내·재단선 비중첩 배치 | `pdf_service.py` | `test_qa05_qa11_pdf_11_tickets_and_batches` (4·6·10매 PDF 생성 통과) | 기존 ReportLab PDF 생성기 확장 | **HARDWARE REQUIRED** | A4 100% 실물 인쇄 후 10매 볼펜 필기 확인 |
| **QA-12** | 만료·방치 촬영 세션 조회/종료 기능 부재 | 세션 만료 시 임시 예약 단일 반환, 관리자 방치 세션 목록 조회·강제 종료 API/UI 추가 | `kiosk.py`, `admin_ops.py`, `SystemOpsTab.tsx` | `test_qa12_7_1_session_ownership_and_expiration` | 기존 `release_reservation` 재사용 | **PASS** | 없음 |
| **QA-13** | 프린터 장애 시 신규 접수 자동 일시정지 정책 부재 | `auto_pause_on_printer_error` 설정 추가(운영자 직접 종료 `closed`와 분리 보존) | `settings_service.py`, `kiosk.py`, `SystemOpsTab.tsx` | `test_qa03_qa13_qa15_display_eta_and_auto_pause` | 기존 `operation_status` 재사용 | **PASS** | 실물 USB 단절 시나리오 확인 |
| **QA-14** | 현재 작업 vs 다음 작업 구분 및 사진 썸네일 부재 | `현재 작업` / `다음 작업` 배지 구분, 주문별 최종 사진 썸네일(`<img>`) 표시 | `PrintQueueTab.tsx`, `print_agent.py` | Vite 빌드 및 API 검증 | 기존 `/api/admin/tickets/{id}/photo` 재사용 | **HARDWARE REQUIRED** | CP1500 연속 출력 순서 실물 대조 |
| **QA-15** | 총 대기 매수 경고 기준 및 산식 통일 필요 | `pending_sheets_warning_threshold` 설정, 확인 완료 매수 제외한 남은 대기 매수 산식 통일 | `print_agent.py`, `admin_ops.py`, `PrintQueueTab.tsx`, `DashboardTab.tsx` | `test_qa03_qa13_qa15_display_eta_and_auto_pause` | 기존 `PrintOrder` 집계 재사용 | **PASS** | CP1500 실측 41초/장 보정 확인 |
| **QA-16** | 수령 완료 후 검색창 초기화/포커스 복귀 부재 | 수령 완료 시 이전 사진·개인정보·검색어 초기화 후 검색창 자동 포커스 | `ClaimAndRecordsTab.tsx` | `test_qa01_qa16_claim_guard_and_concurrent_claims` | 기존 숫자 검색 재사용 | **PASS** | 없음 |
| **QA-17** | Excel 내보내기 시각 표기 및 시간대 일관성 | 서버 UTC 저장 유지, 프론트엔드 `Asia/Seoul` 명시, Excel `사용시각 (KST, Asia/Seoul)` 변환 | `admin_ops.py`, `DashboardTab.tsx`, `PrintQueueTab.tsx`, `DisplayBoardPage.tsx` | `test_photobooth_e2e.py` (Excel 내보내기 통과) | 기존 `openpyxl` 내보내기 확장 | **PASS** | 없음 |
| **QA-18** | 행사 전 대기 중 테스트 작업 일괄 정리 기능 필요 | `/api/admin/test-summary` 및 `/api/admin/test-cleanup` 추가 (행사 데이터 및 `test_used` 이력 보존) | `admin_ops.py`, `SystemOpsTab.tsx` | `test_qa18_pre_event_test_cleanup` | 기존 `is_test`/`is_mock` 구분 재사용 | **PASS** | 없음 |
| **7.1** | 촬영 코드만으로 타 기기에서 진행 중 세션 복구 가능 위험 | `kiosk_owner` HttpOnly 쿠키 + `CaptureSession.device_label` 해시 소유권 검증 도입 | `kiosk.py` | `test_qa12_7_1_session_ownership_and_expiration` (타 기기 409 차단) | 기존 `CaptureSession` 컬럼 재사용 | **PASS** | Chrome 2개 프로필 실브라우저 확인 |
| **7.2** | Windows Print Agent 중복 실행 및 중복 인화 방지 | 단일 인스턴스 Mutex(`Program.cs`), `--minimized` 자동실행 충돌 차단, `ProcessedUnitStore`(`processed_units.json`) 로컬 중복 차단, 서버 `immediate_tx` 다중 PC 잠금, `needs_check` 전환 | `Program.cs`, `AgentConfig.cs`, `MainForm.cs`, `AgentLogger.cs`, `print_agent.py` | `test_7_2_multi_agent_exclusive_job_lock` PASSED (2대 PC 동시 폴링 시 1대만 할당) + `dotnet publish` 2종 빌드 성공 | 기존 `ProcessedUnitStore` 및 `immediate_tx` 유지 | **PARTIAL** | 동일 Windows PC 실물 이중 실행 및 CP1500 강제종료·재부팅 테스트 |
| **7.3** | 활성 촬영 중 PWA SW 업데이트로 세션 중단 방지 | `sw.js` `skipWaiting()` 제거, `welcome` 복귀 시에만 `SKIP_WAITING` 메시지 전송, `/api/`·사진 무캐시 | `sw.js`, `KioskPage.tsx` | Vite 빌드 완료 | 기존 `sw.js` 캐시 차단 정책 유지 | **PARTIAL** | Chrome 설치형 PWA 업데이트 전환 테스트 |

### 2. 자동화 테스트 및 부하 테스트 요약

- **Backend `pytest -v`**: **11 passed (20.60s)** (`test_integrity_and_failures.py` 4건 + `test_photobooth_e2e.py` 1건 + `test_qa01_qa18_safety.py` 6건, `test_7_2_multi_agent_exclusive_job_lock` 포함)
- **Frontend `npm run build`**: `tsc -b && vite build` 통과 (`dist/assets/index-B6CH74Kr.js`, 0 errors)
- **Windows Print Agent 빌드**:
  - Runtime 의존형: `print-agent/dist/framework-dependent/CodeonPrintAgent.exe`
  - 독립 실행형(학교 PC 권장): `print-agent/dist/self-contained/CodeonPrintAgent.exe`
- **100팀 / 200장 부하 테스트 비교 (`load_test_100_teams.py`, 모의 인쇄 모드)**:
  - 수정 전 (단독 실행): 총 `46.25s`, 오류 `0건`, 합성 평균 `294.0ms` (P95 `366.8ms`), 주문 TX 평균 `25.8ms`, 폴링(552회) 평균 `21.0ms`, 저장소 `18.59 MB`, DB `556.0 KB`
  - 수정 후 (단독 실행, 백그라운드 경합 없음): 총 `90.93s`, **팀 오류 `0건`**, **폴링 오류(856회) `0건`**, **SQLite 잠금 오류 `0건`**, 합성 평균 `573.0ms` (P95 `1077.9ms`, 최대 `1428.6ms`), 주문 TX 평균 `55.9ms` (P95 `115.0ms`), 폴링 평균 `40.6ms` (P95 `104.8ms`), 프로세스 CPU 시간 `51.02s` (단일 코어 기준 평균 `54.3%`), 저장소 `18.59 MB`, DB `560.0 KB`

### 3. 세 가지 최종 확인 사항 요약

1. **Windows Print Agent 중복 실행 및 중복 인화 방지 (7.2)**:
   - 동일 PC 중복 실행·자동실행/수동실행 충돌 방지: `Program.cs` 8~13행 `Mutex(true, "CodeonPhotoboothPrintAgentSingleton", out bool createdNew)`로 2번째 실행 시 즉시 차단.
   - 다중 PC 동일 작업 중복 할당 방지: `print_agent.py` `/api/agent/poll`의 `immediate_tx(db)` 원자적 잠금(`status = "locked"`, `agent_id` 지정) — `test_7_2_multi_agent_exclusive_job_lock` 통과.
   - 강제 종료·재시작·불확실 작업 중복 인화 방지: `MainForm.cs` `ProcessJobAsync`에서 인쇄 전 `ProcessedUnitStore.HasSentToSpooler(unit_uid)` 확인 및 `processed_units.json` 선기록, 완료 후 `needs_check` 보고로 자동 재인화 차단.
2. **실시간 갱신 주기 및 기존 DB 확인**:
   - 기존 로컬 DB `system_settings` 조회 결과: `[('operation_status', '"accepting"')]` — 과거 폴링 주기 오버라이드 없음.
   - 유효 적용값: 인화 대기열 `1000ms`, 전광판 `1000ms`, 관리자 대시보드 `1500ms`, Print Agent 작업 조회 `1000ms`(`MainForm.cs` `1500ms -> 1000ms` 수정 및 재빌드 완료), Print Agent 하트비트 `5000ms`.
