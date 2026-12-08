import { useRef, useState } from 'react';
import type { InvalidLine, Recipient } from '../../shared/phone';
import { formatNumber, mergeRecipients, normalizeNumber, parseRecipientList } from '../../shared/phone';
import { bridge } from '../api';
import type { Notice } from '../App';

interface Props {
  recipients: Recipient[];
  invalid: InvalidLine[];
  onChange: (recipients: Recipient[], invalid: InvalidLine[]) => void;
  onNotice: (n: Notice) => void;
}

const SHOW_FIRST = 500;

/** 지금까지 입력한 것이 번호로 끝나는 완성된 항목인가 (공백으로 확정해도 되는가) */
function isCompleteEntry(draft: string): boolean {
  if (!draft.trim()) return false;
  const p = parseRecipientList(draft);
  return p.recipients.length > 0 && p.invalid.length === 0;
}

/**
 * 받는 사람 칩 입력.
 * - 붙여넣기: 줄바꿈 · 쉼표 · 탭 · 공백으로 나눠 한꺼번에 칩으로 바꾼다 (엑셀에서 복사한 열 · 행 그대로)
 * - 직접 입력: Enter · 쉼표 · Tab 으로 확정. 공백은 앞까지가 완성된 번호일 때만 확정 (이름 · 띄어 쓴 번호 입력용)
 * - 빨간 칩은 번호로 인식하지 못한 것 (보내지 않음). 누르면 입력칸으로 돌아와 고칠 수 있다
 * - 칩을 두 번 누르면 수정, × 로 삭제, 빈 입력칸에서 Backspace 는 마지막 칩 삭제
 */
export function NumberInput({ recipients, invalid, onChange, onNotice }: Props) {
  const [draft, setDraft] = useState('');
  const [showAll, setShowAll] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const commit = (text: string, quiet = false): boolean => {
    if (!text.trim()) return true;
    const p = parseRecipientList(text);
    const m = mergeRecipients(recipients, p.recipients);
    const seenBad = new Set(invalid.map((i) => i.raw));
    const newBad = p.invalid.filter((i) => !seenBad.has(i.raw) && (seenBad.add(i.raw), true));
    onChange(m.list, [...invalid, ...newBad]);
    setDraft('');
    const dup = m.duplicates + p.duplicates;
    if (!quiet && (m.added > 1 || dup > 0 || newBad.length > 0)) {
      const parts = [`${m.added.toLocaleString()}명 추가`];
      if (dup) parts.push(`중복 ${dup}건 제외`);
      if (newBad.length) parts.push(`형식 오류 ${newBad.length}건 (빨간 칩)`);
      onNotice({ kind: newBad.length ? 'error' : 'info', text: parts.join(' · ') });
    }
    return newBad.length === 0;
  };

  const onPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData('text');
    if (!/[\s,;]/.test(text.trim()) && !normalizeNumber(draft + text)) return; // 짧은 조각은 그냥 입력되게
    e.preventDefault();
    commit(draft + text);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return; // 한글 조합 중
    if (e.key === 'Enter' || e.key === ',' || e.key === ';' || (e.key === 'Tab' && draft.trim())) {
      e.preventDefault();
      commit(draft);
    } else if (e.key === ' ' && isCompleteEntry(draft)) {
      // "01012345678" · "홍길동 010-1234-5678" 뒤 공백 → 확정. "010 1234" 처럼 띄어 쓰는 중이거나 이름만 있으면 계속 입력
      e.preventDefault();
      commit(draft);
    } else if (e.key === 'Backspace' && !draft) {
      if (invalid.length) onChange(recipients, invalid.slice(0, -1));
      else if (recipients.length) onChange(recipients.slice(0, -1), invalid);
    }
  };

  const onBlur = () => {
    // 입력하다 나가면, 번호로 인식되는 경우에만 칩으로 바꾼다 (틀린 조각은 입력칸에 그대로 둔다)
    const p = parseRecipientList(draft);
    if (draft.trim() && p.invalid.length === 0 && p.recipients.length) commit(draft, true);
  };

  const removeRecipient = (n: string) => onChange(recipients.filter((r) => r.number !== n), invalid);
  const editRecipient = (r: Recipient) => {
    onChange(recipients.filter((x) => x.number !== r.number), invalid);
    setDraft([r.name, formatNumber(r.number)].filter(Boolean).join(' '));
    inputRef.current?.focus();
  };
  const editInvalid = (idx: number) => {
    const bad = invalid[idx];
    onChange(recipients, invalid.filter((_, i) => i !== idx));
    setDraft(bad.raw);
    inputRef.current?.focus();
  };

  const openFile = async () => {
    const r = await bridge().openNumbersFile();
    if (!r.ok) return onNotice({ kind: 'error', text: r.error });
    if (r.value) commit(r.value.text);
  };

  const visible = showAll ? recipients : recipients.slice(0, SHOW_FIRST);
  const hidden = recipients.length - visible.length;

  return (
    <section className="panel fill">
      <h2>
        <span className="num">2</span> 받는 사람
        <span className="actions">
          <button onClick={() => void openFile()}>파일 불러오기</button>
          {(recipients.length > 0 || invalid.length > 0) && (
            <button onClick={() => (onChange([], []), setDraft(''), setShowAll(false))}>모두 지우기</button>
          )}
        </span>
      </h2>

      <div className="chip-input" onClick={() => inputRef.current?.focus()}>
        {visible.map((r) => (
          <span key={r.number} className="chip" title="두 번 누르면 수정" onDoubleClick={() => editRecipient(r)}>
            {r.name && <b>{r.name}</b>}
            <span className="mono">{formatNumber(r.number)}</span>
            <button className="x" aria-label="삭제" onClick={(e) => (e.stopPropagation(), removeRecipient(r.number))}>
              ×
            </button>
          </span>
        ))}
        {hidden > 0 && (
          <button className="chip more" onClick={(e) => (e.stopPropagation(), setShowAll(true))}>
            +{hidden.toLocaleString()}명 더 보기
          </button>
        )}
        {invalid.map((b, i) => (
          <span key={`${b.raw}-${i}`} className="chip bad" title={`${b.reason} · 눌러서 고치기 (보내지 않음)`} onClick={(e) => (e.stopPropagation(), editInvalid(i))}>
            <span className="mono">{b.raw}</span>
            <button className="x" aria-label="삭제" onClick={(e) => (e.stopPropagation(), onChange(recipients, invalid.filter((_, j) => j !== i)))}>
              ×
            </button>
          </span>
        ))}
        <input
          ref={inputRef}
          className="chip-draft"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onPaste={onPaste}
          onKeyDown={onKeyDown}
          onBlur={onBlur}
          placeholder={recipients.length || invalid.length ? '' : '번호를 붙여넣거나 입력 후 Enter (엑셀 복사 · 줄바꿈 · 쉼표 · 공백 구분)'}
          spellCheck={false}
        />
      </div>

      <div className="summary">
        <span className="strong">{recipients.length.toLocaleString()}명</span>
        {invalid.length > 0 && <span className="bad-text">형식 오류 {invalid.length}건 · 빨간 칩은 보내지 않습니다 (눌러서 고치기)</span>}
      </div>
      <div className="muted small">엑셀에서 [이름, 번호] 두 열을 복사해 붙여넣으면 이름도 함께 들어갑니다.</div>
    </section>
  );
}
