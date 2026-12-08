import { EventEmitter } from 'node:events';
import { createConnection } from 'node:net';
import { arch, release } from 'node:os';
import { DiagLog } from './DiagLog';
import { randomBytes } from 'node:crypto';
import { AdbRunner } from './adb/AdbRunner';
import { adbKeyInfo, adbServerLogPath, formatAdbKeyInfo, listAdbProcesses, tailFile } from './adb/adbHost';
import { DeviceWatcher, type AdbDevice } from './adb/DeviceWatcher';
import { Provisioner, type ApkInfo } from './adb/Provisioner';
import { WsServer } from './bridge/WsServer';
import { JobManager } from './job/JobManager';
import type { HelloMsg, PhoneToPc } from '../shared/protocol';
import { STEP_LABELS, STEP_ORDER, type AppState, type DiagLogs, type DeviceView, type StartJobRequest, type StepKey, type StepStatus } from '../shared/state';

const CONNECT_TIMEOUT_MS = 20_000;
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
  private bridgeState: AppState['bridge'];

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
    this.ws.on('message', (serial: string, msg: PhoneToPc) => this.jobs.handleMessage(serial, msg));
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
    try {
      const version = await this.adb.version();
      await this.adb.startServer();
      this.adbState = { ...this.adbState, ok: true, version, error: undefined };
      this.log.add(null, 'info', `adb 서버 시작 (포트 ${this.opts.adbServerPort}) · ${version} · ${this.opts.adbPath}`);
      this.logAdbKey();
      this.watcher.start();
    } catch (e) {
      this.log.add(null, 'error', `adb 실행 실패: ${(e as Error).message} · ${this.opts.adbPath}`);
      this.adbState = { ...this.adbState, ok: false, error: `adb 실행 실패: ${(e as Error).message}` };
    }
    this.changed();
  }

  async shutdown(): Promise<void> {
    try {
      this.watcher.stop();
      for (const [serial, rec] of this.devices) {
        if (rec.connectTimer) clearTimeout(rec.connectTimer);
        if (rec.offlineTimer) clearTimeout(rec.offlineTimer);
        this.ws.closeSession(serial);
        if (rec.view.adbState === 'device') await Provisioner.cleanup(this.adb, serial, this.opts.bridgePort);
      }
      await this.ws.close();
    } finally {
      // 정리 중 오류가 나도, start-server 가 시간 초과로 실패했어도 서버는 떠 있을 수 있으니 항상 내린다.
      // 남은 adb 서버는 설치 폴더의 adb.exe 를 쥐고 있어 윈도우에서 삭제 · 재설치를 막는다 (build/installer.nsh 참고).
      await this.adb.killServer().catch(() => undefined);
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
    if (this.opts.adbServerPort !== DEFAULT_ADB_PORT) {
      lines.push(`다른 adb 서버 ${DEFAULT_ADB_PORT}: ${(await this.detectOtherAdbServer()) ? '열림 (다른 프로그램의 adb 가 돌고 있음)' : '닫힘'}`);
    }
    lines.push(`연결 서버 ${this.opts.bridgePort}: ${this.bridgeState.listening ? '동작 중' : `멈춤 ${this.bridgeState.error ?? ''}`}`);
    lines.push('', '# adb 키 (폰의 "USB 디버깅 허용"이 기억하는 이 PC 의 키)', formatAdbKeyInfo(adbKeyInfo()));
    lines.push('', '# adb 프로세스', await listAdbProcesses());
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
    return this.jobs.start(req);
  }

  // ---- 내부 ----

  private changed(): void {
    this.emit('change');
  }

  private onDevices(list: AdbDevice[]): void {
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
      if (d.state === 'offline' && !rec.authSeen) this.scheduleOfflineRetry(d.serial);
      else this.clearOfflineTimer(rec);
    }
    for (const serial of [...this.devices.keys()]) {
      if (seen.has(serial)) continue;
      const rec = this.devices.get(serial)!;
      if (rec.connectTimer) clearTimeout(rec.connectTimer);
      if (rec.offlineTimer) clearTimeout(rec.offlineTimer);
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

  private async detectOtherAdbServer(): Promise<boolean> {
    if (this.opts.adbServerPort === DEFAULT_ADB_PORT) return false;
    const found = await isPortListening(DEFAULT_ADB_PORT);
    if (found !== !!this.adbState.otherServer) {
      this.log.add(null, found ? 'warn' : 'info', found ? `다른 adb 서버가 포트 ${DEFAULT_ADB_PORT} 에서 돌고 있음` : `포트 ${DEFAULT_ADB_PORT} 의 다른 adb 서버 없음`);
      this.adbState = { ...this.adbState, otherServer: found };
      this.changed();
    }
    return found;
  }

  /**
   * 화면의 "다시 연결"(offline 폰). 다른 adb 서버가 폰을 잡고 있으면 그 서버를 끄고, offline 폰을 다시 붙인다.
   * 다른 프로그램(에뮬레이터 등)의 폰 연결은 끊기므로 화면에서 먼저 알리고 누르게 한다.
   */
  async fixOffline(): Promise<void> {
    this.log.add(null, 'info', '사용자가 offline 폰 다시 연결을 누름');
    if (await this.detectOtherAdbServer()) {
      this.log.add(null, 'warn', `포트 ${DEFAULT_ADB_PORT} 의 다른 adb 서버를 끔`);
      await this.adb.killServerOnPort(DEFAULT_ADB_PORT);
      await new Promise((r) => setTimeout(r, 1000));
      await this.detectOtherAdbServer();
    }
    // 사용자가 누른 것이니 횟수를 다시 센다. 허용 대기(unauthorized) 폰은 끊으면 허용 창이 닫히므로 건드리지 않는다.
    const targets = [...this.devices].filter(([, rec]) => rec.view.adbState === 'offline');
    for (const [, rec] of targets) {
      rec.offlineRetries = 0;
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
    if (!rec || rec.provisioning) return;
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
    rec.view.connected = true;
    this.log.add(serial, 'info', `폰 앱 접속 · ${hello.device.manufacturer} ${hello.device.model} · Android ${hello.device.androidVersion} · 앱 v${hello.device.appVersionName}`);
    rec.view.info = hello.device;
    this.knownModels.set(serial, `${hello.device.manufacturer} ${hello.device.model}`);
    rec.view.sims = Array.isArray(hello.sims) ? hello.sims : [];
    rec.view.permissions = hello.permissions;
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
    const rec = this.devices.get(serial);
    if (rec) {
      this.log.add(serial, 'warn', '폰 앱과의 연결이 끊김');
      rec.view.connected = false;
      if (rec.view.steps.connect.status === 'ok') rec.view.steps.connect = { status: 'running', detail: '연결이 끊겼습니다. 다시 접속을 기다리는 중' };
      void this.checkStillInstalled(serial);
    }
    this.jobs.handleDisconnect(serial);
    this.changed();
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
