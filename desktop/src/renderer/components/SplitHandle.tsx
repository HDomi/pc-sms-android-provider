import { useRef } from 'react';

interface Props {
  /** 오른쪽 칸이 차지하는 비율 (0~1) */
  ratio: number;
  onRatio: (r: number) => void;
  /** 끌기를 놓았을 때 (저장용) */
  onCommit: (r: number) => void;
  min: number;
  max: number;
  /** 두 번 누르면 돌아갈 값 */
  initial: number;
}

/**
 * 두 칸 사이의 세로 핸들. 끌면 오른쪽 칸 폭이 바뀌고, 두 번 누르면 기본값으로 돌아간다.
 * 키보드: ← → 로 2%씩. 부모(.grid)의 안쪽 폭을 기준으로 비율을 잰다.
 */
export function SplitHandle({ ratio, onRatio, onCommit, min, max, initial }: Props) {
  const last = useRef(ratio);
  const clamp = (r: number) => Math.min(max, Math.max(min, r));

  const ratioAt = (el: HTMLElement, clientX: number) => {
    const grid = el.parentElement!;
    const rect = grid.getBoundingClientRect();
    const cs = getComputedStyle(grid);
    const padL = parseFloat(cs.paddingLeft) || 0;
    const padR = parseFloat(cs.paddingRight) || 0;
    const inner = rect.width - padL - padR;
    const right = rect.right - padR - clientX - el.offsetWidth / 2;
    return clamp(right / inner);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    document.body.classList.add('resizing');
    const move = (ev: PointerEvent) => {
      last.current = ratioAt(el, ev.clientX);
      onRatio(last.current);
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      document.body.classList.remove('resizing');
      onCommit(last.current);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = e.key === 'ArrowLeft' ? 0.02 : e.key === 'ArrowRight' ? -0.02 : 0;
    if (!step) return;
    e.preventDefault();
    const r = clamp(ratio + step);
    onRatio(r);
    onCommit(r);
  };

  return (
    <div
      className="split-handle"
      role="separator"
      aria-orientation="vertical"
      aria-label="칸 너비 조절"
      aria-valuenow={Math.round(ratio * 100)}
      tabIndex={0}
      title="끌어서 칸 너비 조절 · 두 번 누르면 기본값(1/3)"
      onPointerDown={onPointerDown}
      onDoubleClick={() => (onRatio(initial), onCommit(initial))}
      onKeyDown={onKeyDown}
    />
  );
}
