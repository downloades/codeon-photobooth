# 코드온 포토부스 (CODEON PHOTOBOOTH)

치동고등학교 코딩 동아리 **코드온(CODEON)** 2026년 동아리 발표회(2026.12.24) 실운영 포토부스 시스템입니다.

## 1. 시스템 구성 요소

1. **포토부스 사용자 웹/PWA** (`frontend/`, `https://photo.cdoeroom.cloud`)
   - Samsung Galaxy Tab S6 Lite 가로·세로 반응형 및 화면 회전 상태 유지
   - 티켓 앞면 촬영용 QR 스캔 (`jsQR`) 및 촬영 코드 정규화 입력
   - 대표 수령인 정보·개인정보 동의, 프레임 선택, 4컷 촬영(최대 1회 재촬영), 인화 매수 선택
2. **반응형 관리자 웹 시스템** (`frontend/`, `https://photo.cdoeroom.cloud/admin`)
   - 총괄 관리자(`super_admin`) / 운영자(`operator`) 권한 구분, HttpOnly 쿠키 + CSRF 보호
   - 개인정보 기본 마스킹 및 비밀번호 재인증(60초 TTL) + 열람 감사 로그
   - 티켓 일괄 발급, A4 4·6·10매 양면 PDF 생성 및 X/Y 보정, 재고 예약·차감, 인화 대기열, 수령 처리, Excel/CSV 내보내기, SQLite 백업
3. **Windows 인쇄 전용 에이전트** (`print-agent/CodeonPrintAgent/`, `print-agent/dist/CodeonPrintAgent.exe`)
   - **선택 기술**: C# / .NET 8.0 (`System.Drawing.Printing` + `System.Printing.LocalPrintServer` + WinForms System Tray)
   - **선택 이유**: Windows Print Spooler 및 Canon SELPHY CP1500 드라이버와 네이티브 연동, 사용자 확인 창 없는 무음 인쇄(`StandardPrintController`), DPAPI 토큰 암호화 저장, 관리자 권한 없이 가능한 시작프로그램 등록(`HKCU\...\Run`)
4. **실시간 인화 현황 전광판** (`frontend/`, `https://photo.cdoeroom.cloud/display`)
   - 운영 기기 토큰 인증(`X-Display-Token`), 개인정보 없이 공개 대기번호만 표시

---

## 2. 개발 환경 실행 방법

### Backend (FastAPI + SQLite WAL)
```bash
cd backend
python -m venv .venv
# Windows: .venv\Scripts\activate  |  Linux: source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
alembic upgrade head
python -m app.cli init-db
python -m app.cli create-admin --username admin --display-name "총괄관리자" --role super_admin
uvicorn app.main:app --reload --port 8000
```

### Frontend (React + Vite + TypeScript + PWA)
```bash
cd frontend
npm install
npm run dev
```

### Windows Print Agent 빌드
```powershell
cd print-agent/CodeonPrintAgent
dotnet publish -c Release -r win-x64 --no-self-contained -p:PublishSingleFile=true -o ../dist
```

---

## 3. 프로덕션 배포 (Ubuntu + Nginx + systemd)

- 서버 요구사항: Ubuntu, Python 3.11+, Node.js 20+, Nginx, Certbot, `fonts-nanum` (`sudo apt install -y fonts-nanum sqlite3`)
- 배포 전 확인 사항:
  - `ss -tulnp`로 `8010` 포트 미사용 확인
  - `free -h`, `df -h`로 RAM/디스크 여유 확인
  - 기존 Nginx 및 systemd/PM2 서비스 설정을 건드리지 않고 독립 구성
- 배포 스크립트: `deploy/scripts/deploy.sh`
- Nginx 설정: `deploy/nginx/photo.cdoeroom.cloud.conf`
- systemd 서비스: `deploy/systemd/codeon-photobooth.service`
- 환경변수 파일: `/etc/codeon-photobooth/backend.env` (`backend/.env.example` 참고, `APP_ENV=production`, `SESSION_COOKIE_SECURE=true`, 강력한 `SECRET_KEY` 필수)

---

## 4. 운영 안내 요약 (상세 매뉴얼: `docs/OPERATION_MANUAL.md`)

- **초기 관리자/운영자 생성**: `python -m app.cli create-admin --username ... --role super_admin|operator`
- **프레임 PNG 교체**: 관리자 → `프레임 관리`에서 1200×1800 PNG(배경/오버레이) 업로드 또는 교체
- **티켓 PDF 인쇄**: 관리자 → `티켓 관리` → `A4 양면 티켓 PDF`에서 4/6/10매 선택, 인쇄 배율 **100%(실제 크기)**, `정렬 테스트 PDF`로 X/Y(mm) 보정
- **Print Agent 설정**:
  1. Windows PC에 Canon SELPHY CP1500 USB 연결 및 공식 드라이버 설치
  2. 관리자 → `인화 관리`에서 에이전트 등록 후 토큰 복사
  3. `CodeonPrintAgent.exe` 실행 → 서버 주소(`https://photo.cdoeroom.cloud`), 토큰, 프린터(`Canon SELPHY CP1500`), 용지(`Postcard`) 저장
- **백업 및 개인정보 파기**:
  - 백업: 관리자 → `설정 · 통계` → `DB 백업 생성` 또는 `deploy/scripts/backup_restore.sh`
  - 파기: 관리자 → `활동 로그` → `만료 개인정보 파기`

---

## 5. 검증 현황 및 실기기 테스트 필요 항목

### 로컬 자동화 검증 완료 항목
- Backend 통합 E2E 테스트 (`backend/tests/test_photobooth_e2e.py`): 티켓 발급/정규화/관리번호 차단, 4·6·10매 양면 PDF 생성, 1200×1800 이미지 합성, 재촬영 1회 제한, 재고 예약/초과 차단/해제, Print Agent 폴링/무개인정보/확인 처리, 마스킹/재인증, 수령/중복수령 차단, 재발급, 영구삭제, Excel 내보내기, SQLite 백업
- Frontend TypeScript 타입 체크 및 Vite 프로덕션 빌드 (`npm run build`)
- Windows Print Agent .NET 8 릴리즈 단일 실행 파일(`CodeonPrintAgent.exe`) 빌드

### 실기기(하드웨어)에서 직접 검증해야 하는 항목
- **Samsung Galaxy Tab S6 Lite**: 실물 인쇄된 A4 티켓의 QR 카메라 인식률, 가로/세로 회전 및 장시간 Wake Lock 유지
- **Canon SELPHY CP1500 (USB)**: Windows 드라이버 무음 인쇄 시 용지 크기(`Postcard` 100×148mm) 여백/가장자리 잘림, 색감, 연속 인화(약 41초/장) 안정성 및 프린터 오프라인/용지부족 드라이버 상태 반영 여부
