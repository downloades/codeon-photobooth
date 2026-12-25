# CODEON PHOTOBOOTH Final Audit Report

> **[🇺🇸 English](#-english)** | **[🇰🇷 한국어](#-한국어)**

---

## 🇺🇸 English

Audit Date: `2026-12-13`

### 1. Summary of All Requirements (Items 01–83)

| Category | Item Range | Status | Notes |
| --- | --- | --- | --- |
| 01–06 | Project goals, service URL, architecture, tech stack, server env | Implemented & Tested | FastAPI + SQLite WAL + React/PWA + .NET 8 Agent + Nginx/systemd |
| 07–08 | Event workflow, real-time polling updates | Implemented & Tested | Queue/Display 1s, Dashboard 1.5s, Print Agent heartbeat 5s; preserves filters/forms |
| 09–10 | UI/design direction, responsive portrait/landscape & rotation state | Implemented, HW Test Needed | Responsive PC/tablet/mobile UI; requires physical S6 Lite rotation check |
| 11 | Camera & capture device (permissions, device selection, mirror, rotation, reconnect) | Implemented, HW Test Needed | Browser `getUserMedia` implemented; requires physical S6 Lite camera check |
| 12–20 | Ticket numbering, batch issuance, front/back design, A4 4/6/10-up duplex PDF & calibration | Implemented & Tested | 4/6/10-up PDF, long/short-edge flip, X/Y calibration, alignment test PDF verified |
| 21–22 | QR scan & code normalization, recipient info & consent | Implemented & Tested | `jsQR` scan, management/queue number blocking, normalization, consent version/retention |
| 23–27 | 3 frame templates, 1200×1800 JPG compositing, 4-cut capture, 1 retake limit, recovery | Implemented & Tested | Server-enforced 1 retake limit, 1200×1800 300DPI EXIF-stripped output |
| 28–32 | Ticket status, void, hard delete, reissue (claim-only), lost-ticket handling | Implemented & Tested | `retired_identifiers` prevents reuse of deleted/voided codes |
| 33–36 | Copy count selection, RP-108 inventory, temp/confirmed reservation, low-stock handling | Implemented & Tested | `BEGIN IMMEDIATE` transactions, over-reservation blocked, released on cancel |
| 37–38 | Print queue & print statuses (`needs_check` separation) | Implemented & Tested | Not shown as `ready_for_claim` on Display until operator confirms physical output |
| 39–52 | Windows Print Agent 12 required features & admin status view | Implemented, HW Test Needed | .NET 8.0 WinForms Tray + Print Spooler built; requires physical CP1500 print test |
| 53–56 | Estimated wait time, completion screen, Display Board (`/display`), claim management | Implemented & Tested | No PII on Display; claimed numbers auto-removed |
| 57–65 | Admin RBAC, PII masking, re-auth, access audit log, search/filter/sort, batch ops | Implemented & Tested | `super_admin` / `operator` split, 60s TTL re-auth, audit logs verified |
| 66–72 | Ops mode toggle, equipment check, mock/test mode, error detection, contact log, purge, stats | Implemented & Tested | Mock print separation, expired PII purge, Excel/CSV export verified |
| 73–78 | Settings, DB schema, PWA cache-blocking, security headers/CSRF, performance, backup/restore | Implemented & Tested | `sw.js` blocks API/PII caching; SQLite `.backup()` verified |
| 79–83 | Out-of-scope compliance, testing, priorities, deliverables & principles | Implemented & Tested | All P0/P1 implemented; no excluded features added |

### 2. Issues Found & Fixed During Audit

1. **Missing `.gitignore`**: Added `.gitignore` to exclude `.venv`, `node_modules`, `dist`, `bin/obj`, `.db`, and `.env`.
2. **Real-Time Polling & Auto-Refresh Across All Tabs**:
   - Tuned default polling intervals: Queue/Display `1000ms`, Dashboard `1500ms`, Agent poll `1000ms`, Heartbeat `5000ms`, dynamically synced from server settings.
   - Added auto-refresh to `TicketsTab`, `InventoryTab`, `ClaimAndRecordsTab`, and `EquipmentAndErrorsSubTab(errors)` while preserving search queries, filters, checkboxes, forms, and detail panels.
3. **Self-Service Password Change**: Added `POST /api/auth/change-password` and UI in Settings.
4. **Windows Print Agent Manual Print & Self-Contained Build**: Added `수동 인화(파일)` button and both framework-dependent / self-contained builds.
5. **Test Isolation Fix**: Added `backend/tests/conftest.py` for consistent DB/storage isolation across multi-file test runs.

### 3. Automated & Load Test Results

- **Automated Tests (`python -m pytest -v`) — 5 passed (7.42s)**:
  - `test_security_helpers_unit`, `test_rbac_and_password_change`, `test_corrupted_upload_and_double_click_print_order`, `test_partial_print_failure_and_privacy_purge`, `test_full_photobooth_lifecycle`.
- **100-Team / 200-Print Load Test (`python -m tests.load_test_100_teams`, mock print mode)**:
  - Total elapsed: `46.25s` (100 teams, 200 prints), `0` team errors, `0` polling errors (552 polls), `0` SQLite lock errors.
  - `1200×1800` composite latency: avg `294.0ms`, P95 `366.8ms`, max `816.0ms`.
  - Print order TX: avg `25.8ms`, P95 `50.5ms`; Polling avg `21.0ms`, P95 `56.0ms`.
  - Disk usage (100 teams): Image storage `18.59 MB`, SQLite DB `556.0 KB`.

### 4. Deployment, Security & Print Agent Paths

- **Ubuntu VPS Isolation**: Uses `127.0.0.1:8010` and isolated directories; existing Telegram bot/cron jobs untouched; added `deploy/logrotate/codeon-photobooth`.
- **Windows Print Agent Binaries**:
  - Framework-dependent: `print-agent/dist/framework-dependent/CodeonPrintAgent.exe`
  - Self-contained (recommended): `print-agent/dist/self-contained/CodeonPrintAgent.exe`

> **Note**: Local backend/frontend/agent builds and mock load tests passed; confirm final production readiness after physical hardware testing (`docs/HARDWARE_TEST_CHECKLIST.md`) on **Samsung Galaxy Tab S6 Lite** and **Canon SELPHY CP1500**.

---

## 🇰🇷 한국어

검수 일시: 2026-12-13

### 1. 전체 요구사항(01~83항) 검수 요약

| 구분 | 항목 범위 | 상태 | 비고 |
| --- | --- | --- | --- |
| 01~06 | 프로젝트 목표, 서비스 주소, 전체 구조, 기술 스택, 서버 환경 | 구현 및 테스트 완료 | FastAPI + SQLite WAL + React/PWA + .NET 8 Agent + Nginx/systemd 구성 완료 |
| 07~08 | 전체 행사 운영 흐름, 실시간 데이터 반영(폴링) | 구현 및 테스트 완료 | 대기열/전광판 1초, 대시보드 1.5초, Print Agent 하트비트 5초, 필터/입력폼 유지 |
| 09~10 | UI/디자인 방향, 가로·세로 반응형 및 회전 상태 유지 | 구현 완료, 추가 테스트 필요 | PC/태블릿/모바일 반응형 구현, 실기기 S6 Lite 회전 검증 필요 |
| 11 | 촬영 기기 및 카메라 (권한, 장치선택, 반전, 회전, 재연결) | 구현 완료, 추가 테스트 필요 | 브라우저 `getUserMedia` 구현, S6 Lite 실기기 카메라 테스트 필요 |
| 12~20 | 티켓 번호체계, 일괄 발급, 앞/뒷면 디자인, A4 4·6·10매 양면 PDF 및 보정 | 구현 및 테스트 완료 | 4·6·10매 PDF, 긴/짧은 변 넘김, X/Y 보정, 정렬 테스트 PDF 검증 |
| 21~22 | QR 스캔 및 코드 정규화, 대표 수령인 정보 및 동의 | 구현 및 테스트 완료 | `jsQR` 스캔, 관리번호/대기번호 차단, 정규화 및 동의 버전/보관기간 저장 |
| 23~27 | 프레임 3종, 1200×1800 JPG 합성, 4컷 촬영, 1회 재촬영 제한, 중단 복구 | 구현 및 테스트 완료 | 서버 측 재촬영 1회 강제, 1200×1800 300DPI EXIF 제거 검증 |
| 28~32 | 티켓 상태, 무효, 영구삭제, 재발급(수령전용), 분실 대응 | 구현 및 테스트 완료 | `retired_identifiers`로 삭제/무효 코드 재사용 방지 |
| 33~36 | 인화 매수 선택, RP-108 재고 관리, 임시/확정 예약, 재고 부족 대응 | 구현 및 테스트 완료 | `BEGIN IMMEDIATE` 트랜잭션, 초과 예약 차단, 취소 시 반환 |
| 37~38 | 인화 대기열 및 인화 상태 (`출력 확인 필요` 분리) | 구현 및 테스트 완료 | 스풀러 전달 후 운영자 확인 전까지 전광판 `수령 가능` 미표시 |
| 39~52 | Windows Print Agent 12개 필수 기능 및 관리자 상태 화면 | 구현 완료, 추가 테스트 필요 | .NET 8.0 WinForms Tray + Print Spooler 구현/빌드 완료, CP1500 실물 인화 테스트 필요 |
| 53~56 | 예상 대기시간, 완료 화면, 전광판(`/display`), 수령 관리 | 구현 및 테스트 완료 | 전광판 개인정보 미노출 및 수령 완료 번호 자동 제거 검증 |
| 57~65 | 관리자 권한 구분, 마스킹, 재인증, 열람로그, 검색/필터/정렬, 일괄작업 | 구현 및 테스트 완료 | `super_admin` / `operator` 분리, 60초 TTL 재인증, 감사 로그 검증 |
| 66~72 | 운영상태 전환, 장비점검, 테스트/모의모드, 오류감지, 연락기록, 파기, 통계 | 구현 및 테스트 완료 | 모의 인쇄 구분, 만료 개인정보 파기, Excel/CSV 내보내기 검증 |
| 73~78 | 설정, DB 설계, PWA 캐시 차단, 보안 헤더/CSRF, 성능, 백업/복구 | 구현 및 테스트 완료 | `sw.js` API/개인정보 캐시 차단, SQLite `.backup()` 검증 |
| 79~83 | 제외 범위 준수, 테스트, 우선순위, 최종 결과물 및 원칙 | 구현 및 테스트 완료 | P0/P1 전체 구현, 제외 기능 미포함 확인 |

### 2. 검수 중 발견 및 수정한 항목

1. **`.gitignore` 누락 수정**: `.venv`, `node_modules`, `dist`, `bin/obj`, `.db`, `.env`가 Git에 포함되지 않도록 `.gitignore` 생성.
2. **실시간 폴링 주기 및 전 탭 자동 갱신 보강**:
   - 기본 폴링 주기를 핵심 대기열·전광판 `1000ms`(1초), 대시보드 `1500ms`, 에이전트 폴링 `1000ms`, 하트비트 `5000ms`로 조정하고 서버 설정값을 프론트엔드가 동적으로 반영하도록 수정.
   - `TicketsTab`, `InventoryTab`, `ClaimAndRecordsTab`, `EquipmentAndErrorsSubTab(errors)`에도 자동 갱신을 추가하되, 검색어·필터·선택 체크박스·입력 폼·상세 패널 상태가 초기화되지 않도록 수정.
3. **관리자/운영자 자체 비밀번호 변경 기능 추가**: `POST /api/auth/change-password` 및 설정 화면 UI 추가.
4. **Windows Print Agent 수동 파일 인화 및 독립 실행형 빌드**: `수동 인화(파일)` 버튼 추가 및 `.NET Runtime 의존형` / `독립 실행형(Self-contained)` 2종 빌드.
5. **테스트 격리 수정**: `backend/tests/conftest.py`를 추가하여 다중 테스트 파일 실행 시 DB/스토리지 환경 일관성 확보.

### 3. 자동화 테스트 및 부하 테스트 결과

- **자동화 테스트 (`python -m pytest -v`) — 5 passed (7.42s)**
  - `test_security_helpers_unit`: 코드 정규화, 이름/학번/전화번호 마스킹 단위 테스트
  - `test_rbac_and_password_change`: 운영자(`operator`) 권한 제한 및 비밀번호 변경 검증
  - `test_corrupted_upload_and_double_click_print_order`: 동시 티켓 인증, 손상 이미지 업로드 차단 및 오류 로그, 인화 신청 더블클릭 시 단일 주문/작업 보장
  - `test_partial_print_failure_and_privacy_purge`: 부분 인화 실패 재고 차감, 잔여 매수 부분 재인화, 만료 개인정보 파기
  - `test_full_photobooth_lifecycle`: 발급 → 4·6·10매 양면 PDF → 인증 → 1회 재촬영 제한 → 1200×1800 합성 → 모의/에이전트 폴링 → 출력 확인 → 전광판 → 재인증 열람 → 수령/중복수령 차단 → 재발급(수령전용) → Excel → 백업 → 영구 삭제
- **100팀 촬영 / 200장 인화 부하 테스트 (`python -m tests.load_test_100_teams`, 모의 인쇄 모드)**
  - 전체 소요 시간: `46.25초` (100팀 전체 완료, 200매 인화 등록)
  - 오류 건수: 팀 처리 오류 `0건`, 동시 백그라운드 폴링(552회) 오류 `0건`, SQLite 잠금 오류 `0건`
  - 1200×1800 이미지 합성 시간: 평균 `294.0ms`, P95 `366.8ms`, 최대 `816.0ms`
  - 인화 주문 트랜잭션 시간: 평균 `25.8ms`, P95 `50.5ms`
  - 동시 폴링 응답 시간(대시보드/대기열/전광판/하트비트): 평균 `21.0ms`, P95 `56.0ms`
  - 디스크 사용량(100팀): 이미지 저장소 `18.59 MB`, SQLite DB `556.0 KB`

### 4. 배포, 보안 및 Print Agent 실행 파일 경로

- **Ubuntu VPS 보호**:
  - 포토부스 서비스는 `127.0.0.1:8010` 단일 포트만 사용하며 `/opt/codeon-photobooth`, `/var/lib/codeon-photobooth`, `/etc/codeon-photobooth` 독립 경로를 사용합니다.
  - 기존 **개인 텔레그램 리포트 봇** 및 기타 서비스/크론탭은 수정·중지하지 않습니다.
  - 로그 순환 설정 추가: `deploy/logrotate/codeon-photobooth`
- **Windows Print Agent 실행 파일 경로**:
  - `.NET 8 Runtime 필요 버전`: `print-agent/dist/framework-dependent/CodeonPrintAgent.exe`
  - `독립 실행형 (별도 .NET 설치 불필요, 권장)`: `print-agent/dist/self-contained/CodeonPrintAgent.exe`

> **안내**: 로컬 백엔드/프론트엔드/에이전트 빌드 및 모의 부하 테스트는 모두 통과했으나, **Samsung Galaxy Tab S6 Lite**와 **Canon SELPHY CP1500** 실물 하드웨어 테스트(`docs/HARDWARE_TEST_CHECKLIST.md`) 완료 후 최종 프로덕션 운영을 확정하십시오.
