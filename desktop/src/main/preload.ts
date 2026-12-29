import { contextBridge, ipcRenderer } from 'electron';
import type { AppState, DiagLogs, IpcResult, StartJobRequest } from '../shared/state';
import type { HistoryResultMsg, InboxResultMsg, InboxScope, MmsStatusMsg } from '../shared/protocol';
import type { InboxSummary, SummarizeThread } from '../shared/inbox';
import type { FillResult } from '../shared/fill';
import type { AiSettingsView } from './ai/AiSettings';
import type { SeatPlan } from '../shared/seat/plan';
import type { SeatLoadResult } from './seat/SeatStore';
import type { Finding, FixAction } from '../shared/troubleshoot';

// 화면(renderer)이 쓸 수 있는 기능은 이것뿐이다. Node · Electron 은 화면에 노출하지 않는다.
const api = {
  getState: (): Promise<AppState> => ipcRenderer.invoke('state:get'),
  onState: (cb: (s: AppState) => void): (() => void) => {
    const h = (_e: unknown, s: AppState) => cb(s);
    ipcRenderer.on('state', h);
    return () => ipcRenderer.off('state', h);
  },
  /** reinstall: 같은 버전이 깔려 있어도 폰 앱을 다시 설치한다 */
  reprovision: (serial: string, reinstall = false): Promise<IpcResult> => ipcRenderer.invoke('device:reprovision', serial, reinstall),
  fixOffline: (): Promise<IpcResult> => ipcRenderer.invoke('device:fixOffline'),
  /** 연결 초기화: 폰 연결을 모두 끊고 adb 서버를 다시 띄워 처음부터 준비. killOthers 면 다른 프로그램의 adb 서버도 끈다 */
  resetConnection: (killOthers = false): Promise<IpcResult> => ipcRenderer.invoke('device:reset', killOthers),
  /** 연결 문제 해결: 진단 → 쉬운 말의 문제 · 해결 버튼 목록 */
  diagnose: (): Promise<IpcResult<Finding[]>> => ipcRenderer.invoke('fix:diagnose'),
  applyFix: (a: FixAction): Promise<IpcResult> => ipcRenderer.invoke('fix:apply', a),
  getLogs: (serial?: string | null): Promise<IpcResult<DiagLogs>> => ipcRenderer.invoke('diag:logs', serial ?? null),
  runDiagnostics: (serial?: string | null): Promise<IpcResult<string>> => ipcRenderer.invoke('diag:run', serial ?? null),
  /** 문자 기록 확인: 번호별 최근 문자(일반 · 장문 · 채팅+). sinceMs 0 = 전체 기간 */
  queryHistory: (serial: string, numbers: string[], sinceMs: number): Promise<IpcResult<HistoryResultMsg>> =>
    ipcRenderer.invoke('history:query', serial, numbers, sinceMs),
  /** 폰의 문자 앱에서 그 번호와의 대화를 연다 */
  openConversation: (serial: string, number: string): Promise<IpcResult> => ipcRenderer.invoke('history:open', serial, number),
  /** 받은 문자 정리: 폰의 받은 문자 중 범위(안 읽은 · 읽은 · 모든)에 맞는 것. sinceMs 0 = 전체 기간 */
  queryInbox: (serial: string, sinceMs: number, scope: InboxScope = 'unread'): Promise<IpcResult<InboxResultMsg>> =>
    ipcRenderer.invoke('inbox:query', serial, sinceMs, scope),
  /** 번호별 문자를 Gemini 로 정리 (번호 → 정리). 전화번호는 main 에서 가려서 보낸다 */
  summarizeInbox: (threads: SummarizeThread[], showInfo: string): Promise<IpcResult<Record<string, InboxSummary>>> =>
    ipcRenderer.invoke('inbox:summarize', threads, showInfo),
  /** 붙여 넣은 정보로 문자 내용의 값 자리를 AI 로 채운다. 전화번호는 main 에서 가려서 보낸다 */
  fillMessage: (template: string, info: string): Promise<IpcResult<FillResult>> => ipcRenderer.invoke('ai:fill', template, info),
  getAiSettings: (): Promise<IpcResult<AiSettingsView>> => ipcRenderer.invoke('ai:get'),
  /** apiKey: '' = 지움, 생략 = 그대로 */
  setAiSettings: (change: { apiKey?: string }): Promise<IpcResult<AiSettingsView>> => ipcRenderer.invoke('ai:set', change),
  /** 키 확인: 이 키로 고정 모델을 쓸 수 있는가 */
  checkAiKey: (): Promise<IpcResult<{ model: string; available: boolean }>> => ipcRenderer.invoke('ai:check'),
  /** 장문(LMS) 점검. test 를 주면 그 번호로 장문 한 통을 시험 발송하고 결과까지 받는다 */
  checkMms: (serial: string, subId?: number, test?: { number: string; text: string; subject?: string }): Promise<IpcResult<MmsStatusMsg>> =>
    ipcRenderer.invoke('mms:check', serial, subId, test),
  startJob: (req: StartJobRequest): Promise<IpcResult<string>> => ipcRenderer.invoke('job:start', req),
  pauseJob: (): Promise<IpcResult> => ipcRenderer.invoke('job:pause'),
  resumeJob: (): Promise<IpcResult> => ipcRenderer.invoke('job:resume'),
  cancelJob: (): Promise<IpcResult> => ipcRenderer.invoke('job:cancel'),
  retryJob: (serial?: string): Promise<IpcResult<string>> => ipcRenderer.invoke('job:retry', serial),
  clearJob: (): Promise<IpcResult> => ipcRenderer.invoke('job:clear'),
  exportJob: (): Promise<IpcResult<string | null>> => ipcRenderer.invoke('job:export'),
  checkUpdate: (): Promise<IpcResult> => ipcRenderer.invoke('update:check'),
  installUpdate: (): Promise<IpcResult> => ipcRenderer.invoke('update:install'),
  openNumbersFile: (): Promise<IpcResult<{ name: string; text: string } | null>> => ipcRenderer.invoke('file:openNumbers'),
  /** 좌석 이미지: 이 PC 에 저장된 작업 */
  loadSeatPlan: (): Promise<IpcResult<SeatLoadResult>> => ipcRenderer.invoke('seat:load'),
  saveSeatPlan: (plan: SeatPlan): Promise<IpcResult> => ipcRenderer.invoke('seat:save', plan),
  /** 작업 파일로 내보내기 · 가져오기 (취소하면 null) */
  exportSeatPlan: (plan: SeatPlan): Promise<IpcResult<string | null>> => ipcRenderer.invoke('seat:export', plan),
  importSeatPlan: (): Promise<IpcResult<SeatPlan | null>> => ipcRenderer.invoke('seat:import'),
  /** 보고용 JPG 저장. 저장한 파일(여러 장이면 폴더) 경로, 취소하면 null */
  saveSeatImages: (images: { name: string; data: Uint8Array }[]): Promise<IpcResult<string | null>> => ipcRenderer.invoke('seat:saveImages', images),
};

export type BridgeApi = typeof api;

contextBridge.exposeInMainWorld('bridge', api);
