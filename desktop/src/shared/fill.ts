// AI 로 문자 내용 채우기: 엑셀 한 줄 · 메모 같은 정보를 붙여 넣으면 지금 문자 내용의 값 자리(회차 · 등급 · 매수 등)만 바꿔 준다.
// 전화번호는 PC 에서 찾아 [번호1] 처럼 가려서 보내고, 답을 받은 뒤 되돌린다.
// 요일은 AI 가 자주 틀리므로 보내기 전에 PC 가 날짜 옆에 적어 주고, 답의 요일도 PC 가 다시 맞춘다.

import { formatNumber, normalizeNumber } from './phone';

export interface FillResult {
  /** 값을 채운 문자 내용 */
  text: string;
  /** 정보에 있던 손님 이름 (없으면 undefined) */
  name?: string;
  /** 정보에서 찾은 전화번호 (숫자만, 중복 없이, 나온 순서) */
  numbers: string[];
  /** 문자 내용에 값 자리가 있는데 정보에 없어 못 채운 것 (예: "매수") */
  missing: string[];
}

export const FILL_TEMPLATE_MAX = 2000;
export const FILL_INFO_MAX = 2000;

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
const PHONE_RE = /(?:\+?82[-\s]?0?|0)\d{1,2}[-\s.]?\d{3,4}[-\s.]?\d{4}/g;

/** 정보 속 전화번호를 [번호1] [번호2] … 로 가린다. 같은 번호는 같은 표시 */
export function maskNumbers(info: string): { masked: string; numbers: string[] } {
  const numbers: string[] = [];
  const masked = info.replace(PHONE_RE, (raw) => {
    const n = normalizeNumber(raw);
    if (!n) return raw;
    let i = numbers.indexOf(n);
    if (i < 0) i = numbers.push(n) - 1;
    return `[번호${i + 1}]`;
  });
  return { masked, numbers };
}

/**
 * 월 · 일만 있는 날짜의 해를 정한다. 공연은 보통 앞으로의 날짜라,
 * 올해 날짜가 90일 넘게 지났으면 내년으로 본다 (12/29 에 "1/13" → 내년 1/13).
 */
export function inferDate(month: number, day: number, now: number): Date | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const today = new Date(now);
  let d = new Date(today.getFullYear(), month - 1, day);
  if (d.getTime() < now - 90 * 86_400_000) d = new Date(today.getFullYear() + 1, month - 1, day);
  return d.getMonth() === month - 1 && d.getDate() === day ? d : null;
}

/** 요일이 안 붙은 날짜 뒤에 (요일) 을 붙인다: "01월 13일" → "01월 13일(수)", "1/13" → "1/13(수)" */
export function annotateWeekdays(info: string, now: number): string {
  const wd = (m: string, d: string, y?: string) => {
    const date = y ? exactDate(Number(y), Number(m), Number(d)) : inferDate(Number(m), Number(d), now);
    return date ? `(${WEEKDAYS[date.getDay()]})` : '';
  };
  return info
    .replace(/(\d{4})-(\d{1,2})-(\d{1,2})(?!\d|\s*\()/g, (s, y, m, d) => s + wd(m, d, y))
    .replace(/(\d{1,2})\s*월\s*(\d{1,2})\s*일(?!\s*\()/g, (s, m, d) => s + wd(m, d))
    .replace(/(?<![\d/-])(\d{1,2})\/(\d{1,2})(?![\d/]|\s*\()/g, (s, m, d) => s + wd(m, d));
}

/** 답에 쓴 날짜의 요일을 실제 달력에 맞게 고친다: "1/13(목)" → "1/13(수)" */
export function fixWeekdays(text: string, now: number): string {
  const fix = (s: string, m: string, d: string, w: string) => {
    const date = inferDate(Number(m), Number(d), now);
    return date ? s.replace(new RegExp(`\\(${w}`), `(${WEEKDAYS[date.getDay()]}`) : s;
  };
  return text
    .replace(/(?<![\d/])(\d{1,2})\/(\d{1,2})\s*\(([일월화수목금토])(?=요일\)|\))/g, (s, m, d, w) => fix(s, m, d, w))
    .replace(/(\d{1,2})\s*월\s*(\d{1,2})\s*일\s*\(([일월화수목금토])(?=요일\)|\))/g, (s, m, d, w) => fix(s, m, d, w));
}

function exactDate(y: number, m: number, d: number): Date | null {
  const date = new Date(y, m - 1, d);
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d ? date : null;
}

/** AI 에 보낼 글. info 는 번호를 가리고 요일을 붙인 것 */
export function buildFillPrompt(template: string, info: string, now: number = Date.now()): string {
  const d = new Date(now);
  return [
    '너는 공연 예매 담당자의 문자 작성을 돕는다. [문자 틀]의 값 자리만 [정보]의 값으로 바꿔 문자를 완성한다.',
    `오늘: ${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}(${WEEKDAYS[d.getDay()]})`,
    '',
    '[문자 틀]',
    '<<<',
    template,
    '>>>',
    '',
    '[정보] (엑셀에서 복사한 줄 · 메모 · 받은 문자일 수 있다. 칸은 탭이나 공백으로 나뉜다)',
    '<<<',
    info,
    '>>>',
    '',
    '[규칙]',
    '- 값 자리: "0/00(0) 00:00", "0", "0매", "00", "○" 같은 자리 표시, 또는 지난번 손님의 값(예: "회차 : 1/15(목) 14:30", "등급 : R석", "매수 : 2매")이 들어 있는 자리. 이 값만 새 값으로 바꾼다.',
    '- {회차} {날짜} {시간} {등급} {매수} {예매내역} 도 값 자리다. {이름} {번호} 는 받는 사람마다 바뀌는 자리라 그대로 둔다.',
    '- 값 자리가 아닌 글자(인사말 · 안내 · 계좌 · 기호 · 줄바꿈 · 띄어쓰기)는 한 글자도 바꾸지 않는다. 새 문장을 지어 넣지 않는다.',
    '- 형식은 틀을 따른다. 틀이 "0/00(0) 00:00" 이면 "1/13(수) 19:30" 처럼 쓴다. 요일은 [정보]의 날짜 옆 괄호에 적힌 요일을 그대로 쓴다.',
    '- 등급은 [정보]의 이름 그대로 쓰되, 틀이나 지난 값이 "R석"처럼 "석"을 붙여 쓰면 맞춰 붙인다. 매수는 숫자만 바꾼다("0매" → "2매").',
    '- [정보]에 회차나 등급이 여러 개면, 틀의 신청 내역 줄들(회차 · 등급 · 매수)을 회차 · 등급마다 같은 모양으로 반복한다. 같은 회차 · 같은 등급이 여러 줄이면 매수를 더한다.',
    '- [정보]에 없는 값의 자리는 바꾸지 말고 그대로 두고, missing 에 그 이름(예: "매수")을 적는다. 할인율처럼 틀에 자리가 없는 정보는 쓰지 않는다.',
    '- [번호1] 같은 표시는 가린 전화번호다. 틀에 손님 번호를 쓰는 자리가 있으면 그 표시를 그대로 쓴다.',
    '- name: [정보]에 손님 이름이 있으면 그 이름, 없으면 null.',
    '',
    '[답 형식] 다른 말 없이 이 JSON 하나만',
    '{"text": "완성한 문자 전체", "name": "이름" 또는 null, "missing": ["못 채운 값 이름", ...]}',
  ].join('\n');
}

/** AI 답을 읽는다. 가린 번호를 되돌리고 요일을 맞춘다 */
export function parseFillAnswer(raw: string, numbers: string[], now: number = Date.now()): Omit<FillResult, 'numbers'> {
  const cleaned = raw.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  let data: Record<string, unknown> | null = null;
  try {
    data = JSON.parse(start >= 0 && end > start ? cleaned.slice(start, end + 1) : cleaned);
  } catch {
    data = null;
  }
  const text = data && typeof data.text === 'string' ? data.text : '';
  if (!text.trim()) throw new Error('AI 답을 읽지 못했습니다. 다시 눌러 보세요');
  const restored = text.replace(/\[번호(\d+)\]/g, (s, i) => {
    const n = numbers[Number(i) - 1];
    return n ? formatNumber(n) : s;
  });
  const name = typeof data?.name === 'string' && data.name.trim() && data.name.trim().toLowerCase() !== 'null' ? data.name.trim().slice(0, 20) : undefined;
  const missing = Array.isArray(data?.missing) ? data.missing.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()).slice(0, 10) : [];
  return { text: fixWeekdays(restored, now), name, missing };
}

/**
 * 미리보기에서 칠할 줄: 바뀐 줄 · 새로 생긴 줄의 번호(0부터).
 * 앞뒤로 같은 줄을 맞춰 보고 남는 가운데 부분을 바뀐 것으로 본다 (틀이 짧아 이 정도면 충분하다).
 */
export function changedLines(before: string, after: string): Set<number> {
  const a = before.split('\n');
  const b = after.split('\n');
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const out = new Set<number>();
  for (let i = head; i < b.length - tail; i++) if (!a.includes(b[i])) out.add(i);
  return out;
}

/** 원래 있던 {이름} · {번호} 가 답에서 사라졌는가 (AI 가 지웠으면 알린다) */
export function lostVars(before: string, after: string): string[] {
  return ['{이름}', '{번호}'].filter((v) => before.includes(v) && !after.includes(v));
}
