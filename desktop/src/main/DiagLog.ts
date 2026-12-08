import type { LogEntry } from '../shared/state';
import type { AdbCommandResult } from './adb/AdbRunner';

const MAX = 300;
const OUTPUT_MAX = 600;

/** 기기별 · 전체 진단 로그. 최근 MAX 줄만 메모리에 둔다. */
export class DiagLog {
  private global: LogEntry[] = [];
  private devices = new Map<string, LogEntry[]>();

  add(serial: string | null, level: LogEntry['level'], msg: string): void {
    const list = serial ? this.devices.get(serial) ?? this.devices.set(serial, []).get(serial)! : this.global;
    list.push({ t: Date.now(), level, msg });
    if (list.length > MAX) list.splice(0, list.length - MAX);
  }

  get(serial?: string | null): { global: LogEntry[]; device: LogEntry[] } {
    return { global: [...this.global], device: serial ? [...(this.devices.get(serial) ?? [])] : [] };
  }

  /** adb 명령 결과를 한 줄로. 실패면 error, 성공이면 info. */
  adbCommand(r: AdbCommandResult): void {
    const args = redact(r.args).join(' ');
    const out = trim(`${r.stdout}\n${r.stderr}`);
    const failed = r.code !== 0;
    this.add(r.serial ?? null, failed ? 'error' : 'info', `$ adb ${args} → 종료 코드 ${r.code} (${r.ms}ms)${out ? `\n${out}` : ''}`);
  }
}

/** 폰 앱 접속 토큰은 로그에 남기지 않는다 */
export function redact(args: string[]): string[] {
  return args.map((a, i) => (args[i - 1] === 'token' ? '<가림>' : a));
}

function trim(s: string): string {
  const t = s.trim();
  return t.length > OUTPUT_MAX ? `${t.slice(0, OUTPUT_MAX)}… (${t.length}자 중 앞부분)` : t;
}
