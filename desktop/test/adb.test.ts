import { describe, expect, it } from 'vitest';
import { DeviceWatcher, parseDeviceList, type AdbDevice } from '../src/main/adb/DeviceWatcher';
import { describeInstallError, parseInstalledVersion } from '../src/main/adb/Provisioner';
import { decodeText } from '../src/main/paths';

describe('parseDeviceList', () => {
  it('-l 형식과 공백 있는 상태를 읽는다', () => {
    const list = parseDeviceList(
      [
        'R3CN80ABCDE\tdevice product:a52qnsxx model:SM_A525F device:a52q transport_id:3',
        'emulator-5554\tunauthorized transport_id:4',
        'XYZ\tno permissions (user in plugdev group; are your udev rules wrong?); see [http://developer.android.com/tools/device.html] usb:1-1 transport_id:5',
        '',
      ].join('\n'),
    );
    expect(list[0]).toEqual({ serial: 'R3CN80ABCDE', state: 'device', model: 'SM A525F', product: 'a52qnsxx', transportId: '3' });
    expect(list[1]).toMatchObject({ serial: 'emulator-5554', state: 'unauthorized', transportId: '4' });
    expect(list[2].state.startsWith('no permissions')).toBe(true);
    expect(list).toHaveLength(3);
  });
});

describe('Provisioner helpers', () => {
  it('dumpsys 에서 versionCode', () => {
    expect(parseInstalledVersion('Packages:\n  Package [com.smsbridge.provider]\n    versionCode=7 minSdk=26 targetSdk=35\n')).toBe(7);
    expect(parseInstalledVersion('')).toBeNull();
  });
  it('설치 오류를 사람 말로', () => {
    expect(describeInstallError('Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: Existing package signatures do not match]')).toContain('서명');
    expect(describeInstallError('adb: failed to install x.apk: Failure [INSTALL_FAILED_USER_RESTRICTED: Install canceled by user]')).toContain('허용');
  });
});

describe('decodeText', () => {
  it('UTF-8(BOM 포함)과 CP949 를 모두 읽는다', () => {
    expect(decodeText(Buffer.from('﻿홍길동,010', 'utf8'))).toBe('홍길동,010');
    // "홍길동" 의 EUC-KR 바이트
    expect(decodeText(Buffer.from([0xc8, 0xab, 0xb1, 0xe6, 0xb5, 0xbf]))).toBe('홍길동');
  });
});

describe('DeviceWatcher 프레임 파싱', () => {
  // 윈도우 adb 는 본문 줄바꿈을 \r\n 으로 내보내 길이 헤더(\n 기준)보다 1바이트 길다.
  it('윈도우의 \r\n 출력이 이어져도 매 프레임을 읽는다', () => {
    const w = new DeviceWatcher({} as never);
    const got: AdbDevice[][] = [];
    w.on('devices', (d: AdbDevice[]) => got.push(d));
    const frame = (body: string) => body.length.toString(16).padStart(4, '0') + body.replace(/\n/g, '\r\n');
    const unauth = 'R5KL709WE8Y\tunauthorized transport_id:5\n';
    const dev = 'R5KL709WE8Y\tdevice product:h8qksx model:SM_F971N device:h8q transport_id:5\n';
    const all = frame('') + frame(unauth) + frame(dev);
    // \r 과 \n 사이를 포함해 아무 데서나 조각나도 같아야 한다
    for (const ch of all.match(/[\s\S]{1,7}/g)!) (w as unknown as { onData(c: string): void }).onData(ch);
    expect(got.map((d) => d.map((x) => x.state))).toEqual([[], ['unauthorized'], ['device']]);
    expect(got[2][0].model).toBe('SM F971N');
  });
});

describe('AdbRunner.close', () => {
  it('닫힌 뒤에는 adb 를 실행하지 않는다 (서버가 되살아나지 않게)', async () => {
    const { AdbRunner } = await import('../src/main/adb/AdbRunner');
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adbclose-'));
    const log = path.join(dir, 'calls.log');
    const fake = path.join(dir, 'adb.sh');
    fs.writeFileSync(fake, `#!/bin/sh\necho "$@" >> "${log}"\n`, { mode: 0o755 });
    const adb = new AdbRunner(fake, 5999);
    await adb.close();
    expect(fs.readFileSync(log, 'utf8').trim()).toBe('kill-server');
    const r = await adb.run(['devices']);
    expect(r.code).toBe(1);
    expect(fs.readFileSync(log, 'utf8').trim()).toBe('kill-server'); // devices 는 실행되지 않음
    expect(() => adb.spawnTrackDevices()).toThrow();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
