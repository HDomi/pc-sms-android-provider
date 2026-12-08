import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PHONE_VENDORS, type UsbDevice } from '../../shared/troubleshoot';

/**
 * PC 쪽 adb 상태를 진단용으로 모은다: adb 키(폰의 "USB 디버깅 허용"이 기억하는 PC 의 신분증) · 떠 있는 adb 프로세스 · adb 서버 로그.
 * 폰이 unauthorized / offline 에서 못 벗어날 때 원인을 가르는 데 쓴다.
 */

export interface AdbKeyInfo {
  dir: string;
  /** adbkey.pub 가 있으면 폰의 허용 창에 뜨는 것과 같은 RSA 지문 (MD5, AA:BB:..) */
  fingerprint?: string;
  exists: boolean;
  writable: boolean;
  modified?: Date;
  error?: string;
}

/** adb 가 키를 두는 폴더. adb 는 ANDROID_USER_HOME, 없으면 홈 폴더의 .android 를 쓴다. */
export function adbKeyDir(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  if (env.ANDROID_USER_HOME) return env.ANDROID_USER_HOME;
  return path.join(home, '.android');
}

/**
 * 폰의 "USB 디버깅을 허용하시겠습니까?" 창에 뜨는 지문과 같은 값.
 * 안드로이드는 adbkey.pub 의 base64 부분을 풀어 MD5 를 구하고 대문자 16진수를 : 로 잇는다.
 */
export function adbKeyFingerprint(pub: string): string | undefined {
  const b64 = pub.trim().split(/\s+/)[0];
  if (!b64) return undefined;
  const raw = Buffer.from(b64, 'base64');
  if (raw.length === 0) return undefined;
  return createHash('md5')
    .update(raw)
    .digest('hex')
    .toUpperCase()
    .match(/.{2}/g)!
    .join(':');
}

export function adbKeyInfo(dir = adbKeyDir()): AdbKeyInfo {
  const key = path.join(dir, 'adbkey');
  const info: AdbKeyInfo = { dir, exists: false, writable: false };
  try {
    fs.accessSync(fs.existsSync(dir) ? dir : path.dirname(dir), fs.constants.W_OK);
    info.writable = true;
  } catch {
    info.writable = false;
  }
  try {
    const st = fs.statSync(key);
    info.exists = true;
    info.modified = st.mtime;
  } catch {
    return info;
  }
  try {
    info.fingerprint = adbKeyFingerprint(fs.readFileSync(`${key}.pub`, 'utf8'));
  } catch (e) {
    info.error = `adbkey.pub 을 읽지 못함: ${(e as Error).message}`;
  }
  return info;
}

export function formatAdbKeyInfo(k: AdbKeyInfo): string {
  if (!k.exists) {
    return `${k.dir}${path.sep}adbkey 없음 · 폴더 쓰기 ${k.writable ? '가능' : '불가'}${k.writable ? '' : ' → 키를 저장하지 못해 adb 를 켤 때마다 키가 바뀌고, 폰의 "항상 허용"이 소용없음'}`;
  }
  return [
    `${k.dir}${path.sep}adbkey · 만든 시각 ${k.modified?.toLocaleString() ?? '-'} · 폴더 쓰기 ${k.writable ? '가능' : '불가'}`,
    `지문 ${k.fingerprint ?? k.error ?? '알 수 없음'} (폰의 허용 창에 뜨는 지문과 같아야 함)`,
  ].join('\n');
}

/** adb 서버가 남기는 로그 파일 위치 (윈도우: %TEMP%\adb.log, 그 외: $TMPDIR/adb.<uid>.log) */
export function adbServerLogPath(platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  if (platform === 'win32') return path.join(os.tmpdir(), 'adb.log');
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
  return path.posix.join(env.TMPDIR || '/tmp', `adb.${uid}.log`);
}

/** 파일 끝 n 줄. 없으면 undefined. 큰 파일도 끝부분만 읽는다. */
export function tailFile(file: string, lines: number, maxBytes = 64 * 1024): string | undefined {
  let fd: number;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return undefined;
  }
  try {
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, maxBytes);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const all = buf.toString('utf8').split(/\r?\n/);
    if (all.at(-1) === '') all.pop();
    return all.slice(-lines).join('\n');
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * 이름에 adb 가 들어간 프로세스 목록 (경로 · 명령줄). 다른 프로그램의 adb(nox_adb, HD-Adb 등)나
 * 예전 설치 폴더에 남은 adb 서버를 찾는 데 쓴다.
 */
export function listAdbProcesses(platform = process.platform, timeoutMs = 8_000): Promise<string> {
  return new Promise((resolve) => {
    if (platform === 'win32') {
      const ps =
        "Get-CimInstance Win32_Process -Filter \"Name like '%adb%'\" | ForEach-Object { '{0}  {1}  {2}' -f $_.ProcessId, $_.ExecutablePath, $_.CommandLine }";
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) =>
        resolve(String(stdout).trim() || (err ? `확인 실패: ${String(stderr || err.message).trim()}` : '(없음)')),
      );
      return;
    }
    execFile('ps', ['-axo', 'pid=,command='], { timeout: timeoutMs }, (err, stdout) => {
      if (err) return resolve(`확인 실패: ${err.message}`);
      const rows = String(stdout)
        .split('\n')
        .filter((l) => /(^|[\\/\s])[\w-]*adb[\w.-]*(\s|$)/i.test(l.trim()))
        .map((l) => l.trim());
      resolve(rows.join('\n') || '(없음)');
    });
  });
}

/** 떠 있는 adb 서버 하나 */
export interface AdbServerProc {
  pid: number;
  exe: string;
  port: number;
}

/**
 * 프로세스 목록(한 줄에 `PID<TAB>실행 파일<TAB>명령줄`)에서 adb 서버만 골라낸다.
 * 서버는 명령줄에 `server` 가 있고(fork-server server · nodaemon server), 포트는 `-L tcp:N` 또는 `-P N`, 없으면 5037.
 * 이름에 adb 가 들어간 다른 프로그램의 adb(nox_adb, HD-Adb, adb_server 등)도 잡는다.
 */
export function parseAdbServers(rows: string): AdbServerProc[] {
  const out: AdbServerProc[] = [];
  for (const line of rows.split(/\r?\n/)) {
    const [pidS, exe = '', cmd = ''] = line.split('\t');
    const pid = parseInt(pidS, 10);
    if (!pid) continue;
    const name = (exe || cmd.split(/\s+/)[0] || '').split(/[\/]/).pop() ?? '';
    if (!/adb/i.test(name)) continue;
    if (!/(^|\s)(fork-server\s+)?server(\s|$)/.test(cmd) && !/\bnodaemon\b/.test(cmd)) continue;
    const port = Number(/-L\s+tcp:(\d+)/.exec(cmd)?.[1] ?? /-P\s+(\d+)/.exec(cmd)?.[1] ?? 5037);
    out.push({ pid, exe, port });
  }
  return out;
}

/**
 * 우리 포트가 아닌 다른 adb 서버들. 윈도우에서는 adb 서버 둘이 한 폰의 USB 를 서로 잡으려 해 offline 이 된다.
 * (같은 adb.exe 라도 포트가 다르면 다른 서버다. 예: 명령 창에서 그냥 `adb devices` 를 치면 5037 에 서버가 뜬다)
 */
export function listForeignAdbServers(ourPort: number, platform = process.platform, timeoutMs = 8_000): Promise<AdbServerProc[]> {
  return new Promise((resolve) => {
    const done = (stdout: string) => resolve(parseAdbServers(stdout).filter((s) => s.port !== ourPort && s.pid !== process.pid));
    if (platform === 'win32') {
      const ps =
        "Get-CimInstance Win32_Process -Filter \"Name like '%adb%'\" | ForEach-Object { '{0}{3}{1}{3}{2}' -f $_.ProcessId, $_.ExecutablePath, $_.CommandLine, [char]9 }";
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: timeoutMs, windowsHide: true }, (_e, stdout) => done(String(stdout ?? '')));
      return;
    }
    execFile('ps', ['-axo', 'pid=,command='], { timeout: timeoutMs }, (_e, stdout) =>
      done(
        String(stdout ?? '')
          .split('\n')
          .map((l) => {
            const m = /^\s*(\d+)\s+(.*)$/.exec(l);
            return m ? `${m[1]}\t${m[2].split(/\s+/)[0]}\t${m[2]}` : '';
          })
          .join('\n'),
      ),
    );
  });
}

/** 프로세스를 강제로 끝낸다 (kill-server 로 안 내려가는 다른 버전 · 다른 프로그램의 adb 서버용) */
export function killPid(pid: number, platform = process.platform): Promise<void> {
  return new Promise((resolve) => {
    if (platform === 'win32') {
      execFile('taskkill', ['/PID', String(pid), '/F', '/T'], { timeout: 8_000, windowsHide: true }, () => resolve());
      return;
    }
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // 이미 끝남
    }
    resolve();
  });
}

/**
 * 윈도우 전용 진단: 폰 USB 드라이버 상태와 USB 선택적 일시 중단(절전) 설정.
 * 드라이버가 없거나 오류면 폰이 아예 안 잡히고, USB 절전이 켜져 있으면 한동안 가만두면 offline 이 될 수 있다.
 */
export function windowsUsbDiagnostics(timeoutMs = 15_000): Promise<string> {
  const ps = [
    "$d = Get-PnpDevice -PresentOnly | Where-Object { $_.Class -eq 'AndroidUsbDeviceClass' -or $_.FriendlyName -match 'ADB|Android|SAMSUNG Mobile' -or ($_.Status -ne 'OK' -and $_.InstanceId -like 'USB*') }",
    "if ($d) { $d | ForEach-Object { '{0}  {1}  {2}' -f $_.Status, $_.Class, $_.FriendlyName } } else { '(안드로이드 USB 장치 없음: 케이블 · 드라이버 확인)' }",
    "''",
    "'# USB 선택적 일시 중단 (0x00000000 = 사용 안 함이 좋음)'",
    "powercfg /qh SCHEME_CURRENT 2a737441-1930-4402-8d77-b2bebba308a3 48e6b7a6-50f5-4782-a5d4-53bb8f07e226 | Select-String '0x0000000' | ForEach-Object { $_.Line.Trim() }",
  ].join('; ');
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) =>
      resolve(String(stdout).trim() || (err ? `확인 실패: ${String(stderr || err.message).trim()}` : '(없음)')),
    );
  });
}

const USB_SUSPEND = ['2a737441-1930-4402-8d77-b2bebba308a3', '48e6b7a6-50f5-4782-a5d4-53bb8f07e226'];

function powershell(script: string, timeoutMs = 15_000): Promise<{ ok: boolean; out: string }> {
  // 한글 장치 이름이 깨지지 않게 출력은 UTF-8 로
  const ps = `[Console]::OutputEncoding = [Text.Encoding]::UTF8; ${script}`;
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: timeoutMs, windowsHide: true, encoding: 'utf8' }, (err, stdout) =>
      resolve({ ok: !err, out: String(stdout ?? '') }),
    );
  });
}

/** `상태<TAB>클래스<TAB>이름<TAB>장치 ID` 줄들을 읽는다 */
export function parseUsbProbe(out: string): UsbDevice[] {
  return out
    .split(/\r?\n/)
    .map((l) => l.split('\t'))
    .filter((p) => p.length >= 4 && p[3].trim())
    .map(([status, cls, name, id]) => ({ status: status.trim(), cls: cls.trim(), name: name.trim(), id: id.trim() }));
}

/**
 * 윈도우 장치 관리자에서 폰으로 보이는 USB 장치 (제조사 VID 또는 ADB · Android 이름). 못 읽으면 null.
 * 케이블 · 드라이버 · USB 디버깅 중 무엇이 문제인지 가르는 데 쓴다.
 */
export async function windowsUsbProbe(): Promise<UsbDevice[] | null> {
  const vids = Object.keys(PHONE_VENDORS).join('|');
  const r = await powershell(
    `Get-PnpDevice -PresentOnly | Where-Object { $_.InstanceId -match '^USB.VID_(${vids})' -or $_.Class -eq 'AndroidUsbDeviceClass' -or $_.FriendlyName -match 'ADB Interface|SAMSUNG_Android' } | ForEach-Object { '{0}{4}{1}{4}{2}{4}{3}' -f $_.Status, $_.Class, $_.FriendlyName, $_.InstanceId, [char]9 }`,
  );
  return r.ok ? parseUsbProbe(r.out) : null;
}

/** 윈도우 USB 선택적 일시 중단(절전)이 켜져 있는지 (전원 연결 시 기준). 모르면 null. */
export async function usbSuspendEnabled(): Promise<boolean | null> {
  const r = await powershell(`powercfg /qh SCHEME_CURRENT ${USB_SUSPEND.join(' ')}`);
  // 출력은 언어마다 다르지만 현재 값 줄만 0x 로 시작한다: 첫째가 AC(전원 연결), 둘째가 DC(배터리)
  const vals = [...r.out.matchAll(/0x([0-9a-f]{8})/gi)].map((m) => parseInt(m[1], 16));
  return r.ok && vals.length > 0 ? vals.some((v) => v !== 0) : null;
}

/** USB 절전을 끈다 (현재 전원 구성표의 AC · DC 모두). 끈 뒤 다시 읽어 확인한다. */
export async function disableUsbSuspend(): Promise<boolean> {
  const g = USB_SUSPEND.join(' ');
  await powershell(`powercfg /setacvalueindex SCHEME_CURRENT ${g} 0; powercfg /setdcvalueindex SCHEME_CURRENT ${g} 0; powercfg /setactive SCHEME_CURRENT`);
  return (await usbSuspendEnabled()) === false;
}
