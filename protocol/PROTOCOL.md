# 이호원의 시스템 · PC ↔ 폰 프로토콜 (v1)

PC 앱(Electron)과 폰 앱(APK)이 주고받는 메시지 규칙이다.
양쪽 코드가 이 문서를 기준으로 맞춘다.

- PC 쪽 타입 정의: `desktop/src/shared/protocol.ts`
- 폰 쪽 처리: `android/app/src/main/java/com/smsbridge/provider/conn/Protocol.kt`

## 1. 연결 경로

```
[폰 BridgeService] --ws://127.0.0.1:47000--> (adb reverse 터널) --> [PC WsServer 127.0.0.1:47000]
```

1. PC가 `adb reverse tcp:47000 tcp:47000` 으로 터널을 연다.
2. PC가 기기마다 1회용 토큰을 만들어 서비스 시작 인텐트로 넘긴다.
   `am start-foreground-service -n com.smsbridge.provider/.BridgeService --es token <토큰> --ei port 47000`
3. 폰 서비스가 `ws://127.0.0.1:47000` 에 접속해 첫 메시지로 `hello` 를 보낸다.
4. PC는 토큰이 맞으면 `welcome`, 틀리면 `error(code=bad_token)` 후 연결을 끊는다.
5. `hello` 전에 온 다른 메시지는 무시하고, 5초 안에 `hello` 가 없으면 끊는다.

**토큰은 PC(adb 셸)만 넣을 수 있다.** 서비스는 `android:permission="android.permission.DUMP"` 로 막혀 있어
셸 · 시스템만 시작할 수 있다. 폰의 다른 앱이 가짜 토큰 · 포트로 서비스를 시작해 자기 서버에 붙게 만들 수 없다.
그래서 앱 화면(StatusActivity)은 토큰을 받지 않는다. 서비스가 안 뜨면 PC는 앱 화면을 한 번 연 뒤 서비스 시작을 다시 시도한다.

PC 서버는 `127.0.0.1` 에만 열린다. 같은 망의 다른 기기는 접속할 수 없다.

## 2. 메시지 공통

- WebSocket 텍스트 프레임 하나 = JSON 객체 하나.
- 모든 메시지에 `type` 이 있다.
- 모르는 `type` 은 무시한다 (앞으로 추가될 메시지와 호환).

## 3. 메시지 목록

### 폰 → PC

| type | 필드 | 설명 |
|---|---|---|
| `hello` | `token`, `protocol`(=1), `device`, `sims`, `permissions`, `job?` | 접속 직후 1회. `job` 은 폰에 끝나지 않은 작업이 있을 때 그 상태 |
| `item.status` | `jobId`, `itemId`, `status`, `error?`, `parts?` | 번호 하나의 상태가 바뀔 때 |
| `job.state` | `jobId`, `state`, `sent`, `failed`, `total` | 작업 상태가 바뀔 때 (시작 · 일시정지 · 재개 · 취소 · 완료) |
| `pong` | `t` | `ping` 응답 |

- `device`: `{ manufacturer, model, androidVersion, sdkInt, appVersionCode, appVersionName }`
- `sims`: `[{ subId, slot, carrier, displayName }]` (READ_PHONE_STATE 가 없으면 빈 배열)
- `permissions`: `{ sendSms, readPhoneState, postNotifications }` (boolean)
- `job`: `{ jobId, state, intervalMs, items: [{ id, number, status, error? }] }`
- `status`: `queued` | `sending` | `sent` | `failed` | `cancelled`
- `state`: `running` | `paused` | `cancelled` | `done`
- `error`: `generic` | `no_service` | `null_pdu` | `radio_off` | `limit_exceeded` | `no_permission` | `timeout` | `invalid_number` | `exception:<메시지>` | `code:<숫자>`

### PC → 폰

| type | 필드 | 설명 |
|---|---|---|
| `welcome` | `protocol`(=1) | 토큰 확인 완료 |
| `job.start` | `jobId`, `items: [{ id, number, text }]`, `intervalMs`, `subId?` | 새 작업. 폰에 끝나지 않은 작업이 있으면 `error(code=job_busy)` |
| `job.pause` | `jobId` | 지금 보내는 건까지 끝내고 멈춤 |
| `job.resume` | `jobId` | 이어서 보냄 |
| `job.cancel` | `jobId` | 남은 건을 `cancelled` 로 바꾸고 끝냄 |
| `session.close` | – | PC 앱 종료. 폰 서비스가 스스로 멈춤 |
| `ping` | `t` | 10초마다. 30초 동안 아무 메시지가 없으면 양쪽 모두 끊긴 것으로 본다 |

### 양방향

| type | 필드 | 설명 |
|---|---|---|
| `error` | `code`, `message`, `jobId?` | `bad_token`, `bad_protocol`, `job_busy`, `job_unknown`, `bad_request` |

## 4. 규칙

- **본문은 PC가 완성해서 보낸다.** `{이름}` 같은 치환은 PC에서 끝내고, 폰은 받은 `text` 를 그대로 보낸다.
- **번호별 상태의 기준은 폰 DB다.** 폰이 다시 붙으면 `hello.job` 으로 현재 상태를 알려 주고, PC는 그걸로 표를 맞춘다.
- **USB가 빠지면 폰은 멈춘다.** 연결이 끊기면 폰은 진행 중인 작업을 `paused` 로 바꾼다. 다시 붙으면 PC 화면에서 "이어서 보내기"를 눌러야 재개한다.
- **발송 간격:** 폰은 한 건의 전송 결과(모든 분할 조각의 결과)를 받은 뒤 `intervalMs` 만큼 쉬고 다음 건을 보낸다.
- **분할:** 폰은 `SmsManager.divideMessage` 로 나눠 `sendMultipartTextMessage` 로 보낸다. 조각 하나라도 실패하면 그 번호는 `failed`. 조각 수는 `item.status.parts` 로 알려 준다.
- **시간 초과:** 전송 결과가 60초 안에 안 오면 그 번호는 `failed(timeout)`.
