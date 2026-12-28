import layout from './layout.json';
import { farColor, isHex, isSimilar } from './color';

/**
 * 좌석 상태 한 글자: 0 = 회색(이미 나간 좌석), 나머지는 등급 id.
 * 좌석마다 한 글자씩 이어 붙인 문자열로 저장한다.
 */
export type SeatCode = string;

export interface Grade {
  /** 영문자 · 숫자 한 글자. 이름을 바꿔도 그대로다 */
  id: string;
  name: string;
  color: string;
}

export interface Seat {
  x: number;
  y: number;
  section: string;
}

/** 세종문화회관 대극장 배치도. 좌석 순서가 곧 저장 형식이므로 바꾸면 안 된다 */
export const SEATS: Seat[] = layout.sections.flatMap((s) => s.seats.map(([x, y]) => ({ x, y, section: s.name })));
export const MAP_W = layout.width;
export const MAP_H = layout.height;
/** 좌석 전체 범위 [왼쪽, 위, 오른쪽, 아래]. 캡처 위치를 맞추는 기준 */
export const SEAT_BOUNDS = layout.bounds as [number, number, number, number];

/** 예매 사이트의 등급. 캡처에서 읽은 색은 이 id 로 들어온다 */
export const DEFAULT_GRADES: Grade[] = [
  { id: 'V', name: 'VIP석', color: '#8080ff' },
  { id: 'R', name: 'R석', color: '#ff1a1a' },
  { id: 'S', name: 'S석', color: '#ff8000' },
  { id: 'A', name: 'A석', color: '#8ccc12' },
  { id: 'B', name: 'B석', color: '#5bc8dc' },
];
export const DEFAULT_MARK = '#ffe600';
export const GREY = '#666666';
export const MAX_GRADES = 20;
export const MAX_GRADE_NAME = 12;
export const EMPTY = '0'.repeat(SEATS.length);
export const MAX_RECENT = 10;

export interface SeatSession {
  title: string;
  /** 목표 좌석 수. 입력 그대로 ('' = 없음) */
  target: string;
  /** 캡처에서 읽은 상태 */
  base: string;
  /** 지금 상태 (직접 바꾼 색 포함) */
  st: string;
  /** 체크한 좌석 번호 */
  marks: number[];
  loaded: boolean;
}

export interface SeatPlan {
  v: 3;
  /** 보고 있는 회차 */
  cur: number;
  /** 체크한 좌석을 보고서에서 부르는 이름 */
  name: string;
  sessions: SeatSession[];
  /** 모든 회차가 함께 쓰는 등급. 이 순서로 보여 준다 */
  grades: Grade[];
  /** 체크 표시 색 */
  mark: string;
  /** 최근 사용한 색 (최신이 앞) */
  recent: string[];
}

export function freshPlan(): SeatPlan {
  return {
    v: 3,
    cur: 0,
    name: '체크 좌석',
    sessions: ['1/13 (수) 19:30', '1/15 (금) 14:30', '1/15 (금) 19:30', '1/16 (토) 18:30', '1/17 (일) 15:00'].map((title) => ({
      title,
      target: '',
      base: EMPTY,
      st: EMPTY,
      marks: [],
      loaded: false,
    })),
    grades: DEFAULT_GRADES.map((g) => ({ ...g })),
    mark: DEFAULT_MARK,
    recent: [],
  };
}

const isGrade = (g: unknown): g is Grade => {
  const x = g as Partial<Grade> | null;
  return !!x && typeof x.id === 'string' && /^[A-Za-z1-9]$/.test(x.id) && typeof x.name === 'string' && isHex(x.color);
};

/** 등급을 고칠 수 없던 예전 형식(v2)의 색 → 등급 */
function gradesOfV2(colors: unknown): Pick<SeatPlan, 'grades' | 'mark'> {
  const c = (colors ?? {}) as Record<string, unknown>;
  const pick = (k: string, fallback: string) => (isHex(c[k]) ? (c[k] as string) : fallback);
  return { grades: DEFAULT_GRADES.map((g) => ({ ...g, color: pick(g.id, g.color) })), mark: pick('M', DEFAULT_MARK) };
}

/**
 * 파일에서 읽은 값을 검사해 계획으로 만든다. 형식이 다르면 null.
 * 예전 형식(v2: 처음 버전 · 브라우저용 HTML 판의 작업 파일)은 지금 형식으로 바꿔 읽는다.
 */
export function parsePlan(raw: unknown): SeatPlan | null {
  const d = raw as (Partial<Omit<SeatPlan, 'v'>> & { v?: number; colors?: unknown }) | null;
  if (!d || typeof d !== 'object' || (d.v !== 2 && d.v !== 3)) return null;
  if (!Array.isArray(d.sessions) || d.sessions.length === 0 || d.sessions.length > 100) return null;
  let look: Pick<SeatPlan, 'grades' | 'mark'>;
  if (d.v === 2) look = gradesOfV2(d.colors);
  else {
    if (!Array.isArray(d.grades) || d.grades.length > MAX_GRADES + DEFAULT_GRADES.length || !d.grades.every(isGrade)) return null;
    look = { grades: d.grades.map(({ id, name, color }) => ({ id, name, color })), mark: isHex(d.mark) ? d.mark : DEFAULT_MARK };
  }
  const codes = new Set(['0', ...look.grades.map((g) => g.id)]);
  if (codes.size !== look.grades.length + 1) return null; // 같은 id 가 둘
  const isStates = (v: unknown): v is string => typeof v === 'string' && v.length === SEATS.length && [...v].every((c) => codes.has(c));

  const sessions: SeatSession[] = [];
  for (const s of d.sessions) {
    if (!s || typeof s.title !== 'string' || !isStates(s.base) || !isStates(s.st) || !Array.isArray(s.marks)) return null;
    const st = s.st;
    if (!s.marks.every((i) => Number.isInteger(i) && i >= 0 && i < SEATS.length && st[i] !== '0')) return null;
    sessions.push({ title: s.title, target: String(s.target ?? ''), base: s.base, st, marks: [...new Set(s.marks)], loaded: !!s.loaded });
  }
  return {
    v: 3,
    cur: Number.isInteger(d.cur) && sessions[d.cur as number] ? (d.cur as number) : 0,
    name: typeof d.name === 'string' ? d.name : '체크 좌석',
    sessions,
    ...look,
    recent: Array.isArray(d.recent) ? d.recent.filter(isHex).slice(0, MAX_RECENT) : [],
  };
}

/* ---- 등급 ---- */

const ID_POOL = [...'123456789abcdefghijklmnopqrstuvwxyz'];
/** 새 등급에 차례로 줄 색. 기본 등급 색과 겹치지 않게 골랐다 */
const NEW_COLORS = ['#ff66c4', '#c08457', '#1fae7a', '#b14aed', '#f2c9a1', '#2f6fed', '#d9e021', '#8c1c3a'];

export function addGrade(p: SeatPlan): SeatPlan {
  const id = ID_POOL.find((c) => !p.grades.some((g) => g.id === c));
  if (!id || p.grades.length >= MAX_GRADES) return p;
  let n = 1;
  while (p.grades.some((g) => g.name === `등급 ${n}`)) n++;
  const used = [p.mark, ...p.grades.map((g) => g.color)];
  // 준비한 색을 다 쓰면 회색 · 배경까지 피해 가장 다른 색
  const color = NEW_COLORS.find((c) => !used.some((o) => isSimilar(o, c))) ?? farColor([...used, GREY, '#2a2a2a']);
  return { ...p, grades: [...p.grades, { id, name: `등급 ${n}`, color }] };
}

export const changeGrade = (p: SeatPlan, id: string, change: Partial<Omit<Grade, 'id'>>): SeatPlan => ({
  ...p,
  grades: p.grades.map((g) => (g.id === id ? { ...g, ...change } : g)),
});

/** 등급을 지우고, 모든 회차에서 그 등급 좌석을 to(다른 등급 또는 회색)로 옮긴다. 회색이 되면 체크도 빠진다 */
export function removeGrade(p: SeatPlan, id: string, to: SeatCode): SeatPlan {
  const move = (st: string) => st.replaceAll(id, to);
  return {
    ...p,
    grades: p.grades.filter((g) => g.id !== id),
    sessions: p.sessions.map((s) => {
      const st = move(s.st);
      return { ...s, base: move(s.base), st, marks: s.marks.filter((i) => st[i] !== '0') };
    }),
  };
}

/** 모든 회차에서 이 등급인 좌석 수와 그중 체크한 수 */
export function gradeUsage(p: SeatPlan, id: string): { seats: number; marked: number } {
  let seats = 0;
  let marked = 0;
  for (const s of p.sessions) {
    for (const c of s.st) if (c === id) seats++;
    for (const i of s.marks) if (s.st[i] === id) marked++;
  }
  return { seats, marked };
}

/** 캡처에 있는데 지워진 기본 등급. 좌석을 잃지 않도록 다시 넣어야 한다 */
export const missingGrades = (p: SeatPlan, states: string): Grade[] => DEFAULT_GRADES.filter((g) => states.includes(g.id) && !p.grades.some((x) => x.id === g.id));

export const addRecent = (recent: string[], color: string): string[] => [color, ...recent.filter((c) => c !== color)].slice(0, MAX_RECENT);

/** 좌석 상태 글자를 화면의 이름 · 색으로 */
export interface Look {
  grades: Grade[];
  mark: string;
  name(code: SeatCode): string;
  color(code: SeatCode): string;
}
export function makeLook(grades: Grade[], mark: string): Look {
  const by = new Map(grades.map((g) => [g.id, g]));
  return { grades, mark, name: (c) => by.get(c)?.name ?? '회색', color: (c) => by.get(c)?.color ?? GREY };
}

export interface GradeCount {
  grade: Grade;
  all: number;
  marked: number;
}

export function countGrades(grades: Grade[], st: string, marks: number[]): GradeCount[] {
  const all: Record<string, number> = {};
  const marked: Record<string, number> = {};
  for (const g of st) all[g] = (all[g] ?? 0) + 1;
  for (const i of marks) marked[st[i]] = (marked[st[i]] ?? 0) + 1;
  return grades.map((grade) => ({ grade, all: all[grade.id] ?? 0, marked: marked[grade.id] ?? 0 }));
}

/** 구역 · 등급별 체크 수 ("1층 B구역 VIP석" → 35) */
export function countSections(look: Look, st: string, marks: number[]): [string, number][] {
  const o = new Map<string, number>();
  for (const i of marks) {
    const k = `${SEATS[i].section} ${look.name(st[i])}`;
    o.set(k, (o.get(k) ?? 0) + 1);
  }
  return [...o].sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

export const editedCount = (s: SeatSession): number => [...s.st].reduce((n, g, i) => n + (g !== s.base[i] ? 1 : 0), 0);
export const hasSeats = (s: SeatSession): boolean => s.loaded || s.st !== EMPTY;

export type Tool = 'check' | 'uncheck' | 'paint';
export interface Brush {
  tool: Tool;
  /** paint 일 때 바꿀 색. base = 캡처 원래 색 */
  color: SeatCode | 'base';
  /** 이 상태인 좌석에만 적용. '' = 모두 */
  filter: SeatCode | '';
}
export interface SeatChange {
  i: number;
  code: SeatCode;
  marked: boolean;
}

/** 이 좌석들에 도구를 쓰면 무엇이 바뀌는가. 미리보기와 실제 적용이 같은 계산을 쓴다 */
export function planChanges(s: Pick<SeatSession, 'st' | 'base'>, marks: ReadonlySet<number>, brush: Brush, ids: number[], click: boolean): SeatChange[] {
  const out: SeatChange[] = [];
  for (const i of ids) {
    const now = s.st[i];
    if (brush.filter && now !== brush.filter) continue;
    const m = marks.has(i);
    if (brush.tool === 'check') {
      // 한 석을 누르면 켜고 끄기, 끌면 켜기만
      if (now !== '0' && (click || !m)) out.push({ i, code: now, marked: !m });
    } else if (brush.tool === 'uncheck') {
      if (m) out.push({ i, code: now, marked: false });
    } else {
      const code = brush.color === 'base' ? s.base[i] : brush.color;
      if (code !== now) out.push({ i, code, marked: m && code !== '0' });
    }
  }
  return out;
}

export function applyChanges(s: SeatSession, changes: SeatChange[]): SeatSession {
  const st = [...s.st];
  const marks = new Set(s.marks);
  for (const c of changes) {
    st[c.i] = c.code;
    if (c.marked) marks.add(c.i);
    else marks.delete(c.i);
  }
  return { ...s, st: st.join(''), marks: [...marks] };
}

/** 새 캡처를 넣는다. 체크는 유지하되 회색이 된 좌석은 뺀다 */
export function applyCapture(s: SeatSession, states: string): { session: SeatSession; lost: number } {
  const marks = s.marks.filter((i) => states[i] !== '0');
  return { session: { ...s, base: states, st: states, marks, loaded: true }, lost: s.marks.length - marks.length };
}
