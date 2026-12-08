// offline · unauthorized 폰의 자동 재연결 규칙을 확인한다.
// - 허용을 기다리는 폰(unauthorized 를 본 폰)은 끊지 않는다: 끊으면 폰의 허용 창이 닫혀 영영 허용할 수 없다.
// - 다시 붙일 땐 그 폰만 (adb -s <시리얼> reconnect). `reconnect offline` 은 unauthorized 폰까지 끊는다.
// - 우리가 끊어서 목록에서 잠깐 빠졌다 다시 잡혀도 횟수를 이어 세어 끝없이 반복하지 않는다.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppController } from '../src/main/AppController';
import type { AdbDevice } from '../src/main/adb/DeviceWatcher';

const SERIAL = 'R3CX60M8HRX';

function controller() {
  const c = new AppController({
    adbPath: '/nonexistent/adb',
    adbServerPort: 5999,
    bridgePort: 0,
    apk: { path: '/nonexistent.apk', packageName: 'com.smsbridge.provider', versionCode: 1, versionName: '0.1.0' },
  });
  const anyC = c as any;
  anyC.provision = async () => {};
  anyC.detectOtherAdbServer = async () => false;
  const calls: { args: string[]; serial?: string }[] = [];
  c.adb.run = vi.fn(async (args: string[], opts: { serial?: string } = {}) => {
    calls.push({ args, serial: opts.serial });
    return { code: 0, stdout: '', stderr: '' };
  }) as any;
  const feed = (list: AdbDevice[]) => anyC.onDevices(list);
  const view = () => c.getState().devices.find((d) => d.serial === SERIAL);
  const reconnects = () => calls.filter((x) => x.args[0] === 'reconnect');
  return { c, feed, view, reconnects };
}

/** 타이머를 돌리고, reconnect 의 then 까지 끝나게 한다 */
async function advance(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
}

describe('offline 자동 재연결', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('offline 이 이어지면 그 폰만 다시 붙인다 (reconnect offline 을 쓰지 않음)', async () => {
    const { feed, reconnects } = controller();
    feed([{ serial: SERIAL, state: 'offline' }]);
    await advance(5_000);
    expect(reconnects()).toHaveLength(0); // 꽂은 직후 offline 은 협상 중이라 기다린다
    await advance(6_000);
    expect(reconnects()).toEqual([{ args: ['reconnect'], serial: SERIAL }]);
  });

  it('unauthorized 를 본 폰은 offline 이 돼도 끊지 않고 허용 대기로 표시한다', async () => {
    const { feed, view, reconnects } = controller();
    feed([{ serial: SERIAL, state: 'offline' }]);
    feed([{ serial: SERIAL, state: 'unauthorized' }]);
    expect(view()?.authPending).toBe(true);
    feed([{ serial: SERIAL, state: 'offline' }]);
    await advance(60_000);
    expect(reconnects()).toHaveLength(0);
    expect(view()?.authPending).toBe(true);
  });

  it('허용해서 device 가 되면 허용 대기 표시를 지운다', () => {
    const { feed, view } = controller();
    feed([{ serial: SERIAL, state: 'unauthorized' }]);
    feed([{ serial: SERIAL, state: 'device', model: 'SM_S928N' }]);
    expect(view()?.authPending).toBe(false);
  });

  it('우리가 끊어 목록에서 잠깐 빠졌다 다시 잡혀도 횟수를 이어 세어 3번에서 멈춘다', async () => {
    const { feed, reconnects } = controller();
    feed([{ serial: SERIAL, state: 'offline' }]);
    for (let i = 0; i < 6; i++) {
      const before = reconnects().length;
      await advance(10_500);
      // reconnect 로 끊긴 폰은 목록에서 빠졌다 offline 으로 다시 잡힌다
      if (reconnects().length > before) {
        feed([]);
        feed([{ serial: SERIAL, state: 'offline' }]);
      }
    }
    expect(reconnects()).toHaveLength(3);
  });

  it('사용자가 다시 꽂으면(우리가 끊은 게 아니면) 처음부터 다시 센다', async () => {
    const { feed, reconnects } = controller();
    feed([{ serial: SERIAL, state: 'offline' }]);
    await advance(10_500);
    expect(reconnects()).toHaveLength(1);
    feed([]);
    await advance(30_000); // 한참 뒤에 다시 꽂음
    feed([{ serial: SERIAL, state: 'offline' }]);
    await advance(10_500);
    expect(reconnects()).toHaveLength(2);
  });

  it('"다시 연결" 버튼은 offline 폰만 다시 붙이고 unauthorized 폰은 건드리지 않는다', async () => {
    const { c, feed, reconnects } = controller();
    feed([
      { serial: SERIAL, state: 'offline' },
      { serial: 'OTHER', state: 'unauthorized' },
    ]);
    await c.fixOffline();
    expect(reconnects()).toEqual([{ args: ['reconnect'], serial: SERIAL }]);
  });
});
