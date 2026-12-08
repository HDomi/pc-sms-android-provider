import { describe, expect, it } from 'vitest';
import { parseDeviceList } from '../src/main/adb/DeviceWatcher';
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
