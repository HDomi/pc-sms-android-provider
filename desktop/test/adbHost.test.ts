import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { adbKeyDir, adbKeyFingerprint, adbKeyInfo, adbServerLogPath, formatAdbKeyInfo, tailFile, parseAdbServers } from '../src/main/adb/adbHost';

describe('adb 키', () => {
  it('지문은 adbkey.pub 의 base64 를 푼 값의 MD5 (폰 허용 창과 같은 형식)', () => {
    // base64("hello") → md5("hello") = 5d41402abc4b2a76b9719d911017c592
    expect(adbKeyFingerprint(`${Buffer.from('hello').toString('base64')} user@PC\n`)).toBe('5D:41:40:2A:BC:4B:2A:76:B9:71:9D:91:10:17:C5:92');
    expect(adbKeyFingerprint('')).toBeUndefined();
  });

  it('ANDROID_USER_HOME 이 있으면 그 폴더, 없으면 홈의 .android', () => {
    expect(adbKeyDir({ ANDROID_USER_HOME: '/x/y' }, '/home/u')).toBe('/x/y');
    expect(adbKeyDir({}, '/home/u')).toBe(path.join('/home/u', '.android'));
  });

  it('키 파일이 있으면 지문과 시각을, 없으면 없다고 알려 준다', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smsb-key-'));
    try {
      expect(adbKeyInfo(dir).exists).toBe(false);
      expect(formatAdbKeyInfo(adbKeyInfo(dir))).toContain('adbkey 없음');
      fs.writeFileSync(path.join(dir, 'adbkey'), 'private');
      fs.writeFileSync(path.join(dir, 'adbkey.pub'), `${Buffer.from('hello').toString('base64')} user@PC`);
      const k = adbKeyInfo(dir);
      expect(k.exists).toBe(true);
      expect(k.writable).toBe(true);
      expect(k.fingerprint).toBe('5D:41:40:2A:BC:4B:2A:76:B9:71:9D:91:10:17:C5:92');
      expect(formatAdbKeyInfo(k)).toContain('지문 5D:41');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('adb 서버 로그', () => {
  it('윈도우는 %TEMP%\\adb.log, 그 외는 $TMPDIR/adb.<uid>.log', () => {
    expect(adbServerLogPath('win32')).toBe(path.join(os.tmpdir(), 'adb.log'));
    expect(adbServerLogPath('darwin', { TMPDIR: '/t' })).toMatch(/^\/t\/adb\.\d+\.log$/);
  });

  it('파일 끝 n 줄만 읽고, 없으면 undefined', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smsb-log-'));
    try {
      const f = path.join(dir, 'adb.log');
      fs.writeFileSync(f, Array.from({ length: 100 }, (_, i) => `line ${i}`).join('\r\n') + '\r\n');
      expect(tailFile(f, 3)).toBe('line 97\nline 98\nline 99');
      expect(tailFile(path.join(dir, 'none.log'), 3)).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('다른 adb 서버 찾기', () => {
  it('서버 프로세스만, 포트와 함께 고른다', () => {
    const ours = String.raw`C:\App\platform-tools\adb.exe`;
    const nox = String.raw`C:\Nox\bin\nox_adb.exe`;
    const rows = [
      `18116\t${ours}\tadb -L tcp:5137 fork-server server --reply-fd 596`,
      `2216\t${ours}\t${ours} track-devices -l`,
      `32584\t${ours}\tadb -L tcp:5037 fork-server server --reply-fd 612`,
      `4000\t${nox}\tnox_adb.exe fork-server server`,
      '4100\t/usr/bin/adb\tadb -P 6000 nodaemon server',
      String.raw`500	C:\Windows\notepad.exe	notepad server`,
    ].join('\r\n');
    expect(parseAdbServers(rows)).toEqual([
      { pid: 18116, exe: ours, port: 5137 },
      { pid: 32584, exe: ours, port: 5037 },
      { pid: 4000, exe: nox, port: 5037 },
      { pid: 4100, exe: '/usr/bin/adb', port: 6000 },
    ]);
  });
});
