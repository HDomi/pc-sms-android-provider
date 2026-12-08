import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
  return path.join(env.TMPDIR || '/tmp', `adb.${uid}.log`);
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
