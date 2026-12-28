# pc-sms-android-provider (이호원의 시스템)
호원이꺼

USB 케이블로 연결한 **안드로이드 폰**으로, PC 화면에서 입력한 번호 목록에 문자를 일괄 전송한다.

```
[PC 앱 (Electron)]  ── adb(USB) ──▶  폰에 앱 설치 · 권한 · 터널 · 실행 (자동)
       ▲                                    │
       └──── ws://127.0.0.1:47000 ◀─────────┘  (adb reverse 터널, 폰 앱이 PC 로 접속)
```

사용자가 폰에서 할 일은 **USB 디버깅 켜기 + "이 컴퓨터 허용" 한 번**뿐이다.
배포는 PC 앱 설치 파일 하나(dmg / exe)이고, 그 안에 adb 와 폰 앱(APK)이 들어 있다.

PC 앱은 위쪽 탭으로 나뉜다.

| 탭 | 하는 일 |
|---|---|
| 문자 | 폰 연결 · 받는 사람 · 문자 내용 · 전송 |
| 좌석 이미지 | 세종문화회관 대극장 예매 화면 캡처를 읽어 좌석을 체크하고, 남는 좌석을 계산해 보고용 JPG 로 저장 (폰 필요 없음) |

## 폴더

| 경로 | 내용 |
|---|---|
| `protocol/PROTOCOL.md` | PC ↔ 폰 메시지 규칙 (양쪽 코드의 기준) |
| `desktop/` | PC 앱. Electron + React + TypeScript |
| `android/` | 폰 앱. Kotlin, 화면 1개 + 포그라운드 서비스 |

## 개발

필요한 것: Node 22+, JDK 17+, Android SDK (platform 35)

```bash
# 1) 폰 앱 빌드 → desktop/resources/bridge.apk
cd desktop
npm install
npm run apk                 # android/ 에서 gradlew assembleRelease 후 복사

# 2) PC 앱 실행
npm run dev                 # 개발 (화면 핫리로드)
npm start                   # 빌드 후 실행
```

개발 중 adb 는 `desktop/resources/platform-tools/<os>/` → `ANDROID_HOME` → 기본 SDK 위치 → PATH 순으로 찾는다.

### 검사

```bash
cd desktop
npm run typecheck
npm test                    # 단위 테스트 + 가짜 adb · 가짜 폰으로 전체 흐름 테스트
npm run smoke               # 화면 없이 Electron 을 띄워 main · preload · 화면 연결 확인

cd ../android
./gradlew lintRelease
```

## 릴리즈 (GitHub 에서 dmg · exe 받기)

배포 파일은 GitHub Actions(`.github/workflows/release.yml`)가 만들어 **GitHub Releases** 에 올린다.

1. `desktop/package.json` 의 `version` 을 올린다 (예: `0.2.0`). **버전은 여기 한 곳만 고친다.**
   폰 앱 버전도 여기서 계산된다: `versionCode = major × 10000 + minor × 100 + patch` (0.2.0 → 200).
   PC 앱은 폰에 깔린 versionCode 가 더 낮으면 USB 연결 때 자동으로 업데이트한다.
2. 커밋하고 같은 버전의 태그를 push 한다.
   ```bash
   git tag v0.2.0
   git push origin main v0.2.0
   ```
3. Actions 가 끝나면 Releases 의 `v0.2.0` 에 파일이 올라온다.

| 파일 | 대상 |
|---|---|
| `SMS-Bridge-<버전>-arm64.dmg` | 맥 (Apple Silicon) |
| `SMS-Bridge-<버전>-x64.dmg` | 맥 (Intel) |
| `SMS-Bridge-Setup-<버전>.exe` | 윈도우 설치형 |
| `SMS-Bridge-<버전>-portable.exe` | 윈도우 설치 없이 실행 |
| `SMS-Bridge-Android-<버전>.apk` | 폰 앱 (보통은 PC 앱이 자동 설치하므로 필요 없음) |

- 태그와 `package.json` 버전이 다르면 워크플로가 실패한다.
- `latest.yml` · `*.exe.blockmap` 은 윈도우 자동 업데이트가 읽는 파일이다. 릴리즈에서 지우면 안 된다.
- 이미 있는 태그를 다시 빌드하려면 Actions → release → "Run workflow" 에 태그를 넣는다 (파일을 덮어쓴다).
- 앱에 보이는 이름은 "이호원의 시스템"이고, 파일 이름은 GitHub 이 한글 파일명을 깨뜨리므로 영문(`SMS-Bridge-…`)으로 둔다.

## 자동 업데이트

설치된 PC 앱은 시작 10초 뒤, 그리고 4시간마다 GitHub 의 최신 릴리즈를 확인한다. 상단 오른쪽에 상태가 보인다.

| PC | 동작 |
|---|---|
| 윈도우 설치형 | 새 버전을 백그라운드로 미리 받아 둔다 → 상단 **"v◯ 업데이트"** 버튼 → 앱 종료 → 설치 진행 창 → 끝나면 앱이 **자동으로 다시 열림**. 버튼을 누르지 않고 그냥 종료해도 다음 실행 전에 설치된다 |
| 맥 | 새 dmg 를 '다운로드' 폴더에 받아 둔다 → **"설치 파일 열기"** → dmg 창이 열리고 앱이 종료됨 → 앱을 '응용 프로그램'으로 끌어 놓아 바꾼다 |
| 윈도우 포터블 | 새 portable exe 를 '다운로드' 폴더에 받고, 누르면 파일 위치를 열어 준다 |

- 맥이 자동 교체가 안 되는 이유: macOS 는 **코드 서명(Apple 개발자 인증서)이 된 앱만** 스스로 업데이트할 수 있다. 인증서가 생기면 윈도우처럼 바꿀 수 있다.
- 문자를 보내는 중에는 업데이트를 막는다 (일시정지하거나 끝난 뒤 가능). 폰에 남은 작업은 업데이트 뒤 다시 연결하면 이어받는다.
- 업데이트 저장소는 `desktop/package.json` 의 `build.publish` (현재 `HDomi/pc-sms-android-provider`).
  **비공개 저장소면 로그인 없이 릴리즈 파일을 받을 수 없어 자동 업데이트와 다운로드가 모두 안 된다.**
  저장소를 공개로 바꾸거나, 릴리즈만 올릴 공개 저장소를 따로 만들어 `build.publish` 와 워크플로의 업로드 대상을 그쪽으로 바꾼다.

## 앱 이름

화면 · 창 제목 · 폰 앱 · 윈도우 바로가기 이름은 **"이호원의 시스템"**.
맥은 Finder · Dock 에 "이호원의 시스템"으로 보이지만, 앱 파일 이름(`SMS Bridge.app`)과 내부 이름은 영문이다.
맥 Electron 은 내부 이름(CFBundleName)으로 보조 프로그램(Helper)을 찾는데, 한글이면 실행하자마자 종료되기 때문이다.

## 서명 키

폰 앱(APK)은 **처음 배포한 키로 계속** 서명해야 한다. 키가 바뀌면 폰에서 업데이트 설치가 서명 불일치로 실패하고,
앱을 지웠다 다시 깔아야 한다. 키 파일과 비밀번호는 따로 백업한다.

키가 없다면 한 번만 만든다 (JDK 의 keytool):

```bash
keytool -genkeypair -v -keystore android/keystore/release.jks -alias smsbridge \
  -keyalg RSA -keysize 2048 -validity 36500
```

### GitHub Actions (릴리즈용)

저장소 Settings → Secrets and variables → Actions → New repository secret

| 이름 | 값 |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | 키 파일을 base64 로 바꾼 값 · 맥: `base64 -i android/keystore/release.jks \| pbcopy` |
| `ANDROID_KEYSTORE_PASSWORD` | 키스토어 비밀번호 |
| `ANDROID_KEY_ALIAS` | 키 별칭 (위 예시는 `smsbridge`) |
| `ANDROID_KEY_PASSWORD` | 키 비밀번호 (키스토어 비밀번호와 같으면 생략 가능) |

릴리즈 워크플로는 키가 없거나 APK 가 디버그 키로 서명되면 **실패**한다 (디버그 서명 APK 가 배포되는 일을 막음).

### 로컬 (내 PC 에서 서명 APK 만들 때)

`android/keystore.properties.example` 을 `android/keystore.properties` 로 복사해 값을 채운다.
키 파일은 `android/keystore/release.jks` 에 둔다. 둘 다 `.gitignore` 에 있어 커밋되지 않는다.
없으면 로컬 빌드는 디버그 키로 서명된다 (개발 · 테스트용).

## 배포 파일을 로컬에서 만들기

```bash
cd desktop
npm run apk

# 맥 (dmg: arm64 · x64)
npm run platform-tools:mac  # 구글 공식 platform-tools 에서 adb 만 받아 둠
npm run dist:mac            # → release/SMS-Bridge-<버전>-arm64.dmg, -x64.dmg

# 윈도우 (x64 설치형 + 포터블). 맥에서도 만들 수 있다.
npm run platform-tools:win
npm run dist:win            # → release/SMS-Bridge-Setup-<버전>.exe, SMS-Bridge-<버전>-portable.exe
```

- 코드 서명 안 한 dmg / exe 라 처음 열 때 경고가 뜬다 (맥: 우클릭 → 열기, 윈도우: 추가 정보 → 실행).

## 좌석 이미지 탭

- 코드: 계산 · 캡처 읽기는 `desktop/src/shared/seat/`, 화면은 `desktop/src/renderer/seat/`, 파일 저장은 `desktop/src/main/seat/`.
- 작업(회차 · 체크 · 색)은 앱 사용자 데이터 폴더의 `seat-plan.json` 에 자동 저장한다. 앱을 업데이트해도 남는다.
  파일이 깨져 있으면 `seat-plan.broken-<시각>.json` 으로 옮겨 두고 새로 시작한다.
- "작업 파일 저장 · 열기"는 다른 PC 로 옮기거나 백업할 때 쓴다. 브라우저용 HTML 판의 작업 파일도 열린다(앱에서 저장한 파일을 HTML 판에서 열 수는 없다).
- 좌석 위치는 `shared/seat/layout.json` 에 있다. **순서가 저장 형식이므로 바꾸면 기존 작업 파일을 못 읽는다.**
- 등급(이름 · 색 · 추가 · 삭제)은 모든 회차가 함께 쓴다. 캡처에서 읽은 등급은 이름을 바꿔도 이어지는 id(`V` `R` `S` `A` `B`)로 들어온다.
- 캡처는 1~3층이 모두 보여야 읽는다. 다른 공연장이나 바뀐 배치도는 읽지 못한다.

## 환경 변수 (선택)

| 이름 | 기본값 | 설명 |
|---|---|---|
| `SMS_BRIDGE_PORT` | 47000 | PC 연결 서버 포트 (폰 쪽 터널 포트도 같음) |
| `SMS_BRIDGE_ADB_PORT` | 5137 | 우리 adb 서버 포트. 다른 adb(5037)와 서로 죽이지 않도록 따로 씀 |
| `SMS_BRIDGE_ADB` | – | 쓸 adb 경로를 직접 지정 |
| `ADB_LIBUSB` | 맥에서 1 | 최신 macOS 에서 adb 기본 USB 방식이 멈추는 문제를 피함. `0` 이면 끔 |

## 알아둘 것

- **Play 스토어 배포 불가:** 기본 문자 앱이 아닌 앱의 SEND_SMS 는 Google 정책상 승인되지 않는다. PC 앱이 adb 로 직접 설치한다.
- **발송 한도:** 안드로이드 자체 한도(30분 30건 확인 창)는 PC 앱이 adb 로 풀어 준다. 통신사 하루 한도 · 스팸 차단은 그대로이므로 간격(3~10초)을 두고 나눠 보낸다.
- **장문(LMS):** 90바이트(한글 약 45자)를 넘으면 자동으로 장문(MMS 글자만) 한 통으로 보내고, 다시 줄면 단문으로 돌아온다 (전환될 때 화면에 알림). 최대 2,000바이트.
  장문은 모바일 데이터망으로 나가므로 폰의 모바일 데이터가 켜져 있어야 한다. 전송 칸의 "장문 점검"에서 데이터 · 통신사 MMS 설정 · 결과 코드 · 보낸 문자함 기록 · 오늘 보낸 수를 보고, "시험 발송"으로 한 통 보내 확인한다.
  보내는 중 장문이 3건 연속 실패하면(통신사 한도 · 스팸 차단 의심) 자동으로 일시정지한다.
- **광고 문자:** "(광고)" 표기, 무료 수신거부 방법을 넣어야 한다 (정보통신망법).
- **윈도우 USB 드라이버:** 삼성 폰은 Samsung USB Driver, 픽셀은 Google USB Driver 가 있어야 adb 가 폰을 본다.
