import { describe, expect, it } from 'vitest';
import { DiagLog, redact } from '../src/main/DiagLog';

describe('DiagLog', () => {
  it('폰 앱 접속 토큰은 가린다', () => {
    expect(redact(['am', 'start-foreground-service', '--es', 'token', 'abc123', '--ei', 'port', '1'])).toEqual([
      'am',
      'start-foreground-service',
      '--es',
      'token',
      '<가림>',
      '--ei',
      'port',
      '1',
    ]);
  });

  it('adb 명령은 기기 로그로, 실패면 오류로 남긴다', () => {
    const log = new DiagLog();
    log.adbCommand({ args: ['install', '-r', 'x.apk'], serial: 'S1', code: 1, stdout: '', stderr: 'Failure [INSTALL_FAILED_USER_RESTRICTED]', ms: 12 });
    log.adbCommand({ args: ['version'], code: 0, stdout: 'Android Debug Bridge version 1.0.41', stderr: '', ms: 3 });
    const { device, global } = log.get('S1');
    expect(device).toHaveLength(1);
    expect(device[0].level).toBe('error');
    expect(device[0].msg).toContain('INSTALL_FAILED_USER_RESTRICTED');
    expect(global[0].level).toBe('info');
  });

  it('최근 300줄만 둔다', () => {
    const log = new DiagLog();
    for (let i = 0; i < 350; i++) log.add('S1', 'info', `줄 ${i}`);
    const { device } = log.get('S1');
    expect(device).toHaveLength(300);
    expect(device[0].msg).toBe('줄 50');
  });
});
