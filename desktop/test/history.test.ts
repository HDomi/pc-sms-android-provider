import { describe, expect, it } from 'vitest';
import { classify, isDepositText, parseExtraWords, sinceFromDays } from '../src/shared/history';
import type { HistoryItem } from '../src/shared/protocol';

describe('입금 완료 문구', () => {
  it.each(['입금 완료', '입금완료', '입금되었습니다', '입금했습니다', '입 금 완 료', '입 금완료', '홍길동 입금완료', '입금 완료했어요~!', '방금 송금했습니다', '입금 드렸습니다', '입금 다 했어요', '입금됐어요'])(
    '%s → 입금',
    (t) => expect(isDepositText(t)).toBe(true),
  );

  it.each([
    '입금완료하려면 어떻게해야하나요?',
    '입금 언제까지 하면 되나요?',
    '입금 완료 후 연락드리면 되나요',
    '입금 안 했어요',
    '아직 입금 못 했습니다',
    '입금 확인됐나요?',
    '입금 했나요?',
    '입금야스',
    '안녕하세요 문의드립니다',
  ])('%s → 아님', (t) => expect(isDepositText(t)).toBe(false));

  it('사용자가 더한 단어 (띄어쓰기 무시)', () => {
    expect(isDepositText('입금 야스', parseExtraWords('입금야스, 보냈어용'))).toBe(true);
    expect(isDepositText('보냈어용~', parseExtraWords('입금야스, 보냈어용'))).toBe(true);
    expect(isDepositText('문의요', parseExtraWords(' , '))).toBe(false);
  });
});

describe('3색 판정', () => {
  const item = (messages: HistoryItem['messages']): HistoryItem => ({
    number: '01011112222',
    total: messages.length,
    inbound: messages.filter((m) => m.dir === 'in').length,
    outbound: messages.filter((m) => m.dir === 'out').length,
    messages,
  });

  it('기록 없음 → 빨강', () => {
    expect(classify(undefined, '01011112222').mark).toBe('none');
    expect(classify(item([]), '01011112222').mark).toBe('none');
  });

  it('보낸 문자만 · 문의만 → 노랑', () => {
    expect(classify(item([{ at: 1, dir: 'out', kind: 'sms', body: '입금 완료 후 "이름 입금완료"로 보내주세요' }]), 'x')).toMatchObject({
      mark: 'talked',
      reason: '보낸 문자만 1건 · 받은 문자 없음',
    });
    const q = classify(item([{ at: 2, dir: 'in', kind: 'sms', body: '입금완료하려면 어떻게해야하나요?' }]), 'x');
    expect(q.mark).toBe('talked');
    expect(q.hit?.body).toContain('어떻게');
  });

  it('직전 문자가 아니어도 기간 안에 받은 입금 문구가 있으면 초록', () => {
    const c = classify(
      item([
        { at: 3, dir: 'in', kind: 'rcs', body: '감사합니다' },
        { at: 2, dir: 'in', kind: 'mms', body: '홍길동 입금완료' },
      ]),
      'x',
    );
    expect(c.mark).toBe('deposit');
    expect(c.hit?.kind).toBe('mms');
  });

  it('기간 → sinceMs', () => {
    expect(sinceFromDays(0)).toBe(0);
    expect(sinceFromDays(1, 100_000_000)).toBe(100_000_000 - 86_400_000);
  });
});
