---
trigger: always_on
---

# Ubuntu Server Deploy Command

이 프로젝트(`codeon-photobooth`)에서 코드 수정/작업이 끝날 때마다 마지막에 우분투 서버 반영용으로 아래 명령어 블록을 항상 함께 안내한다:

```bash
cd /home/ubuntu/codeon-photobooth
git pull
cd frontend && npm run build && cd ..
./restart.sh
```
