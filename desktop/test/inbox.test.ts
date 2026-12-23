import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildInboxPrompt,
  fillInquiryTemplate,
  formatShowDate,
  groupInbox,
  hasMissingValue,
  maskBody,
  readableBody,
  parseInboxAnswer,
  summaryLines,
  totalCount,
  type InboxSummary,
  threadKey,
} from '../src/shared/inbox';
import type { InboxMessage } from '../src/shared/protocol';
import { GEMINI_MODEL, checkGeminiKey, describeGeminiError, generateJson, generateJsonWithRetry } from '../src/main/ai/Gemini';
import { sanitizeThreads, summarizeInbox } from '../src/main/ai/summarizeInbox';
import { AiSettings } from '../src/main/ai/AiSettings';

const msg = (id: string, number: string, at: number, body: string): InboxMessage => ({ id, number, at, kind: 'sms', body });

describe('번호별 묶기', () => {
  const items = [msg('sms:3', '01011112222', 300, '2장이요'), msg('sms:2', '01099998888', 200, '문의'), msg('sms:1', '01011112222', 100, '내일 R석')];

  it('최근에 온 번호가 위, 번호 안은 오래된 순', () => {
    const t = groupInbox(items);
    expect(t.map((x) => x.number)).toEqual(['01011112222', '01099998888']);
    expect(t[0].messages.map((m) => m.body)).toEqual(['내일 R석', '2장이요']);
    expect(t[0].ids).toEqual(['sms:3', 'sms:1']);
  });

  it('처리 완료로 숨긴 문자는 빼고, 다 숨기면 번호도 빠진다', () => {
    expect(groupInbox(items, new Set(['sms:2'])).map((x) => x.number)).toEqual(['01011112222']);
    expect(groupInbox(items, new Set(['sms:3']))[0].messages).toHaveLength(1);
  });

  it('같은 문자 묶음이면 같은 키 (새 문자가 오면 바뀜)', () => {
    const [a] = groupInbox(items);
    expect(threadKey(a)).toBe(threadKey({ number: a.number, ids: [...a.ids].reverse() }));
    expect(threadKey(a)).not.toBe(threadKey({ number: a.number, ids: [...a.ids, 'sms:9'] }));
  });
});

describe('채팅+ 카드 문자', () => {
  const card = JSON.stringify({
    message: {
      generalPurposeCard: {
        verifiedIndicator: '1',
        messageHeaderExtension: '확인된 발신번호',
        layout: { cardOrientation: 'VERTICAL' },
        content: { title: '(광고) 28살 황재영님, 청년 요금제 대상자예요', description: '[Web발신]\n(광고)\n5G 무제한 요금제를 월 13,000원에', suggestions: [{ action: { displayText: '눌러서 알아보기' } }] },
      },
    },
  });

  it('JSON 에서 제목 · 설명만 뽑는다', () => {
    expect(readableBody(card)).toBe('(광고) 28살 황재영님, 청년 요금제 대상자예요\n[Web발신]\n(광고)\n5G 무제한 요금제를 월 13,000원에');
  });

  it('폰이 중간에 잘라 깨진 JSON 도 읽는다', () => {
    const cut = card.slice(0, card.indexOf('5G') + 6) + '…';
    expect(readableBody(cut)).toBe('(광고) 28살 황재영님, 청년 요금제 대상자예요\n[Web발신]\n(광고)\n5G 무제한…');
  });

  it('보통 문자 · 중괄호로 시작하는 보통 글은 그대로', () => {
    expect(readableBody('내일 7시 R석 2장')).toBe('내일 7시 R석 2장');
    expect(readableBody('{이름}님 안녕하세요')).toBe('{이름}님 안녕하세요');
  });

  it('묶을 때 카드 문자를 읽는 글로 바꾼다', () => {
    const [t] = groupInbox([{ id: 'rcs:1', number: '15994905', at: 1, kind: 'rcs', body: card }]);
    expect(t.messages[0].body.startsWith('(광고) 28살')).toBe(true);
  });
});

describe('AI 에 보낼 글', () => {
  it('전화번호는 #1 · #2 로 바꾸고 본문 속 번호 · 긴 숫자도 가린다', () => {
    const p = buildInboxPrompt(
      [
        { number: '01011112222', messages: [{ at: new Date(2026, 11, 23, 13, 2).getTime(), body: '내일 7시 R석 2장\n입금자 010-3333-4444' }] },
        { number: '01099998888', messages: [{ at: 0, body: '계좌 110123456789 맞나요' }] },
      ],
      '회차: 12/24(목) 19:30',
      new Date(2026, 11, 23, 14, 5).getTime(),
    );
    expect(p).not.toContain('01011112222');
    expect(p).not.toContain('3333');
    expect(p).not.toContain('110123456789');
    expect(p).toContain('#1\n- 2026-12-23(수) 13:02 | 내일 7시 R석 2장 / 입금자 [번호]');
    expect(p).toContain('#2');
    expect(p).toContain('지금 시각: 2026-12-23(수) 14:05');
    expect(p).toContain('회차: 12/24(목) 19:30');
  });

  it('날짜 · 시간은 가리지 않는다', () => {
    expect(maskBody('1/13 19:30 2매, 2027-01-13')).toBe('1/13 19:30 2매, 2027-01-13');
    expect(maskBody('+82 10-1234-5678')).toBe('[번호]');
  });
});

describe('AI 답 읽기', () => {
  const threads = [{ number: '01011112222' }, { number: '01099998888' }];

  it('여러 회차 · 여러 등급 · 코드 블록 · 앞뒤 말이 붙은 답', () => {
    const json =
      '[{"sender":"#1","type":"booking","orders":[{"date":"2027-01-13","time":"19:30","seats":[{"grade":"VIP석","count":3},{"grade":"R석","count":2},{"grade":"S석","count":2}]},{"date":"2027-01-17","time":"15:00","seats":[{"grade":"R석","count":6},{"grade":"S석","count":2}]}],"summary":"예매 요청"},' +
      '{"sender":"#2","type":"inquiry","orders":[],"summary":"주차 문의"}]';
    for (const text of [json, '```json\n' + json + '\n```', '정리했습니다:\n' + json + '\n끝']) {
      const r = parseInboxAnswer(text, threads);
      expect(r.get('01011112222')).toEqual({
        type: 'booking',
        orders: [
          { date: '2027-01-13', time: '19:30', seats: [{ grade: 'VIP석', count: 3 }, { grade: 'R석', count: 2 }, { grade: 'S석', count: 2 }] },
          { date: '2027-01-17', time: '15:00', seats: [{ grade: 'R석', count: 6 }, { grade: 'S석', count: 2 }] },
        ],
        summary: '예매 요청',
      });
      expect(r.get('01099998888')).toEqual({ type: 'inquiry', orders: [], summary: '주차 문의' });
    }
  });

  it('예전 형식(한 회차 칸이 바로 있음)도 한 회차로 읽는다', () => {
    const r = parseInboxAnswer('[{"sender":"#1","type":"booking","date":"2027-01-13","time":"7:30","grade":"R석","count":2,"summary":"예매 요청"}]', threads);
    expect(r.get('01011112222')?.orders).toEqual([{ date: '2027-01-13', time: '07:30', seats: [{ grade: 'R석', count: 2 }] }]);
  });

  it('{items:[...]} 로 감싼 답도 읽고, 틀린 칸 · 없는 sender 는 버리고, 문의에는 회차를 두지 않는다', () => {
    const r = parseInboxAnswer(
      '{"items":[{"sender":"#1","type":"booking","orders":[{"date":"내일","seats":[{"grade":"null","count":"2"},{"count":-1}]},"x"]},{"sender":"#2","type":"inquiry","orders":[{"date":"2027-01-01"}]},{"sender":"#7","type":"booking"}]}',
      threads,
    );
    expect(r.get('01011112222')).toEqual({ type: 'booking', orders: [{ seats: [{ count: 2 }] }], summary: '' });
    expect(r.get('01099998888')?.orders).toEqual([]);
    expect(r.size).toBe(2);
  });

  it('JSON 이 아니면 오류', () => {
    expect(() => parseInboxAnswer('모르겠습니다', threads)).toThrow('JSON 아님');
  });
});

describe('압축 줄 · 답장 템플릿', () => {
  const s: InboxSummary = {
    type: 'booking',
    orders: [
      { date: '2027-01-13', time: '19:30', seats: [{ grade: 'VIP석', count: 3 }, { grade: 'R석', count: 2 }] },
      { date: '2027-01-17', time: '15:00', seats: [{ grade: 'R석', count: 6 }] },
    ],
    summary: '예매 요청',
  };

  it('요일을 붙인 날짜', () => {
    expect(formatShowDate('2027-01-13')).toBe('1/13(수)');
    expect(formatShowDate('2026-12-25')).toBe('12/25(금)');
  });

  it('회차마다 한 줄', () => {
    expect(summaryLines(s)).toEqual(['1/13(수) 19:30 VIP석 3매, R석 2매', '1/17(일) 15:00 R석 6매']);
    expect(summaryLines({ type: 'booking', orders: [{ seats: [{ count: 1 }] }], summary: '날짜 없음' })).toEqual(['날짜 ? 등급 ? 1매', '※ 날짜 없음']);
    expect(summaryLines({ type: 'booking', orders: [], summary: '예매 요청' })).toEqual(['예매 요청 · 날짜 · 등급 · 매수 ?']);
    expect(summaryLines({ type: 'inquiry', orders: [], summary: '주차 문의' })).toEqual(['문의 · 주차 문의']);
    expect(totalCount(s)).toBe(11);
  });

  it('템플릿 자리를 채우고(회차 · 등급 · 매수는 첫 회차), 모르는 값은 ○ 로 남긴다', () => {
    expect(fillInquiryTemplate('{회차} {등급} {매수} 확인 ({날짜} {시간})', s)).toBe('1/13(수) 19:30 VIP석, R석 5매 확인 (1/13(수) 19:30)');
    expect(fillInquiryTemplate('예매 내역\n{예매내역}', s)).toBe('예매 내역\n1/13(수) 19:30 VIP석 3매, R석 2매\n1/17(일) 15:00 R석 6매');
    const partial = fillInquiryTemplate('{예매내역} / {등급} {매수}', { type: 'booking', orders: [{ seats: [{ grade: 'S석' }] }], summary: '' });
    expect(partial).toBe('○ S석 ○ / S석 ○');
    expect(hasMissingValue(partial)).toBe(true);
    expect(fillInquiryTemplate('안녕하세요 {이름}님', s)).toBe('안녕하세요 {이름}님');
  });
});

function fakeFetch(handler: (url: string, init: RequestInit) => { status: number; body: unknown }) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const r = handler(url, init);
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe('Gemini 호출', () => {
  it('키는 헤더로, JSON 응답을 요청하고 답 글을 돌려준다 (생각 조각은 뺀다)', async () => {
    const { f, calls } = fakeFetch(() => ({
      status: 200,
      body: { candidates: [{ content: { parts: [{ text: 'thinking', thought: true }, { text: '[1,' }, { text: '2]' }] } }] },
    }));
    const text = await generateJson({ apiKey: 'k'.repeat(39), model: 'gemini-flash-latest', prompt: 'hi', fetchImpl: f });
    expect(text).toBe('[1,2]');
    expect(calls[0].url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-latest:generateContent');
    expect((calls[0].init.headers as Record<string, string>)['x-goog-api-key']).toBe('k'.repeat(39));
    expect(calls[0].url).not.toContain('key=');
    const body = JSON.parse(String(calls[0].init.body));
    expect(body.generationConfig.responseMimeType).toBe('application/json');
  });

  it('오류를 사람이 읽는 말로', () => {
    expect(describeGeminiError(400, { error: { message: 'API key not valid. Please pass a valid API key.' } }, 'm')).toContain('API 키가 맞지 않습니다');
    expect(describeGeminiError(429, null, 'm')).toContain('한도');
    expect(describeGeminiError(404, null, 'gemini-x')).toContain('gemini-x');
  });

  it('키가 없거나 모델 이름이 이상하면 부르지 않는다', async () => {
    const { f, calls } = fakeFetch(() => ({ status: 200, body: {} }));
    await expect(generateJson({ apiKey: '', model: 'm', prompt: '', fetchImpl: f })).rejects.toThrow('키가 없습니다');
    await expect(generateJson({ apiKey: 'k', model: '../x', prompt: '', fetchImpl: f })).rejects.toThrow('모델 이름');
    expect(calls).toHaveLength(0);
  });
});

describe('모델 고정 · 다시 시도', () => {
  const ok = { status: 200, body: { candidates: [{ content: { parts: [{ text: '[]' }] } }] } };
  const noWait = async () => undefined;

  it('가장 싼 Flash-Lite 로 고정', () => {
    expect(GEMINI_MODEL).toBe('gemini-3.1-flash-lite');
  });

  it('붐빔(503)이면 같은 모델로 한 번만 더 (다른 모델로 넘어가지 않는다)', async () => {
    let n = 0;
    const { f, calls } = fakeFetch(() => (n++ === 0 ? { status: 503, body: { error: { message: 'high demand' } } } : ok));
    const r = await generateJsonWithRetry({ apiKey: 'k'.repeat(39), model: GEMINI_MODEL, prompt: 'x', fetchImpl: f }, noWait);
    expect(r).toEqual({ text: '[]', attempts: 2 });
    expect(calls.map((c) => c.url.split('/models/')[1])).toEqual(['gemini-3.1-flash-lite:generateContent', 'gemini-3.1-flash-lite:generateContent']);
  });

  it('두 번 다 붐비면 실패, 한도(429) · 키 오류는 다시 하지 않는다', async () => {
    const busy = fakeFetch(() => ({ status: 503, body: {} }));
    await expect(generateJsonWithRetry({ apiKey: 'k'.repeat(39), model: GEMINI_MODEL, prompt: 'x', fetchImpl: busy.f }, noWait)).rejects.toThrow('붐빕니다');
    expect(busy.calls).toHaveLength(2);
    const quota = fakeFetch(() => ({ status: 429, body: {} }));
    await expect(generateJsonWithRetry({ apiKey: 'k'.repeat(39), model: GEMINI_MODEL, prompt: 'x', fetchImpl: quota.f }, noWait)).rejects.toThrow('한도');
    expect(quota.calls).toHaveLength(1);
    const bad = fakeFetch(() => ({ status: 400, body: { error: { message: 'API key not valid.' } } }));
    await expect(generateJsonWithRetry({ apiKey: 'k'.repeat(39), model: GEMINI_MODEL, prompt: 'x', fetchImpl: bad.f }, noWait)).rejects.toThrow('API 키가 맞지 않습니다');
    expect(bad.calls).toHaveLength(1);
  });

  it('키 확인: 고정 모델이 목록에 있는지', async () => {
    const { f } = fakeFetch(() => ({ status: 200, body: { models: [{ name: 'models/gemini-3.1-flash-lite', supportedGenerationMethods: ['generateContent'] }, { name: 'models/gemini-flash-latest' }] } }));
    expect(await checkGeminiKey('k'.repeat(39), f)).toEqual({ model: 'gemini-3.1-flash-lite', available: true });
    const none = fakeFetch(() => ({ status: 200, body: { models: [{ name: 'models/gemini-flash-latest' }] } }));
    expect(await checkGeminiKey('k'.repeat(39), none.f)).toEqual({ model: 'gemini-3.1-flash-lite', available: false });
  });
});

describe('정리 흐름', () => {
  it('화면에서 온 값을 검사하고, 번호는 AI 에 보내지 않고, 답을 번호별로 돌려준다', async () => {
    const threads = sanitizeThreads([
      { number: '01011112222', messages: [{ at: 1, body: '내일 R석 2장' }] },
      { number: '01099998888', messages: [{ at: 2, body: '   ' }] },
      'junk',
      { number: '01077776666', messages: [{ at: 3, body: '환불 되나요' }] },
    ]);
    expect(threads.map((t) => t.number)).toEqual(['01011112222', '01077776666']);
    const { f, calls } = fakeFetch(() => ({
      status: 200,
      body: { candidates: [{ content: { parts: [{ text: '[{"sender":"#1","type":"booking","orders":[{"seats":[{"grade":"R석","count":2}]}],"summary":"날짜 확인 필요"},{"sender":"#2","type":"inquiry","orders":[],"summary":"환불 문의"}]' }] } }] },
    }));
    const r = await summarizeInbox(threads, '', 'k'.repeat(39), { fetchImpl: f });
    expect(calls[0].url).toContain('/models/gemini-3.1-flash-lite:generateContent');
    expect(calls).toHaveLength(1);
    expect(String(calls[0].init.body)).not.toContain('01011112222');
    expect(r['01011112222']).toMatchObject({ type: 'booking', orders: [{ seats: [{ grade: 'R석', count: 2 }] }] });
    expect(r['01077776666']).toMatchObject({ type: 'inquiry', summary: '환불 문의' });
  });
});

describe('AI 설정 저장', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smsb-ai-'));
  const cipher = {
    available: () => true,
    encrypt: (t: string) => Buffer.from(t.split('').reverse().join('')),
    decrypt: (b: Buffer) => b.toString().split('').reverse().join(''),
  };
  const KEY = 'test-gemini-key-0123456789abcdefghij';

  it('키는 암호화해 저장하고, 화면에는 끝 4자리만', () => {
    const file = path.join(dir, 'a.json');
    const s = new AiSettings(file, cipher);
    expect(s.view()).toEqual({ hasKey: false, keyHint: undefined, model: 'gemini-3.1-flash-lite', encrypted: false });
    expect(s.set({ apiKey: ` ${KEY} ` })).toMatchObject({ hasKey: true, keyHint: 'ghij', encrypted: true });
    expect(fs.readFileSync(file, 'utf8')).not.toContain(KEY);
    const again = new AiSettings(file, cipher);
    expect(again.apiKey()).toBe(KEY);
    // 예전 버전이 남긴 모델 설정은 무시하고, 다음 저장 때 지운다
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), model: 'gemini-3.8-flash' }));
    expect(new AiSettings(file, cipher).view().model).toBe('gemini-3.1-flash-lite');
    again.set({ apiKey: '' });
    expect(new AiSettings(file, cipher).view().hasKey).toBe(false);
  });

  it('형식이 틀린 키는 받지 않는다', () => {
    const s = new AiSettings(path.join(dir, 'b.json'), cipher);
    expect(() => s.set({ apiKey: '짧은키' })).toThrow('API 키 형식');
  });
});
