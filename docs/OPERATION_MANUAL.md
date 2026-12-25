# CODEON PHOTOBOOTH Operation & Incident Response Manual

> **[🇺🇸 English](#-english)** | **[🇰🇷 한국어](#-한국어)**

---

## 🇺🇸 English

### 1. Pre-Event Checklist
1. **Clean Test Records (QA-18)**: `/admin` → `장비 점검` → click `대기 중 테스트 작업 정리` (preserves real event tickets and actual test paper usage).
2. **Server Health**: Check DB, disk space (≥ 1 GB free), and frame files in `/admin` → `장비 점검`.
3. **Paper Inventory**: Enter actual RP-108 stock count (e.g., `216` or `200`) and reserve stock in `/admin` → `재고 관리`.
4. **Ticket Printing**: Print `정렬 테스트 PDF`, calibrate front/back mm offset, and print duplex tickets at **100% scale**.
   - **Public Queue Number (QA-11)**: After a guest finishes shooting, write their queue number in the `공개 대기번호` box on the back of their ticket with a pen.
5. **Windows Print Agent**: Connect CP1500 via USB (power ON), verify `CodeonPrintAgent.exe` is running in the tray, and print 1 test sheet to verify alignment and color.
6. **Tablet & Display Board**:
   - Tablet: Open `https://photo.cdoeroom.cloud` → Add to Home Screen (PWA) → allow camera permission.
   - Display: Open `https://photo.cdoeroom.cloud/display` → enter device token → switch to fullscreen.

### 2. Incident Response
- **Out of Paper / Ink**: Click `인화 일시정지` in `인화 관리` → replace paper/cartridge → click `인화 재개` → deduct defective sheets in `재고 관리` and reprint only failed copies.
- **`출력 확인 필요` (Needs Check) Status**: Job was sent to Windows spooler, awaiting physical verification. Visually inspect the printed sheet and click `출력 확인` so `/display` updates to `수령 가능`.
- **Internet Disconnection**: Print Agent preserves local history (`%LocalAppData%\CodeonPrintAgent\processed_units.json`) and reconnects with backoff. Already-spooled units switch to `확인 필요` instead of auto-reprinting.
- **Lost Ticket**: Search by name/student ID/phone/queue number in `촬영 · 수령 관리` → verify student ID → mark claimed or reissue (completed shoots reissue as claim-only tickets).

---

## 🇰🇷 한국어

### 1. 행사 전 점검 체크리스트
1. **테스트 기록 정리 (QA-18)**: 관리자 → `장비 점검` → `대기 중 테스트 작업 정리` 클릭 (행사 티켓 및 실제 테스트 소모 재고는 보존됨).
2. **서버 상태**: 관리자 → `장비 점검`에서 DB, 저장공간(1GB 이상), 프레임 파일 확인.
3. **인화지 재고**: 관리자 → `재고 관리`에서 실제 확보한 RP-108 매수(예: 216매 또는 200매) 및 비상용 수량 입력.
4. **티켓 인쇄**: `티켓 관리` → `정렬 테스트 PDF` 출력 후 앞뒤 어긋남(mm) 보정 → 본 티켓 양면 인쇄(배율 100%).
   - **공개 대기번호 기입 (QA-11)**: 학생 촬영 완료 후 티켓 뒷면의 `공개 대기번호` 빈칸에 볼펜으로 대기번호를 적어 돌려주세요.
5. **Windows Print Agent**:
   - CP1500 USB 연결 및 전원 ON.
   - `print-agent/dist/self-contained/CodeonPrintAgent.exe` 트레이 실행 확인, 테스트 인화 1매 출력하여 가장자리 잘림 및 색상 확인.
6. **태블릿 & 전광판**:
   - 태블릿: `https://photo.cdoeroom.cloud` 접속 → 홈 화면에 추가(PWA) → 카메라 권한 허용.
   - 전광판 모니터: `https://photo.cdoeroom.cloud/display` 접속 → 기기 토큰 입력 → 전체 화면 전환.

### 2. 장애 대응 방법
- **프린터 용지/잉크 소진**: `인화 관리`에서 `인화 일시정지` 클릭 → 용지/카트리지 교체 → `인화 재개` 클릭 → 불량 발생 시 `재고 관리`에서 불량 매수 차감 후 실패 매수만 `재인화`
- **출력 확인 필요 상태**: 스풀러 전달 후 프린터 물리 출력이 확인되지 않은 상태입니다. 실제 출력물을 눈으로 확인한 뒤 `출력 확인` 버튼을 눌러야 전광판에 `수령 가능`으로 표시됩니다.
- **인터넷 연결 끊김**: Print Agent는 로컬 이력(`%LocalAppData%\CodeonPrintAgent\processed_units.json`)을 보존하며 백오프로 자동 재연결합니다. 재연결 시 이미 스풀러에 보낸 단위는 자동 재출력하지 않고 `확인 필요`로 전환하므로 중복 인화를 방지합니다.
- **티켓 분실**: `촬영 · 수령 관리`에서 이름·학번·전화번호·대기번호로 검색 → 학생증 본인 확인 → `수령 완료 처리` 또는 필요 시 `재발급`(촬영 완료 건은 수령 전용 티켓으로 발급)
