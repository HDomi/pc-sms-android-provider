import { useEffect, useRef, useState } from 'react';
import { isSimilar } from '../../shared/seat/color';
import { withRo } from '../../shared/josa';
import { DEFAULT_GRADES, DEFAULT_MARK, GREY, gradeUsage, MAX_GRADE_NAME, MAX_GRADES, type Grade, type SeatPlan } from '../../shared/seat/plan';
import { ColorEditor } from './ColorEditor';

/** 색을 고칠 대상: 등급 id 또는 체크 표시 */
export const MARK = 'mark';

interface Props {
  plan: SeatPlan;
  /** 컬러 피커를 펼친 등급 (null = 모두 접음) */
  open: string | null;
  /** 스포이드로 고르는 동안 잠깐 감춘다. 스크롤과 '바꾸기 전 색'은 남아야 한다 */
  hidden: boolean;
  onOpen: (key: string | null) => void;
  onRename: (id: string, name: string) => void;
  onColor: (key: string, color: string) => void;
  onUsedColor: (color: string) => void;
  onAdd: () => void;
  /** to: 이 등급 좌석을 옮길 등급 id. '0' = 회색 */
  onRemove: (grade: Grade, to: string) => void;
  onEyedropper: () => void;
  onClose: () => void;
}

/** 등급 관리: 이름 · 색 · 추가 · 삭제. 모든 회차에 함께 적용된다 */
export function GradePanel({ plan, open, hidden, onOpen, onRename, onColor, onUsedColor, onAdd, onRemove, onEyedropper, onClose }: Props) {
  const [removing, setRemoving] = useState<string | null>(null);
  const [moveTo, setMoveTo] = useState('0');
  const { grades, mark, recent } = plan;
  // 방금 추가한 등급은 바로 이름을 쓸 수 있게
  const known = useRef(new Set(grades.map((g) => g.id)));
  const added = grades.find((g) => !known.current.has(g.id) && !DEFAULT_GRADES.some((d) => d.id === g.id))?.id;
  useEffect(() => {
    known.current = new Set(grades.map((g) => g.id));
  }, [grades]);

  const editor = (key: string, color: string, siteColor?: string) =>
    open === key && (
      <ColorEditor
        color={color}
        recent={recent}
        siteColor={siteColor}
        similar={[...grades.filter((g) => g.id !== key), ...(key === MARK ? [] : [{ name: '체크 표시', color: mark }]), { name: '회색', color: GREY }, { name: '배경', color: '#2a2a2a' }]
          .filter((o) => isSimilar(o.color, color))
          .map((o) => o.name)}
        onChange={(c) => onColor(key, c)}
        onUsed={onUsedColor}
        onEyedropper={onEyedropper}
      />
    );
  const swatch = (key: string, name: string, color: string) => (
    <button className="seat-swatch" style={{ background: color }} aria-expanded={open === key} aria-label={`${name} 색 바꾸기 (지금 ${color})`} title="색 바꾸기" onClick={() => (setRemoving(null), onOpen(open === key ? null : key))} />
  );
  const askRemove = (g: Grade) => {
    if (gradeUsage(plan, g.id).seats === 0) return onRemove(g, '0');
    onOpen(null);
    setMoveTo('0');
    setRemoving(removing === g.id ? null : g.id);
  };

  return (
    <div className="seat-grades" style={{ visibility: hidden ? 'hidden' : undefined }} role="group" aria-label="등급 관리">
      <div className="seat-grades-head">
        <h3>등급 관리</h3>
        <button className="icon-btn" onClick={onClose} aria-label="닫기" title="닫기 (Esc)">
          ✕
        </button>
      </div>
      <p className="muted small">색 칸을 누르면 색을, 이름을 누르면 이름을 바꿉니다. 모든 회차에 적용됩니다.</p>
      <ul>
        {grades.map((g) => {
          const use = gradeUsage(plan, g.id);
          return (
            <li key={g.id} className={open === g.id || removing === g.id ? 'open' : ''}>
              <div className="seat-grade-row">
                {swatch(g.id, g.name, g.color)}
                <NameInput name={g.name} others={grades.filter((o) => o.id !== g.id).map((o) => o.name)} focus={g.id === added} onRename={(n) => onRename(g.id, n)} />
                <button className="seat-remove" disabled={grades.length === 1} title={grades.length === 1 ? '등급은 하나 이상 있어야 합니다' : `${g.name} 삭제`} aria-label={`${g.name} 삭제`} onClick={() => askRemove(g)}>
                  삭제
                </button>
              </div>
              {editor(g.id, g.color, DEFAULT_GRADES.find((d) => d.id === g.id)?.color)}
              {removing === g.id && (
                <div className="seat-remove-ask">
                  <p>
                    모든 회차에 {g.name} 좌석이 {use.seats}석 있습니다{use.marked > 0 && ` (체크 ${use.marked}석)`}. 어떻게 할까요?
                  </p>
                  <select value={moveTo} onChange={(e) => setMoveTo(e.target.value)} aria-label="좌석을 옮길 등급">
                    <option value="0">회색으로 바꾸기 (체크도 지워짐)</option>
                    {grades
                      .filter((o) => o.id !== g.id)
                      .map((o) => (
                        <option key={o.id} value={o.id}>
                          {withRo(o.name)} 옮기기
                        </option>
                      ))}
                  </select>
                  <div className="seat-row seat-row-end">
                    <button onClick={() => setRemoving(null)}>취소</button>
                    <button className="danger" onClick={() => (setRemoving(null), onRemove(g, moveTo))}>
                      등급 삭제
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
        <li className={open === MARK ? 'open' : ''}>
          <div className="seat-grade-row">
            {swatch(MARK, '체크 표시', mark)}
            <span className="seat-mark-name">체크 표시</span>
          </div>
          {editor(MARK, mark, DEFAULT_MARK)}
        </li>
      </ul>
      <button className="seat-wide" disabled={grades.length >= MAX_GRADES} onClick={onAdd}>
        + 등급 추가
      </button>
    </div>
  );
}

function NameInput({ name, others, focus, onRename }: { name: string; others: string[]; focus: boolean; onRename: (n: string) => void }) {
  const [draft, setDraft] = useState(name);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => setDraft(name), [name]);
  useEffect(() => {
    if (!focus) return;
    input.current!.focus();
    input.current!.select();
  }, [focus]);
  const v = draft.trim();
  const problem = !v ? '이름을 입력하세요' : v === '회색' || others.includes(v) ? '이미 있는 이름입니다' : '';
  return (
    <span className="seat-name">
      <input
        ref={input}
        type="text"
        value={draft}
        maxLength={MAX_GRADE_NAME}
        aria-label="등급 이름"
        aria-invalid={!!problem}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (problem) setDraft(name);
          else if (v !== name) onRename(v);
          else setDraft(v);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return; // 한글 조합 중의 Enter
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') {
            e.stopPropagation();
            setDraft(name);
          }
        }}
      />
      {problem && <small>{problem}</small>}
    </span>
  );
}
