# 의도: 개인용 서버 런처 (Minecraft-Server-Luncher)

> 2026-11-24 인터뷰로 확정. 구현은 새 세션에서 이 문서를 기준으로 시작한다.

## 목표 (Why)
- 직접 받아 압축을 푼 **다른 모드팩 서버팩**도 MMCraft Server처럼 창 있는 앱에서 편하게 열고 싶다.
- MMCraft Server(RTF3563/MMCraft의 `src/server-launcher`)는 **다른 사람들이 MMCraft 서버를 쉽게 열도록 만든 배포용**이라 섞지 않는다. 이 앱은 **본인 혼자 쓰는 개인용**이다.

## 사용자 / 환경
- 본인 1명, 서버 전용으로 맞춰 둔 **Windows PC**
- 한 번에 **한 서버만** 켠다

## 완료 기준 (Success)
1. **서버 목록**: 서버팩 폴더 등록·삭제, 서버마다 설정 저장
2. **Java 자동 선택**: 등록한 폴더에서 로더(Forge / NeoForge / Fabric / Quilt / 바닐라 등)와 마크 버전을 알아내 맞는 Java로 실행
   - 예: 1.20.1 이하 계열 → Java 17, 1.20.5~1.21.x → Java 21, 26.x → Java 25
   - 필요한 Java가 없으면 런처가 받아 옴
   - 서버마다 Java 직접 지정도 가능
3. **메모리**: 서버마다 슬라이더로 설정
4. **예외 실행 방식**: 자동으로 알아내기 어려운 팩은 설정에서 **"시작 파일 그대로 실행"**(`run.bat`, `startserver.bat` 등) 으로 전환 가능
5. **콘솔**: 서버 출력 보기 + 명령 입력
6. **시작 / 정지** 버튼
7. **켜기 전 월드 자동 백업**: 서버 폴더 `backups`, 최근 5개 유지
8. **크래시 자동 재시작**: 비정상 종료 → 5초 뒤 재시작, **10분 안에 3번이면 멈춤 + Windows 알림**. 정지 버튼·`stop` 명령·게임 안 `/stop`은 재시작 안 함
9. **EULA**: 처음 켤 때 동의 (`eula.txt`)
10. **창 닫기**: 서버가 켜져 있으면 "정지하고 닫기" 확인
11. **언어**: 자동(컴퓨터 언어) / 한국어 / English
12. **디자인**: MMCraft 런처·서버 런처와 같은 마인크래프트 런처풍 (직접 그린 도트, 돌 타일, 도트 글꼴, 입체 버튼). Mojang 그림·로고·글꼴은 쓰지 않음, AI 티 나지 않게
13. **런처 자체 자동 업데이트**: GitHub Releases 기준

## 제약 (Constraint)
- Windows 전용
- 저장소: **RTF3563/Minecraft-Server-Luncher** (MMCraft 저장소와 별개)
- MMCraft Server의 구조(Electron + TypeScript, `manager.ts`의 시작·크래시 순서, 화면 `renderer/`, i18n)를 본떠 만든다. 코드는 이 저장소에 따로 둔다

## 하지 않을 것 (Out of scope)
- 서버팩 자동 설치·자동 업데이트 (CurseForge·Modrinth 연동 포함)
- 업데이트 공지·카운트다운·전원 킥
- 여러 서버 동시 실행
- Windows 시작 시 자동 실행
- MMCraft Server 앱에 이 기능을 합치는 것

## 미정 (구현 때 정할 것)
- 앱 이름·로고
