// protocol/PROTOCOL.md 의 TypeScript 정의. 폰 쪽은 android/.../conn/Protocol.kt 가 같은 규칙을 따른다.

export const PROTOCOL_VERSION = 1;
export const DEFAULT_BRIDGE_PORT = 47000;
export const ANDROID_PACKAGE = 'com.smsbridge.provider';

/** 문자 종류. sms = 단문(90바이트 이하 한 통), mms = 장문(LMS, MMS 로 한 통) */
export type MessageKind = 'sms' | 'mms';

export type ItemStatus = 'queued' | 'sending' | 'sent' | 'failed' | 'cancelled';
export type PhoneJobState = 'running' | 'paused' | 'cancelled' | 'done';

export interface DeviceInfo {
  manufacturer: string;
  model: string;
  androidVersion: string;
  sdkInt: number;
  appVersionCode: number;
  appVersionName: string;
}

export interface SimInfo {
  subId: number;
  slot: number;
  carrier: string;
  displayName: string;
}

export interface PhonePermissions {
  sendSms: boolean;
  readPhoneState: boolean;
  postNotifications: boolean;
  /** 문자 기록 읽기. 없으면(undefined) 문자 기록 조회를 모르는 옛 폰 앱 */
  readSms?: boolean;
}

export interface PhoneJobSnapshot {
  jobId: string;
  state: PhoneJobState;
  intervalMs: number;
  items: { id: string; number: string; status: ItemStatus; error?: string; kind?: MessageKind }[];
}

/** 장문 한 통의 전송 결과 (폰 MmsSender.Result) */
export interface MmsSendResult {
  ok: boolean;
  at: number;
  number: string;
  error?: string;
  /** 통신사 MMS 서버 답(Response-Status, 16진수). "80" = 접수. 없으면 답을 못 받음 */
  carrier?: string;
  http?: number;
  /** 폰 보낸 문자함에 남았는지. 없으면 확인 못 함 */
  recorded?: boolean;
}

// 폰 → PC
export interface HelloMsg {
  type: 'hello';
  token: string;
  protocol: number;
  device: DeviceInfo;
  sims: SimInfo[];
  permissions: PhonePermissions;
  /** 폰 앱이 할 줄 아는 것. 'mms' = 장문(LMS) 발송 · 점검, 'inbox' = 안 읽은 문자 조회. 없으면 옛 폰 앱 */
  features?: string[];
  job?: PhoneJobSnapshot | null;
}
export interface ItemStatusMsg {
  type: 'item.status';
  jobId: string;
  itemId: string;
  status: ItemStatus;
  error?: string;
  parts?: number;
  /** 장문이면 결과 상세 */
  mms?: MmsSendResult;
}
export interface JobStateMsg {
  type: 'job.state';
  jobId: string;
  state: PhoneJobState;
  sent: number;
  failed: number;
  total: number;
}
export interface PongMsg { type: 'pong'; t: number }

// ---- 문자 기록 조회 (PROTOCOL.md 5절) ----
export type HistorySourceKey = 'sms' | 'mms' | 'rcs';
export type HistorySourceState = 'ok' | 'no_permission' | 'unavailable' | 'error';
export interface HistorySource {
  state: HistorySourceState;
  count: number;
  detail?: string;
}
export interface HistoryMessage {
  at: number;
  dir: 'in' | 'out';
  kind: HistorySourceKey;
  body: string;
}
export interface HistoryItem {
  number: string;
  total: number;
  inbound: number;
  outbound: number;
  lastAt?: number;
  /** 최신순 */
  messages: HistoryMessage[];
}
// ---- 장문(LMS) 점검 (PROTOCOL.md 6절) ----
export interface MmsStatusMsg {
  type: 'mms.status';
  reqId: string;
  subId?: number;
  airplane?: boolean;
  /** 모바일 데이터 켜짐. 없으면 확인 못 함(mobileDataError) */
  mobileData?: boolean;
  mobileDataError?: string;
  wifi?: boolean;
  /** 통신사 설정상 MMS 사용 가능 */
  mmsEnabled?: boolean;
  maxSize?: number;
  defaultSmsApp?: string;
  smsSentToday?: number;
  mmsSentToday?: number;
  /** 이번 폰 앱 실행 중 마지막으로 보낸 장문 */
  last?: MmsSendResult;
  /** 이번 점검에서 보낸 시험 발송 */
  test?: MmsSendResult;
}

// ---- 받은 문자 조회 (PROTOCOL.md 7절) ----
/** 조회 범위: 안 읽은 문자 · 읽은 문자 · 모든 문자 */
export type InboxScope = 'unread' | 'read' | 'all';
export interface InboxMessage {
  /** 저장소:번호 (sms:123 · mms:45 · rcs:6). 폰 안에서만 겹치지 않는다 */
  id: string;
  /** 보낸 사람 (PC 와 같은 정규화: 01012345678) */
  number: string;
  at: number;
  kind: HistorySourceKey;
  body: string;
  /** 폰에서 읽음 표시가 된 문자. 옛 폰 앱은 보내지 않는다(= 안 읽음) */
  read?: boolean;
  /** 폰 연락처에 저장된 이름 (없으면 생략) */
  name?: string;
}
export interface InboxResultMsg {
  type: 'inbox.result';
  reqId: string;
  /** 폰이 실제로 쓴 범위. 없으면 범위를 모르는 옛 폰 앱(안 읽은 문자만) */
  read?: InboxScope;
  /** 연락처 이름 찾기: ok | no_permission | error. 없으면 이름을 모르는 옛 폰 앱 */
  contacts?: 'ok' | 'no_permission' | 'error';
  sources: Record<HistorySourceKey, HistorySource>;
  /** 최신순 */
  items: InboxMessage[];
}

export interface HistoryResultMsg {
  type: 'history.result';
  reqId: string;
  sources: Record<HistorySourceKey, HistorySource>;
  items: HistoryItem[];
}

// PC → 폰
export interface WelcomeMsg { type: 'welcome'; protocol: number }
export interface JobStartMsg {
  type: 'job.start';
  jobId: string;
  items: { id: string; number: string; text: string; kind?: MessageKind; subject?: string }[];
  intervalMs: number;
  subId?: number;
}
export interface JobControlMsg { type: 'job.pause' | 'job.resume' | 'job.cancel'; jobId: string }
export interface SessionCloseMsg { type: 'session.close' }
export interface PingMsg { type: 'ping'; t: number }
export interface MmsCheckMsg {
  type: 'mms.check';
  reqId: string;
  subId?: number;
  /** 있으면 이 번호로 장문 한 통을 시험 발송하고 결과를 test 에 담는다 */
  test?: { number: string; text: string; subject?: string };
}
export interface HistoryQueryMsg {
  type: 'history.query';
  reqId: string;
  numbers: string[];
  /** 이 시각(밀리초) 이후 기록만. 0 이면 전체 */
  sinceMs: number;
  perNumber?: number;
}

export interface InboxQueryMsg {
  type: 'inbox.query';
  reqId: string;
  /** 이 시각(밀리초) 이후 받은 문자만. 0 이면 전체 */
  sinceMs: number;
  /** 최대 개수 (기본 200, 최대 500) */
  limit?: number;
  /** 범위 (기본 unread) */
  read?: InboxScope;
}

// 양방향
export type ErrorCode = 'bad_token' | 'bad_protocol' | 'job_busy' | 'job_unknown' | 'bad_request';
export interface ErrorMsg { type: 'error'; code: ErrorCode | string; message: string; jobId?: string }

export type PhoneToPc = HelloMsg | ItemStatusMsg | JobStateMsg | PongMsg | HistoryResultMsg | InboxResultMsg | MmsStatusMsg | ErrorMsg;
export type PcToPhone = WelcomeMsg | JobStartMsg | JobControlMsg | SessionCloseMsg | PingMsg | HistoryQueryMsg | InboxQueryMsg | MmsCheckMsg | ErrorMsg;

/** 폰이 보낸 error 코드를 사람이 읽는 말로 바꾼다. */
export function describeSendError(code?: string): string {
  if (!code) return '';
  const map: Record<string, string> = {
    generic: '전송 실패 (통신사 또는 단말 오류)',
    no_service: '서비스 지역 아님 (신호 없음)',
    null_pdu: '메시지 생성 실패',
    radio_off: '비행기 모드 또는 모뎀 꺼짐',
    limit_exceeded: '안드로이드 발송 한도 초과',
    no_permission: '문자 전송 권한 없음',
    timeout: '60초 안에 전송 결과가 오지 않음',
    invalid_number: '번호 형식 오류',
    no_sim: '사용할 수 있는 SIM 없음',
    interrupted: '폰 앱이 전송 중에 꺼짐 (나갔는지 알 수 없음)',
    job_running: '보내는 중인 작업이 있어 시험 발송을 하지 않음',
    // 장문(MMS) — 폰의 전송 결과 코드
    mms_timeout: '장문: 2분 안에 전송 결과가 오지 않음 (데이터망 연결 지연)',
    mms_unspecified: '장문: 알 수 없는 전송 실패',
    mms_invalid_apn: '장문: MMS 접속 설정(APN) 오류',
    mms_unable_connect: '장문: 통신사 MMS 서버에 연결 못 함',
    mms_http_failure: '장문: 통신사 MMS 서버가 거부 (HTTP 오류)',
    mms_io_error: '장문: 전송 중 통신 오류',
    mms_retry: '장문: 일시 실패 (잠시 뒤 다시 보내기)',
    mms_configuration_error: '장문: 통신사 MMS 설정을 읽지 못함',
    mms_no_data_network: '장문: 모바일 데이터망 없음 (데이터 꺼짐 · 신호 약함)',
    mms_invalid_subscription: '장문: SIM 정보 오류',
    mms_inactive_subscription: '장문: 사용 중이 아닌 SIM',
    mms_data_disabled: '장문: 모바일 데이터가 꺼져 있음',
    mms_disabled_by_carrier: '장문: 통신사가 MMS 를 막아 둠',
  };
  if (map[code]) return map[code];
  if (code.startsWith('mms_carrier:')) return `장문: ${describeCarrierStatus(code.slice(12))}`;
  if (code.startsWith('exception:')) return `폰 앱 오류: ${code.slice(10)}`;
  if (code.startsWith('code:')) return `전송 실패 (오류 코드 ${code.slice(5)})`;
  return code;
}

/**
 * 통신사 MMS 서버 답(X-Mms-Response-Status, 16진수 문자열)을 사람이 읽는 말로.
 * 0x80 접수 · 0xC0~0xDF 일시 거부 · 0xE0~ 영구 거부 (OMA MMS 1.2 · 옛 코드 0x81~0x88 포함)
 */
export function describeCarrierStatus(hex?: string): string {
  if (!hex) return '통신사 응답 없음';
  const v = parseInt(hex, 16);
  if (Number.isNaN(v)) return `통신사 응답 ${hex}`;
  const map: Record<number, string> = {
    0x80: '통신사 접수',
    0x82: '통신사 서비스 거부 (발송 한도 · 스팸 차단 · 부가서비스 미가입 가능)',
    0x83: '통신사 거부: 메시지 형식 오류',
    0x84: '통신사 거부: 받는 번호를 찾지 못함',
    0x86: '통신사 거부: 통신망 문제',
    0x87: '통신사 거부: 내용을 받아 주지 않음',
    0xc1: '통신사 일시 거부: 받는 번호를 지금 찾지 못함',
    0xc2: '통신사 일시 거부: 메시지를 찾지 못함',
    0xc3: '통신사 일시 거부: 통신망 문제',
    0xe1: '통신사 서비스 거부 (발송 한도 · 스팸 차단 · 부가서비스 미가입 가능)',
    0xe2: '통신사 거부: 메시지 형식 오류',
    0xe3: '통신사 거부: 받는 번호를 찾지 못함',
    0xe5: '통신사 거부: 내용을 받아 주지 않음',
  };
  const code = `(코드 ${hex.toUpperCase()})`;
  if (map[v]) return `${map[v]} ${code}`;
  if (v >= 0xc0 && v < 0xe0) return `통신사 일시 거부 ${code}`;
  if (v >= 0xe0 || (v > 0x80 && v < 0xc0)) return `통신사 거부 (한도 · 스팸 차단 가능) ${code}`;
  return `통신사 응답 ${code}`;
}

/** 통신사가 장문을 거부한 오류인가 (한도 · 스팸 차단 의심) */
export function isCarrierRejection(code?: string): boolean {
  return !!code && (code.startsWith('mms_carrier:') || code === 'mms_http_failure');
}
