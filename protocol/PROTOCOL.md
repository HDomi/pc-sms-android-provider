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
| `hello` | `token`, `protocol`(=1), `device`, `sims`, `permissions`, `features?`, `job?` | 접속 직후 1회. `job` 은 폰에 끝나지 않은 작업이 있을 때 그 상태 |
| `item.status` | `jobId`, `itemId`, `status`, `error?`, `parts?`, `mms?` | 번호 하나의 상태가 바뀔 때. 장문이면 `mms` 에 결과 상세 (6절) |
| `job.state` | `jobId`, `state`, `sent`, `failed`, `total` | 작업 상태가 바뀔 때 (시작 · 일시정지 · 재개 · 취소 · 완료) |
| `pong` | `t` | `ping` 응답 |
| `history.result` | `reqId`, `sources`, `items` | `history.query` 응답 (5절) |
| `inbox.result` | `reqId`, `sources`, `items` | `inbox.query` 응답 (7절) |
| `mms.status` | `reqId`, 점검 값들, `last?`, `test?` | `mms.check` 응답 (6절) |

- `device`: `{ manufacturer, model, androidVersion, sdkInt, appVersionCode, appVersionName }`
- `sims`: `[{ subId, slot, carrier, displayName }]` (READ_PHONE_STATE 가 없으면 빈 배열)
- `permissions`: `{ sendSms, readPhoneState, postNotifications, readSms? }` (boolean. `readSms` 가 없으면 문자 기록 조회를 모르는 옛 폰 앱)
- `features`: 폰 앱이 할 줄 아는 것. `mms` = 장문(LMS) 발송 · 점검, `inbox` = 받은 문자 조회(7절). 없으면 옛 폰 앱이라 PC 는 장문을 보내지 않고 안 읽은 문자를 묻지 않는다
- `job`: `{ jobId, state, intervalMs, items: [{ id, number, status, error?, kind? }] }`
- `status`: `queued` | `sending` | `sent` | `failed` | `cancelled`
- `state`: `running` | `paused` | `cancelled` | `done`
- `error`: `generic` | `no_service` | `null_pdu` | `radio_off` | `limit_exceeded` | `no_permission` | `timeout` | `invalid_number` | `exception:<메시지>` | `code:<숫자>`
  - 장문만: `mms_timeout` | `mms_unspecified` | `mms_invalid_apn` | `mms_unable_connect` | `mms_http_failure` | `mms_io_error` | `mms_retry` | `mms_configuration_error` | `mms_no_data_network` | `mms_invalid_subscription` | `mms_inactive_subscription` | `mms_data_disabled` | `mms_disabled_by_carrier` | `mms_carrier:<16진수>`(통신사 서버가 거부)

### PC → 폰

| type | 필드 | 설명 |
|---|---|---|
| `welcome` | `protocol`(=1) | 토큰 확인 완료 |
| `job.start` | `jobId`, `items: [{ id, number, text, kind?, subject? }]`, `intervalMs`, `subId?` | 새 작업. 폰에 끝나지 않은 작업이 있으면 `error(code=job_busy)`. `kind` = `sms`(기본) \| `mms`(장문), `subject` 는 장문 제목 |
| `job.pause` | `jobId` | 지금 보내는 건까지 끝내고 멈춤 |
| `job.resume` | `jobId` | 이어서 보냄 |
| `job.cancel` | `jobId` | 남은 건을 `cancelled` 로 바꾸고 끝냄 |
| `session.close` | – | PC 앱 종료. 폰 서비스가 스스로 멈춤 |
| `ping` | `t` | 10초마다. 30초 동안 아무 메시지가 없으면 양쪽 모두 끊긴 것으로 본다 |
| `history.query` | `reqId`, `numbers`, `sinceMs`, `perNumber?` | 번호별 문자 기록 조회 (5절) |
| `inbox.query` | `reqId`, `sinceMs`, `limit?`, `read?` | 받은 문자 조회 · 범위 안 읽은 · 읽은 · 모든 (7절) |
| `mms.check` | `reqId`, `subId?`, `test?: { number, text, subject? }` | 장문 점검. `test` 가 있으면 시험 발송 한 통 (6절) |

### 양방향

| type | 필드 | 설명 |
|---|---|---|
| `error` | `code`, `message`, `jobId?` | `bad_token`, `bad_protocol`, `job_busy`, `job_unknown`, `bad_request` |

## 4. 규칙

- **본문은 PC가 완성해서 보낸다.** `{이름}` 같은 치환은 PC에서 끝내고, 폰은 받은 `text` 를 그대로 보낸다.
- **번호별 상태의 기준은 폰 DB다.** 폰이 다시 붙으면 `hello.job` 으로 현재 상태를 알려 주고, PC는 그걸로 표를 맞춘다.
- **USB가 빠지면 폰은 멈춘다.** 연결이 끊기면 폰은 진행 중인 작업을 `paused` 로 바꾼다. 다시 붙으면 PC 화면에서 "이어서 보내기"를 눌러야 재개한다.
- **발송 간격:** 폰은 한 건의 전송 결과(모든 분할 조각의 결과)를 받은 뒤 `intervalMs` 만큼 쉬고 다음 건을 보낸다.
- **단문 · 장문:** PC 가 받는 사람마다 완성한 본문으로 정한다. 90바이트(영문 · 숫자 1, 그 밖 2)를 넘거나 안드로이드가 두 통 이상으로 나눌 글이면 `kind=mms`(장문 LMS), 아니면 `sms`. 장문은 2,000바이트까지.
- **분할:** 단문은 `SmsManager.divideMessage` 로 나눠 `sendMultipartTextMessage` 로 보낸다(위 규칙 때문에 보통 한 통). 조각 하나라도 실패하면 그 번호는 `failed`. 조각 수는 `item.status.parts` 로 알려 준다.
- **시간 초과:** 단문은 전송 결과가 60초, 장문은 120초 안에 안 오면 그 번호는 `failed(timeout | mms_timeout)`.
- **장문 자동 일시정지:** PC 는 장문이 3건 연속 실패하면 `job.pause` 를 보낸다 (데이터망 문제 · 통신사 한도 · 스팸 차단 의심).

## 5. 문자 기록 조회 (`history.query` → `history.result`)

입금 완료 안내처럼 "이 번호와 문자를 주고받은 적이 있는지"를 보내기 전에 확인하는 기능이다.
판정(입금 문구가 있는지 등)은 PC 가 한다. 폰은 기록만 모아서 돌려준다.

- `history.query`: `numbers` 는 PC 가 정규화한 번호(`01012345678`). `sinceMs` 이후(밀리초, 0 이면 전체)의 기록만 본다.
  `perNumber`(기본 5, 최대 20)는 번호마다 돌려줄 최근 문자 수다.
- `history.result`:
  - `sources`: `{ sms, mms, rcs }` 각각 `{ state, count, detail? }`
    - `state`: `ok` | `no_permission` | `unavailable`(이 폰에 그 저장소가 없음) | `error`
    - `sms` = 일반 문자, `mms` = 장문(LMS) · 사진 문자, `rcs` = 채팅+ (삼성 `content://im/chat`)
    - `count`: 그 저장소에서 기간 안에 읽은 문자 수. `rcs.detail` 에는 읽은 칸 이름을 적어 실기기 확인에 쓴다
  - `items`: 요청한 번호마다 하나 `{ number, total, inbound, outbound, lastAt?, messages: [{ at, dir, kind, body }] }`
    - `dir`: `in`(받음) | `out`(보냄), `kind`: `sms` | `mms` | `rcs`, `messages` 는 최신순
- 폰 앱은 읽기 권한(READ_SMS)만 쓴다. 기본 문자 앱이 아니어도 읽을 수 있고, PC 가 adb 로 권한을 준다.
- 조회는 발송 큐와 다른 스레드에서 돈다. 발송 중에도 조회할 수 있다.
- 옛 폰 앱은 `history.query` 를 모르는 메시지로 무시한다. PC 는 60초 안에 답이 없으면 실패로 본다.

## 6. 장문(LMS) 발송 · 점검 (`mms.check` → `mms.status`)

장문은 단문 여러 통으로 나누지 않고 MMS(글자만) 한 통으로 보낸다.

- **보내는 방법:** 폰 앱이 m-send-req PDU(multipart/related: smil + UTF-8 text/plain)를 직접 만들어 앱 캐시에 쓰고,
  `MmsFileProvider`(외부 비공개, 읽기 권한만 잠깐 부여)로 `SmsManager.sendMultimediaMessage` 에 넘긴다. 기본 문자 앱이 아니어도 `SEND_SMS` 로 보낼 수 있다.
- **결과는 세 겹으로 본다:**
  1. 폰 전송 결과 코드(sentIntent resultCode) → `mms_*` 오류
  2. 통신사 MMS 서버 답(m-send-conf 의 Response-Status) → `0x80` 이 아니면 `mms_carrier:<16진수>` 로 실패 처리
  3. 보낸 문자함 기록 → 보낸 뒤 몇 초 안에 `content://mms`(msg_box 2 · 4)에 그 번호로 간 장문이 생겼는지
- 장문 `item.status.mms` · `mms.status.last` · `mms.status.test`: `{ ok, at, number, error?, carrier?, http?, recorded? }`
  - `carrier`: 통신사 답(16진수, `80` = 접수). 없으면 답을 못 받음(제조사 · 버전에 따라 안 줄 수 있다)
  - `recorded`: 보낸 문자함에 남았는지. 없으면 확인 못 함(READ_SMS 없음 등)
- `mms.status` 점검 값: `subId?`, `airplane`, `mobileData?`(없으면 `mobileDataError`), `wifi?`, `mmsEnabled?`, `maxSize?`(통신사 설정),
  `defaultSmsApp?`, `smsSentToday?`, `mmsSentToday?`(오늘 0시 이후 이 폰 보낸 문자함 수)
- 장문은 모바일 데이터망으로 나간다. 모바일 데이터가 꺼져 있으면 와이파이가 있어도 실패할 수 있어 PC 화면이 빨간 경고를 띄운다.
- 시험 발송(`test`)은 발송 큐 밖에서 한 통 보낸다. 작업이 도는 중이면 폰은 보내지 않고 `test.error = job_running` 으로 답한다. PC 는 3분까지 기다린다.
- 옛 폰 앱(`features` 에 `mms` 없음)에는 PC 가 장문 작업 · 점검을 보내지 않고 "폰 앱 다시 설치"를 안내한다.

## 7. 받은 문자 조회 (`inbox.query` → `inbox.result`)

PC 의 "받은 문자 정리"가 쓴다. 폰은 받은 문자 중 범위에 맞는 것을 모아 돌려주고, 번호별 묶기 · AI(Gemini) 정리 · 처리 완료(숨김)는 PC 가 한다.

- `inbox.query`: `sinceMs` 이후(밀리초, 0 이면 전체) 받은 문자만. `limit`(기본 200, 최대 500)개까지 최신순.
  `read`: `unread`(기본, 안 읽은 문자) | `read`(읽은 문자) | `all`(모두). 모르는 값은 `unread`.
- `inbox.result`:
  - `read`: 폰이 실제로 쓴 범위. 없으면 범위를 모르는 옛 폰 앱(안 읽은 문자만 줌) → PC 는 다른 범위를 물었으면 실패로 본다
  - `sources`: 5절과 같은 `{ sms, mms, rcs }` 각각 `{ state, count, detail? }`. `count` 는 범위에 맞아 읽어 온 문자 수
  - `contacts`: 연락처 이름 찾기 결과 `ok` | `no_permission`(READ_CONTACTS 없음) | `error`
  - `items`: `[{ id, number, at, kind, body, read, name? }]` 최신순. `read` 는 폰에서 읽음 표시가 된 문자, `name` 은 폰 연락처에 저장된 이름
    - `id`: `sms:<_id>` · `mms:<_id>` · `rcs:<_id>`. 폰 안에서만 겹치지 않는다. PC 는 처리 완료한 id 를 기억해 목록에서 뺀다
    - `number`: 보낸 사람. 5절과 같은 규칙으로 정규화(`01012345678`)
    - `body`: 1,000자까지. 장문에 글이 없으면 `(사진 · 첨부 문자)`
- "읽지 않음"은 문자 저장소의 `read = 0` 이다 (일반 `type = 1`, 장문 `msg_box = 1`, 채팅+ 는 방향 · 읽음 칸을 이름으로 찾고, 읽음 칸이 없으면 `all` 일 때만 읽고 아니면 `state=error`).
  폰 문자 앱에서 그 대화를 열면 읽음이 된다. 폰 앱은 기본 문자 앱이 아니라서 읽음 표시를 바꾸지 않는다.
- 조회는 발송 큐와 다른 스레드에서 돈다. 옛 폰 앱(`features` 에 `inbox` 없음)에는 PC 가 묻지 않는다.
- 이름은 `READ_CONTACTS`(PC 가 adb 로 허용)로 읽기만 한다. 이름도 AI 에는 보내지 않는다.
- AI 정리는 PC 에서만 한다. PC 는 전화번호를 Gemini 에 보내지 않고 `#1` · `#2` 로 바꾸며, 본문 속 전화번호 · 긴 숫자도 가린다.
