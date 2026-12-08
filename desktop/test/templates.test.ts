import { describe, expect, it } from 'vitest';
import { applyTemplate, BUILTIN_TEMPLATES, WEB_HEADER } from '../src/renderer/templates';
import { Provisioner, type ApkInfo } from '../src/main/adb/Provisioner';
import type { AdbRunner } from '../src/main/adb/AdbRunner';

describe('applyTemplate', () => {
  const web = BUILTIN_TEMPLATES[0];

  it('기본 템플릿은 맨 위에 [Web 발신] 줄을 붙인다', () => {
    expect(applyTemplate(web, '안녕하세요')).toBe(`${WEB_HEADER}\n안녕하세요`);
    expect(applyTemplate(web, '')).toBe(`${WEB_HEADER}\n`);
  });

  it('이미 [Web 발신] 으로 시작하면 그대로 둔다', () => {
    const text = `${WEB_HEADER}\n안녕하세요`;
    expect(applyTemplate(web, text)).toBe(text);
  });

  it('사용자 템플릿은 내용을 통째로 바꾼다', () => {
    expect(applyTemplate({ id: 'user:1', name: '배송', body: '{이름}님 배송 시작' }, '쓰던 내용')).toBe('{이름}님 배송 시작');
  });
});

describe('Provisioner 다시 설치', () => {
  // 같은 버전(v5)이 이미 깔린 폰
  const fakeAdb = () => {
    const installs: string[][] = [];
    const adb = {
      shell: async (_serial: string, args: string[]) => ({
        code: 0,
        stdout: args[0] === 'dumpsys' && args[1] === 'package' ? '    versionCode=5 minSdk=26\n' : args[0] === 'getprop' ? '34\n' : '',
        stderr: '',
      }),
      run: async (args: string[]) => {
        if (args[0] === 'install') installs.push(args);
        return { code: 0, stdout: 'Success', stderr: '' };
      },
      check: async () => ({ code: 0, stdout: '', stderr: '' }),
    } as unknown as AdbRunner;
    return { adb, installs };
  };
  const apk: ApkInfo = { path: '/tmp/bridge.apk', packageName: 'com.smsbridge', versionCode: 5, versionName: '1.0' };

  it('기본은 같은 버전이면 설치를 건너뛴다', async () => {
    const { adb, installs } = fakeAdb();
    await new Provisioner(adb, 'S1', apk, 1, 't', () => {}).run();
    expect(installs).toHaveLength(0);
  });

  it('reinstall 이면 같은 버전이어도 다시 설치한다', async () => {
    const { adb, installs } = fakeAdb();
    await new Provisioner(adb, 'S1', apk, 1, 't', () => {}, { reinstall: true }).run();
    expect(installs).toHaveLength(1);
  });
});
