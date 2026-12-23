// PC 앱의 main 쪽 전체(AppController)를 가짜 adb + 가짜 폰에 붙여 처음부터 끝까지 돌린다.
// 기기 감지 → 설치 → 권한 → 설정 → 터널 → 서비스 실행 → 폰 접속(hello/토큰) → 발송 → 일시정지/재개 → 취소 → 종료
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppController } from '../src/main/AppController';

const FAKE_ADB = path.join(__dirname, 'fixtures/fake-adb.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smsb-e2e-'));
const LOG = path.join(tmp, 'adb.log');
const APK = path.join(tmp, 'bridge.apk');
const PORT = 47000 + Math.floor(Math.random() * 500) + 100;

function waitFor<T>(c: AppController, pred: () => T | undefined | false, ms = 10_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const check = () => {
      const v = pred();
      if (v) {
        c.off('change', check);
        clearTimeout(t);
        resolve(v);
      }
    };
    const t = setTimeout(() => {
      c.off('change', check);
      reject(new Error('timeout: ' + JSON.stringify(c.getState(), null, 1).slice(0, 2000)));
    }, ms);
    c.on('change', check);
    check();
  });
}

describe.skipIf(process.platform === 'win32')('e2e (fake adb + mock phone)', () => {
  let c: AppController;

  beforeAll(async () => {
    fs.writeFileSync(APK, 'fake');
    process.env.FAKE_ADB_LOG = LOG;
    c = new AppController({
      adbPath: FAKE_ADB,
      adbServerPort: 5999,
      bridgePort: PORT,
      apk: { path: APK, packageName: 'com.smsbridge.provider', versionCode: 1, versionName: '0.1.0' },
    });
    await c.start();
  });

  afterAll(async () => {
    await c.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('기기를 감지해 자동으로 준비하고 폰이 토큰으로 접속한다', async () => {
    const s0 = c.getState();
    expect(s0.adb.ok).toBe(true);
    expect(s0.bridge.listening).toBe(true);
    const dev = await waitFor(c, () => c.getState().devices.find((d) => d.connected));
    expect(dev.serial).toBe('FAKE001');
    expect(Object.values(dev.steps).map((s) => s.status)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok', 'ok']);
    expect(dev.sims).toHaveLength(2);
    expect(dev.info?.model).toBe('Pixel Test');

    const log = fs.readFileSync(LOG, 'utf8');
    expect(log).toContain('-s FAKE001 install -r -g ' + APK);
    expect(log).toContain('shell pm grant com.smsbridge.provider android.permission.SEND_SMS');
    expect(log).toContain('shell pm grant com.smsbridge.provider android.permission.POST_NOTIFICATIONS'); // sdk 34
    expect(log).toContain('shell pm grant com.smsbridge.provider android.permission.READ_SMS');
    expect(log).toContain('shell pm grant com.smsbridge.provider android.permission.READ_CONTACTS');
    expect(log).toContain('shell settings put global sms_outgoing_check_max_count 100000');
    expect(log).toContain('shell dumpsys deviceidle whitelist +com.smsbridge.provider');
    expect(log).toContain(`reverse tcp:${PORT} tcp:${PORT}`);
    expect(log).toMatch(/am start-foreground-service -n com\.smsbridge\.provider\/\.BridgeService --es token [0-9a-f]{32} --ei port \d+/);
  });

  it('보내기: 성공 · 실패가 번호별로 반영되고 완료된다', async () => {
    const id = c.startJob({
      serial: 'FAKE001',
      intervalMs: 1000,
      subId: 2,
      items: [
        { number: '01011112222', name: '가', text: '안녕하세요 가님' },
        { number: '01099990000', name: '나', text: '안녕하세요 나님' },
        { number: '01033334444', name: '다', text: '가'.repeat(80) },
      ],
    });
    const job = await waitFor(c, () => (c.getState().job?.state === 'done' ? c.getState().job! : undefined));
    expect(job.id).toBe(id);
    expect(job.counts).toEqual({ total: 3, sent: 2, failed: 1, cancelled: 0, pending: 0 });
    expect(job.items[1]).toMatchObject({ status: 'failed', error: '전송 실패 (통신사 또는 단말 오류)' });
    expect(job.items[2].parts).toBe(2);
  });

  it('못 보낸 건 다시 보내기 → 새 작업으로 실패 건만', async () => {
    const id = c.jobs.retryUnsent();
    const job = await waitFor(c, () => (c.getState().job?.id === id && c.getState().job?.state === 'done' ? c.getState().job! : undefined));
    expect(job.items.map((i) => i.number)).toEqual(['01099990000']);
  });

  it('일시정지 → 재개 → 취소', async () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ number: `0101234${String(i).padStart(4, '1')}`, name: '', text: 'x' }));
    c.jobs.clear();
    c.startJob({ serial: 'FAKE001', intervalMs: 1000, items: many });
    await waitFor(c, () => (c.getState().job?.counts.sent ?? 0) >= 2);
    c.jobs.pause();
    await waitFor(c, () => c.getState().job?.state === 'paused');
    await new Promise((r) => setTimeout(r, 300));
    const sentAtPause = c.getState().job!.counts.sent;
    await new Promise((r) => setTimeout(r, 300));
    expect(c.getState().job!.counts.sent).toBe(sentAtPause); // 멈춰 있음
    c.jobs.resume();
    await waitFor(c, () => (c.getState().job?.counts.sent ?? 0) > sentAtPause + 1);
    c.jobs.cancel();
    const job = await waitFor(c, () => (c.getState().job?.state === 'cancelled' ? c.getState().job! : undefined));
    expect(job.counts.cancelled).toBeGreaterThan(0);
    expect(job.counts.pending).toBe(0);
    expect(job.counts.sent + job.counts.failed + job.counts.cancelled).toBe(40);
  });

  it('문자 기록 확인: 번호별 기록과 저장소 상태를 받아 3색으로 나눈다', async () => {
    const { classifyAll } = await import('../src/shared/history');
    const numbers = ['010-1111-2222', '01033334444', '01055556666'];
    const r = await c.queryHistory('FAKE001', numbers, 0);
    expect(r.sources.rcs.state).toBe('unavailable');
    expect(r.items.map((i) => i.number)).toEqual(['01011112222', '01033334444', '01055556666']);
    const marks = classifyAll(['01011112222', '01033334444', '01055556666'], r);
    expect(marks.get('01011112222')?.mark).toBe('deposit');
    expect(marks.get('01011112222')?.hit?.body).toBe('홍길동 입금 완료했습니다');
    expect(marks.get('01033334444')?.mark).toBe('talked');
    expect(marks.get('01055556666')?.mark).toBe('none');
  });

  it('안 읽은 문자: 기간 안의 받은 문자를 받아 번호별로 묶는다', async () => {
    const { groupInbox } = await import('../src/shared/inbox');
    const r = await c.queryInbox('FAKE001', Date.now() - 7 * 86400000);
    expect(r.sources.rcs.state).toBe('error');
    expect(r.items.map((i) => i.id)).toEqual(['sms:12', 'mms:5', 'sms:11']);
    const threads = groupInbox(r.items, new Set(['mms:5']));
    expect(threads.map((t) => t.number)).toEqual(['01011112222']);
    expect(threads[0]).toMatchObject({ name: '정성운', unread: true });
    expect(r.contacts).toBe('ok');
    expect(threads[0].messages.map((m) => m.body)).toEqual(['내일 7시 R석 가능할까요', '2장이요']);
  });

  it('받은 문자 범위: 읽은 문자 · 모든 문자', async () => {
    const since = Date.now() - 7 * 86400000;
    const read = await c.queryInbox('FAKE001', since, 'read');
    expect(read.read).toBe('read');
    expect(read.items.map((i) => i.id)).toEqual(['sms:9']);
    const all = await c.queryInbox('FAKE001', since, 'all');
    expect(all.items.map((i) => `${i.id}:${i.read}`)).toEqual(['sms:12:false', 'mms:5:false', 'sms:11:false', 'sms:9:true']);
  });

  it('폰에서 대화 열기: 화면을 깨우고 SENDTO smsto:번호 를 연다', async () => {
    await c.openConversation('FAKE001', '010-3333-4444');
    const log = fs.readFileSync(LOG, 'utf8');
    expect(log).toContain('shell input keyevent KEYCODE_WAKEUP');
    expect(log).toContain('shell am start -a android.intent.action.SENDTO -d smsto:01033334444');
    await expect(c.openConversation('FAKE001', '아무거나')).rejects.toThrow('번호 형식');
  });

  it('모르는 토큰으로는 접속할 수 없다', async () => {
    const { default: WebSocket } = await import('ws');
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    const reply = await new Promise<string>((resolve) => {
      ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', token: 'nope', protocol: 1, device: {}, sims: [], permissions: {} })));
      ws.on('message', (d) => resolve(d.toString()));
    });
    expect(JSON.parse(reply)).toMatchObject({ type: 'error', code: 'bad_token' });
    await new Promise((r) => ws.on('close', r));
  });

  it('종료: 폰 연결을 닫아도 kill-server 뒤로 adb 명령이 다시 돌지 않는다', async () => {
    const before = fs.readFileSync(LOG, 'utf8').length;
    await c.shutdown();
    await new Promise((r) => setTimeout(r, 800)); // 연결 끊김 처리가 돌 시간
    const after = fs.readFileSync(LOG, 'utf8');
    const lines = after.trim().split('\n');
    expect(lines[lines.length - 1]).toMatch(/kill-server$/);
    // 연결 끊김 처리(앱 설치 확인 · 다시 연결)는 종료 중에 돌면 안 된다. 실제 폰에서는 kill-server 뒤에 끝나 서버를 되살린다
    expect(after.slice(before)).not.toMatch(/dumpsys package|am start-foreground-service|reverse tcp:/);
    await c.shutdown(); // 두 번 불러도 된다
  });
});
