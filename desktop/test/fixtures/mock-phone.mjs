// 테스트용 가짜 폰 앱. protocol/PROTOCOL.md 대로 BridgeService 를 흉내 낸다.
// 번호가 0000 으로 끝나면 'generic' 실패, 나머지는 성공. 한 건 보내는 데 50ms.
import WebSocket from 'ws';

const [port, token] = process.argv.slice(2);
const ws = new WebSocket(`ws://127.0.0.1:${port}`);
let job = null;
let timer = null;

const send = (m) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m));
const counts = () => ({
  sent: job.items.filter((i) => i.status === 'sent').length,
  failed: job.items.filter((i) => i.status === 'failed').length,
  total: job.items.length,
});
const setState = (state) => {
  job.state = state;
  send({ type: 'job.state', jobId: job.jobId, state, ...counts() });
};
function step() {
  timer = null;
  if (!job || job.state !== 'running') return;
  const it = job.items.find((i) => i.status === 'queued');
  if (!it) return setState('done');
  it.status = 'sending';
  send({ type: 'item.status', jobId: job.jobId, itemId: it.id, status: 'sending' });
  setTimeout(() => {
    const ok = !it.number.endsWith('0000');
    it.status = ok ? 'sent' : 'failed';
    send({ type: 'item.status', jobId: job.jobId, itemId: it.id, status: it.status, error: ok ? undefined : 'generic', parts: it.text.length > 70 ? 2 : 1 });
    if (job.state === 'running') timer = setTimeout(step, Math.min(job.intervalMs, 30));
  }, 50);
}

ws.on('open', () =>
  send({
    type: 'hello',
    token,
    protocol: 1,
    device: { manufacturer: 'Google', model: 'Pixel Test', androidVersion: '14', sdkInt: 34, appVersionCode: 1, appVersionName: '0.1.0' },
    sims: [
      { subId: 1, slot: 0, carrier: 'SKT', displayName: 'SIM1' },
      { subId: 2, slot: 1, carrier: 'KT', displayName: 'SIM2' },
    ],
    permissions: { sendSms: true, readPhoneState: true, postNotifications: true, readSms: true },
    job: null,
  }),
);
ws.on('message', (raw) => {
  const m = JSON.parse(raw.toString());
  switch (m.type) {
    case 'ping':
      return send({ type: 'pong', t: m.t });
    case 'job.start':
      if (job && ['running', 'paused'].includes(job.state)) return send({ type: 'error', code: 'job_busy', message: 'busy', jobId: m.jobId });
      job = { jobId: m.jobId, intervalMs: m.intervalMs, state: 'running', items: m.items.map((i) => ({ ...i, status: 'queued' })) };
      setState('running');
      return step();
    case 'job.pause':
      if (job?.state === 'running') setState('paused');
      return;
    case 'job.resume':
      if (job?.state === 'paused') {
        setState('running');
        if (!timer) step();
      }
      return;
    case 'job.cancel':
      if (!job) return;
      for (const i of job.items.filter((i) => i.status === 'queued')) {
        i.status = 'cancelled';
        send({ type: 'item.status', jobId: job.jobId, itemId: i.id, status: 'cancelled' });
      }
      return setState('cancelled');
    case 'history.query': {
      // 01011112222: 입금 완료 문자를 받음 · 01033334444: 보낸 문자만 · 나머지: 기록 없음
      const now = Date.now();
      const book = {
        '01011112222': [
          { at: now - 1000, dir: 'in', kind: 'mms', body: '감사합니다~' },
          { at: now - 5000, dir: 'in', kind: 'sms', body: '홍길동 입금 완료했습니다' },
          { at: now - 9000, dir: 'out', kind: 'mms', body: '입금 안내드립니다' },
        ],
        '01033334444': [{ at: now - 3000, dir: 'out', kind: 'sms', body: '입금 안내드립니다' }],
      };
      const items = m.numbers.map((number) => {
        const msgs = (book[number] ?? []).filter((x) => !m.sinceMs || x.at >= m.sinceMs);
        const inbound = msgs.filter((x) => x.dir === 'in').length;
        return { number, total: msgs.length, inbound, outbound: msgs.length - inbound, lastAt: msgs[0]?.at, messages: msgs };
      });
      return send({
        type: 'history.result',
        reqId: m.reqId,
        sources: { sms: { state: 'ok', count: 2 }, mms: { state: 'ok', count: 2 }, rcs: { state: 'unavailable', count: 0, detail: 'no im provider' } },
        items,
      });
    }
    case 'session.close':
      return process.exit(0);
  }
});
ws.on('close', () => process.exit(0));
ws.on('error', () => process.exit(1));
setTimeout(() => process.exit(0), 60_000);
