# Physical Hardware Verification & School Event Checklist

> **[🇺🇸 English](#-english)** | **[🇰🇷 한국어](#-한국어)**

---

## 🇺🇸 English

Verification procedures for real devices (**Samsung Galaxy Tab S6 Lite**, **Canon SELPHY CP1500**, and **School Windows PC**) that cannot be replaced by automated tests.

### 1. Samsung Galaxy Tab S6 Lite Verification
1. **PWA & HTTPS Access**: Open `https://photo.cdoeroom.cloud` in Chrome → Menu → `Add to Home screen` → verify Standalone launch.
2. **Camera Permission & Framing**: Tap `[촬영 시작하기]` → verify only camera permission (not microphone) is requested; verify front/rear switch, mirror flip, and that the 3:4 guide matches the final 2×2 composite crop.
3. **Orientation State Persistence**: Rotate portrait ↔ landscape during recipient entry, frame selection, and before/after 4-cut capture; verify inputs, session, and photos are preserved.
4. **Physical A4 Ticket QR Recognition**: Scan printed 4/6/10-up QR codes and verify recognition within 1–2 seconds.
5. **Wake Lock**: Verify the screen stays awake during continuous capture sessions.

### 2. School Windows PC & Canon SELPHY CP1500 Verification
1. **Driver & USB**: Install official Canon SELPHY CP1500 driver, connect USB cable, and confirm `Ready` status in Windows `Printers & scanners`.
2. **Print Agent (`self-contained` recommended)**: Copy `print-agent/dist/self-contained/CodeonPrintAgent.exe` to `C:\CodeonPrintAgent\`, register token in `/admin` → `인화 관리`, select `Canon SELPHY CP1500`, `Postcard`, enable auto-print and startup, and save.
3. **Silent Print & Quality**: Run `로컬 테스트 인화` or admin `테스트 인화`; verify no Windows print dialog appears and check orientation, 2×2 layout, edge clipping, logo position, and color (`X/Y mm` offset if clipped).
4. **Multi-Copy & Continuous Print**: Request 3 copies and verify exact count; confirm tray agent keeps printing even if admin browser is closed.
5. **Failure Recovery**: Unplug USB mid-print → verify `disconnected` status and pause → reconnect without duplicate printing; reboot Windows PC and verify autostart & no duplicate prints. Disable Windows sleep (`Never`) during the event.

### 3. A4 Duplex Ticket Print Checklist
1. Print `정렬 테스트 PDF` from `/admin` → `티켓 관리` → `A4 양면 티켓 PDF`.
2. Print at **100% scale (Actual size)**, **Duplex (Long-edge or Short-edge)**.
3. Measure front/back crosshair offset (`CELL-01~04`) in mm and save `Back X(mm) / Y(mm)` calibration.
4. Print 4/6/10-up ticket PDF, cut, and verify front capture code matches back management number.
5. **Pen-Writing Box (QA-11)**: Verify writing a 3-digit queue number (e.g., `128번`) in the `공개 대기번호` box on the tightest **10-up** layout does not overlap text or cut lines.

---

## 🇰🇷 한국어

이 문서는 로컬 자동화 테스트로 대체할 수 없는 **실기기(Samsung Galaxy Tab S6 Lite, Canon SELPHY CP1500, 학교 Windows PC)** 검증 절차입니다.

### 1. Samsung Galaxy Tab S6 Lite 검증 절차

1. **PWA 및 HTTPS 접속**:
   - Chrome에서 `https://photo.cdoeroom.cloud` 접속 → 메뉴 → `홈 화면에 추가` → Standalone 실행 확인.
2. **카메라 권한 및 화각 확인**:
   - `[촬영 시작하기]` → `[카메라 사용 허용]` 클릭 시 마이크 권한을 요청하지 않고 카메라 권한만 요청하는지 확인.
   - 전면/후면 전환, 좌우 반전, 3:4 가이드 영역과 최종 2×2 합성 사진의 크롭 영역이 일치하는지 확인.
3. **가로·세로 화면 회전 상태 유지**:
   - 수령인 정보 입력 중, 프레임 선택 중, 4컷 촬영 직전/직후에 태블릿을 가로 ↔ 세로로 회전했을 때 입력값·세션·촬영 사진이 초기화되지 않는지 확인.
4. **실물 A4 티켓 QR 스캔 인식률**:
   - 4매 / 6매 / 10매 레이아웃으로 출력한 실물 티켓의 QR 코드를 태블릿 카메라로 비추어 1~2초 내에 인식되는지 확인.
5. **절전 방지(Wake Lock)**:
   - 연속 촬영 진행 중 태블릿 화면이 꺼지지 않는지 확인.

### 2. 학교 Windows PC & Canon SELPHY CP1500 검증 절차

1. **드라이버 및 USB 연결**:
   - Windows PC에 Canon SELPHY CP1500 공식 드라이버 설치 및 USB 데이터 케이블 연결.
   - Windows `프린터 및 스캐너`에서 CP1500 상태가 `준비`인지 확인.
2. **Print Agent 실행 (`self-contained` 권장)**:
   - `print-agent/dist/self-contained/CodeonPrintAgent.exe`를 학교 PC의 `C:\CodeonPrintAgent\`에 복사 후 실행.
   - 관리자 페이지(`/admin` → `인화 관리`)에서 에이전트를 등록하고 발급된 토큰 입력.
   - 프린터 목록에서 `Canon SELPHY CP1500` 선택, 용지 설정 `Postcard`, `자동 인화 활성화` 및 `Windows 시작 시 자동 실행` 체크 후 저장.
3. **무음 인쇄 및 품질 확인**:
   - `로컬 테스트 인화` 또는 관리자 `테스트 인화` 클릭 → Windows 인쇄 대화상자 없이 자동 출력되는지 확인.
   - 출력물의 가로/세로 방향, 2×2 배치, 가장자리 잘림, 로고 위치, 색감 확인 (잘림이 있으면 Print Agent 또는 관리자 인화 설정에서 `X/Y 보정(mm)` 조정).
4. **다매수 및 연속 인화 확인**:
   - 3장 인화 요청 시 정확히 3장이 출력되는지, 관리자 브라우저 창을 닫아도 트레이의 Print Agent가 계속 인화하는지 확인.
5. **예외 상황 확인**:
   - 인화 중 USB 케이블 분리 → 관리자 페이지에 `disconnected` 표시 및 신규 작업 중단 확인 → 재연결 시 중복 인화 없이 `출력 확인 필요` 또는 정상 재개 확인.
   - Windows PC 재시작 후 트레이 자동 실행 및 미완료 작업 중복 방지 확인.
   - **주의**: 학교 Windows PC가 절전 모드 또는 전원 꺼짐 상태에서는 인화할 수 없으므로 행사 중 전원 설정을 `절전 안 함`으로 설정하십시오.

### 3. A4 양면 티켓 인쇄 체크리스트

1. 관리자 → `티켓 관리` → `A4 양면 티켓 PDF` → `정렬 테스트 PDF` 출력.
2. 인쇄 대화상자에서 **배율 100%(실제 크기)**, **양면 인쇄(긴 변 넘김 또는 짧은 변 넘김)** 선택.
3. 앞면과 뒷면 십자선(CELL-01~04)의 어긋남(mm)을 측정해 관리자 설정의 `뒷면 X(mm) / Y(mm)` 보정값 입력 후 저장.
4. 본 티켓 PDF(4매·6매·10매) 출력 후 재단하여 앞면 촬영코드와 뒷면 관리번호가 정확히 일치하는지 1장 표본 확인.
5. **볼펜 필기 영역 확인 (QA-11)**: 가장 좁은 **10매** 레이아웃을 포함해 뒷면 `공개 대기번호` 빈칸에 `128번` 등 최대 자릿수를 볼펜으로 적었을 때 관리번호·안내 문구·재단선을 가리지 않는지 실물 확인.
