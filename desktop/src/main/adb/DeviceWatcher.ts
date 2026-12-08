import { EventEmitter } from 'node:events';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { AdbRunner } from './AdbRunner';

export interface AdbDevice {
  serial: string;
  /** device(사용 가능) | unauthorized(폰에서 허용 안 누름) | offline | no permissions | ... */
  state: string;
  model?: string;
  product?: string;
  transportId?: string;
}

/**
 * `adb track-devices -l` 출력(4자리 16진수 길이 + 본문)을 읽어
 * 기기 목록이 바뀔 때마다 'devices' 이벤트를 낸다. adb 가 죽으면 2초 뒤 다시 띄운다.
 */
export class DeviceWatcher extends EventEmitter {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private buf = '';
  private stopped = false;
  private restartTimer: NodeJS.Timeout | null = null;

  constructor(private adb: AdbRunner) {
    super();
  }

  start(): void {
    this.stopped = false;
    this.spawn();
  }

  stop(): void {
    this.stopped = true;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.proc?.kill();
    this.proc = null;
  }

  private spawn(): void {
    this.buf = '';
    let proc: ChildProcessWithoutNullStreams;
    try {
      proc = this.adb.spawnTrackDevices();
    } catch (e) {
      this.emit('error', e);
      this.scheduleRestart();
      return;
    }
    this.proc = proc;
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk: string) => this.onData(chunk));
    let stderr = '';
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (d: string) => (stderr += d));
    proc.on('error', (e) => this.emit('error', e));
    proc.on('close', () => {
      if (this.proc !== proc) return;
      this.proc = null;
      if (this.stopped) return;
      if (stderr.trim()) this.emit('error', new Error(stderr.trim()));
      this.emit('devices', []);
      this.scheduleRestart();
    });
  }

  private scheduleRestart(): void {
    if (this.stopped) return;
    this.restartTimer = setTimeout(() => this.spawn(), 2000);
  }

  private onData(chunk: string): void {
    // 윈도우 adb 는 본문의 \n 을 \r\n 으로 내보내 길이 헤더보다 길어진다 → \r 를 빼야 프레임이 맞는다.
    // 조각 경계에서 \r 과 \n 이 나뉘어도 버퍼 전체에 적용하므로 다음 조각에서 합쳐진다.
    this.buf = (this.buf + chunk).replace(/\r\n/g, '\n');
    for (;;) {
      // 프레임 사이에 남은 줄바꿈 · 공백은 버린다 (길이 헤더는 항상 16진수 4자리).
      this.buf = this.buf.replace(/^\s+/, '');
      if (this.buf.length < 4) return;
      const len = parseInt(this.buf.slice(0, 4), 16);
      if (Number.isNaN(len)) {
        // 프레임이 깨졌으면 버리고 다음 프레임을 기다린다.
        this.buf = '';
        return;
      }
      if (this.buf.length < 4 + len) return;
      const payload = this.buf.slice(4, 4 + len);
      this.buf = this.buf.slice(4 + len);
      this.emit('devices', parseDeviceList(payload));
    }
  }
}

/** track-devices / devices -l 의 본문을 파싱한다. 예: `R3CN80XXXX\tdevice product:a52q model:SM_A525F device:a52q transport_id:1` */
export function parseDeviceList(payload: string): AdbDevice[] {
  const out: AdbDevice[] = [];
  for (const line of payload.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    const m = /^(\S+)\s+(.+)$/.exec(t);
    if (!m) continue;
    const serial = m[1];
    const rest = m[2].trim();
    // 상태는 "no permissions (...)" 처럼 공백을 포함할 수 있으므로, key:value 가 나오기 전까지를 상태로 본다.
    const tokens = rest.split(/\s+/);
    const stateParts: string[] = [];
    const kv: Record<string, string> = {};
    for (const tok of tokens) {
      const kvm = /^([a-z_]+):(.*)$/.exec(tok);
      if (kvm && stateParts.length > 0) kv[kvm[1]] = kvm[2];
      else if (Object.keys(kv).length === 0) stateParts.push(tok);
    }
    out.push({
      serial,
      state: stateParts.join(' '),
      model: kv.model?.replace(/_/g, ' '),
      product: kv.product,
      transportId: kv.transport_id,
    });
  }
  return out;
}
