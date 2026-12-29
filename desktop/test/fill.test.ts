import { describe, expect, it } from 'vitest';
import { annotateWeekdays, buildFillPrompt, changedLines, fixWeekdays, inferDate, lostVars, maskNumbers, parseFillAnswer } from '../src/shared/fill';
import { fillMessage } from '../src/main/ai/fillMessage';

const NOW = new Date(2026, 11, 29, 13, 0).getTime(); // 2026-12-29(화)
const KEY = 'test-gemini-key-0123456789abcdefghij';
const TEMPLATE = '안녕하세요 {이름}님\n■ 신청 내역\n회차 : 0/00(0) 00:00\n등급 : 0\n매수 : 0매\n입금 계좌 : 국민 000-00';
const ROW = '01월 13일\t19:30\tVIP\t1\t10%\t황재영\t010-1234-5678';

describe('AI 채우기 · 보내기 전 정리', () => {
  it('전화번호를 [번호N] 으로 가리고 같은 번호는 같은 표시', () => {
    const r = maskNumbers('황재영 010-1234-5678 / 다시 01012345678, 부모 +82 10-2222-3333');
    expect(r.masked).toBe('황재영 [번호1] / 다시 [번호1], 부모 [번호2]');
    expect(r.numbers).toEqual(['01012345678', '01022223333']);
  });

  it('월 · 일만 있으면 지난 날짜는 내년으로 본다', () => {
    expect(inferDate(1, 13, NOW)?.getFullYear()).toBe(2027);
    expect(inferDate(12, 30, NOW)?.getFullYear()).toBe(2026);
    expect(inferDate(2, 30, NOW)).toBeNull();
  });

  it('요일이 없는 날짜 뒤에 요일을 붙인다', () => {
    expect(annotateWeekdays('01월 13일 19:30', NOW)).toBe('01월 13일(수) 19:30');
    expect(annotateWeekdays('1/15 14:30, 1/17(토)', NOW)).toBe('1/15(금) 14:30, 1/17(토)');
    expect(annotateWeekdays('2027-01-16', NOW)).toBe('2027-01-16(토)');
    expect(annotateWeekdays('할인 10% 1매', NOW)).toBe('할인 10% 1매');
  });

  it('답의 틀린 요일을 달력에 맞게 고친다', () => {
    expect(fixWeekdays('회차 : 1/13(목) 19:30', NOW)).toBe('회차 : 1/13(수) 19:30');
    expect(fixWeekdays('1월 15일(월요일)', NOW)).toBe('1월 15일(금요일)');
    expect(fixWeekdays('0/00(0) 그대로', NOW)).toBe('0/00(0) 그대로');
  });

  it('프롬프트에는 틀 · 가린 정보 · 오늘 날짜가 들어간다', () => {
    const p = buildFillPrompt(TEMPLATE, '01월 13일(수)\t[번호1]', NOW);
    expect(p).toContain('0/00(0) 00:00');
    expect(p).toContain('[번호1]');
    expect(p).toContain('2026-12-29(화)');
    expect(p).not.toContain('010-1234');
  });
});

describe('AI 채우기 · 답 읽기', () => {
  it('가린 번호를 되돌리고 이름 · 못 채운 값을 읽는다', () => {
    const r = parseFillAnswer('```json\n{"text":"회차 : 1/13(목) 19:30\\n연락처 [번호1]","name":"황재영","missing":["매수",""]}\n```', ['01012345678'], NOW);
    expect(r.text).toBe('회차 : 1/13(수) 19:30\n연락처 010-1234-5678');
    expect(r.name).toBe('황재영');
    expect(r.missing).toEqual(['매수']);
  });

  it('text 가 없으면 오류', () => {
    expect(() => parseFillAnswer('{"name":null}', [], NOW)).toThrow(/읽지 못했습니다/);
    expect(parseFillAnswer('{"text":"a","name":"null"}', [], NOW).name).toBeUndefined();
  });

  it('바뀐 줄만 칠하고, 사라진 {이름} 을 찾는다', () => {
    const after = '안녕하세요 {이름}님\n■ 신청 내역\n회차 : 1/13(수) 19:30\n등급 : VIP\n매수 : 1매\n입금 계좌 : 국민 000-00';
    expect([...changedLines(TEMPLATE, after)]).toEqual([2, 3, 4]);
    expect(lostVars(TEMPLATE, after)).toEqual([]);
    expect(lostVars(TEMPLATE, after.replace('{이름}', '황재영'))).toEqual(['{이름}']);
  });
});

describe('AI 채우기 · Gemini 호출', () => {
  it('번호는 가려서 보내고 답에서 되돌린다', async () => {
    const sent: string[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      sent.push(String(init.body));
      const text = JSON.stringify({ text: '안녕하세요 {이름}님\n■ 신청 내역\n회차 : 1/13(수) 19:30\n등급 : VIP\n매수 : 1매\n입금 계좌 : 국민 000-00', name: '황재영', missing: [] });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status: 200 });
    }) as typeof fetch;
    const r = await fillMessage(TEMPLATE, ROW, KEY, { fetchImpl, now: NOW });
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toContain('1234-5678');
    expect(sent[0]).toContain('[번호1]');
    expect(sent[0]).toContain('01월 13일(수)');
    expect(r.numbers).toEqual(['01012345678']);
    expect(r.name).toBe('황재영');
    expect(r.text).toContain('등급 : VIP');
  });

  it('틀이나 정보가 비면 부르지 않는다', async () => {
    const fetchImpl = (async () => {
      throw new Error('불리면 안 됨');
    }) as typeof fetch;
    await expect(fillMessage('  ', ROW, KEY, { fetchImpl })).rejects.toThrow(/틀/);
    await expect(fillMessage(TEMPLATE, '', KEY, { fetchImpl })).rejects.toThrow(/정보/);
  });
});
