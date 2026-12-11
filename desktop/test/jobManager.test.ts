import { describe, expect, it } from 'vitest';
import { JobManager } from '../src/main/job/JobManager';
import type { PcToPhone } from '../src/shared/protocol';

function setup(connected = true) {
  const sent: PcToPhone[] = [];
  const jm = new JobManager((_s, m) => {
    sent.push(m);
    return connected;
  });
  return { jm, sent };
}
const items = [
  { number: '01011112222', name: '가', text: '안녕 가' },
  { number: '01033334444', name: '나', text: '안녕 나' },
];

describe('JobManager', () => {
  it('start → job.start 전송, 상태 반영, 완료', () => {
    const { jm, sent } = setup();
    const id = jm.start({ serial: 'S', items, intervalMs: 3000 });
    expect(sent[0]).toMatchObject({ type: 'job.start', jobId: id, intervalMs: 3000, items: [{ id: '1', number: '01011112222', text: '안녕 가' }, { id: '2' }] });
    expect(jm.current?.state).toBe('starting');
    jm.handleMessage('S', { type: 'job.state', jobId: id, state: 'running', sent: 0, failed: 0, total: 2 });
    jm.handleMessage('S', { type: 'item.status', jobId: id, itemId: '1', status: 'sent', parts: 1 });
    jm.handleMessage('S', { type: 'item.status', jobId: id, itemId: '2', status: 'failed', error: 'no_service' });
    jm.handleMessage('S', { type: 'job.state', jobId: id, state: 'done', sent: 1, failed: 1, total: 2 });
    expect(jm.current?.counts).toEqual({ total: 2, sent: 1, failed: 1, cancelled: 0, pending: 0 });
    expect(jm.current?.items[1].error).toBe('서비스 지역 아님 (신호 없음)');
    expect(jm.current?.state).toBe('done');
  });

  it('다른 기기 · 다른 작업 메시지는 무시', () => {
    const { jm } = setup();
    const id = jm.start({ serial: 'S', items, intervalMs: 3000 });
    jm.handleMessage('OTHER', { type: 'item.status', jobId: id, itemId: '1', status: 'sent' });
    jm.handleMessage('S', { type: 'item.status', jobId: 'job-x', itemId: '1', status: 'sent' });
    expect(jm.current?.counts.sent).toBe(0);
  });

  it('진행 중이면 새 작업 불가, 폰이 없으면 시작 실패', () => {
    const { jm } = setup();
    jm.start({ serial: 'S', items, intervalMs: 3000 });
    expect(() => jm.start({ serial: 'S', items, intervalMs: 3000 })).toThrow(/진행 중/);
    expect(() => setup(false).jm.start({ serial: 'S', items, intervalMs: 3000 })).toThrow(/연결/);
  });

  it('끊김 → paused, 재접속 hello 의 스냅샷으로 맞춤', () => {
    const { jm } = setup();
    const id = jm.start({ serial: 'S', items, intervalMs: 3000 });
    jm.handleMessage('S', { type: 'job.state', jobId: id, state: 'running', sent: 0, failed: 0, total: 2 });
    jm.handleDisconnect('S');
    expect(jm.current).toMatchObject({ state: 'paused', connected: false });
    jm.handleHello('S', {
      type: 'hello', token: 't', protocol: 1, sims: [],
      device: { manufacturer: 'x', model: 'y', androidVersion: '14', sdkInt: 34, appVersionCode: 1, appVersionName: '0.1.0' },
      permissions: { sendSms: true, readPhoneState: true, postNotifications: true },
      job: { jobId: id, state: 'paused', intervalMs: 3000, items: [{ id: '1', number: '01011112222', status: 'sent' }, { id: '2', number: '01033334444', status: 'queued' }] },
    });
    expect(jm.current).toMatchObject({ state: 'paused', connected: true });
    expect(jm.current?.counts.sent).toBe(1);
  });

  it('폰에 작업 기록이 없으면 interrupted, 못 보낸 건만 다시 보내기', () => {
    const { jm, sent } = setup();
    const id = jm.start({ serial: 'S', items, intervalMs: 3000 });
    jm.handleMessage('S', { type: 'item.status', jobId: id, itemId: '1', status: 'sent' });
    jm.handleHello('S', {
      type: 'hello', token: 't', protocol: 1, sims: [], job: null,
      device: { manufacturer: 'x', model: 'y', androidVersion: '14', sdkInt: 34, appVersionCode: 1, appVersionName: '0.1.0' },
      permissions: { sendSms: true, readPhoneState: true, postNotifications: true },
    });
    expect(jm.current?.state).toBe('interrupted');
    const id2 = jm.retryUnsent();
    expect(id2).not.toBe(id);
    const msg = sent.at(-1) as Extract<PcToPhone, { type: 'job.start' }>;
    expect(msg.items).toEqual([{ id: '1', number: '01033334444', text: '안녕 나' }]);
  });

  it('PC 를 다시 켰을 때 폰의 미완료 작업을 이어받는다', () => {
    const { jm } = setup();
    jm.handleHello('S', {
      type: 'hello', token: 't', protocol: 1, sims: [],
      device: { manufacturer: 'x', model: 'y', androidVersion: '14', sdkInt: 34, appVersionCode: 1, appVersionName: '0.1.0' },
      permissions: { sendSms: true, readPhoneState: true, postNotifications: true },
      job: { jobId: 'job-old', state: 'paused', intervalMs: 5000, items: [{ id: '1', number: '010', status: 'sent' }, { id: '2', number: '011', status: 'queued' }] },
    });
    expect(jm.current).toMatchObject({ id: 'job-old', state: 'paused', counts: { sent: 1, pending: 1 } });
    jm.resume();
  });

  it('CSV 내보내기', () => {
    const { jm } = setup();
    const id = jm.start({ serial: 'S', items, intervalMs: 3000 });
    jm.handleMessage('S', { type: 'item.status', jobId: id, itemId: '1', status: 'sent' });
    const csv = jm.toCsv();
    expect(csv.startsWith('﻿순번,이름,번호,종류,결과')).toBe(true);
    expect(csv).toContain('1,가,010-1111-2222,단문,성공');
  });
});
