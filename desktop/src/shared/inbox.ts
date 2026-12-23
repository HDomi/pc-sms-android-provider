// 받은 문자 정리: 폰이 돌려준 받은 문자(inbox.result)를 번호별로 묶고, AI(Gemini)에 보낼 글을 만들고,
// AI 답을 검사해 "1/13(수) 19:30 VIP석 3매, R석 2매" 같은 회차별 한 줄들과 답장 템플릿 값으로 바꾼다.
//
// 개인정보: AI 에는 전화번호 · 이름을 보내지 않는다. 보낸 사람은 #1 · #2 로 바꾸고, 본문 안의 전화번호도 [번호] 로 가린다.
import type { InboxMessage } from './protocol';

export interface InboxThread {
  number: string;
  /** 폰 연락처에 저장된 이름 */
  name?: string;
  /** 오래된 것부터 */
  messages: InboxMessage[];
  lastAt: number;
  /** 안 읽은 문자가 있는가 */
  unread: boolean;
  /** 이 묶음의 문자 id (처리 완료 때 숨길 것) */
  ids: string[];
}

export type InquiryType = 'booking' | 'inquiry' | 'other';

/** 한 회차에서 요청한 등급 · 매수 */
export interface InboxSeat {
  grade?: string;
  count?: number;
}

/** 한 회차 요청: 1/13(수) 19:30 VIP석 3매, R석 2매 */
export interface InboxOrder {
  /** 공연 날짜 YYYY-MM-DD */
  date?: string;
  /** 공연 시각 HH:MM (24시간) */
  time?: string;
  seats: InboxSeat[];
}

/** AI 가 한 번호의 문자를 정리한 결과 */
export interface InboxSummary {
  type: InquiryType;
  /** 예매 요청이면 회차별 요청 (여러 회차 가능) */
  orders: InboxOrder[];
  /** 한 줄 요약 (문의 내용 · 특이사항) */
  summary: string;
}

/** AI 에 보낼 번호 하나 (화면 → main) */
export interface SummarizeThread {
  number: string;
  messages: { at: number; body: string }[];
}

/** 답장 템플릿에서 쓸 수 있는 자리 */
export const INQUIRY_VARS = ['{예매내역}', '{회차}', '{날짜}', '{시간}', '{등급}', '{매수}'] as const;

/** 기간 선택지 (일) */
export const INBOX_PERIOD_DAYS = [1, 3, 7, 30] as const;

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
const pad = (n: number) => String(n).padStart(2, '0');

const CARD_TEXT_KEYS = new Set(['title', 'description', 'text', 'body']);

/**
 * 채팅+ 카드 문자(광고 · 인증 안내 등)는 본문이 {"message":{"generalPurposeCard":{..."content":{"title":..,"description":..}}}} 같은
 * JSON 으로 저장돼 있다. 사람이 읽는 글(title · description · text)만 뽑아 잇는다. JSON 이 아니면 그대로.
 * 폰이 1,000자에서 잘라 보내 JSON 이 깨진 경우도 칸 이름으로 찾아 읽는다.
 */
export function readableBody(body: string): string {
  const t = body.trim();
  if (!t.startsWith('{') || !/"(title|description|text)"\s*:/.test(t)) return body;
  const parts: string[] = [];
  const add = (v: string) => {
    const x = v.trim();
    if (x && !parts.includes(x)) parts.push(x);
  };
  try {
    const walk = (v: unknown, key = ''): void => {
      if (typeof v === 'string') {
        if (CARD_TEXT_KEYS.has(key)) add(v);
      } else if (Array.isArray(v)) v.forEach((x) => walk(x, key));
      else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k);
    };
    walk(JSON.parse(t));
  } catch {
    // 잘린 JSON: "title":"…" 처럼 칸 이름으로 찾는다 (마지막 칸은 따옴표가 안 닫혀 있을 수 있다)
    for (const m of t.matchAll(/"(?:title|description|text|body)"\s*:\s*"((?:[^"\\]|\\.)*)"?/g)) {
      let v = m[1];
      try {
        v = JSON.parse(`"${v.replace(/\\$/, '')}"`);
      } catch {
        v = v.replace(/\\n/g, '\n').replace(/\\"/g, '"');
      }
      add(v);
    }
  }
  return parts.length ? parts.join('\n') : body;
}

/** 안 읽은 문자를 번호별로 묶는다. hidden(처리 완료) 은 빼고, 최근에 온 번호가 위로. 카드 문자는 읽는 글로 바꾼다 */
export function groupInbox(items: InboxMessage[], hidden: ReadonlySet<string> = new Set()): InboxThread[] {
  const map = new Map<string, InboxThread>();
  for (const m of items) {
    if (hidden.has(m.id)) continue;
    const t = map.get(m.number) ?? { number: m.number, messages: [], lastAt: 0, unread: false, ids: [] };
    t.messages.push({ ...m, body: readableBody(m.body) });
    if (!m.read) t.unread = true;
    if (m.name && !t.name) t.name = m.name;
    t.ids.push(m.id);
    t.lastAt = Math.max(t.lastAt, m.at);
    map.set(m.number, t);
  }
  const list = [...map.values()];
  for (const t of list) t.messages.sort((a, b) => a.at - b.at);
  return list.sort((a, b) => b.lastAt - a.lastAt);
}

/** 같은 문자 묶음이면 같은 값. 이미 정리한 번호는 다시 AI 에 보내지 않으려고 쓴다 */
export function threadKey(t: Pick<InboxThread, 'number' | 'ids'>): string {
  return `${t.number}|${[...t.ids].sort().join(',')}`;
}

/** 본문 안의 전화번호 · 긴 숫자(계좌 등)를 가린다 */
export function maskBody(body: string): string {
  return body
    .replace(/(?:\+?82[-\s]?0?|0)\d{1,2}[-\s.]?\d{3,4}[-\s.]?\d{4}/g, '[번호]')
    .replace(/\d{9,}/g, '[숫자]');
}

/** 2027-01-13 → 1/13(수). 날짜가 아니면 그대로 */
export function formatShowDate(iso?: string): string {
  if (!iso) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getMonth() + 1}/${d.getDate()}(${WEEKDAYS[d.getDay()]})`;
}

function fmtStamp(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}(${WEEKDAYS[d.getDay()]}) ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * AI 에 보낼 글. 보낸 사람은 #1, #2 … 로 바꾼다 (번호 · 이름은 보내지 않는다).
 * @param showInfo 사용자가 적어 둔 공연 · 회차 · 등급 정보 (없어도 된다)
 */
export function buildInboxPrompt(threads: SummarizeThread[], showInfo: string, now = Date.now()): string {
  const lines: string[] = [
    '너는 공연 티켓 예매 문의 문자를 정리하는 도우미다.',
    `지금 시각: ${fmtStamp(now)} (한국 시간)`,
    '',
  ];
  if (showInfo.trim()) {
    lines.push('[공연 정보 — 회차 · 등급 이름은 여기에 맞춘다]', showInfo.trim().slice(0, 3000), '');
  }
  lines.push('[받은 문자 — 보낸 사람별, 각 줄은 "받은 시각 | 내용". 오래된 것부터]');
  threads.forEach((t, i) => {
    lines.push(`#${i + 1}`);
    for (const m of t.messages) lines.push(`- ${fmtStamp(m.at)} | ${maskBody(m.body).replace(/\s*\n\s*/g, ' / ')}`);
  });
  lines.push(
    '',
    '[규칙]',
    '- 보낸 사람마다 하나씩, 아래 형식의 JSON 배열로만 답한다. 다른 말은 쓰지 않는다.',
    '- type: "booking" = 예매 · 좌석 · 매수 요청, "inquiry" = 그 밖의 문의(환불 · 주차 · 시간 확인 등), "other" = 광고 · 인증번호 · 답할 필요 없는 문자',
    '- orders: 예매 요청을 회차(날짜 + 시각)별로 하나씩. 한 사람이 여러 회차를 요청할 수 있다. booking 이 아니면 빈 배열',
    '  - 같은 사람의 문자 여러 통은 이어서 읽는다 ("내일 7시 R석" 다음 "2장이요" → 한 요청). 나중 문자가 앞 요청을 바꾸면 바뀐 최종 요청만 남긴다',
    '  - date: 공연 날짜 "YYYY-MM-DD". "내일 · 이번 주 토요일"처럼 상대적인 말은 그 문자를 받은 시각을 기준으로 계산한다. 모르면 null',
    '  - time: 공연 시각 "HH:MM"(24시간). 공연 정보에 그날 회차가 하나뿐이면 그 시각. "7시"처럼 오전 · 오후가 없으면 공연 정보나 상식(저녁 공연)으로 정한다. 모르면 null',
    '  - seats: 그 회차에서 요청한 등급별 매수. grade 는 공연 정보에 있는 이름으로 맞춘다(예: "R석"), 모르면 null. count 는 정수, 모르면 null',
    '- summary: 한국어 한 줄(40자 이내). booking 이면 빠진 정보 · 특이사항(없으면 "예매 요청"), inquiry 면 무엇을 묻는지',
    '- 문자에 없는 정보는 지어내지 말고 null 로 둔다.',
    '',
    '[형식]',
    '[{"sender":"#1","type":"booking","orders":[{"date":"2027-01-13","time":"19:30","seats":[{"grade":"VIP석","count":3},{"grade":"R석","count":2}]},{"date":"2027-01-17","time":"15:00","seats":[{"grade":"R석","count":6}]}],"summary":"예매 요청"},',
    ' {"sender":"#2","type":"inquiry","orders":[],"summary":"주차 가능 여부"}]',
  );
  return lines.join('\n');
}

/**
 * AI 답(JSON 글)을 검사해 번호별 정리로 바꾼다. 형식이 틀린 칸은 버린다.
 * @param threads buildInboxPrompt 에 넘긴 순서 그대로 (#1 = threads[0])
 */
export function parseInboxAnswer(text: string, threads: Pick<SummarizeThread, 'number'>[]): Map<string, InboxSummary> {
  const out = new Map<string, InboxSummary>();
  const raw = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    // 앞뒤에 말이 붙은 경우: 첫 [ 부터 마지막 ] 까지
    const a = raw.indexOf('[');
    const b = raw.lastIndexOf(']');
    if (a < 0 || b <= a) throw new Error('AI 답을 읽지 못했습니다 (JSON 아님)');
    try {
      data = JSON.parse(raw.slice(a, b + 1));
    } catch {
      throw new Error('AI 답을 읽지 못했습니다 (JSON 아님)');
    }
  }
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const inner = (data as Record<string, unknown>).items ?? (data as Record<string, unknown>).results;
    if (Array.isArray(inner)) data = inner;
  }
  if (!Array.isArray(data)) throw new Error('AI 답을 읽지 못했습니다 (목록이 아님)');

  for (const row of data) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const idx = Number(String(r.sender ?? '').replace(/\D/g, '')) - 1;
    const thread = threads[idx];
    if (!thread || out.has(thread.number)) continue;
    const type: InquiryType = r.type === 'booking' || r.type === 'inquiry' || r.type === 'other' ? r.type : 'inquiry';
    // 예전 형식(한 회차 · 한 등급: date · time · grade · count 가 바로 있음)도 받는다
    const rawOrders = Array.isArray(r.orders) ? r.orders : r.date || r.time || r.grade || r.count ? [{ date: r.date, time: r.time, seats: [{ grade: r.grade, count: r.count }] }] : [];
    const orders = rawOrders.map(parseOrder).filter((o): o is InboxOrder => !!o).slice(0, 10);
    out.set(thread.number, { type, orders: type === 'booking' ? orders : [], summary: str(r.summary, 80) ?? '' });
  }
  return out;
}

function parseOrder(v: unknown): InboxOrder | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const o: InboxOrder = { seats: [] };
  const date = str(r.date, 10);
  if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) o.date = date;
  const time = str(r.time, 5);
  if (time && /^\d{1,2}:\d{2}$/.test(time)) o.time = time.padStart(5, '0');
  const seats = Array.isArray(r.seats) ? r.seats : [];
  for (const sv of seats.slice(0, 10)) {
    if (!sv || typeof sv !== 'object') continue;
    const x = sv as Record<string, unknown>;
    const seat: InboxSeat = {};
    const grade = str(x.grade, 20);
    if (grade) seat.grade = grade;
    const count = typeof x.count === 'number' ? x.count : Number(x.count);
    if (Number.isInteger(count) && count > 0 && count < 1000) seat.count = count;
    if (seat.grade || seat.count) o.seats.push(seat);
  }
  return o.date || o.time || o.seats.length ? o : null;
}

function str(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  if (!t || t.toLowerCase() === 'null') return undefined;
  return t.slice(0, max);
}

/**
 * 회차 하나: "1/13(수) 19:30 VIP석 3매, R석 2매".
 * @param unknown 모르는 칸 표시. 화면은 기본값("날짜 ?" 처럼 칸 이름 + ?), 답장 템플릿은 "○"
 */
export function orderLine(o: InboxOrder, unknown?: string): string {
  const mark = (label: string) => unknown ?? `${label} ?`;
  const when = [formatShowDate(o.date), o.time].filter(Boolean).join(' ') || mark('날짜');
  const seats = o.seats.length
    ? o.seats.map((x) => `${x.grade || mark('등급')} ${x.count ? `${x.count}매` : mark('매수')}`).join(', ')
    : mark('등급 · 매수');
  return `${when} ${seats}`;
}

/** 모든 회차 매수 합 (모르는 칸은 빼고) */
export function totalCount(s: InboxSummary): number {
  return s.orders.reduce((n, o) => n + o.seats.reduce((m, x) => m + (x.count ?? 0), 0), 0);
}

/** 템플릿 자리에 들어갈 값. 모르는 칸은 빈칸이 아니라 ○ 로 남겨 보내기 전에 눈에 띄게 한다. 회차 · 등급 · 매수는 첫 회차 기준 */
export function inquiryValues(s: InboxSummary | undefined): Record<(typeof INQUIRY_VARS)[number], string> {
  const first = s?.orders[0];
  const date = formatShowDate(first?.date) || '○';
  const time = first?.time || '○';
  const grades = (first?.seats ?? []).map((x) => x.grade).filter(Boolean);
  const counts = (first?.seats ?? []).map((x) => x.count ?? 0);
  const total = counts.reduce((a, b) => a + b, 0);
  return {
    '{예매내역}': s?.orders.length ? s.orders.map((o) => orderLine(o, '○')).join('\n') : '○',
    '{회차}': `${date} ${time}`,
    '{날짜}': date,
    '{시간}': time,
    '{등급}': grades.length ? grades.join(', ') : '○',
    '{매수}': total > 0 && counts.every((c) => c > 0) ? `${total}매` : '○',
  };
}

/** 답장 템플릿의 {예매내역} {회차} {날짜} {시간} {등급} {매수} 를 채운다 */
export function fillInquiryTemplate(template: string, s: InboxSummary | undefined): string {
  const v = inquiryValues(s);
  return template.replace(/\{(예매내역|회차|날짜|시간|등급|매수)\}/g, (k) => v[k as keyof typeof v]);
}

/** 채우지 못한 자리(○)가 남았는가 */
export function hasMissingValue(text: string): boolean {
  return text.includes('○');
}

/**
 * 목록에 보일 압축 줄들.
 * 예매: 회차마다 한 줄 ["1/13(수) 19:30 VIP석 3매, R석 2매", "1/17(일) 15:00 R석 6매"] (+ 특이사항)
 * 문의: ["문의 · 주차 가능 여부"]
 */
export function summaryLines(s: InboxSummary): string[] {
  if (s.type === 'booking') {
    const lines = s.orders.length ? s.orders.map((o) => orderLine(o)) : ['예매 요청 · 날짜 · 등급 · 매수 ?'];
    if (s.summary && s.summary !== '예매 요청') lines.push(`※ ${s.summary}`);
    return lines;
  }
  if (s.type === 'other') return [`기타 · ${s.summary || '답할 필요 없는 문자'}`];
  return [`문의 · ${s.summary || '내용 확인 필요'}`];
}
