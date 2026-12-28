import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { withRo } from '../../shared/josa';
import { MAP_H, MAP_W, planChanges, SEATS, type Brush, type Look, type SeatChange, type SeatSession } from '../../shared/seat/plan';
import { drawMap, loadLayout } from './draw';

interface Props {
  session: SeatSession;
  look: Look;
  brush: Brush;
  /** 스포이드: 누른 좌석의 색을 가져온다 */
  picking: boolean;
  onPick: (color: string) => void;
  onApply: (changes: SeatChange[]) => void;
  /** 바뀔 좌석이 없는 곳을 눌렀을 때 (안내용) */
  onNothing: (ids: number[], click: boolean) => void;
  /** 이 탭을 보고 있는가 (단축키) */
  active: boolean;
  /** 안내 문장 · 되돌리기 버튼 */
  toolbar: React.ReactNode;
  children?: React.ReactNode;
}
interface Drag {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  moved: boolean;
}
interface Tip {
  x: number;
  y: number;
  text: string;
  color?: string;
}

const MAX_ZOOM = 5;

function seatAt(x: number, y: number): number {
  let at = -1;
  let near = 3.6;
  SEATS.forEach((s, i) => {
    const d = Math.max(Math.abs(s.x - x), Math.abs(s.y - y));
    if (d < near) {
      near = d;
      at = i;
    }
  });
  return at;
}
function seatsIn(d: Drag): number[] {
  const [a, b] = [Math.min(d.x0, d.x1), Math.max(d.x0, d.x1)];
  const [c, e] = [Math.min(d.y0, d.y1), Math.max(d.y0, d.y1)];
  const ids: number[] = [];
  SEATS.forEach((s, i) => s.x >= a && s.x <= b && s.y >= c && s.y <= e && ids.push(i));
  return ids;
}
/** Shift 를 누르고 있으면 체크 ↔ 체크 지우기 */
const withShift = (b: Brush, shift: boolean): Brush => (!shift || b.tool === 'paint' ? b : { ...b, tool: b.tool === 'check' ? 'uncheck' : 'check' });

export function SeatMap({ session, look, brush, picking, onPick, onApply, onNothing, active, toolbar, children }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const base = useRef<HTMLCanvasElement>(null);
  const over = useRef<HTMLCanvasElement>(null);
  const drag = useRef<Drag | null>(null);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [zoom, setZoom] = useState(1);
  const [tip, setTip] = useState<Tip | null>(null);
  const marks = useMemo(() => new Set(session.marks), [session.marks]);

  useEffect(() => void loadLayout().then(setImg), []);
  // 다른 탭에 있는 동안은 크기가 0 이고, 돌아오면 다시 잰다
  useLayoutEffect(() => {
    const el = wrap.current!;
    const measure = () => setBox({ w: el.offsetWidth, h: el.offsetHeight });
    measure();
    const o = new ResizeObserver(measure);
    o.observe(el);
    return () => o.disconnect();
  }, []);

  const scale = Math.min(box.w / MAP_W, box.h / MAP_H) * zoom;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.floor(MAP_W * scale);
  const h = Math.floor(MAP_H * scale);

  useLayoutEffect(() => {
    const c = base.current!;
    if (!img || w <= 0) return;
    c.width = w * dpr;
    c.height = h * dpr;
    drawMap(c.getContext('2d')!, img, scale * dpr, session.st, marks, look);
  }, [img, w, h, scale, dpr, session.st, marks, look]);

  const clearOver = useCallback(() => {
    const c = over.current!;
    c.getContext('2d')!.clearRect(0, 0, c.width, c.height);
  }, []);
  useLayoutEffect(() => {
    const c = over.current!;
    c.width = Math.max(1, w * dpr);
    c.height = Math.max(1, h * dpr);
  }, [w, h, dpr]);

  const stop = useCallback(() => {
    drag.current = null;
    setTip(null);
    clearOver();
  }, [clearOver]);
  useEffect(stop, [picking, brush, session.st, session.marks, stop]);
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !drag.current) return;
      e.stopImmediatePropagation();
      stop();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [active, stop]);

  // 가리킨 지점을 고정한 채 확대
  const anchor = useRef<{ mx: number; my: number; cx: number; cy: number } | null>(null);
  const zoomTo = useCallback(
    (z: number, cx?: number, cy?: number) => {
      const next = z < 1.05 ? 1 : Math.min(MAX_ZOOM, z);
      const r = wrap.current!.getBoundingClientRect();
      const q = base.current!.getBoundingClientRect();
      const x = cx ?? r.left + r.width / 2;
      const y = cy ?? r.top + r.height / 2;
      anchor.current = { mx: (x - q.left) / scale, my: (y - q.top) / scale, cx: x, cy: y };
      setZoom(next);
    },
    [scale],
  );
  useLayoutEffect(() => {
    const a = anchor.current;
    if (!a) return;
    anchor.current = null;
    const q = base.current!.getBoundingClientRect();
    wrap.current!.scrollLeft += q.left + a.mx * scale - a.cx;
    wrap.current!.scrollTop += q.top + a.my * scale - a.cy;
  }, [scale]);
  // React 의 onWheel 은 passive 라 브라우저 확대를 막지 못한다
  useEffect(() => {
    const el = wrap.current!;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      zoomTo(zoom * Math.exp(-e.deltaY * 0.006), e.clientX, e.clientY);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoom, zoomTo]);

  const pos = (e: React.PointerEvent) => {
    const r = over.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale };
  };
  const seen = (i: number) => (marks.has(i) ? look.mark : look.color(session.st[i]));

  const ring = (t: CanvasRenderingContext2D, i: number, fill?: string) => {
    const k = scale * dpr;
    const z = 5 * k;
    const s = SEATS[i];
    if (fill) {
      t.fillStyle = fill;
      t.fillRect(s.x * k - z / 2, s.y * k - z / 2, z, z);
    }
    t.strokeStyle = '#fff';
    t.lineWidth = 0.9 * k;
    t.strokeRect(s.x * k - z / 2, s.y * k - z / 2, z, z);
  };

  const onMove = (e: React.PointerEvent) => {
    const { x, y } = pos(e);
    const at = { x: e.clientX, y: e.clientY };
    const t = over.current!.getContext('2d')!;
    clearOver();
    const d = drag.current;
    if (d) {
      d.x1 = x;
      d.y1 = y;
      if (Math.hypot(x - d.x0, y - d.y0) * scale > 5) d.moved = true;
      if (!d.moved) return;
      const b = withShift(brush, e.shiftKey);
      const changes = planChanges(session, marks, b, seatsIn(d), false);
      for (const c of changes) ring(t, c.i, c.marked ? look.mark : look.color(c.code));
      const k = scale * dpr;
      const r = [Math.min(d.x0, x) * k, Math.min(d.y0, y) * k, Math.abs(x - d.x0) * k, Math.abs(y - d.y0) * k] as const;
      t.fillStyle = 'rgba(255,255,255,.12)';
      t.fillRect(...r);
      t.strokeStyle = '#fff';
      t.lineWidth = 1.5 * dpr;
      t.strokeRect(...r);
      setTip({ ...at, text: dragText(b, look, changes.length, marks.size) });
      return;
    }
    const i = seatAt(x, y);
    if (i < 0) return setTip(null);
    ring(t, i);
    const code = session.st[i];
    if (picking) setTip({ ...at, text: `${seen(i)} (${marks.has(i) ? '체크' : look.name(code)})`, color: seen(i) });
    else setTip({ ...at, text: `${SEATS[i].section} ${code === '0' ? '회색 (나간 좌석)' : look.name(code)}${marks.has(i) ? ', 체크됨' : ''}` });
  };

  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const { x, y } = pos(e);
    if (picking) {
      const i = seatAt(x, y);
      if (i >= 0) onPick(seen(i));
      return;
    }
    drag.current = { x0: x, y0: y, x1: x, y1: y, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onUp = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const click = !d.moved;
    const i = click ? seatAt(d.x0, d.y0) : -1;
    const ids = click ? (i < 0 ? [] : [i]) : seatsIn(d);
    stop();
    const changes = planChanges(session, marks, withShift(brush, e.shiftKey), ids, click);
    if (changes.length > 0) onApply(changes);
    else if (ids.length > 0) onNothing(ids, click);
  };

  return (
    <div className="seat-mid">
      <div className="seat-strip">
        {toolbar}
        <button className="seat-zoom" disabled={zoom <= 1} onClick={() => zoomTo(zoom / 1.4)} aria-label="축소">
          −
        </button>
        <button disabled={zoom === 1} onClick={() => zoomTo(1)} title="좌석표 전체 보기">
          전체 보기
        </button>
        <button className="seat-zoom" disabled={zoom >= MAX_ZOOM} onClick={() => zoomTo(zoom * 1.4)} aria-label="확대">
          +
        </button>
      </div>
      <div className="seat-view">
        <div className="seat-wrap" ref={wrap}>
          <div className="seat-stage" style={{ width: w, height: h }}>
            <canvas ref={base} style={{ width: w, height: h }} />
            <canvas
              ref={over}
              className="seat-over"
              style={{ width: w, height: h }}
              onPointerDown={onDown}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={stop}
              onPointerLeave={() => !drag.current && stop()}
            />
          </div>
        </div>
        {children}
      </div>
      {tip && (
        <div
          className="seat-tip"
          style={{
            left: Math.min(tip.x + 16, window.innerWidth - 260),
            top: tip.y + 52 > window.innerHeight ? tip.y - 42 : tip.y + 18,
          }}
        >
          {tip.color && <i className="seat-dot" style={{ background: tip.color }} />}
          {tip.text}
        </div>
      )}
    </div>
  );
}

function dragText(b: Brush, look: Look, n: number, marked: number): string {
  if (n === 0) return '바꿀 좌석이 없습니다';
  if (b.tool === 'check') return `${n}석 체크, 모두 ${marked + n}석`;
  if (b.tool === 'uncheck') return `${n}석 체크 지우기, ${marked - n}석 남음`;
  return b.color === 'base' ? `${n}석을 캡처 색으로` : `${n}석을 ${withRo(look.name(b.color))}`;
}
