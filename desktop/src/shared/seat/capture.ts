import { SEATS, SEAT_BOUNDS, type SeatCode } from './plan';

type Pixels = Uint8Array | Uint8ClampedArray;
interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
interface Spot {
  x: number;
  y: number;
}

/** 배치도에서 좌석 사이 간격 (px). 캡처도 이 크기에 맞춰 읽는다 */
const PITCH = 6;

/** 조건에 맞는 줄이 가장 길게 이어진 구간. 좌석표 밖의 얇은 테두리 선이 배경색처럼 보여도 끌려가지 않는다 */
function longestRun(n: number, ok: (i: number) => boolean): [number, number] | null {
  const gap = Math.max(2, n * 0.01);
  let best: [number, number] | null = null;
  let run: [number, number] | null = null;
  for (let i = 0; i < n; i++) {
    if (!ok(i)) continue;
    if (run && i - run[1] <= gap) run[1] = i;
    else run = [i, i];
    if (!best || run[1] - run[0] > best[1] - best[0]) best = run;
  }
  return best;
}

/** 좌석표 영역: 어두운 배경(#2a2a2a)이 있는 곳만. 오른쪽의 잔여석 표는 흰 배경이라 빠진다 */
function mapRegion(px: Pixels, w: number, h: number): Rect | null {
  const isBg = (i: number) => Math.abs(px[i] - 42) < 7 && Math.abs(px[i + 1] - 42) < 7 && Math.abs(px[i + 2] - 42) < 7;
  const xs = longestRun(w, (x) => {
    let n = 0;
    for (let y = 0; y < h; y++) if (isBg((y * w + x) * 4)) n++;
    return n > h * 0.12;
  });
  if (!xs) return null;
  const [x0, x1] = xs;
  const ys = longestRun(h, (y) => {
    let n = 0;
    for (let x = x0; x <= x1; x++) if (isBg((y * w + x) * 4)) n++;
    return n > (x1 - x0) * 0.15;
  });
  if (!ys) return null;
  const [y0, y1] = ys;
  return x1 - x0 < 100 || y1 - y0 < 100 ? null : { x0, y0, x1, y1 };
}

/** 색의 진하기. 회색 좌석은 0, 등급 색은 110 이상이다. 압축이 심하면 서로 가까워진다 */
const chroma = (r: number, g: number, b: number) => Math.max(r, g, b) - Math.min(r, g, b);
const GREY_MAX = 28;
/** 회색인지 등급 색인지 애매하거나, 회색인데 밝기가 달라 무언가에 가려진 듯한 좌석 */
const isDoubtful = (r: number, g: number, b: number) => {
  const d = chroma(r, g, b);
  return (d > 20 && d < 40) || (d <= 20 && Math.abs(Math.max(r, g, b) - 102) > 45);
};

/** 예매 사이트의 등급 색 → 등급. 앱에서 바꾼 표시 색과는 관계없다 */
function gradeOf(r: number, g: number, b: number): SeatCode {
  const max = Math.max(r, g, b);
  const d = chroma(r, g, b);
  if (d < GREY_MAX) return '0';
  const h = 60 * (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4);
  if (h < 15 || h >= 330) return 'R';
  if (h < 55) return 'S';
  if (h < 140) return 'A';
  if (h < 215) return 'B';
  return 'V';
}

/** 좌석이 되풀이되는 간격을 재서 캡처 배율을 안다 (가로 자기상관) */
function estimatePitch(px: Pixels, w: number, r: Rect): number {
  const rw = r.x1 - r.x0 + 1;
  const rh = r.y1 - r.y0 + 1;
  const lit = new Uint8Array(rw * rh);
  for (let y = 0; y < rh; y++)
    for (let x = 0; x < rw; x++) {
      const i = ((y + r.y0) * w + x + r.x0) * 4;
      lit[y * rw + x] = Math.max(px[i], px[i + 1], px[i + 2]) > 100 ? 1 : 0;
    }
  const c: number[] = [];
  const last = Math.min(40, rw >> 2);
  for (let l = 0; l <= last; l++) {
    let s = 0;
    for (let y = 0; y < rh; y++) for (let x = 0; x + l < rw; x++) s += lit[y * rw + x] & lit[y * rw + x + l];
    c[l] = s / (rh * (rw - l));
  }
  let best = 0;
  let at = 0;
  for (let l = 4; l < last; l++)
    if (c[l] > c[l - 1] && c[l] >= c[l + 1] && c[l] > best * 1.12) {
      best = c[l];
      at = l;
    }
  if (!at) return PITCH;
  const [a, b, d] = [c[at - 1], c[at], c[at + 1]];
  return at + (a - d) / (2 * (a - 2 * b + d) || 1);
}

/** 주변보다 밝은 5×5 칸을 좌석 후보로 찾는다. 테두리 선 · 글자도 섞이므로 seatBounds 와 배치도로 거른다 */
function findSpots(px: Pixels, w: number, r: Rect): Spot[] {
  const rw = r.x1 - r.x0 + 1;
  const rh = r.y1 - r.y0 + 1;
  const sum = new Float64Array((rw + 1) * (rh + 1));
  const light = (x: number, y: number) => {
    const i = ((y + r.y0) * w + x + r.x0) * 4;
    return Math.min(60, Math.max(0, Math.max(px[i], px[i + 1], px[i + 2]) - 46));
  };
  for (let y = 0; y < rh; y++) {
    let s = 0;
    for (let x = 0; x < rw; x++) {
      s += light(x, y);
      sum[(y + 1) * (rw + 1) + x + 1] = sum[y * (rw + 1) + x + 1] + s;
    }
  }
  const box = (x: number, y: number, n: number) =>
    sum[(y + n) * (rw + 1) + x + n] - sum[y * (rw + 1) + x + n] - sum[(y + n) * (rw + 1) + x] + sum[y * (rw + 1) + x];
  const found: { score: number; x: number; y: number }[] = [];
  for (let y = 1; y + 6 <= rh; y++)
    for (let x = 1; x + 6 <= rw; x++) {
      const inner = box(x, y, 5);
      const core = box(x + 1, y + 1, 3);
      if (core < 180 || inner < 425) continue;
      const score = inner + core * 0.5 - (box(x - 1, y - 1, 7) - inner) * 0.9;
      if (score >= 180) found.push({ score, x, y });
    }
  found.sort((a, b) => b.score - a.score);
  const used = new Uint8Array(rw * rh);
  const spots: Spot[] = [];
  for (const { x, y } of found) {
    if (used[y * rw + x]) continue;
    for (let j = Math.max(0, y - 4); j <= Math.min(rh - 1, y + 4); j++) for (let i = Math.max(0, x - 4); i <= Math.min(rw - 1, x + 4); i++) used[j * rw + i] = 1;
    let s = 0, sx = 0, sy = 0;
    for (let j = 0; j < 5; j++)
      for (let i = 0; i < 5; i++) {
        const v = light(x + i, y + j);
        s += v;
        sx += v * i;
        sy += v * j;
      }
    spots.push({ x: x + sx / s + 0.5, y: y + sy / s + 0.5 });
  }
  return spots;
}

/** 가로 · 세로 이웃이 모두 있고 12석 이상 모인 것만 좌석으로 보고 전체 범위를 잰다 */
function seatBounds(all: Spot[]): [number, number, number, number] | null {
  const near = (a: Spot, f: (dx: number, dy: number) => boolean) => all.some((b) => b !== a && f(Math.abs(b.x - a.x), Math.abs(b.y - a.y)));
  const seats = all.filter((a) => near(a, (dx, dy) => dx > 5 && dx < 7 && dy < 2.5) && near(a, (dx, dy) => dy > 5 && dy < 7 && dx < 3.6));
  const seen = new Set<Spot>();
  let r: [number, number, number, number] | null = null;
  for (const a of seats) {
    if (seen.has(a)) continue;
    const group = [a];
    seen.add(a);
    for (let i = 0; i < group.length; i++)
      for (const b of seats)
        if (!seen.has(b) && Math.hypot(b.x - group[i].x, b.y - group[i].y) < 8) {
          seen.add(b);
          group.push(b);
        }
    if (group.length < 12) continue;
    for (const p of group) r = r ? [Math.min(r[0], p.x), Math.min(r[1], p.y), Math.max(r[2], p.x), Math.max(r[3], p.y)] : [p.x, p.y, p.x, p.y];
  }
  return r;
}

export interface CaptureSource {
  width: number;
  height: number;
  /** 이 크기로 줄이거나 늘린 RGBA 픽셀 */
  read(width: number, height: number): Pixels;
}

export interface CaptureResult {
  /** SEATS 순서의 좌석 상태 */
  states: string;
  /** 색이 번지거나 가려져 확실하지 않은 좌석 수 */
  doubtful: number;
}

/**
 * 예매 사이트 캡처에서 좌석별 상태를 읽는다. 좌석표가 다 보이지 않으면 null.
 * 배율을 배치도에 맞춘 뒤, 배치도의 각 좌석 자리에서 색을 읽는다.
 */
export function readCapture(src: CaptureSource): CaptureResult | null {
  let w = src.width;
  let h = src.height;
  if (w < 200 || h < 200) return null;
  let px = src.read(w, h);
  let r = mapRegion(px, w, h);
  if (!r) return null;
  const pitch = estimatePitch(px, w, r);
  if (Math.abs(pitch - PITCH) >= 0.2) {
    w = Math.round((w * PITCH) / pitch);
    h = Math.round((h * PITCH) / pitch);
    px = src.read(w, h);
    r = mapRegion(px, w, h);
    if (!r) return null;
  }
  const spots = findSpots(px, w, r);
  const b = seatBounds(spots);
  if (!b) return null;
  const ref = SEAT_BOUNDS;
  const kx = (b[2] - b[0]) / (ref[2] - ref[0]);
  const ky = (b[3] - b[1]) / (ref[3] - ref[1]);
  if (Math.abs(kx - 1) > 0.04 || Math.abs(ky - 1) > 0.04) return null;

  let missing = 0;
  let doubtful = 0;
  let out = '';
  for (const seat of SEATS) {
    const at: Spot = { x: b[0] + (seat.x - ref[0]) * kx, y: b[1] + (seat.y - ref[1]) * ky };
    let hit: Spot | null = null;
    let near = 2.2;
    for (const s of spots) {
      const d = Math.max(Math.abs(s.x - at.x), Math.abs(s.y - at.y));
      if (d < near) {
        near = d;
        hit = s;
      }
    }
    if (!hit) missing++;
    const cx = Math.round((hit ?? at).x + r.x0 - 0.5);
    const cy = Math.round((hit ?? at).y + r.y0 - 0.5);
    const c = [0, 0, 0];
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) for (let k = 0; k < 3; k++) c[k] += px[((cy + j) * w + cx + i) * 4 + k] / 9;
    if (isDoubtful(c[0], c[1], c[2])) doubtful++;
    out += gradeOf(c[0], c[1], c[2]);
  }
  return missing > SEATS.length * 0.03 ? null : { states: out, doubtful };
}
