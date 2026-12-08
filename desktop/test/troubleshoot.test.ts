// "연결 문제 해결" 진단 규칙: 상태 → 쉬운 말의 문제 + 해결 버튼
import { describe, expect, it } from 'vitest';
import type { AppState, DeviceView, StepKey, StepStatus } from '../src/shared/state';
import { STEP_ORDER } from '../src/shared/state';
import { buildFindings, DRIVER_URLS, type UsbDevice } from '../src/shared/troubleshoot';

const SERIAL = 'R5KL709WE8Y';

function state(over: Partial<Omit<AppState, 'update'>> = {}): Omit<AppState, 'update'> {
  return {
    platform: 'win32',
    adb: { path: 'adb.exe', ok: true, serverPort: 5137 },
    bridge: { port: 47000, listening: true },
    apk: { available: true, versionCode: 1 },
    devices: [],
    job: null,
    ...over,
  };
}

function device(over: Partial<DeviceView> = {}, steps: Partial<Record<StepKey, StepStatus>> = {}): DeviceView {
  return {
    serial: SERIAL,
    adbState: 'device',
    model: 'SM F971N',
    steps: Object.fromEntries(STEP_ORDER.map((k) => [k, { status: steps[k] ?? 'ok' }])) as DeviceView['steps'],
    connected: false,
    sims: [],
    ...over,
  };
}

const ADB_OK: UsbDevice = { status: 'OK', cls: 'AndroidUsbDeviceClass', name: 'SAMSUNG Android ADB Interface', id: 'USB\\VID_04E8&PID_6860&ADB\\6&1' };
const MTP_OK: UsbDevice = { status: 'OK', cls: 'WPD', name: '갤럭시', id: 'USB\\VID_04E8&PID_6860&MS_COMP_MTP\\6&1' };
const ADB_NO_DRIVER: UsbDevice = { status: 'Error', cls: '', name: 'SAMSUNG_Android', id: 'USB\\VID_04E8&PID_6860&ADB\\6&1' };

const ids = (s: Omit<AppState, 'update'>, usb: UsbDevice[] | null = [], usbSuspend: boolean | null = false) => buildFindings({ state: s, usb, usbSuspend }).map((f) => f.id);
const first = (s: Omit<AppState, 'update'>, usb: UsbDevice[] | null = [], usbSuspend: boolean | null = false) => buildFindings({ state: s, usb, usbSuspend })[0];

describe('폰이 안 보일 때 원인 가르기 (윈도우)', () => {
  it('USB 장치가 아예 없으면 케이블 문제', () => {
    const f = first(state(), []);
    expect(f.id).toBe('no-usb');
    expect(f.action?.kind).toBe('recheck');
  });

  it('폰은 보이는데 드라이버 오류면 제조사 드라이버 페이지를 연다', () => {
    const f = first(state(), [MTP_OK, ADB_NO_DRIVER]);
    expect(f.id).toBe('driver');
    expect(f.title).toContain('삼성');
    expect(f.action).toMatchObject({ kind: 'openUrl', url: DRIVER_URLS.samsung });
  });

  it('폰은 보이는데 ADB 장치가 없으면 USB 디버깅이 꺼진 것', () => {
    expect(first(state(), [MTP_OK]).id).toBe('debugging-off');
  });

  it('ADB 장치는 정상인데 목록에 없으면 연결 도구가 멈춘 것 → 처음부터 다시', () => {
    const f = first(state(), [MTP_OK, ADB_OK]);
    expect(f.id).toBe('adb-stuck');
    expect(f.action?.kind).toBe('resetKillOthers');
  });

  it('다른 adb 서버가 있으면 그게 원인이고, 끄기 전에 묻는다', () => {
    const f = first(state({ adb: { path: 'adb', ok: true, serverPort: 5137, otherServer: true, otherServerDetail: '포트 5037' } }), [MTP_OK, ADB_OK]);
    expect(f.id).toBe('other-adb');
    expect(f.action?.kind).toBe('resetKillOthers');
    expect(f.action?.confirm).toBeTruthy();
    expect(ids(state({ adb: { path: 'adb', ok: true, serverPort: 5137, otherServer: true } }), [])).toEqual(['other-adb']);
  });

  it('윈도우가 아니면 장치 목록 없이 일반 안내', () => {
    expect(first(state({ platform: 'darwin' }), null).id).toBe('no-device');
  });
});

describe('폰 상태별', () => {
  it('허용 대기 → 폰에서 허용, 버튼은 허용 창 다시 띄우기', () => {
    const f = first(state({ devices: [device({ adbState: 'unauthorized' })] }));
    expect(f.id).toBe(`auth:${SERIAL}`);
    expect(f.action?.kind).toBe('reset');
    expect(first(state({ devices: [device({ adbState: 'offline', authPending: true })] })).id).toBe(`auth:${SERIAL}`);
  });

  it('오프라인: 처음엔 다시 붙이기, 자동 재연결을 다 쓰면 처음부터 다시 + 케이블 안내', () => {
    expect(first(state({ devices: [device({ adbState: 'offline' })] })).action?.kind).toBe('fixOffline');
    const f = first(state({ devices: [device({ adbState: 'offline', offlineGaveUp: true })] }));
    expect(f.action?.kind).toBe('reset');
    expect(f.todo?.length).toBeGreaterThan(0);
  });

  it('폰 앱 설치 실패 → 설치 버튼, 서명이 다르면 폰에서 지우라고 안내', () => {
    const d = device({}, { install: 'error' });
    d.steps.install.detail = '서명이 다른 같은 앱이 이미 설치돼 있습니다';
    const f = first(state({ devices: [d] }));
    expect(f.action).toMatchObject({ kind: 'reinstall', serial: SERIAL });
    expect(f.todo?.[0]).toContain('삭제');
  });

  it('문자 권한 없음 → 폰에 권한 창 띄우기', () => {
    const f = first(state({ devices: [device({ connected: true, permissions: { sendSms: false, readPhoneState: true, postNotifications: true } as any })] }));
    expect(f.action).toMatchObject({ kind: 'openPhoneApp', serial: SERIAL });
  });

  it('폰 앱 실행 실패 → 폰 앱 다시 시작, 접속 실패 → 처음부터 다시', () => {
    expect(first(state({ devices: [device({}, { service: 'error' })] })).action?.kind).toBe('reprovision');
    expect(first(state({ devices: [device({}, { connect: 'error' })] })).action?.kind).toBe('reset');
  });

  it('연결돼 있으면 문제 없음', () => {
    expect(ids(state({ devices: [device({ connected: true })] }), [MTP_OK, ADB_OK], true)).toEqual([]);
  });
});

describe('그 밖에', () => {
  it('adb 가 안 켜지면 그것만 보여 준다 (다시 시도)', () => {
    expect(ids(state({ adb: { path: 'adb', ok: false, serverPort: 5137, error: 'spawn EACCES' } }))).toEqual(['adb-fail']);
  });

  it('통로 포트를 못 열면 프로그램 다시 시작', () => {
    expect(first(state({ bridge: { port: 47000, listening: false, error: '포트 사용 중' }, devices: [device({ connected: true })] })).action?.kind).toBe('restartApp');
  });

  it('USB 절전은 문제가 있을 때만 참고로 보여 준다', () => {
    expect(ids(state(), [], true)).toContain('usb-suspend');
    expect(ids(state({ devices: [device({ connected: true })] }), [], true)).not.toContain('usb-suspend');
    expect(ids(state({ platform: 'darwin' }), null, true)).not.toContain('usb-suspend');
  });
});
