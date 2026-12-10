// protocol/PROTOCOL.md 의 TypeScript 정의. 폰 쪽은 android/.../conn/Protocol.kt 가 같은 규칙을 따른다.

export const PROTOCOL_VERSION = 1;
export const DEFAULT_BRIDGE_PORT = 47000;
export const ANDROID_PACKAGE = 'com.smsbridge.provider';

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
  items: { id: string; number: string; status: ItemStatus; error?: string }[];
}

// 폰 → PC
export interface HelloMsg {
  type: 'hello';
  token: string;
  protocol: number;
  device: DeviceInfo;
  sims: SimInfo[];
  permissions: PhonePermissions;
  job?: PhoneJobSnapshot | null;
}
export interface ItemStatusMsg {
  type: 'item.status';
  jobId: string;
  itemId: string;
  status: ItemStatus;
  error?: string;
  parts?: number;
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
  items: { id: string; number: string; text: string }[];
  intervalMs: number;
  subId?: number;
}
export interface JobControlMsg { type: 'job.pause' | 'job.resume' | 'job.cancel'; jobId: string }
export interface SessionCloseMsg { type: 'session.close' }
export interface PingMsg { type: 'ping'; t: number }
export interface HistoryQueryMsg {
  type: 'history.query';
  reqId: string;
  numbers: string[];
  /** 이 시각(밀리초) 이후 기록만. 0 이면 전체 */
  sinceMs: number;
  perNumber?: number;
}

// 양방향
export type ErrorCode = 'bad_token' | 'bad_protocol' | 'job_busy' | 'job_unknown' | 'bad_request';
export interface ErrorMsg { type: 'error'; code: ErrorCode | string; message: string; jobId?: string }

export type PhoneToPc = HelloMsg | ItemStatusMsg | JobStateMsg | PongMsg | HistoryResultMsg | ErrorMsg;
export type PcToPhone = WelcomeMsg | JobStartMsg | JobControlMsg | SessionCloseMsg | PingMsg | HistoryQueryMsg | ErrorMsg;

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
  };
  if (map[code]) return map[code];
  if (code.startsWith('exception:')) return `폰 앱 오류: ${code.slice(10)}`;
  if (code.startsWith('code:')) return `전송 실패 (오류 코드 ${code.slice(5)})`;
  return code;
}
