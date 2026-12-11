import { describe, expect, it } from 'vitest';
import { analyzeMessage, KR_LMS_BYTES, summarizeKinds } from '../src/shared/message';
import { describeCarrierStatus, describeSendError, isCarrierRejection, type MmsStatusMsg } from '../src/shared/protocol';
import { blockingWarnings, evaluateMms } from '../src/shared/mmsCheck';
import { JobManager, MMS_FAIL_PAUSE } from '../src/main/job/JobManager';
import type { PcToPhone } from '../src/shared/protocol';

describe('단문 · 장문 판정', () => {
  it('90바이트 이하는 단문, 넘으면 장문, 다시 줄면 단문', () => {
    const k45 = '가'.repeat(45); // 90바이트
    expect(analyzeMessage(k45).kind).toBe('sms');
    expect(analyzeMessage(k45 + '나').kind).toBe('mms');
    expect(analyzeMessage((k45 + '나').slice(0, 45)).kind).toBe('sms');
    expect(analyzeMessage('a'.repeat(90)).kind).toBe('sms');
    expect(analyzeMessage('a'.repeat(91)).kind).toBe('mms');
    expect(analyzeMessage('').kind).toBe('sms');
  });

  it('90바이트 이하여도 안드로이드가 두 통으로 나누는 글은 장문', () => {
    // 영문 80 + 한글 5 = 90바이트지만 UCS2 85자 > 70 → 단문이면 2통
    const t = 'a'.repeat(80) + '가나다라마';
    const a = analyzeMessage(t);
    expect(a.krBytes).toBe(90);
    expect(a.segments).toBe(2);
    expect(a.kind).toBe('mms');
  });

  it('받는 사람별 집계와 2000바이트 초과', () => {
    const r = summarizeKinds(['짧은 문자', '가'.repeat(60), '가'.repeat(KR_LMS_BYTES / 2 + 1)]);
    expect(r).toMatchObject({ sms: 1, mms: 2, overLimit: 1 });
  });
});

describe('장문 오류 설명', () => {
  it('폰 결과 코드 · 통신사 답', () => {
    expect(describeSendError('mms_data_disabled')).toContain('모바일 데이터');
    expect(describeSendError('mms_carrier:E1')).toContain('스팸');
    expect(describeCarrierStatus('80')).toContain('접수');
    expect(describeCarrierStatus('C4')).toContain('일시 거부');
    expect(describeCarrierStatus('EA')).toContain('거부');
    expect(describeCarrierStatus(undefined)).toBe('통신사 응답 없음');
    expect(isCarrierRejection('mms_carrier:82')).toBe(true);
    expect(isCarrierRejection('mms_no_data_network')).toBe(false);
  });
});

const base: MmsStatusMsg = { type: 'mms.status', reqId: 'r', airplane: false, mobileData: true, wifi: true, mmsEnabled: true, maxSize: 307200, smsSentToday: 3, mmsSentToday: 1 };
const ctx = { plannedMms: 10, plannedTotal: 10 };
const level = (s: MmsStatusMsg, key: string, c = ctx) => evaluateMms(s, c).find((r) => r.key === key)!;

describe('장문 점검', () => {
  it('모바일 데이터 꺼짐 · 비행기 모드는 빨간 경고, 와이파이만 있어도 경고', () => {
    expect(level(base, 'network').level).toBe('ok');
    expect(level(base, 'network').text).toContain('와이파이');
    const off = level({ ...base, mobileData: false }, 'network');
    expect(off.level).toBe('error');
    expect(off.text).toContain('와이파이만으로는');
    expect(level({ ...base, airplane: true }, 'network').level).toBe('error');
    expect(level({ ...base, mobileData: undefined }, 'network').level).toBe('unknown');
  });

  it('보낸 문자함 기록 · 결과 코드는 시험 발송 결과로 판정', () => {
    expect(level(base, 'record').level).toBe('unknown');
    expect(level(base, 'result').level).toBe('unknown');
    const good = { ...base, test: { ok: true, at: 1, number: '010', carrier: '80', recorded: true } };
    expect(level(good, 'record').level).toBe('ok');
    expect(level(good, 'result').level).toBe('ok');
    const noConf = { ...base, test: { ok: true, at: 1, number: '010', recorded: false } };
    expect(level(noConf, 'record').level).toBe('warn');
    expect(level(noConf, 'result').level).toBe('warn');
    const bad = { ...base, test: { ok: false, at: 1, number: '010', error: 'mms_carrier:E1', carrier: 'E1' } };
    expect(level(bad, 'result').level).toBe('error');
    expect(level(bad, 'limit').level).toBe('error');
  });

  it('통신사 설정 · 하루 발송량', () => {
    expect(level({ ...base, mmsEnabled: false }, 'carrier').level).toBe('error');
    expect(level({ ...base, smsSentToday: 450, mmsSentToday: 45 }, 'limit').level).toBe('warn');
    expect(level(base, 'limit', { ...ctx, jobCarrierRejects: 1 } as never).level).toBe('error');
    expect(blockingWarnings(evaluateMms({ ...base, mobileData: false }, ctx))).toHaveLength(1);
  });
});

describe('JobManager 장문', () => {
  function setup() {
    const sent: PcToPhone[] = [];
    const jm = new JobManager((_s, m) => (sent.push(m), true));
    return { jm, sent };
  }
  const items = Array.from({ length: 5 }, (_, i) => ({ number: `0101111000${i}`, name: '', text: '가'.repeat(60), kind: 'mms' as const, subject: ' 안내 ' }));

  it('kind · subject 를 폰에 보내고 결과 상세를 남긴다', () => {
    const { jm, sent } = setup();
    const id = jm.start({ serial: 'S', intervalMs: 1000, items: [...items.slice(0, 1), { number: '01099998888', name: '', text: '짧게', kind: 'sms', subject: '무시' }] });
    expect(sent[0]).toMatchObject({ type: 'job.start', items: [{ kind: 'mms', subject: '안내' }, { id: '2' }] });
    const start = sent[0] as Extract<PcToPhone, { type: 'job.start' }>;
    expect(start.items[1]).not.toHaveProperty('kind');
    expect(start.items[1]).not.toHaveProperty('subject');
    jm.handleMessage('S', { type: 'item.status', jobId: id, itemId: '1', status: 'sent', parts: 1, mms: { ok: true, at: 1, number: '0101111000', carrier: '80', recorded: false } });
    expect(jm.current?.items[0].mms?.recorded).toBe(false);
    expect(jm.toCsv()).toContain('장문');
  });

  it(`장문이 ${MMS_FAIL_PAUSE}건 연속 실패하면 자동 일시정지, 성공이 끼면 다시 센다`, () => {
    const { jm, sent } = setup();
    const id = jm.start({ serial: 'S', intervalMs: 1000, items });
    jm.handleMessage('S', { type: 'job.state', jobId: id, state: 'running', sent: 0, failed: 0, total: 5 });
    const fail = (n: string) => jm.handleMessage('S', { type: 'item.status', jobId: id, itemId: n, status: 'failed', error: 'mms_carrier:E1' });
    fail('1');
    fail('2');
    jm.handleMessage('S', { type: 'item.status', jobId: id, itemId: '3', status: 'sent' });
    fail('4');
    expect(sent.some((m) => m.type === 'job.pause')).toBe(false);
    fail('5');
    expect(sent.some((m) => m.type === 'job.pause')).toBe(false);
    expect(jm.current?.carrierRejects).toBe(4);

    const { jm: jm2, sent: sent2 } = setup();
    const id2 = jm2.start({ serial: 'S', intervalMs: 1000, items });
    jm2.handleMessage('S', { type: 'job.state', jobId: id2, state: 'running', sent: 0, failed: 0, total: 5 });
    for (const n of ['1', '2', '3']) jm2.handleMessage('S', { type: 'item.status', jobId: id2, itemId: n, status: 'failed', error: 'mms_data_disabled' });
    expect(sent2.filter((m) => m.type === 'job.pause')).toHaveLength(1);
    expect(jm2.current?.lastError).toContain('자동으로 일시정지');
  });

  it('다시 보내기는 장문 종류 · 제목을 유지', () => {
    const { jm, sent } = setup();
    const id = jm.start({ serial: 'S', intervalMs: 1000, items: items.slice(0, 1) });
    jm.handleMessage('S', { type: 'item.status', jobId: id, itemId: '1', status: 'failed', error: 'mms_no_data_network' });
    jm.handleMessage('S', { type: 'job.state', jobId: id, state: 'done', sent: 0, failed: 1, total: 1 });
    jm.retryUnsent();
    expect(sent.at(-1)).toMatchObject({ type: 'job.start', items: [{ kind: 'mms', subject: '안내' }] });
  });
});
