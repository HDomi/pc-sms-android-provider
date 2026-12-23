import { EventEmitter } from 'node:events';
import { createConnection } from 'node:net';
import { arch, release } from 'node:os';
import { DiagLog } from './DiagLog';
import { randomBytes } from 'node:crypto';
import { AdbRunner } from './adb/AdbRunner';
import {
  adbKeyInfo,
  adbServerLogPath,
  disableUsbSuspend,
  formatAdbKeyInfo,
  killPid,
  listAdbProcesses,
  listForeignAdbServers,
  tailFile,
  usbSuspendEnabled,
  windowsUsbDiagnostics,
  windowsUsbProbe,
  type AdbServerProc,
} from './adb/adbHost';
import { buildFindings, type Finding, type FixAction } from '../shared/troubleshoot';
import { DeviceWatcher, type AdbDevice } from './adb/DeviceWatcher';
import { Provisioner, type ApkInfo } from './adb/Provisioner';
import { WsServer } from './bridge/WsServer';
import { JobManager } from './job/JobManager';
import type { HelloMsg, HistoryResultMsg, InboxResultMsg, InboxScope, MmsStatusMsg, PhoneToPc } from '../shared/protocol';
import { normalizeNumber } from '../shared/phone';
import { PER_NUMBER } from '../shared/history';
import { STEP_LABELS, STEP_ORDER, type AppState, type DiagLogs, type DeviceView, type StartJobRequest, type StepKey, type StepStatus } from '../shared/state';

const CONNECT_TIMEOUT_MS = 20_000;
/** 종료할 때 폰 터널 정리를 기다리는 최대 시간 */
const SHUTDOWN_CLEANUP_MS = 4_000;
/** 문자 기록 조회 응답을 기다리는 시간. 기록이 아주 많은 폰도 이 안에 끝난다 */
const HISTORY_TIMEOUT_MS = 60_000;
const MMS_CHECK_TIMEOUT_MS = 30_000;
/** 안 읽은 문자 조회 응답을 기다리는 시간 */
const INBOX_TIMEOUT_MS = 60_000;
/** 안 읽은 문자를 한 번에 받아 올 최대 개수 */
const INBOX_LIMIT = 300;
/** 시험 발송: 폰이 결과를 2분까지 기다리고 보낸 문자함 확인에 몇 초 더 쓴다 */
const MMS_TEST_TIMEOUT_MS = 180_000;
const STATUS_TEXT: Record<StepStatus, string> = { pending: '대기', running: '진행 중', ok: '완료', warn: '경고', error: '실패' };
/**
 * offline 이 이만큼 이어지면 그 폰만 adb reconnect 로 다시 붙여 본다.
 * 꽂은 직후의 offline 은 연결 · 인증 협상 중이라 정상이다. 너무 빨리 끊으면 폰의 허용 창까지 닫히므로 넉넉히 기다린다.
 */
const OFFLINE_RETRY_MS = 10_000;
/** 한 번 꽂은 동안(목록에서 빠지거나 device 가 되기 전까지) 자동 재연결 횟수 */
const OFFLINE_MAX_RETRIES = 3;
/** 폰의 허용(RSA 키 확인)을 기다리는 상태. 이때 연결을 끊으면 폰의 허용 창이 닫혀 영영 허용할 수 없다. */
const AUTH_STATES = new Set(['unauthorized', 'authorizing']);
/** 우리가 reconnect 로 끊은 폰은 잠깐 목록에서 빠졌다 다시 잡힌다. 이 시간 안에 다시 잡히면 같은 연결로 보고 횟수를 이어 센다. */
const KICK_MEMORY_MS = 20_000;
/** 다른 프로그램들이 쓰는 기본 adb 서버 포트 */
const DEFAULT_ADB_PORT = 5037;
/**
 * 폰 앱과의 연결만 끊기고 USB(adb)는 살아 있을 때, 이만큼 기다려도 폰 앱이 다시 접속하지 않으면 터널 · 서비스를 다시 세운다.
 * (PC 절전 · adb 서버 재시작 뒤 adb reverse 터널이 사라지면 폰 앱은 영영 PC 에 닿지 못한다)
 */
const SESSION_RECOVER_MS = 15_000;
/** 한 번 꽂은 동안 위의 자동 복구 횟수 */
const SESSION_RECOVER_MAX = 3;
/** 준비된 폰이 없을 때 다른 adb 서버를 확인하는 간격 */
const OTHER_ADB_CHECK_MS = 20_000;

interface DeviceRec {
  view: DeviceView;
  token: string | null;
  provisioning: boolean;
  connectTimer: NodeJS.Timeout | null;
  offlineTimer: NodeJS.Timeout | null;
  /** 이번에 꽂은 동안 자동 재연결한 횟수. unauthorized ↔ offline 을 오가도 되돌리지 않는다. */
  offlineRetries: number;
  /** 이번에 꽂은 동안 unauthorized · authorizing 을 본 적 있음 = 폰의 허용을 기다리는 중. 자동 재연결을 하지 않는다. */
  authSeen: boolean;
  /** 폰 앱 연결이 끊긴 뒤 자동 복구 타이머 · 횟수 */
  recoverTimer: NodeJS.Timeout | null;
  recoverCount: number;
}

export interface ControllerOptions {
  adbPath: string;
  adbServerPort: number;
  bridgePort: number;
  apk: ApkInfo;
  platform?: string;
  /** adb 에 더 넘길 환경 변수 (예: 맥의 ADB_LIBUSB=1) */
  adbEnv?: Record<string, string>;
}

function freshSteps(): DeviceView['steps'] {
  return Object.fromEntries(STEP_ORDER.map((k) => [k, { status: 'pending' as StepStatus }])) as DeviceView['steps'];
}

/**
 * PC 앱의 중심. adb 기기 감지 → 자동 준비(Provisioner) → 폰 접속(WsServer) → 작업(JobManager)을 잇고,
 * 화면에 보낼 AppState 를 만든다. Electron 을 모르므로 테스트에서 그대로 쓸 수 있다.
 *
 * 이벤트: 'change'
 */
export class AppController extends EventEmitter {
  readonly adb: AdbRunner;
  readonly log = new DiagLog();
  readonly ws: WsServer;
  readonly jobs: JobManager;
  private watcher: DeviceWatcher;
  private devices = new Map<string, DeviceRec>();
  private tokens = new Map<string, string>(); // token → serial
  /**
   * 우리가 reconnect 로 끊은 폰의 재연결 횟수 · 허용 대기 여부. 끊긴 폰은 목록에서 빠졌다 새로 잡히므로(DeviceRec 이 새로 생김)
   * 이걸 이어 주지 않으면 횟수가 매번 0 이 돼 끝없이 다시 붙인다.
   */
  private kicked = new Map<string, { at: number; retries: number; authSeen: boolean }>();
  /**
   * 시리얼 → 마지막으로 알아낸 모델명. adb 는 device 상태일 때만 model 을 알려 주므로,
   * 목록에서 빠졌다가 offline · unauthorized 로 다시 잡혀도 시리얼 대신 이 이름을 보여 준다.
   */
  private knownModels = new Map<string, string>();
  private adbState: AppState['adb'];
  private resetting = false;
  private otherServerDesc = '';
  private otherCheckTimer: NodeJS.Timeout | null = null;
  private bridgeState: AppState['bridge'];
  /** 앱 종료 중. 연결 끊김 · 기기 변화에 반응해 adb 를 부르는 일을 모두 멈춘다 */
  private stopping = false;
  private shutdownPromise: Promise<void> | null = null;
    /** 문자 기록 조회 요청 id → 응답 대기 */
  private historyWaits = new Map<string, { serial: string; resolve: (r: HistoryResultMsg) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  /** 장문 점검 요청 id → 응답 대기 */
  private mmsWaits = new Map<string, { serial: string; resolve: (r: MmsStatusMsg) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  /** 안 읽은 문자 조회 요청 id → 응답 대기 */
  private inboxWaits = new Map<string, { serial: string; scope: InboxScope; resolve: (r: InboxResultMsg) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();

  constructor(private opts: ControllerOptions) {
    super();
    this.adb = new AdbRunner(opts.adbPath, opts.adbServerPort, opts.adbEnv);
    this.adb.onResult = (r) => this.log.adbCommand(r);
    this.watcher = new DeviceWatcher(this.adb);
    this.ws = new WsServer(opts.bridgePort, (t) => this.tokens.get(t) ?? null);
    this.jobs = new JobManager((serial, msg) => this.ws.send(serial, msg));
    this.adbState = { path: opts.adbPath, ok: false, serverPort: opts.adbServerPort };
    this.bridgeState = { port: opts.bridgePort, listening: false };

    this.jobs.on('change', () => this.changed());
    this.ws.on('session', (serial: string, hello: HelloMsg) => this.onSession(serial, hello));
    this.ws.on('message', (serial: string, msg: PhoneToPc) => {
      if (msg.type === 'history.result') this.onHistoryResult(serial, msg);
      else if (msg.type === 'mms.status') this.onMmsStatus(serial, msg);
      else if (msg.type === 'inbox.result') this.onInboxResult(serial, msg);
      else this.jobs.handleMessage(serial, msg);
    });
    this.ws.on('close', (serial: string) => this.onSessionClose(serial));
    this.watcher.on('devices', (list: AdbDevice[]) => this.onDevices(list));
    this.watcher.on('error', (e: Error) => {
      this.log.add(null, 'error', `기기 감시(adb track-devices) 오류: ${e.message}`);
      this.adbState = { ...this.adbState, error: e.message };
      this.changed();
    });
  }

  async start(): Promise<void> {
    try {
      await this.ws.listen();
      this.bridgeState = { ...this.bridgeState, listening: true, error: undefined };
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      this.log.add(null, 'error', `연결 서버(포트 ${this.opts.bridgePort}) 시작 실패: ${err.code ?? ''} ${err.message}`);
      this.bridgeState = {
        ...this.bridgeState,
        listening: false,
        error: err.code === 'EADDRINUSE' ? `포트 ${this.opts.bridgePort} 를 다른 프로그램이 쓰고 있습니다 (이호원의 시스템이 이미 켜져 있는지 확인)` : err.message,
      };
    }
    await this.startAdb();
    this.changed();
    // 다른 adb 서버가 폰을 먼저 잡으면 우리 쪽엔 offline 조차 안 뜨고 아예 안 보인다.
    // 그래서 준비된 폰이 없는 동안은 주기적으로 확인해 화면에 알린다.
    void this.detectOtherAdbServer();
    this.otherCheckTimer = setInterval(() => {
      const ready = [...this.devices.values()].some((d) => d.view.adbState === 'device');
      if (!ready && !this.resetting) void this.detectOtherAdbServer();
    }, OTHER_ADB_CHECK_MS);
  }

  /** adb 서버를 띄우고 기기 감시를 시작한다. 처음 켤 때와 "연결 초기화" 때 쓴다. */
  private async startAdb(): Promise<boolean> {
    try {
      const version = await this.adb.version();
      await this.adb.startServer();
      this.adbState = { ...this.adbState, ok: true, version, error: undefined };
      this.log.add(null, 'info', `adb 서버 시작 (포트 ${this.opts.adbServerPort}) · ${version} · ${this.opts.adbPath}`);
      this.logAdbKey();
      this.watcher.start();
      return true;
    } catch (e) {
      const msg = (e as Error).message;
      // 윈도우는 Hyper-V · WSL · Docker 가 포트 묶음을 예약해 두면 그 포트에 서버를 못 연다.
      const hint =
        this.platform === 'win32'
          ? ` · 백신이 adb.exe 를 막았거나, 포트 ${this.opts.adbServerPort} 가 윈도우 예약 포트일 수 있습니다 (명령 창: netsh int ipv4 show excludedportrange tcp)`
          : '';
      this.log.add(null, 'error', `adb 실행 실패: ${msg} · ${this.opts.adbPath}`);
      this.adbState = { ...this.adbState, ok: false, error: `adb 실행 실패: ${msg}${hint}` };
      return false;
    }
  }

  /**
   * 화면의 "연결 초기화". 폰 연결을 모두 끊고, 우리 adb 서버(필요하면 다른 프로그램의 adb 서버도)를 내렸다가
   * 다시 띄워 처음 꽂은 것처럼 모든 폰을 다시 준비한다.
   * PC 절전 뒤 adb 가 먹통일 때, offline 이 안 풀릴 때, 처음 켤 때 adb 가 실패했을 때 쓴다.
   */
  async resetConnection(opts: { killOthers?: boolean } = {}): Promise<void> {
    if (this.resetting) return;
    const j = this.jobs.current;
    if (j && (j.state === 'running' || j.state === 'starting')) throw new Error('문자를 보내는 중에는 연결을 초기화할 수 없습니다. 일시정지한 뒤 눌러 주세요');
    this.resetting = true;
    this.adbState = { ...this.adbState, resetting: true };
    this.changed();
    this.log.add(null, 'warn', `사용자가 연결 초기화를 누름${opts.killOthers ? ' (다른 adb 서버도 끔)' : ''}`);
    try {
      this.watcher.stop();
      for (const [serial, rec] of this.devices) {
        this.clearTimers(rec);
        this.ws.closeSession(serial);
        if (rec.view.adbState === 'device') await Provisioner.cleanup(this.adb, serial, this.opts.bridgePort);
        this.jobs.handleDisconnect(serial);
      }
      this.devices.clear();
      this.tokens.clear();
      this.kicked.clear();
      this.changed();
      await this.adb.killServer().catch(() => undefined);
      if (opts.killOthers) await this.killForeignAdbServers();
      // 우리 서버가 kill-server 에 응답하지 않을 만큼 굳어 있으면 프로세스를 직접 끝낸다.
      const stuck = (await listForeignAdbServers(-1, this.platform).catch(() => [] as AdbServerProc[])).filter((s) => s.port === this.opts.adbServerPort);
      for (const s of stuck) {
        this.log.add(null, 'warn', `응답 없는 우리 adb 서버를 강제 종료 (PID ${s.pid})`);
        await killPid(s.pid, this.platform);
      }
      await new Promise((r) => setTimeout(r, 1000));
      if (await this.startAdb()) this.log.add(null, 'info', '연결 초기화 완료. 폰을 다시 찾는 중');
      await this.detectOtherAdbServer();
    } finally {
      this.resetting = false;
      this.adbState = { ...this.adbState, resetting: false };
      this.changed();
    }
  }

  /**
   * 앱 종료 정리. 여러 번 불러도 한 번만 돈다.
   * 순서가 중요하다: 폰 연결을 닫으면 '연결 끊김' 처리(앱 설치 확인 · 자동 복구)가 adb 명령을 다시 부르는데,
   * adb 서버를 내린 뒤에 그런 명령이 돌면 서버가 설치 폴더에서 되살아나 남는다.
   * 그래서 stopping 을 먼저 세워 그 처리를 막고, 마지막에 adb 를 닫아(이후 명령 금지) 서버를 내린다.
   */
  shutdown(): Promise<void> {
    this.shutdownPromise ??= this.doShutdown();
    return this.shutdownPromise;
  }

  private async doShutdown(): Promise<void> {
    this.stopping = true;
    if (this.otherCheckTimer) clearInterval(this.otherCheckTimer);
    for (const serial of new Set([...this.historyWaits.values(), ...this.mmsWaits.values(), ...this.inboxWaits.values()].map((w) => w.serial))) this.failHistoryWaits(serial);
    try {
      this.watcher.stop();
      for (const rec of this.devices.values()) this.clearTimers(rec);
      const cleanups: Promise<void>[] = [];
      for (const [serial, rec] of this.devices) {
        this.ws.closeSession(serial);
        if (rec.view.adbState === 'device') cleanups.push(Provisioner.cleanup(this.adb, serial, this.opts.bridgePort));
      }
      // 폰이 응답하지 않아도 종료가 늘어지지 않게 (윈도우 업데이트는 설치 프로그램이 앱 종료를 기다린다)
      await Promise.race([Promise.all(cleanups), new Promise((r) => setTimeout(r, SHUTDOWN_CLEANUP_MS))]);
      await this.ws.close();
    } finally {
      // 정리 중 오류가 나도, start-server 가 시간 초과로 실패했어도 서버는 떠 있을 수 있으니 항상 내린다.
      // 남은 adb 서버는 설치 폴더의 adb.exe 를 쥐고 있어 윈도우에서 삭제 · 재설치를 막는다 (build/installer.nsh 참고).
      await this.adb.close();
    }
  }

  getState(): Omit<AppState, 'update'> {
    return {
      platform: this.opts.platform ?? process.platform,
      adb: this.adbState,
      bridge: this.bridgeState,
      apk: { available: !!this.opts.apk.path, versionCode: this.opts.apk.versionCode, versionName: this.opts.apk.versionName },
      devices: [...this.devices.values()].map((d) => d.view),
      job: this.jobs.current,
    };
  }

  /** 화면의 "다시 연결" 버튼. reinstall 이면 같은 버전이어도 폰 앱을 다시 설치한다 (설정 창). */
  reprovision(serial: string, reinstall = false): void {
    const rec = this.devices.get(serial);
    if (!rec) throw new Error('연결된 기기가 아닙니다');
    if (rec.view.adbState !== 'device') throw new Error('폰에서 USB 디버깅을 허용해 주세요');
    if (rec.provisioning) return;
    if (reinstall && !this.opts.apk.path) throw new Error('PC 앱에 폰 앱 설치 파일이 없습니다');
    if (reinstall && this.jobs.current && (this.jobs.current.state === 'running' || this.jobs.current.state === 'starting')) {
      throw new Error('문자를 보내는 중에는 폰 앱을 다시 설치할 수 없습니다');
    }
    void this.provision(serial, reinstall);
  }

  /**
   * "연결 문제 해결" 창의 진단. 지금 상태에 더해 다른 adb 서버 · 윈도우 USB 장치 · USB 절전을 직접 확인해
   * 쉬운 말의 문제와 해결 버튼 목록을 만든다 (규칙은 shared/troubleshoot.ts).
   */
  async troubleshoot(): Promise<Finding[]> {
    const win = this.platform === 'win32';
    const [, usb, usbSuspend] = await Promise.all([
      this.adbState.ok ? this.detectOtherAdbServer() : Promise.resolve(false),
      win ? windowsUsbProbe().catch(() => null) : Promise.resolve(null),
      win ? usbSuspendEnabled().catch(() => null) : Promise.resolve(null),
    ]);
    const findings = buildFindings({ state: this.getState(), usb, usbSuspend });
    this.log.add(null, 'info', `문제 해결 진단: ${findings.length ? findings.map((f) => f.id).join(', ') : '문제 없음'}`);
    return findings;
  }

  /** "연결 문제 해결" 창의 해결 버튼. openUrl · restartApp 은 Electron 이 필요해 main.ts 가 처리한다. */
  async applyFix(a: FixAction): Promise<void> {
    this.log.add(a.serial ?? null, 'info', `문제 해결 버튼: ${a.label} (${a.kind})`);
    switch (a.kind) {
      case 'recheck':
        return;
      case 'reset':
        return this.resetConnection();
      case 'resetKillOthers':
        return this.resetConnection({ killOthers: true });
      case 'fixOffline':
        return this.fixOffline();
      case 'reprovision':
      case 'reinstall':
        return this.reprovision(this.requireSerial(a), a.kind === 'reinstall');
      case 'openPhoneApp': {
        const serial = this.requireSerial(a);
        const r = await this.adb.shell(serial, ['am', 'start', '-n', `${this.opts.apk.packageName}/.ui.StatusActivity`], 15_000);
        if (r.code !== 0 || /Error/i.test(r.stdout + r.stderr)) throw new Error('폰에서 앱을 열지 못했습니다. 폰 잠금을 풀고 다시 눌러 주세요');
        return;
      }
      case 'disableUsbSuspend':
        if (!(await disableUsbSuspend())) throw new Error('USB 절전을 끄지 못했습니다. 제어판 → 전원 옵션 → 고급 설정 → USB 설정에서 직접 꺼 주세요');
        this.log.add(null, 'info', 'USB 선택적 일시 중단(절전)을 끔');
        return;
      default:
        throw new Error(`이 화면에서 처리할 수 없는 동작: ${a.kind}`);
    }
  }

  private requireSerial(a: FixAction): string {
    if (!a.serial || !this.devices.has(a.serial)) throw new Error('폰이 연결돼 있지 않습니다. 다시 확인을 눌러 주세요');
    return a.serial;
  }

  /**
   * 문자 기록 확인. 폰이 번호별 최근 문자(일반 · 장문 · 채팅+)를 모아 돌려준다. 판정(3색)은 화면이 shared/history.ts 로 한다.
   * @param sinceMs 이 시각 이후 기록만. 0 이면 전체
   */
  queryHistory(serial: string, numbers: string[], sinceMs: number): Promise<HistoryResultMsg> {
    const rec = this.devices.get(serial);
    if (!rec || !rec.view.connected || !this.ws.isConnected(serial)) return Promise.reject(new Error('폰이 연결돼 있지 않습니다'));
    const perms = rec.view.permissions;
    if (perms && perms.readSms === undefined) {
      return Promise.reject(new Error('폰 앱이 옛 버전이라 문자 기록을 읽을 수 없습니다. 설정 → "폰 앱 다시 설치"를 눌러 주세요'));
    }
    if (perms && perms.readSms === false) {
      return Promise.reject(new Error('폰 앱에 문자 읽기 권한이 없습니다. 폰 칸의 "다시 연결"을 누르거나 폰에 뜬 권한 창에서 허용해 주세요'));
    }
    const list = [...new Set(numbers.map((n) => normalizeNumber(n)).filter((n): n is string => !!n))];
    if (list.length === 0) return Promise.reject(new Error('확인할 번호가 없습니다'));
    const reqId = randomBytes(8).toString('hex');
    this.log.add(serial, 'info', `문자 기록 확인 요청 · ${list.length}명 · ${sinceMs ? new Date(sinceMs).toLocaleDateString() + ' 이후' : '전체 기간'}`);
    return new Promise<HistoryResultMsg>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.historyWaits.delete(reqId);
        reject(new Error('폰이 60초 안에 답하지 않았습니다. 폰 앱이 옛 버전이면 설정 → "폰 앱 다시 설치"를 눌러 주세요'));
      }, HISTORY_TIMEOUT_MS);
      this.historyWaits.set(reqId, { serial, resolve, reject, timer });
      if (!this.ws.send(serial, { type: 'history.query', reqId, numbers: list, sinceMs, perNumber: PER_NUMBER })) {
        clearTimeout(timer);
        this.historyWaits.delete(reqId);
        reject(new Error('폰으로 요청을 보내지 못했습니다'));
      }
    });
  }

  private onHistoryResult(serial: string, msg: HistoryResultMsg): void {
    const w = this.historyWaits.get(msg.reqId);
    if (!w || w.serial !== serial) return;
    clearTimeout(w.timer);
    this.historyWaits.delete(msg.reqId);
    const src = Object.entries(msg.sources ?? {})
      .map(([k, v]) => `${k}=${v.state}(${v.count})${v.detail ? ` ${v.detail}` : ''}`)
      .join(' · ');
    this.log.add(serial, 'info', `문자 기록 확인 결과 · ${msg.items?.length ?? 0}명 · ${src}`);
    w.resolve(msg);
  }

  /** 폰이 끊기면 그 폰에 걸린 조회 · 점검은 바로 실패로 끝낸다 */
  private failHistoryWaits(serial: string): void {
    for (const [id, w] of this.historyWaits) {
      if (w.serial !== serial) continue;
      clearTimeout(w.timer);
      this.historyWaits.delete(id);
      w.reject(new Error('조회 중 폰 연결이 끊겼습니다'));
    }
    for (const [id, w] of this.mmsWaits) {
      if (w.serial !== serial) continue;
      clearTimeout(w.timer);
      this.mmsWaits.delete(id);
      w.reject(new Error('점검 중 폰 연결이 끊겼습니다'));
    }
    for (const [id, w] of this.inboxWaits) {
      if (w.serial !== serial) continue;
      clearTimeout(w.timer);
      this.inboxWaits.delete(id);
      w.reject(new Error('안 읽은 문자를 읽는 중 폰 연결이 끊겼습니다'));
    }
  }

  /**
   * 장문(LMS) 점검. 폰이 모바일 데이터 · 통신사 MMS 설정 · 오늘 보낸 수 · 마지막 장문 결과를 알려 준다.
   * test 가 있으면 그 번호로 장문 한 통을 시험 발송하고 결과(전송 코드 · 통신사 답 · 보낸 문자함 기록)까지 받는다.
   */
  checkMms(serial: string, subId?: number, test?: { number: string; text: string; subject?: string }): Promise<MmsStatusMsg> {
    const rec = this.devices.get(serial);
    if (!rec || !rec.view.connected || !this.ws.isConnected(serial)) return Promise.reject(new Error('폰이 연결돼 있지 않습니다'));
    if (!rec.view.features?.includes('mms')) {
      return Promise.reject(new Error('폰 앱이 옛 버전이라 장문을 보낼 수 없습니다. 설정 → "폰 앱 다시 설치"를 눌러 주세요'));
    }
    let t: { number: string; text: string; subject?: string } | undefined;
    if (test) {
      const n = normalizeNumber(test.number);
      if (!n) return Promise.reject(new Error('시험 발송 번호 형식이 아닙니다'));
      if (!test.text.trim()) return Promise.reject(new Error('시험 발송 내용이 비어 있습니다'));
      if (this.jobs.isActive()) return Promise.reject(new Error('보내는 중인 작업이 있습니다. 끝난 뒤에 시험 발송하세요'));
      t = { number: n, text: test.text, ...(test.subject?.trim() ? { subject: test.subject.trim() } : {}) };
    }
    const reqId = randomBytes(8).toString('hex');
    this.log.add(serial, 'info', t ? `장문 점검 + 시험 발송 · ${t.number}` : '장문 점검 요청');
    return new Promise<MmsStatusMsg>((resolve, reject) => {
      const timer = setTimeout(
        () => {
          this.mmsWaits.delete(reqId);
          reject(new Error(t ? '시험 발송 결과가 3분 안에 오지 않았습니다. 폰의 모바일 데이터 · 신호를 확인하세요' : '폰이 점검에 답하지 않았습니다'));
        },
        t ? MMS_TEST_TIMEOUT_MS : MMS_CHECK_TIMEOUT_MS,
      );
      this.mmsWaits.set(reqId, { serial, resolve, reject, timer });
      if (!this.ws.send(serial, { type: 'mms.check', reqId, ...(subId !== undefined ? { subId } : {}), ...(t ? { test: t } : {}) })) {
        clearTimeout(timer);
        this.mmsWaits.delete(reqId);
        reject(new Error('폰으로 요청을 보내지 못했습니다'));
      }
    });
  }

  private onMmsStatus(serial: string, msg: MmsStatusMsg): void {
    const w = this.mmsWaits.get(msg.reqId);
    if (!w || w.serial !== serial) return;
    clearTimeout(w.timer);
    this.mmsWaits.delete(msg.reqId);
    const r = msg.test;
    this.log.add(
      serial,
      r && !r.ok ? 'warn' : 'info',
      `장문 점검 결과 · 데이터=${msg.mobileData ?? '?'} 와이파이=${msg.wifi ?? '?'} 비행기=${msg.airplane ?? '?'} MMS=${msg.mmsEnabled ?? '?'} ` +
        `오늘 단문 ${msg.smsSentToday ?? '?'} · 장문 ${msg.mmsSentToday ?? '?'} · 기본앱 ${msg.defaultSmsApp ?? '?'}` +
        (r ? ` · 시험 발송 ${r.ok ? '성공' : `실패(${r.error})`} 통신사=${r.carrier ?? '없음'} http=${r.http ?? '없음'} 보낸함=${r.recorded ?? '?'}` : ''),
    );
    w.resolve(msg);
  }

  /**
   * 받은 문자 정리. 폰이 받은 문자(일반 · 장문 · 채팅+) 중 범위에 맞는 것을 최신순으로 돌려준다.
   * 묶기 · AI 정리 · 숨김은 화면과 shared/inbox.ts 가 한다.
   * @param sinceMs 이 시각 이후 받은 문자만. 0 이면 전체
   * @param scope unread = 안 읽은 문자, read = 읽은 문자, all = 모두
   */
  queryInbox(serial: string, sinceMs: number, scope: InboxScope = 'unread'): Promise<InboxResultMsg> {
    const rec = this.devices.get(serial);
    if (!rec || !rec.view.connected || !this.ws.isConnected(serial)) return Promise.reject(new Error('폰이 연결돼 있지 않습니다'));
    if (!rec.view.features?.includes('inbox')) {
      return Promise.reject(new Error('폰 앱이 옛 버전이라 안 읽은 문자를 읽을 수 없습니다. 설정 → "폰 앱 다시 설치"를 눌러 주세요'));
    }
    if (rec.view.permissions?.readSms === false) {
      return Promise.reject(new Error('폰 앱에 문자 읽기 권한이 없습니다. 폰 칸의 "다시 연결"을 누르거나 폰에 뜬 권한 창에서 허용해 주세요'));
    }
    const reqId = randomBytes(8).toString('hex');
    this.log.add(serial, 'info', `받은 문자 조회(${scope}) · ${sinceMs ? new Date(sinceMs).toLocaleDateString() + ' 이후' : '전체 기간'}`);
    return new Promise<InboxResultMsg>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.inboxWaits.delete(reqId);
        reject(new Error('폰이 60초 안에 답하지 않았습니다. 폰 앱이 옛 버전이면 설정 → "폰 앱 다시 설치"를 눌러 주세요'));
      }, INBOX_TIMEOUT_MS);
      this.inboxWaits.set(reqId, { serial, scope, resolve, reject, timer });
      if (!this.ws.send(serial, { type: 'inbox.query', reqId, sinceMs: Math.max(0, sinceMs), limit: INBOX_LIMIT, read: scope })) {
        clearTimeout(timer);
        this.inboxWaits.delete(reqId);
        reject(new Error('폰으로 요청을 보내지 못했습니다'));
      }
    });
  }

  private onInboxResult(serial: string, msg: InboxResultMsg): void {
    const w = this.inboxWaits.get(msg.reqId);
    if (!w || w.serial !== serial) return;
    clearTimeout(w.timer);
    this.inboxWaits.delete(msg.reqId);
    const src = Object.entries(msg.sources ?? {})
      .map(([k, v]) => `${k}=${v.state}(${v.count})${v.detail ? ` ${v.detail}` : ''}`)
      .join(' · ');
    this.log.add(serial, 'info', `받은 문자(${msg.read ?? '범위 모름'}) ${msg.items?.length ?? 0}건 · ${src}`);
    // 범위를 모르는 옛 폰 앱은 안 읽은 문자만 준다. 다른 범위를 물었는데 그대로 보여 주면 틀린 목록이 된다
    if (w.scope !== 'unread' && msg.read !== w.scope) {
      w.reject(new Error('폰 앱이 옛 버전이라 읽은 문자 · 모든 문자를 고를 수 없습니다. 설정 → "폰 앱 다시 설치"를 눌러 주세요'));
      return;
    }
    w.resolve({ ...msg, items: Array.isArray(msg.items) ? msg.items : [] });
  }

  /** 폰의 기본 문자 앱에서 그 번호와의 대화를 연다 (화면을 깨운 뒤 SENDTO smsto:번호) */
  async openConversation(serial: string, number: string): Promise<void> {
    const rec = this.devices.get(serial);
    if (!rec || rec.view.adbState !== 'device') throw new Error('폰이 연결돼 있지 않습니다');
    const n = normalizeNumber(number);
    if (!n) throw new Error('번호 형식이 아닙니다');
    await this.adb.shell(serial, ['input', 'keyevent', 'KEYCODE_WAKEUP'], 10_000).catch(() => undefined);
    const r = await this.adb.shell(serial, ['am', 'start', '-a', 'android.intent.action.SENDTO', '-d', `smsto:${n}`], 15_000);
    if (r.code !== 0 || /Error|Exception/i.test(r.stdout + r.stderr)) {
      throw new Error('폰에서 문자 앱을 열지 못했습니다. 폰 잠금을 풀고 다시 눌러 주세요');
    }
    this.log.add(serial, 'info', `폰 문자 앱에서 대화 열기 · ${n}`);
  }

  getLogs(serial?: string | null): DiagLogs {
    return this.log.get(serial);
  }

  /** 진단 창의 "진단 실행". adb 와 폰 상태를 직접 물어 본 결과를 글로 돌려준다. */
  async runDiagnostics(serial?: string | null): Promise<string> {
    const out = (r: { code: number; stdout: string; stderr: string }) => `${`${r.stdout}\n${r.stderr}`.trim() || '(출력 없음)'}\n(종료 코드 ${r.code})`;
    const lines: string[] = [
      `시각: ${new Date().toLocaleString()}`,
      `PC: ${process.platform} ${release()} ${arch()}`,
      `adb: ${this.opts.adbPath}`,
    ];
    lines.push('', '# adb version', out(await this.adb.run(['version'], { timeoutMs: 10_000 })));
    lines.push('', '# adb devices -l', out(await this.adb.run(['devices', '-l'], { timeoutMs: 10_000 })));
    lines.push('', '# 포트');
    lines.push(`우리 adb 서버 ${this.opts.adbServerPort}: ${(await isPortListening(this.opts.adbServerPort)) ? '열림' : '닫힘'}`);
    lines.push(`다른 adb 서버: ${(await this.detectOtherAdbServer()) ? `있음 · ${this.otherServerDesc} (폰을 서로 잡으려 해 offline 이 될 수 있음)` : '없음'}`);
    lines.push(`연결 서버 ${this.opts.bridgePort}: ${this.bridgeState.listening ? '동작 중' : `멈춤 ${this.bridgeState.error ?? ''}`}`);
    lines.push('', '# adb 키 (폰의 "USB 디버깅 허용"이 기억하는 이 PC 의 키)', formatAdbKeyInfo(adbKeyInfo()));
    lines.push('', '# adb 프로세스', await listAdbProcesses());
    if (this.platform === 'win32') lines.push('', '# 윈도우 USB 장치 · 드라이버', await windowsUsbDiagnostics());
    if (serial) {
      const rec = this.devices.get(serial);
      lines.push(
        '',
        `# 기기 ${serial}`,
        `화면 상태: ${rec?.view.adbState ?? 'adb 목록에 없음'}${rec?.authSeen ? ' · 폰의 허용 대기 중 (자동 재연결 안 함)' : ''}`,
        ...(rec ? [`자동 재연결: ${rec.offlineRetries}/${OFFLINE_MAX_RETRIES}번`] : []),
      );
      lines.push('', '# adb get-state', out(await this.adb.run(['get-state'], { serial, timeoutMs: 8_000 })));
      if (rec?.view.adbState === 'device') {
        lines.push('', '# 폰 정보', out(await this.adb.shell(serial, ['getprop', 'ro.product.manufacturer;', 'getprop', 'ro.product.model;', 'getprop', 'ro.build.version.release'], 10_000)));
        lines.push('', '# adb reverse --list', out(await this.adb.run(['reverse', '--list'], { serial, timeoutMs: 8_000 })));
      }
    }
    const serverLog = adbServerLogPath();
    lines.push('', `# adb 서버 로그 (마지막 40줄, ${serverLog})`, tailFile(serverLog, 40) ?? '(파일 없음)');
    return lines.join('\n');
  }

  startJob(req: StartJobRequest): string {
    const rec = this.devices.get(req.serial);
    if (!rec || !rec.view.connected) throw new Error('폰이 연결돼 있지 않습니다');
    if (rec.view.permissions && !rec.view.permissions.sendSms) throw new Error('폰 앱에 문자 전송 권한이 없습니다. 폰에서 권한을 허용해 주세요');
    if (req.items.some((i) => i.kind === 'mms') && !rec.view.features?.includes('mms')) {
      throw new Error('폰 앱이 옛 버전이라 장문(LMS)을 보낼 수 없습니다. 설정 → "폰 앱 다시 설치"를 누른 뒤 다시 보내 주세요');
    }
    return this.jobs.start(req);
  }

  /** 못 보낸 건 다시 보내기. 장문이 섞여 있으면 받을 폰 앱이 장문을 아는지 먼저 본다 */
  retryJob(serial?: string): string {
    const j = this.jobs.current;
    const target = serial ?? j?.serial;
    const rec = target ? this.devices.get(target) : undefined;
    if (j?.items.some((i) => i.kind === 'mms' && i.status !== 'sent') && rec && !rec.view.features?.includes('mms')) {
      throw new Error('폰 앱이 옛 버전이라 장문(LMS)을 보낼 수 없습니다. 설정 → "폰 앱 다시 설치"를 누른 뒤 다시 보내 주세요');
    }
    return this.jobs.retryUnsent(serial);
  }

  // ---- 내부 ----

  private get platform(): NodeJS.Platform {
    return (this.opts.platform ?? process.platform) as NodeJS.Platform;
  }

  private changed(): void {
    this.emit('change');
  }

  private onDevices(list: AdbDevice[]): void {
    if (this.stopping) return;
    const seen = new Set<string>();
    for (const d of list) {
      seen.add(d.serial);
      let rec = this.devices.get(d.serial);
      if (!rec) {
        rec = {
          // adbState 는 아래에서 채운다. 여기서 d.state 를 넣으면 처음 꽂힌 기기를 '이미 준비됨'으로 보고 자동 준비를 건너뛴다.
          view: { serial: d.serial, adbState: '', model: this.knownModels.get(d.serial) ?? d.model, steps: freshSteps(), connected: false, sims: [] },
          token: null,
          provisioning: false,
          connectTimer: null,
          offlineTimer: null,
          offlineRetries: 0,
          authSeen: false,
          recoverTimer: null,
          recoverCount: 0,
        };
        const k = this.kicked.get(d.serial);
        if (k && Date.now() - k.at < KICK_MEMORY_MS) {
          rec.offlineRetries = k.retries;
          rec.authSeen = k.authSeen;
        }
        this.kicked.delete(d.serial);
        this.devices.set(d.serial, rec);
      }
      const wasReady = rec.view.adbState === 'device';
      if (rec.view.adbState !== d.state) {
        const extra = [d.model && `model:${d.model}`, d.product && `product:${d.product}`, d.transportId && `transport_id:${d.transportId}`].filter(Boolean).join(' ');
        this.log.add(d.serial, d.state === 'device' ? 'info' : 'warn', `adb 상태: ${rec.view.adbState || '(처음 감지)'} → ${d.state}${extra ? ` · ${extra}` : ''}`);
      }
      rec.view.adbState = d.state;
      // 폰 앱이 알려 준 이름(제조사 + 모델)이 있으면 그걸 계속 쓴다. adb 이름(SM A525F)으로 바뀌며 깜박이지 않게.
      if (d.model && !this.knownModels.has(d.serial)) this.knownModels.set(d.serial, d.model);
      rec.view.model = this.knownModels.get(d.serial) ?? rec.view.model;
      if (d.state === 'device' && !wasReady) void this.provision(d.serial);
      if (d.state !== 'device' && wasReady) {
        rec.view.steps = freshSteps();
        rec.view.connected = false;
      }
      if (AUTH_STATES.has(d.state) && !rec.authSeen) {
        rec.authSeen = true;
        this.log.add(d.serial, 'warn', '폰의 USB 디버깅 허용을 기다리는 중. 허용하기 전까지는 자동 재연결을 하지 않음 (끊으면 폰의 허용 창이 닫힘)');
      }
      if (d.state === 'device') {
        // 연결에 성공했으니 다음에 문제가 생기면 처음부터 다시 센다.
        rec.authSeen = false;
        rec.offlineRetries = 0;
      }
      rec.view.authPending = rec.authSeen && d.state !== 'device';
      if (d.state !== 'offline') rec.view.offlineGaveUp = false;
      if (d.state === 'offline' && !rec.authSeen) this.scheduleOfflineRetry(d.serial);
      else this.clearOfflineTimer(rec);
    }
    for (const serial of [...this.devices.keys()]) {
      if (seen.has(serial)) continue;
      const rec = this.devices.get(serial)!;
      this.clearTimers(rec);
      if (rec.token) this.tokens.delete(rec.token);
      const k = this.kicked.get(serial);
      this.log.add(serial, 'warn', k && Date.now() - k.at < KICK_MEMORY_MS ? 'adb 목록에서 잠깐 빠짐 (다시 연결하는 중)' : 'adb 목록에서 빠짐 (케이블이 빠졌거나 USB 연결이 끊김)');
      this.devices.delete(serial);
      // 케이블이 빠지면 WebSocket 도 곧 끊기지만, 표시는 바로 바꾼다.
      this.jobs.handleDisconnect(serial);
    }
    this.changed();
  }

  /**
   * offline 이 이어지면 그 폰만 몇 번 adb reconnect 로 다시 붙여 본다.
   * 폰의 허용을 기다리는 중(authSeen)이면 하지 않는다: 끊으면 폰의 허용 창이 닫혀 사용자가 누를 수 없다.
   * 그래도 안 되면 다른 adb 서버가 떠 있는지 확인해 화면에 알린다 (윈도우에서 흔한 원인).
   */
  private scheduleOfflineRetry(serial: string): void {
    const rec = this.devices.get(serial);
    if (!rec || rec.offlineTimer || rec.authSeen) return;
    rec.offlineTimer = setTimeout(() => {
      rec.offlineTimer = null;
      if (this.devices.get(serial) !== rec || rec.view.adbState !== 'offline' || rec.authSeen) return;
      void this.detectOtherAdbServer();
      if (rec.offlineRetries >= OFFLINE_MAX_RETRIES) {
        this.log.add(serial, 'error', `offline 이 계속돼 자동 재연결(${OFFLINE_MAX_RETRIES}번)을 멈춤. 케이블 · 포트 · 폰의 USB 디버깅 · 보안 프로그램을 확인하세요`);
        rec.view.offlineGaveUp = true;
        this.changed();
        return;
      }
      rec.offlineRetries++;
      this.log.add(serial, 'warn', `offline 이 ${OFFLINE_RETRY_MS / 1000}초 넘게 이어져 다시 연결 시도 (${rec.offlineRetries}/${OFFLINE_MAX_RETRIES})`);
      void this.reconnectDevice(serial).then(() => {
        // 다시 붙은 뒤에도 offline 이면 다음 시도를 건다. track-devices 가 상태를 다시 알려 준다.
        const now = this.devices.get(serial);
        if (now && now.view.adbState === 'offline') this.scheduleOfflineRetry(serial);
      });
    }, OFFLINE_RETRY_MS);
  }

  private clearOfflineTimer(rec: DeviceRec): void {
    if (rec.offlineTimer) clearTimeout(rec.offlineTimer);
    rec.offlineTimer = null;
  }

  /**
   * 그 폰 하나만 다시 붙인다 (adb -s <시리얼> reconnect, 어떤 상태든 받아 준다).
   * `adb reconnect offline` 은 쓰지 않는다: device 가 아닌 폰을 모두 끊어서, 허용 창을 띄운 unauthorized 폰까지 끊긴다.
   */
  private async reconnectDevice(serial: string): Promise<void> {
    const rec = this.devices.get(serial);
    if (rec) this.kicked.set(serial, { at: Date.now(), retries: rec.offlineRetries, authSeen: rec.authSeen });
    const r = await this.adb.run(['reconnect'], { serial, timeoutMs: 10_000 });
    if (r.code !== 0) this.log.add(serial, 'warn', `adb reconnect 실패: ${`${r.stderr} ${r.stdout}`.trim() || `종료 코드 ${r.code}`}`);
  }

  /**
   * 우리 포트가 아닌 adb 서버가 떠 있는지. 프로세스 목록으로 찾고(5037 이 아닌 포트 · 다른 프로그램의 adb 도),
   * 목록에 없어도 기본 포트 5037 이 열려 있으면 있다고 본다.
   */
  private async detectOtherAdbServer(): Promise<boolean> {
    let others = await listForeignAdbServers(this.opts.adbServerPort, this.platform).catch(() => [] as AdbServerProc[]);
    if (others.length === 0 && this.opts.adbServerPort !== DEFAULT_ADB_PORT && (await isPortListening(DEFAULT_ADB_PORT))) {
      others = [{ pid: 0, exe: '', port: DEFAULT_ADB_PORT }];
    }
    const found = others.length > 0;
    // 화면에 보여 줄 거라 경로 대신 프로그램 이름만 (전체 경로는 진단 실행의 adb 프로세스 목록에 있다)
    const desc = others.map((s) => `${s.exe ? s.exe.split(/[\\/]/).pop() : 'adb'} · 포트 ${s.port}${s.pid ? ` · PID ${s.pid}` : ''}`).join(', ');
    if (found !== !!this.adbState.otherServer || desc !== this.otherServerDesc) {
      this.log.add(null, found ? 'warn' : 'info', found ? `다른 adb 서버가 돌고 있음: ${desc}` : '다른 adb 서버 없음');
      this.otherServerDesc = desc;
      this.adbState = { ...this.adbState, otherServer: found, otherServerDetail: found ? desc : undefined };
      this.changed();
    }
    return found;
  }

  /** 다른 adb 서버를 모두 내린다: kill-server 로 먼저 부탁하고, 안 내려가면 프로세스를 끝낸다. */
  private async killForeignAdbServers(): Promise<void> {
    const others = await listForeignAdbServers(this.opts.adbServerPort, this.platform).catch(() => [] as AdbServerProc[]);
    const ports = new Set([DEFAULT_ADB_PORT, ...others.map((s) => s.port)]);
    ports.delete(this.opts.adbServerPort);
    for (const port of ports) {
      this.log.add(null, 'warn', `포트 ${port} 의 다른 adb 서버를 끔`);
      await this.adb.killServerOnPort(port);
    }
    await new Promise((r) => setTimeout(r, 1000));
    const left = await listForeignAdbServers(this.opts.adbServerPort, this.platform).catch(() => [] as AdbServerProc[]);
    for (const s of left) {
      this.log.add(null, 'warn', `kill-server 로 안 내려간 adb 서버를 강제 종료: ${s.exe} (PID ${s.pid}, 포트 ${s.port})`);
      await killPid(s.pid, this.platform);
    }
  }

  /**
   * 화면의 "다시 연결"(offline 폰). 다른 adb 서버가 폰을 잡고 있으면 그 서버를 끄고, offline 폰을 다시 붙인다.
   * 다른 프로그램(에뮬레이터 등)의 폰 연결은 끊기므로 화면에서 먼저 알리고 누르게 한다.
   */
  async fixOffline(): Promise<void> {
    this.log.add(null, 'info', '사용자가 offline 폰 다시 연결을 누름');
    if (await this.detectOtherAdbServer()) {
      await this.killForeignAdbServers();
      await this.detectOtherAdbServer();
    }
    // 사용자가 누른 것이니 횟수를 다시 센다. 허용 대기(unauthorized) 폰은 끊으면 허용 창이 닫히므로 건드리지 않는다.
    const targets = [...this.devices].filter(([, rec]) => rec.view.adbState === 'offline');
    for (const [, rec] of targets) {
      rec.offlineRetries = 0;
      rec.view.offlineGaveUp = false;
      this.clearOfflineTimer(rec);
    }
    await Promise.all(targets.map(([serial]) => this.reconnectDevice(serial)));
    for (const [serial] of targets) {
      const rec = this.devices.get(serial);
      if (rec?.view.adbState === 'offline') this.scheduleOfflineRetry(serial);
    }
  }

  /** adb 서버를 띄운 뒤 adb 키 상태를 남긴다. 키를 저장하지 못하면 폰의 "항상 허용"이 소용없어 매번 허용 창이 뜬다. */
  private logAdbKey(): void {
    try {
      const k = adbKeyInfo();
      if (!k.exists) this.log.add(null, 'warn', `adb 키 파일 없음: ${formatAdbKeyInfo(k)}`);
      else this.log.add(null, 'info', `adb 키 지문 ${k.fingerprint ?? '알 수 없음'} (폰의 허용 창 지문과 같아야 함) · ${k.dir}`);
    } catch (e) {
      this.log.add(null, 'warn', `adb 키 확인 실패: ${(e as Error).message}`);
    }
  }

  private setStep(serial: string, step: StepKey, status: StepStatus, detail?: string): void {
    const rec = this.devices.get(serial);
    if (!rec) return;
    const prev = rec.view.steps[step];
    if (prev.status !== status || prev.detail !== detail) {
      const level = status === 'error' ? 'error' : status === 'warn' ? 'warn' : 'info';
      this.log.add(serial, level, `[${STEP_LABELS[step]}] ${STATUS_TEXT[status]}${detail ? ` · ${detail}` : ''}`);
    }
    rec.view.steps[step] = { status, detail };
    this.changed();
  }

  private async provision(serial: string, reinstall = false): Promise<void> {
    const rec = this.devices.get(serial);
    if (!rec || rec.provisioning || this.stopping) return;
    rec.provisioning = true;
    rec.view.steps = freshSteps();
    if (rec.token) this.tokens.delete(rec.token);
    const token = randomBytes(16).toString('hex');
    rec.token = token;
    this.tokens.set(token, serial);
    this.changed();
    try {
      const p = new Provisioner(this.adb, serial, this.opts.apk, this.opts.bridgePort, token, (s, st, det) => this.setStep(serial, s, st, det), { reinstall });
      const ok = await p.run();
      if (!ok || !this.devices.has(serial)) return;
      if (this.ws.isConnected(serial) && rec.view.connected) return; // 서비스가 벌써 hello 를 보냄
      this.setStep(serial, 'connect', 'running', '폰 앱의 접속을 기다리는 중');
      if (rec.connectTimer) clearTimeout(rec.connectTimer);
      rec.connectTimer = setTimeout(() => {
        rec.connectTimer = null;
        if (!rec.view.connected && this.devices.has(serial)) {
          this.setStep(serial, 'connect', 'error', '폰 앱이 접속하지 않습니다. 폰에서 "이호원의 시스템" 앱을 열어 보거나 "다시 연결"을 눌러 주세요');
        }
      }, CONNECT_TIMEOUT_MS);
    } catch (e) {
      const running = Object.entries(rec.view.steps).find(([, v]) => v.status === 'running')?.[0] as StepKey | undefined;
      this.setStep(serial, running ?? 'install', 'error', (e as Error).message);
    } finally {
      rec.provisioning = false;
    }
  }

  private onSession(serial: string, hello: HelloMsg): void {
    const rec = this.devices.get(serial);
    if (!rec) {
      // adb 목록에서 빠진 기기의 토큰이면 받지 않는다.
      this.ws.closeSession(serial);
      return;
    }
    if (rec.connectTimer) clearTimeout(rec.connectTimer);
    rec.connectTimer = null;
    if (rec.recoverTimer) clearTimeout(rec.recoverTimer);
    rec.recoverTimer = null;
    rec.recoverCount = 0;
    rec.view.connected = true;
    this.log.add(serial, 'info', `폰 앱 접속 · ${hello.device.manufacturer} ${hello.device.model} · Android ${hello.device.androidVersion} · 앱 v${hello.device.appVersionName}`);
    rec.view.info = hello.device;
    this.knownModels.set(serial, `${hello.device.manufacturer} ${hello.device.model}`);
    rec.view.sims = Array.isArray(hello.sims) ? hello.sims : [];
    rec.view.permissions = hello.permissions;
    rec.view.features = Array.isArray(hello.features) ? hello.features.map(String) : [];
    const d = hello.device;
    rec.view.steps.connect = { status: 'ok', detail: `${d.manufacturer} ${d.model} · Android ${d.androidVersion} · 앱 v${d.appVersionName}` };
    if (hello.permissions && !hello.permissions.sendSms) {
      rec.view.steps.permissions = { status: 'error', detail: '문자 전송 권한이 없습니다. 폰에 뜬 "이호원의 시스템" 화면에서 권한을 허용해 주세요' };
    } else if (rec.view.steps.permissions.status !== 'ok') {
      rec.view.steps.permissions = { status: 'ok', detail: '폰 앱에서 확인됨' };
    }
    this.jobs.handleHello(serial, hello);
    this.changed();
  }

  private onSessionClose(serial: string): void {
    if (this.stopping) return; // 종료하며 우리가 닫은 연결. adb 를 다시 부르면 안 된다
    const rec = this.devices.get(serial);
    if (rec) {
      this.log.add(serial, 'warn', '폰 앱과의 연결이 끊김');
      rec.view.connected = false;
      if (rec.view.steps.connect.status === 'ok') rec.view.steps.connect = { status: 'running', detail: '연결이 끊겼습니다. 다시 접속을 기다리는 중' };
      void this.checkStillInstalled(serial);
      this.scheduleSessionRecover(serial);
    }
    this.jobs.handleDisconnect(serial);
    this.failHistoryWaits(serial);
    this.changed();
  }

  /**
   * 폰 앱이 스스로 다시 접속하지 못하면(터널이 사라짐 · 서비스가 죽음) 터널과 서비스를 다시 세운다.
   * 폰 앱이 지워진 경우(설치 단계 오류)는 사용자가 "앱 다시 설치"를 눌러야 하므로 건드리지 않는다.
   */
  private scheduleSessionRecover(serial: string): void {
    const rec = this.devices.get(serial);
    if (!rec || rec.recoverTimer) return;
    rec.recoverTimer = setTimeout(() => {
      rec.recoverTimer = null;
      if (this.devices.get(serial) !== rec || rec.view.connected || rec.provisioning || rec.view.adbState !== 'device') return;
      if (rec.view.steps.install.status === 'error' || this.resetting) return;
      if (rec.recoverCount >= SESSION_RECOVER_MAX) {
        this.setStep(serial, 'connect', 'error', '폰 앱이 다시 접속하지 않습니다. "연결 초기화"를 누르거나 케이블을 다시 꽂아 주세요');
        return;
      }
      rec.recoverCount++;
      this.log.add(serial, 'warn', `폰 앱이 ${SESSION_RECOVER_MS / 1000}초 넘게 다시 접속하지 않아 터널 · 서비스를 다시 세움 (${rec.recoverCount}/${SESSION_RECOVER_MAX})`);
      void this.provision(serial).then(() => {
        if (this.devices.get(serial) === rec && !rec.view.connected) this.scheduleSessionRecover(serial);
      });
    }, SESSION_RECOVER_MS);
  }

  private clearTimers(rec: DeviceRec): void {
    if (rec.connectTimer) clearTimeout(rec.connectTimer);
    if (rec.offlineTimer) clearTimeout(rec.offlineTimer);
    if (rec.recoverTimer) clearTimeout(rec.recoverTimer);
    rec.connectTimer = rec.offlineTimer = rec.recoverTimer = null;
  }

  /** 연결이 끊긴 이유가 폰 앱 삭제면 설치 단계를 오류로 바꿔 화면에 '앱 다시 설치'가 뜨게 한다. */
  private async checkStillInstalled(serial: string): Promise<void> {
    const rec = this.devices.get(serial);
    if (!rec || rec.provisioning || rec.view.adbState !== 'device') return;
    try {
      const p = new Provisioner(this.adb, serial, this.opts.apk, this.opts.bridgePort, rec.token ?? '', () => {});
      const installed = await p.installedVersion();
      if (installed == null && this.devices.get(serial) === rec && !rec.provisioning && !rec.view.connected) {
        this.setStep(serial, 'install', 'error', '폰 앱이 설치돼 있지 않습니다');
      }
    } catch {
      // 케이블이 빠지는 중이면 확인 실패는 무시한다
    }
  }
}

function isPortListening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = createConnection({ host: '127.0.0.1', port });
    const done = (v: boolean) => (sock.destroy(), resolve(v));
    sock.setTimeout(1000, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}
