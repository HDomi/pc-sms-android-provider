// 문자 기록 확인: 폰이 돌려준 번호별 기록(history.result)을 3색으로 나눈다.
// 목적은 "자동 판정"이 아니라 사람이 다시 볼 번호를 골라 주는 것이다. 그래서 근거 문자를 같이 돌려준다.
//
//   deposit (초록): 받은 문자 중 입금 완료 문구가 있음
//   talked  (노랑): 주고받은 기록은 있는데 입금 완료 문구가 없음 → 폰에서 열어 확인
//   none    (빨강): 기간 안에 기록이 아예 없음
import type { HistoryItem, HistoryMessage, HistoryResultMsg, HistorySource, HistorySourceKey } from './protocol';

export type HistoryMark = 'deposit' | 'talked' | 'none';

export interface HistoryCheck {
  number: string;
  mark: HistoryMark;
  /** 화면에 보일 한 줄 설명 */
  reason: string;
  /** 초록이면 입금 문구가 있는 문자, 아니면 가장 최근 받은 문자 */
  hit?: HistoryMessage;
  item?: HistoryItem;
}

export const MARK_LABEL: Record<HistoryMark, string> = {
  deposit: '입금 문구 있음',
  talked: '기록만 있음',
  none: '기록 없음',
};

export const SOURCE_LABEL: Record<HistorySourceKey, string> = { sms: '일반 문자', mms: '장문(LMS)', rcs: '채팅+' };

/** 기록을 찾을 기간 선택지 (일). 0 = 전체 */
export const PERIOD_DAYS = [7, 30, 90, 365, 0] as const;

/** 번호마다 폰에서 받아 올 최근 문자 수. 입금 문구가 그보다 오래됐으면 못 찾으므로 넉넉히 받는다 */
export const PER_NUMBER = 20;

// 띄어쓰기 · 꾸밈 기호는 지우고 본다 ("입 금 완 료", "입금 완료~!!" → "입금완료"). 물음표는 남긴다.
const compact = (s: string) => s.replace(/[\s.,~!^*·ㆍ\-_'"()[\]{}<>…]+/g, '');

// "입금" 뒤 몇 글자 안에 끝났다는 말이 오면 입금 완료로 본다.
// 하려면 · 하면 · 해야 · 후 · 되나요 처럼 아직 안 한 말(문의)은 빼고, 했나요 · 됐는지 처럼 묻는 말도 뺀다.
// 화면이 근거 문자를 같이 보여 주므로, 여기서 못 거르는 말은 사람이 본다.
const DEPOSIT = new RegExp(
  '(입금|송금|이체)' +
    '[^?]{0,4}?' +
    // "안 했어요 · 못 보냈어요" 처럼 바로 앞에 안 · 못 이 붙으면 아니다
    '(?<![안못])(' +
    '완료(?!하려|하면|하기|해야|할|후|되면|시|되나|됐나|인가|인지|됐는지|되었는지|되는지|처리)' +
    '|했(?!나|는지|을|으면|던가|어야)' +
    '|하였(?!나|는지)' +
    '|드렸|드림|해드렸' +
    '|보냈(?!나|는지|으면)' +
    '|됐(?!나|는지|을|으면)' +
    '|되었(?!나|는지|을|으면)' +
    ')',
);

/** 문자 하나가 입금 완료 문구인가. extra 는 사용자가 더한 단어 (띄어쓰기 무시) */
export function isDepositText(body: string, extra: string[] = []): boolean {
  const c = compact(body);
  if (DEPOSIT.test(c)) return true;
  return extra.some((w) => {
    const k = compact(w);
    return k.length > 0 && c.includes(k);
  });
}

/** "입금야스, 입금 끝" → ['입금야스', '입금 끝'] */
export function parseExtraWords(text: string): string[] {
  return text
    .split(/[,\n]/)
    .map((w) => w.trim())
    .filter(Boolean);
}

export function classify(item: HistoryItem | undefined, number: string, extra: string[] = []): HistoryCheck {
  if (!item || item.total === 0) return { number, mark: 'none', reason: '주고받은 문자 없음', item };
  const inbound = item.messages.filter((m) => m.dir === 'in');
  const hit = inbound.find((m) => isDepositText(m.body, extra));
  if (hit) return { number, mark: 'deposit', reason: `입금 문구: ${hit.body}`, hit, item };
  if (item.inbound === 0) return { number, mark: 'talked', reason: `보낸 문자만 ${item.outbound}건 · 받은 문자 없음`, item };
  return {
    number,
    mark: 'talked',
    reason: `받은 문자 ${item.inbound}건 · 입금 문구 없음`,
    hit: inbound[0],
    item,
  };
}

/** 폰 결과 → 번호별 판정 */
export function classifyAll(numbers: string[], r: Pick<HistoryResultMsg, 'items'>, extra: string[] = []): Map<string, HistoryCheck> {
  const byNumber = new Map(r.items.map((i) => [i.number, i]));
  return new Map(numbers.map((n) => [n, classify(byNumber.get(n), n, extra)]));
}

/** 저장소 상태 한 줄: "일반 문자 1,234건" / "채팅+ 못 읽음(저장소 없음)" */
export function describeSource(key: HistorySourceKey, s: HistorySource | undefined): { ok: boolean; text: string } {
  const name = SOURCE_LABEL[key];
  if (!s) return { ok: false, text: `${name} 확인 안 됨` };
  switch (s.state) {
    case 'ok':
      return { ok: true, text: `${name} ${s.count.toLocaleString()}건` };
    case 'no_permission':
      return { ok: false, text: `${name} 못 읽음 (권한 없음)` };
    case 'unavailable':
      return { ok: false, text: `${name} 못 읽음 (이 폰에 없음)` };
    default:
      return { ok: false, text: `${name} 못 읽음 (오류)` };
  }
}

/** 기간(일) → 폰에 보낼 sinceMs. 0 이면 전체 */
export function sinceFromDays(days: number, now = Date.now()): number {
  return days > 0 ? now - days * 24 * 60 * 60 * 1000 : 0;
}
