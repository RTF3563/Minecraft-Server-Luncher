# Furnace — 개인용 서버팩 런처

받아서 압축을 푼 마인크래프트 **서버팩 폴더**를 등록해 두고, 창 있는 앱에서 켜고 끄는 Windows용 런처입니다.
MMCraft Server(RTF3563/MMCraft의 `src/server-launcher`)를 본떠 만들었지만 코드는 따로입니다. 의도는 [`docs/intent/server-launcher.md`](docs/intent/server-launcher.md).

## 하는 일
- **서버 목록**: 폴더 등록(버튼 또는 끌어다 놓기)·목록에서 삭제(폴더는 그대로), 서버마다 설정 저장
- **자동 감지**: 폴더를 보고 로더와 마크 버전을 알아냄
  | 로더 | 보는 곳 | 실행 |
  |---|---|---|
  | NeoForge | `libraries/net/neoforged/neoforge/<버전>/win_args.txt` | `java @…/win_args.txt nogui` |
  | Forge 1.17+ (NeoForge 1.20.1 포함) | `libraries/net/(minecraftforge\|neoforged)/forge/<mc>-<버전>/win_args.txt` | 〃 |
  | Forge 1.20.3+ shim / 1.16.5 이하 | `forge-<mc>-<버전>(-shim\|-universal).jar` | `java -jar` |
  | Fabric · Quilt | `fabric-server-launch.jar` 등 + `server.jar` 안의 `version.json` | `java -jar` |
  | Paper · Purpur 등 | `paper-<mc>-<빌드>.jar` | `java -jar` |
  | 바닐라 | `server.jar` 안의 `version.json` | `java -jar` |
- **Java 자동 선택**: ~1.16.5 → 8 / 1.17~1.20.4 → 17 / 1.20.5~1.21.x → 21 / 26.x → 25 (jar에 적힌 값이 있으면 그것)
  - 컴퓨터에 깔린 Java(Program Files의 배포판, JAVA_HOME, 마인크래프트 런처·MMCraft 런타임)에서 **버전이 정확히 맞는 것**을 씀
  - 없으면 Eclipse Temurin JRE를 받아 `%APPDATA%\Furnace\runtime\java-<버전>`에 둠
  - 서버마다 Java를 직접 고를 수도 있음 (`java.exe 찾아보기`)
- **메모리**: 서버마다 슬라이더. `user_jvm_args.txt`의 다른 옵션은 같이 씀(메모리 줄만 무시)
- **시작 파일 그대로 실행**: 자동으로 알아내기 어려운 팩은 `run.bat`·`startserver.bat` 등을 그대로 실행 (고른 Java는 `JAVA_HOME`·`PATH`로 넘겨 줌, 끝의 `pause`는 자동으로 넘김)
- **콘솔**: 서버 출력 + 명령 입력(↑↓로 이전 명령), 접속자 목록
- **켜기 전 월드 백업**: 직접 시작할 때마다 `서버 폴더\backups\<시각>`, 최근 5개 유지 (크래시 재시작 때는 멀쩡한 백업이 밀려나지 않게 백업 안 함)
  - 서버 설정에서 **보관 개수(1~20개)**와 **백업 위치**(다른 드라이브 등)를 서버마다 바꿀 수 있음
  - 복사 전에 **남은 공간을 확인**: 모자라면 **가장 오래된 백업부터 필요한 만큼만 지우고** 새로 저장 (지운 백업은 알림으로 알려 줌). 예전 백업을 다 지워도 모자랄 때만 아무것도 지우지 않고 필요한 공간·남은 공간을 알려 주며 켜지 않음
  - 실패하다 남은 `<시각>.part` 폴더는 다음 백업 때 정리
- **오류 원인 안내**: 실패 알림 아래 `↳` 줄에 원인과 해결 방법을 같이 표시 (`launcher.log`에도 기록)
  - 파일: 공간 부족 · 파일 잠김(OneDrive 동기화 구분) · 권한 · 경로 없음/너무 김 · 디스크 오류
  - 네트워크(Java 받기): 인터넷 연결 · 인증서 · HTTP 오류 · 깨진 파일
  - 서버 크래시(마지막 로그로 추측): 포트 사용 중 · 메모리 부족/설정 · Java 버전 · 클라이언트 전용 모드 · 모드 의존성 · 모드 충돌(Mixin) · 중복 모드 · 월드 손상 · 워치독(심한 렉) · 크래시 리포트 위치
  - 서버 폴더가 OneDrive 안에 있으면 서버 정보에 주의 표시
- **크래시 자동 재시작**: 5초 뒤 재시작, 10분 안에 3번이면 멈추고 Windows 알림. 정지 버튼·`stop`·게임 안 `/stop`은 재시작 안 함
- **EULA**: 서버마다 처음 켤 때 동의 → `eula.txt`
- **한 번에 한 서버**: 켜져 있는 동안 다른 서버는 고를 수 없음
- **창 닫기**: 켜져 있으면 "정지하고 닫기" 확인
- **언어**: 자동 / 한국어 / English (왼쪽 아래 버튼)
- **자체 업데이트**: GitHub Releases를 1시간마다 확인해 받아 두고, 닫을 때 설치 (또는 배너의 "지금 설치")

## 개발
```bash
npm install
npm test            # 빌드 + 자동 테스트 (감지·Java·백업·서버 관리)
npm start           # 개발용 실행
npm run dist:win    # 설치 파일 (release/)
python scripts/make-icon.py   # 로고(build/icon.png) 다시 그리기
```

## 배포
`package.json`의 `version`을 올려 `main`에 push하면 GitHub Actions가 `Furnace-Setup-x.y.z.exe`를 Releases에 올립니다.
설치된 런처는 이 Releases를 보고 스스로 업데이트합니다. **저장소가 비공개면 설치된 런처가 Releases를 읽지 못하므로 자체 업데이트를 쓰려면 저장소를 공개로 두어야 합니다.**

## 알아 둘 점
- 시작 파일 안에서 서버를 계속 다시 켜는 반복(`restart` 루프)이 있으면 정지가 늦을 수 있습니다 (60초 뒤 강제 종료). 그런 팩은 자동 실행이 낫습니다.
- `ServerStarterJar` 방식 팩(`startserver.bat` + `variables.txt`)은 처음엔 "시작 파일 그대로"로 한 번 켜서 설치되게 한 뒤, 설정에서 **다시 살펴보기**로 로더가 감지되면 실행 방식을 **자동**으로 바꿀 수 있습니다.

## 글꼴·그림
- Galmuri11 (SIL OFL 1.1), Pretendard (SIL OFL 1.1) — `src/renderer/fonts`
- 로고·돌 타일·풍경은 직접 그린 도트 (Mojang 그림·로고·글꼴 사용 안 함)
