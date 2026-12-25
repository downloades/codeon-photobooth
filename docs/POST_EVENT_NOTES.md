# 2026 Club Festival Field Retrospective & Issue Analysis (`2026.12.24`)

This document records the real-world issues observed during the live **CODEON PHOTOBOOTH** operation at the 2026 club festival, identifying which layer of the system was involved and what to check in future events.

---

## English Summary

### 1. Print Jobs Stuck in Windows Print Queue on an Untested Laptop
- **Affected Layer**: Windows Print Spooler & Canon SELPHY CP1500 Driver on the client PC (`print-agent/CodeonPrintAgent/PrinterService.cs` hands off to OS spooler)
- **What Happened**: On a laptop that had not been pre-tested, `CodeonPrintAgent.exe` successfully polled the job from the server and submitted it to the Windows Print Queue, but the physical printer never started printing. When switched to a pre-tested laptop/PC, printing worked immediately.
- **Root Cause**: The Print Agent relies on the host PC's Windows Print Spooler and installed Canon SELPHY CP1500 driver (`Postcard` 100×148mm, borderless). If the driver is missing, mismatched, or configured with a different paper size, Windows accepts the spool item without successfully driving the USB printer.
- **Prevention**: Always run **`로컬 테스트 인화` (Local Test Print)** in `CodeonPrintAgent.exe` on the exact laptop/PC before the event starts.

### 2. Unintended 4-Copy Print & Queue Recovery Failure After Clearing Spooler
- **Affected Layer**: Kiosk copy-count state + Windows Print Spooler recovery
- **What Happened**: A job was submitted with 4 copies instead of resetting to 1 copy. To stop it, the entire Windows print queue was cleared, after which subsequent re-print attempts failed on that machine until switching to another pre-tested PC to batch-print everything.
- **Root Cause**: Clearing an active Canon SELPHY CP1500 spool job mid-transfer can leave the USB printer/spooler state desynchronized until the printer power and `Print Spooler` service are restarted.
- **Prevention**:
  - Verify the copy count on the kiosk/admin screen before confirming.
  - If a queue must be cleared, restart both the **Canon SELPHY CP1500 power** and the Windows **`Spooler` service** (or unplug/replug USB) before retrying.

### 3. Overall Slowness / UI Stutter During Live Operation
- **Affected Layer**: Venue Network (Wi-Fi/Hotspot) + Tablet Client (`Galaxy Tab S6 Lite`) + Backend Image Compositing (`MAX_CONCURRENT_COMPOSITE=2`)
- **What Happened**: General sluggishness and occasional UI stutter occurred during live use (uncertain whether primarily caused by venue network latency or tablet performance).
- **Root Cause**:
  - High-resolution photo uploads (up to `10MB` per cut, 4–6 cuts) over congested school Wi-Fi/hotspot can bottleneck request round-trips.
  - Tablet browser rendering (live camera preview + QR scanning + canvas processing) over extended sessions can accumulate memory pressure.
  - Backend compositing concurrency is intentionally capped (`MAX_CONCURRENT_COMPOSITE=2`, `--workers 1`) to protect server RAM.
- **Prevention**: Use a dedicated, stable Wi-Fi/hotspot for the booth tablet, and periodically refresh the kiosk PWA tab between breaks.

---

## 한국어 상세 분석 (2026.12.24 동아리 발표회 실운영 회고)

2026년 12월 24일 동아리 발표회 현장 운영 중 실제로 겪은 문제들과, 각 문제가 시스템의 어느 영역에서 발생했는지 정리한 기록입니다.

### 1. 다른 노트북에서 Windows 인쇄 대기열까지만 가고 실제 출력이 안 된 문제
- **관련 영역**: 인화 PC의 **Windows Print Spooler** 및 **Canon SELPHY CP1500 드라이버** (`CodeonPrintAgent.exe` → OS 스풀러 전달 이후 단계)
- **현상**: 사전에 테스트하지 않은 다른 노트북에서는 에이전트가 서버에서 작업을 받아 Windows 프린터 대기열에 넣는 것까지는 되었으나, 실제 인화기가 작동하지 않음. 반면 사전에 테스트가 완료된 노트북 및 컴퓨터실 PC에서는 정상 출력됨.
- **원인**: `CodeonPrintAgent.exe`는 Windows Print Spooler를 통해 드라이버로 인쇄를 넘기는 구조이므로, 해당 PC에 Canon SELPHY CP1500 공식 드라이버·`Postcard (100×148mm)` 용지 설정이 정확히 잡혀 있지 않으면 대기열에만 걸리고 물리 인쇄가 진행되지 않습니다.
- **대응/예방**: 행사 당일 사용할 인화 PC에서는 반드시 사전에 `CodeonPrintAgent.exe`의 **`로컬 테스트 인화`** 버튼으로 실제 용지 출력까지 확인해야 합니다.

### 2. 인화 매수 미초기화로 4매 인화 → 대기열 전체 비우기 후 재출력 불가 문제
- **관련 영역**: 키오스크/관리자 인화 매수 상태 + Windows Print Spooler 복구 상태
- **현상**: 매수가 초기화되지 않은 상태에서 인화가 눌려 4매 인화가 걸렸고, 이를 멈추기 위해 Windows 프린터 대기열을 전체 비운 뒤 다시 출력하려 했으나 해당 PC에서 계속 인쇄가 되지 않음. (이후 사전 테스트된 컴퓨터실 PC로 옮겨 일괄 출력해 해결)
- **원인**: Canon SELPHY CP1500처럼 전송 중인 인화 작업을 OS 대기열에서 강제로 비우면, 프린터 USB 통신 상태와 Windows `Spooler` 서비스 상태가 어긋나 이후 작업이 계속 막힐 수 있습니다.
- **대응/예방**:
  - 대기열을 강제로 비웠을 때는 **프린터 전원 재부팅 + USB 재연결 + Windows `Print Spooler` 서비스 재시작** 후 다시 시도하는 것이 안전합니다.
  - 비상 시 미리 드라이버가 검증된 예비 PC로 `print-agent-dist.zip`을 옮겨 `/admin`에서 새 토큰을 연결해 이어서 출력할 수 있습니다.

### 3. 현장 전체적인 속도 저하 및 시스템 버벅임
- **관련 영역**: 행사장 네트워크(Wi-Fi/핫스팟 지연) · 태블릿(`Galaxy Tab S6 Lite`) 브라우저 부하 · 백엔드 동시 합성 제한
- **현상**: 현장에서 전체적으로 반응이 느리거나 간헐적으로 버벅임이 발생함 (네트워크 문제와 태블릿 성능 문제 중 복합적 요인 추정).
- **원인**:
  - 고해상도 4컷/6컷 이미지 업로드(`MAX_UPLOAD_BYTES=10MB`)가 행사장 공용 Wi-Fi 혼잡 시 지연을 유발할 수 있음.
  - 태블릿 브라우저에서 카메라 프리뷰·QR 스캔(`jsQR`)·화면 전환을 장시간 유지할 때 메모리/렌더링 부하가 누적될 수 있음.
  - 백엔드도 서버 메모리 보호를 위해 동시 이미지 합성을 `MAX_CONCURRENT_COMPOSITE=2`, `--workers 1`로 제한하고 있음.
- **대응/예방**: 태블릿은 가급적 부스 전용 핫스팟/안정적인 Wi-Fi에 연결하고, 쉬는 시간마다 태블릿 브라우저를 한 번 새로고침해 주는 것이 좋습니다.
