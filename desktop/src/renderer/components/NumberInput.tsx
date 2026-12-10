import { useEffect, useMemo, useRef, useState } from 'react';
import type { InvalidLine, Recipient } from '../../shared/phone';
import { formatNumber, mergeRecipients, normalizeNumber, parseRecipientList } from '../../shared/phone';
import type { DeviceView } from '../../shared/state';
import type { HistoryResultMsg } from '../../shared/protocol';
import { MARK_LABEL, PERIOD_DAYS, classifyAll, parseExtraWords, sinceFromDays } from '../../shared/history';
import { bridge } from '../api';
import type { Notice } from '../App';
import { HistoryPanel } from './HistoryPanel';

interface Props {
  recipients: Recipient[];
  invalid: InvalidLine[];
  onChange: (recipients: Recipient[], invalid: InvalidLine[]) => void;
  onNotice: (n: Notice) => void;
  /** 문자 기록 확인 · 폰에서 대화 열기에 쓰는 선택된 폰 */
  device: DeviceView | null;
}

const DAYS_KEY = 'history.days.v1';
const EXTRA_KEY = 'history.extraWords.v1';
const loadDays = () => {
  const v = Number(localStorage.getItem(DAYS_KEY));
  return (PERIOD_DAYS as readonly number[]).includes(v) && localStorage.getItem(DAYS_KEY) !== null ? v : 30;
};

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
export function NumberInput({ recipients, invalid, onChange, onNotice, device }: Props) {
  const [draft, setDraft] = useState('');
  const [showAll, setShowAll] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // ---- 문자 기록 확인 ----
  const [hist, setHist] = useState<{ result: HistoryResultMsg; days: number; at: number } | null>(null);
  const [checking, setChecking] = useState(false);
  const [days, setDays] = useState<number>(loadDays);
  const [extraWords, setExtraWords] = useState(() => localStorage.getItem(EXTRA_KEY) ?? '');
  useEffect(() => localStorage.setItem(DAYS_KEY, String(days)), [days]);
  useEffect(() => localStorage.setItem(EXTRA_KEY, extraWords), [extraWords]);
  const checks = useMemo(
    () => (hist ? classifyAll(recipients.map((r) => r.number), hist.result, parseExtraWords(extraWords)) : null),
    [hist, recipients, extraWords],
  );
  // 기록을 읽은 번호만 색을 칠한다 (확인 뒤 새로 넣은 번호는 결과에 없으니 칠하지 않는다)
  const checkedNumbers = useMemo(() => new Set(hist?.result.items.map((i) => i.number) ?? []), [hist]);
  const markOf = (n: string) => (checks && checkedNumbers.has(n) ? checks.get(n) : undefined);
  const visibleChecks = useMemo(() => {
    if (!checks) return null;
    return new Map([...checks].filter(([n]) => checkedNumbers.has(n)));
  }, [checks, checkedNumbers]);

  const canCheck = !!device?.connected && recipients.length > 0 && !checking;
  const checkTitle = !device?.connected ? '연결된 폰이 없습니다' : recipients.length === 0 ? '받는 사람을 먼저 넣어 주세요' : '';

  const runCheck = async () => {
    if (!device) return;
    setChecking(true);
    try {
      const r = await bridge().queryHistory(
        device.serial,
        recipients.map((x) => x.number),
        sinceFromDays(days),
      );
      if (!r.ok) return onNotice({ kind: 'error', text: r.error });
      setHist({ result: r.value, days, at: Date.now() });
    } finally {
      setChecking(false);
    }
  };

  const openOnPhone = async (number: string) => {
    if (!device) return onNotice({ kind: 'error', text: '연결된 폰이 없습니다' });
    const r = await bridge().openConversation(device.serial, number);
    if (!r.ok) onNotice({ kind: 'error', text: r.error });
    else onNotice({ kind: 'info', text: `폰에서 ${formatNumber(number)} 대화를 열었습니다` });
  };

  // 색칠된 칩: 한 번 누르면 폰에서 열기, 두 번 누르면 수정 (두 번 누를 때 열리지 않게 잠깐 기다린다)
  const clickTimer = useRef<number | null>(null);
  const clearClick = () => {
    if (clickTimer.current != null) window.clearTimeout(clickTimer.current);
    clickTimer.current = null;
  };
  useEffect(() => clearClick, []);
  const onChipClick = (e: React.MouseEvent, r: Recipient) => {
    if (!markOf(r.number)) return;
    e.stopPropagation();
    clearClick();
    if (e.detail > 1) return;
    clickTimer.current = window.setTimeout(() => {
      clickTimer.current = null;
      void openOnPhone(r.number);
    }, 260);
  };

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
          <select value={days} onChange={(e) => setDays(Number(e.target.value))} title="문자 기록을 찾을 기간">
            {PERIOD_DAYS.map((d) => (
              <option key={d} value={d}>
                {d === 0 ? '전체 기간' : d === 365 ? '최근 1년' : `최근 ${d}일`}
              </option>
            ))}
          </select>
          <button disabled={!canCheck} title={checkTitle || '폰의 문자 기록에서 번호마다 주고받은 문자 · 입금 완료 문구가 있는지 찾습니다'} onClick={() => void runCheck()}>
            {checking ? '확인 중…' : '문자 기록 확인'}
          </button>
          <button onClick={() => void openFile()}>파일 불러오기</button>
          {(recipients.length > 0 || invalid.length > 0) && (
            <button onClick={() => (onChange([], []), setDraft(''), setShowAll(false), setHist(null))}>모두 지우기</button>
          )}
        </span>
      </h2>

      <div className="chip-input" onClick={() => inputRef.current?.focus()}>
        {visible.map((r) => {
          const m = markOf(r.number);
          return (
          <span
            key={r.number}
            className={`chip${m ? ` h-${m.mark}` : ''}`}
            title={m ? `${MARK_LABEL[m.mark]} · ${m.reason}\n누르면 폰에서 대화 열기 · 두 번 누르면 수정` : '두 번 누르면 수정'}
            onClick={(e) => onChipClick(e, r)}
            onDoubleClick={() => (clearClick(), editRecipient(r))}
          >
            {m && <i className={`dot dot-${m.mark}`} />}
            {r.name && <b>{r.name}</b>}
            <span className="mono">{formatNumber(r.number)}</span>
            <button className="x" aria-label="삭제" onClick={(e) => (e.stopPropagation(), removeRecipient(r.number))}>
              ×
            </button>
          </span>
          );
        })}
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
      {hist && visibleChecks && (
        <HistoryPanel
          result={hist.result}
          days={hist.days}
          at={hist.at}
          recipients={recipients}
          checks={visibleChecks}
          extraWords={extraWords}
          onExtraWords={setExtraWords}
          onOpen={(n) => void openOnPhone(n)}
          onClose={() => setHist(null)}
        />
      )}
    </section>
  );
}
