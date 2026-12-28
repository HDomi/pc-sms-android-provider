import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SeatStore, freePath, safeFileName } from '../src/main/seat/SeatStore';
import { inkOn, isSimilar } from '../src/shared/seat/color';
import { withRo } from '../src/shared/josa';
import { readCapture, type CaptureResult, type CaptureSource } from '../src/shared/seat/capture';
import {
  addGrade, addRecent, applyCapture, applyChanges, changeGrade, countGrades, countSections, DEFAULT_GRADES, editedCount, EMPTY, freshPlan, gradeUsage, makeLook, MAP_H, MAP_W, MAX_GRADES, missingGrades, parsePlan, planChanges, removeGrade, SEATS,
  type Brush, type SeatSession,
} from '../src/shared/seat/plan';

const at = (section: string) => SEATS.map((s, i) => (s.section === section ? i : -1)).filter((i) => i >= 0);
const states = (set: Record<string, string>) => {
  const st = [...EMPTY];
  for (const [section, code] of Object.entries(set)) for (const i of at(section)) st[i] = code;
  return st.join('');
};
const session = (st: string, marks: number[] = []): SeatSession => ({ title: 't', target: '', base: st, st, marks, loaded: true });
const run = (s: SeatSession, b: Partial<Brush>, ids: number[], click = false) =>
  planChanges(s, new Set(s.marks), { tool: 'check', color: '0', filter: '', ...b }, ids, click);

describe('좌석 계획', () => {
  it('배치도는 2,998석, 20개 구역', () => {
    expect(SEATS).toHaveLength(2998);
    expect(new Set(SEATS.map((s) => s.section)).size).toBe(20);
  });

  const st = states({ '1층 A구역': 'V', '1층 B구역': 'R' });
  const [a, b, c] = [at('1층 A구역'), at('1층 B구역'), at('1층 C구역')];

  it('체크: 등급을 고르면 그 등급만, 회색은 체크하지 않는다', () => {
    expect(run(session(st), {}, [a[0], b[0], c[0]]).map((x) => x.i)).toEqual([a[0], b[0]]);
    expect(run(session(st), { filter: 'V' }, [a[0], b[0], c[0]]).map((x) => x.i)).toEqual([a[0]]);
  });

  it('체크된 좌석을 누르면 지우고, 끌면 그대로 둔다', () => {
    const s = session(st, [a[0]]);
    expect(run(s, {}, [a[0]], true)).toEqual([{ i: a[0], code: 'V', marked: false }]);
    expect(run(s, {}, [a[0]])).toEqual([]);
  });

  it('회색으로 바꾸면 체크도 빠지고, 캡처 원래 색으로 되돌릴 수 있다', () => {
    const s = applyChanges(session(st, [a[0], a[1]]), run(session(st, [a[0], a[1]]), { tool: 'paint', color: '0' }, [a[0]]));
    expect(s.marks).toEqual([a[1]]);
    expect(editedCount(s)).toBe(1);
    expect(applyChanges(s, run(s, { tool: 'paint', color: 'base' }, a)).st).toBe(st);
  });

  it('새 캡처를 넣으면 체크는 남고, 회색이 된 좌석만 빠진다', () => {
    const next = [...st];
    next[a[0]] = '0';
    const r = applyCapture(session(st, [a[0], a[1], b[0]]), next.join(''));
    expect(r.lost).toBe(1);
    expect(r.session.marks).toEqual([a[1], b[0]]);
  });

  it('등급 · 구역별로 센다', () => {
    expect(countGrades(DEFAULT_GRADES, st, [a[0], b[0], b[1]]).slice(0, 2)).toEqual([
      { grade: DEFAULT_GRADES[0], all: a.length, marked: 1 },
      { grade: DEFAULT_GRADES[1], all: b.length, marked: 2 },
    ]);
    expect(countSections(makeLook(DEFAULT_GRADES, '#ffe600'), st, [b[0], b[1], a[0]])).toEqual([['1층 A구역 VIP석', 1], ['1층 B구역 R석', 2]]);
  });

  it('저장 형식을 검사한다', () => {
    const p = freshPlan();
    expect(parsePlan(JSON.parse(JSON.stringify(p)))).toEqual(p);
    expect(parsePlan({ ...p, cur: 99 })?.cur).toBe(0);
    const s = p.sessions[0];
    const g = p.grades[0];
    for (const bad of [
      null, {}, { ...p, v: 1 }, { ...p, sessions: [] }, { ...p, sessions: [{ ...s, st: '0' }] }, { ...p, sessions: [{ ...s, marks: [0] }] },
      { ...p, grades: undefined }, { ...p, grades: [g, g] }, { ...p, grades: [{ ...g, id: '0' }] }, { ...p, grades: [{ ...g, color: 'url(x)' }] },
      { ...p, grades: [g], sessions: [{ ...s, st: `R${EMPTY.slice(1)}` }] },
    ])
      expect(parsePlan(bad)).toBeNull();
  });

  it('예전 형식(v2)의 작업과 색을 그대로 이어받는다', () => {
    const { grades: _g, mark: _m, ...p } = freshPlan();
    p.sessions[0] = session(st, [a[0]]);
    const old = { ...p, v: 2, colors: { V: '#112233', M: '#445566', R: 'url(x)' } };
    const now = parsePlan(old)!;
    expect(now.v).toBe(3);
    expect(now.sessions[0]).toEqual(p.sessions[0]);
    expect(now.grades.map((g) => g.color)).toEqual(['#112233', ...DEFAULT_GRADES.slice(1).map((g) => g.color)]);
    expect(now.mark).toBe('#445566');
    expect(parsePlan({ ...old, colors: undefined })?.grades).toEqual(DEFAULT_GRADES);
  });
});

describe('등급 관리', () => {
  const [a, b] = [at('1층 A구역'), at('1층 B구역')];
  const plan = () => ({ ...freshPlan(), sessions: [session(states({ '1층 A구역': 'V', '1층 B구역': 'R' }), [a[0], b[0]]), session(states({ '1층 A구역': 'V' }))] });

  it('추가한 등급은 id · 이름 · 색이 겹치지 않고, 저장했다 읽어도 같다', () => {
    let p = plan() as ReturnType<typeof freshPlan>;
    for (let i = 0; i < 30; i++) p = addGrade(p);
    expect(p.grades).toHaveLength(MAX_GRADES);
    expect(new Set(p.grades.map((g) => g.id)).size).toBe(MAX_GRADES);
    expect(new Set(p.grades.map((g) => g.name)).size).toBe(MAX_GRADES);
    expect(p.grades.every((g, i) => p.grades.every((o, j) => i === j || !isSimilar(g.color, o.color)))).toBe(true);
    expect(parsePlan(JSON.parse(JSON.stringify(p)))).toEqual(p);
  });

  it('이름과 색을 바꿔도 좌석은 그대로다', () => {
    const p = changeGrade(plan(), 'V', { name: '초대석', color: '#010203' });
    expect(p.grades[0]).toEqual({ id: 'V', name: '초대석', color: '#010203' });
    expect(gradeUsage(p, 'V')).toEqual({ seats: a.length * 2, marked: 1 });
  });

  it('삭제하면 모든 회차의 좌석을 옮긴다. 회색으로 보내면 체크도 빠진다', () => {
    const grey = removeGrade(plan(), 'V', '0');
    expect(grey.grades.some((g) => g.id === 'V')).toBe(false);
    expect(grey.sessions[0].marks).toEqual([b[0]]);
    expect(grey.sessions.every((s) => !s.st.includes('V') && !s.base.includes('V'))).toBe(true);
    const moved = removeGrade(plan(), 'V', 'R');
    expect(moved.sessions[0].marks).toEqual([a[0], b[0]]);
    expect(gradeUsage(moved, 'R').seats).toBe(a.length * 2 + b.length);
    for (const p of [grey, moved]) expect(parsePlan(p)).toEqual(p);
  });

  it('지운 등급이 새 캡처에 있으면 알 수 있다', () => {
    const p = removeGrade(plan(), 'V', '0');
    expect(missingGrades(p, `VR${EMPTY.slice(2)}`).map((g) => g.id)).toEqual(['V']);
    expect(missingGrades(p, EMPTY)).toEqual([]);
  });

  it('최근 색은 겹치지 않게 10개까지', () => {
    let r: string[] = [];
    for (let i = 0; i < 12; i++) r = addRecent(r, `#0000${String(i).padStart(2, '0')}`);
    expect(r).toHaveLength(10);
    expect(addRecent(r, r[3])).toHaveLength(10);
    expect(addRecent(r, r[3])[0]).toBe(r[3]);
  });

  it('이름에 맞는 조사', () => {
    expect(['VIP석', '스태프', '서울', '회색', 'VIP'].map(withRo)).toEqual(['VIP석으로', '스태프로', '서울로', '회색으로', 'VIP(으)로']);
  });
});

describe('색', () => {
  it('비슷한 색과 글자색', () => {
    expect(isSimilar('#ff0000', '#f01010')).toBe(true);
    expect(isSimilar('#ff0000', '#0000ff')).toBe(false);
    expect([inkOn('#ffe600'), inkOn('#7a0060')]).toEqual(['#000', '#fff']);
  });
});

/** 예매 사이트처럼 그린 가짜 캡처: 어두운 좌석표 + 오른쪽 흰 잔여석 표 */
function fakeCapture(st: string, scale = 1): CaptureSource {
  const rgb: Record<string, number[]> = { '0': [100, 100, 100], V: [128, 128, 255], R: [255, 0, 0], S: [255, 128, 0], A: [140, 200, 15], B: [92, 200, 220] };
  const W = MAP_W + 300;
  const px = new Uint8ClampedArray(W * MAP_H * 4).fill(255);
  const fill = (x0: number, y0: number, w: number, h: number, c: number[]) => {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) c.forEach((v, k) => (px[(y * W + x) * 4 + k] = v));
  };
  fill(0, 0, MAP_W, MAP_H, [42, 42, 42]);
  fill(MAP_W + 40, 100, 14, 14, rgb.V);
  SEATS.forEach((s, i) => fill(Math.round(s.x - 2.5), Math.round(s.y - 2.5), 5, 5, rgb[st[i]]));
  return {
    width: Math.round(W * scale),
    height: Math.round(MAP_H * scale),
    read: (w, h) => {
      const out = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const i = (Math.min(MAP_H - 1, Math.floor(((y + 0.5) * MAP_H) / h)) * W + Math.min(W - 1, Math.floor(((x + 0.5) * W) / w))) * 4;
          out.set(px.subarray(i, i + 4), (y * w + x) * 4);
        }
      return out;
    },
  };
}

describe('캡처 읽기', () => {
  const st = [...EMPTY].map((_, i) => '0VRSAB'[i % 6]).join('');
  const diff = (r: CaptureResult | null) => (r ? [...r.states].filter((c, i) => c !== st[i]).length : -1);
  it('좌석 색을 배율과 관계없이 읽는다', () => {
    expect(diff(readCapture(fakeCapture(st)))).toBe(0);
    expect(diff(readCapture(fakeCapture(st, 2)))).toBe(0);
  });
  it('좌석표 옆의 테두리 선이 배경색처럼 보여도 좌석표만 읽는다', () => {
    const map = fakeCapture(st);
    const width = map.width + 300;
    const read = () => {
      const from = map.read(map.width, map.height);
      const px = new Uint8ClampedArray(width * map.height * 4).fill(255);
      for (let y = 0; y < map.height; y++) {
        px.set(from.subarray(y * map.width * 4, (y + 1) * map.width * 4), y * width * 4);
        for (const x of [map.width + 40, width - 2]) px.fill(42, (y * width + x) * 4, (y * width + x) * 4 + 3);
      }
      return px;
    };
    expect(diff(readCapture({ width, height: map.height, read }))).toBe(0);
  });
  it('가려진 좌석이 있으면 확실하지 않다고 알린다', () => {
    expect(readCapture(fakeCapture(st))?.doubtful).toBe(0);
    const map = fakeCapture(st);
    const read = () => {
      const px = map.read(map.width, map.height).slice();
      // 좌석표 가운데를 흰 말풍선으로 가린다
      for (let y = 300; y < 330; y++) px.fill(255, (y * map.width + 200) * 4, (y * map.width + 260) * 4);
      return px;
    };
    expect(readCapture({ ...map, read })?.doubtful).toBeGreaterThan(5);
  });
  it('좌석표가 아닌 이미지는 거절한다', () => {
    expect(readCapture({ width: 800, height: 600, read: (w, h) => new Uint8ClampedArray(w * h * 4).fill(255) })).toBeNull();
    expect(readCapture({ width: 800, height: 600, read: (w, h) => new Uint8ClampedArray(w * h * 4).fill(42) })).toBeNull();
  });
});

describe('PC 파일 저장', () => {
  let dir: string;
  beforeEach(() => (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seat-'))));
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('처음에는 빈 계획, 저장하면 다시 켜도 그대로', () => {
    const file = path.join(dir, 'sub', 'seat-plan.json');
    const plan = new SeatStore(file).load().plan;
    expect(plan).toEqual(freshPlan());
    plan.sessions[1].target = '60';
    new SeatStore(file).save(plan);
    expect(new SeatStore(file).load()).toEqual({ plan });
    expect(fs.readdirSync(path.dirname(file))).toEqual(['seat-plan.json']);
  });

  it('형식이 틀린 값은 저장하지 않아 기존 파일이 남는다', () => {
    const file = path.join(dir, 'seat-plan.json');
    const s = new SeatStore(file);
    s.save(freshPlan());
    expect(() => s.save({ v: 2 })).toThrow();
    expect(s.load().plan).toEqual(freshPlan());
  });

  it('깨진 파일은 옮겨 두고 새로 시작한다', () => {
    const file = path.join(dir, 'seat-plan.json');
    fs.writeFileSync(file, '{"v":2,');
    const r = new SeatStore(file).load();
    expect(r.plan).toEqual(freshPlan());
    expect(fs.readFileSync(path.join(dir, r.brokenFile!), 'utf8')).toBe('{"v":2,');
  });

  it('파일 이름을 정리하고, 같은 이름은 덮어쓰지 않는다', () => {
    expect(safeFileName('좌석현황_1/16 (토) 18:30')).toBe('좌석현황_1_16_(토)_18_30');
    expect(safeFileName('../../x')).not.toMatch(/[\\/]/);
    fs.writeFileSync(path.join(dir, 'a.jpg'), '');
    expect(freePath(dir, 'a', '.jpg')).toBe(path.join(dir, 'a (2).jpg'));
  });
});
