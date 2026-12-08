// 기기가 adb 목록에서 빠졌다가 offline 등 모델명 없는 상태로 다시 잡혀도 시리얼로 되돌아가지 않는지 확인한다.
import { describe, expect, it } from 'vitest';
import { AppController } from '../src/main/AppController';
import type { AdbDevice } from '../src/main/adb/DeviceWatcher';

function controller() {
  const c = new AppController({
    adbPath: '/nonexistent/adb',
    adbServerPort: 5999,
    bridgePort: 0,
    apk: { path: '/nonexistent.apk', packageName: 'com.smsbridge.provider', versionCode: 1, versionName: '0.1.0' },
  });
  // 자동 준비 · offline 재시도는 이 테스트와 상관없으니 끈다.
  const anyC = c as any;
  anyC.provision = async () => {};
  anyC.scheduleOfflineRetry = () => {};
  const feed = (list: AdbDevice[]) => anyC.onDevices(list);
  const model = () => c.getState().devices.find((d) => d.serial === 'R3CN80ABCDE')?.model;
  return { feed, model };
}

describe('기기 이름 유지', () => {
  it('목록에서 빠졌다 offline 으로 다시 잡혀도 모델명을 유지한다', () => {
    const { feed, model } = controller();
    feed([{ serial: 'R3CN80ABCDE', state: 'device', model: 'SM A525F' }]);
    expect(model()).toBe('SM A525F');
    feed([]); // adb reconnect · adb 서버 재시작으로 잠깐 빠짐
    feed([{ serial: 'R3CN80ABCDE', state: 'offline' }]);
    expect(model()).toBe('SM A525F');
    feed([{ serial: 'R3CN80ABCDE', state: 'unauthorized' }]);
    expect(model()).toBe('SM A525F');
  });
});
