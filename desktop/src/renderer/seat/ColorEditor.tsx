import { useCallback, useEffect, useRef } from 'react';
import { HexColorInput, HexColorPicker } from 'react-colorful';
import { MAX_RECENT } from '../../shared/seat/plan';

interface Props {
  color: string;
  recent: string[];
  /** 이 색과 비슷해서 헷갈리는 것들의 이름 */
  similar: string[];
  /** 예매 사이트의 원래 색 (직접 추가한 등급은 없음) */
  siteColor?: string;
  /** 고르는 중에도 계속 불린다 */
  onChange: (color: string) => void;
  /** 색을 정했다 (최근 색에 넣을 때) */
  onUsed: (color: string) => void;
  onEyedropper: () => void;
}

/** #abc → #aabbcc, 소문자 */
const full = (c: string) => (c.length === 4 ? `#${[...c.slice(1)].map((x) => x + x).join('')}` : c).toLowerCase();

export function ColorEditor({ color, recent, similar, siteColor, onChange, onUsed, onEyedropper }: Props) {
  /** 편집을 시작했을 때의 색 */
  const first = useRef(color).current;
  /** 바꿨지만 아직 최근 색에 넣지 않은 색. 끄는 동안 지나간 색은 넣지 않는다 */
  const pending = useRef<string | null>(null);
  const used = useRef(onUsed);
  used.current = onUsed;

  const change = (c: string) => {
    const v = full(c);
    if (v === color) return;
    pending.current = v;
    onChange(v);
  };
  const settle = useCallback(() => {
    if (pending.current) used.current(pending.current);
    pending.current = null;
  }, []);
  const apply = (c: string) => {
    change(c);
    settle();
  };
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // 중괄호 필수: 새 Chromium 은 scrollIntoView 가 Promise 를 돌려줘서, 그대로 반환하면 닫을 때 화면이 죽는다
    box.current!.scrollIntoView({ block: 'nearest' });
  }, []);
  useEffect(() => {
    // 색상판 밖에서 손을 떼도 받는다. 코드를 입력하는 중에는 칸을 벗어날 때 넣는다
    const onKeyUp = (e: KeyboardEvent) => !(e.target instanceof HTMLInputElement) && settle();
    window.addEventListener('pointerup', settle);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('pointerup', settle);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [settle]);

  return (
    <div className="seat-color-editor" ref={box}>
      <HexColorPicker color={color} onChange={change} />
      <div className="seat-hex">
        <HexColorInput color={color} onChange={change} onBlur={settle} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} prefixed type="text" spellCheck={false} aria-label="색상 코드" />
        <button onClick={onEyedropper} title="좌석표에서 좌석을 눌러 그 색을 가져옵니다">
          좌석 스포이드
        </button>
      </div>
      <div className="seat-label">최근 사용한 색</div>
      <div className="seat-recent">
        {Array.from({ length: MAX_RECENT }, (_, i) =>
          recent[i] ? <button key={i} style={{ background: recent[i] }} title={recent[i]} aria-label={`${recent[i]} 적용`} onClick={() => apply(recent[i])} /> : <span key={i} />,
        )}
      </div>
      {similar.length > 0 && (
        <p className="seat-similar" role="status">
          {similar.join(', ')} 색과 비슷해서 좌석표에서 구분하기 어렵습니다.
        </p>
      )}
      <div className="seat-row">
        <button disabled={color === first} onClick={() => apply(first)}>
          바꾸기 전 색으로
        </button>
        {siteColor && (
          <button disabled={color === siteColor} onClick={() => apply(siteColor)}>
            기본색으로
          </button>
        )}
      </div>
    </div>
  );
}
