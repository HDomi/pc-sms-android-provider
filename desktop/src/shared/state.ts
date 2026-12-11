// main 프로세스 → 화면으로 보내는 상태. 화면은 이 값을 그대로 그린다.
import type { DeviceInfo, ItemStatus, MessageKind, MmsSendResult, PhonePermissions, SimInfo } from './protocol';

export type StepKey = 'install' | 'permissions' | 'settings' | 'tunnel' | 'service' | 'connect';
export type StepStatus = 'pending' | 'running' | 'ok' | 'warn' | 'error';

export const STEP_LABELS: Record<StepKey, string> = {
  install: '폰 앱 설치',
  permissions: '문자 권한',
  settings: '발송 한도 · 절전 예외',
  tunnel: 'USB 터널',
  service: '폰 앱 실행',
  connect: 'PC와 연결',
};
export const STEP_ORDER: StepKey[] = ['install', 'permissions', 'settings', 'tunnel', 'service', 'connect'];

export interface StepView {
  status: StepStatus;
  detail?: string;
}

export interface DeviceView {
  serial: string;
  adbState: string;
  /**
   * 폰의 USB 디버깅 허용을 기다리는 중. unauthorized 를 본 뒤로 아직 device 가 안 됐으면 true 다.
   * 윈도우에서는 허용 대기 중에 unauthorized ↔ offline 을 오가므로, offline 이어도 이 값이 true 면 허용 안내를 보여 준다.
   */
  authPending?: boolean;
  /** offline 자동 재연결을 다 써서 멈춤. 화면은 "다시 붙여 보는 중" 대신 직접 할 일(연결 초기화 · 케이블)을 안내한다. */
  offlineGaveUp?: boolean;
  model?: string;
  steps: Record<StepKey, StepView>;
  /** 폰 앱이 hello 를 보내 연결된 상태 */
  connected: boolean;
  info?: DeviceInfo;
  sims: SimInfo[];
  permissions?: PhonePermissions;
  /** hello.features. 'mms' 가 없으면 장문을 못 보내는 옛 폰 앱 */
  features?: string[];
}

export type JobViewState = 'starting' | 'running' | 'paused' | 'cancelled' | 'done' | 'interrupted';

export interface ItemView {
  id: string;
  number: string;
  name: string;
  text: string;
  /** 없으면 sms */
  kind?: MessageKind;
  subject?: string;
  status: ItemStatus;
  error?: string;
  parts?: number;
  /** 장문 결과 상세 (통신사 응답 · 보낸 문자함 기록) */
  mms?: MmsSendResult;
  updatedAt?: number;
}

export interface JobCounts {
  total: number;
  sent: number;
  failed: number;
  cancelled: number;
  pending: number; // queued + sending
}

export interface JobView {
  id: string;
  serial: string;
  state: JobViewState;
  intervalMs: number;
  subId?: number;
  createdAt: number;
  finishedAt?: number;
  connected: boolean;
  lastError?: string;
  /** 이 작업에서 통신사가 거부한 장문 수 (한도 · 스팸 의심) */
  carrierRejects?: number;
  items: ItemView[];
  counts: JobCounts;
}

/**
 * 자동 업데이트 상태.
 * - auto: 윈도우 설치형. 새 버전을 미리 받아 두고, "업데이트"를 누르면 종료 → 설치(진행 창) → 자동 재실행.
 * - manual: 맥(코드 서명이 없어 자동 교체 불가) · 윈도우 포터블. 설치 파일을 받아 열어 준다.
 * - off: 개발 실행 등
 */
export interface UpdateView {
  mode: 'auto' | 'manual' | 'off';
  status: 'idle' | 'checking' | 'latest' | 'available' | 'downloading' | 'ready' | 'error';
  current: string;
  latest?: string;
  progress?: number; // 0~100
  releaseUrl?: string;
  error?: string;
}

export interface AppState {
  platform: string;
  update: UpdateView;
  /** otherServer: 다른 프로그램의 adb 서버(5037)가 떠 있음. 윈도우에서는 폰을 서로 잡으려 해 offline 이 된다. */
  /** otherServerDetail: 그 서버들의 포트 · 실행 파일. resetting: "연결 초기화" 진행 중 */
  adb: { path: string; ok: boolean; version?: string; error?: string; serverPort: number; otherServer?: boolean; otherServerDetail?: string; resetting?: boolean };
  bridge: { port: number; listening: boolean; error?: string };
  apk: { available: boolean; versionCode?: number; versionName?: string };
  devices: DeviceView[];
  job: JobView | null;
}

export interface StartJobRequest {
  serial: string;
  items: { number: string; name: string; text: string; kind?: MessageKind; subject?: string }[];
  intervalMs: number;
  subId?: number;
}

/** 진단 로그 한 줄 (오류 칩을 누르면 뜨는 창에서 보여 준다) */
export interface LogEntry {
  t: number;
  level: 'info' | 'warn' | 'error';
  msg: string;
}

export interface DiagLogs {
  global: LogEntry[];
  device: LogEntry[];
}

export type IpcResult<T = void> = { ok: true; value: T } | { ok: false; error: string };
