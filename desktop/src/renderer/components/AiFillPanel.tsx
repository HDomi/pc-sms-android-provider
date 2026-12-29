import { useEffect, useRef, useState } from 'react';
import type { Recipient } from '../../shared/phone';
import { formatNumber } from '../../shared/phone';
import { changedLines, lostVars, type FillResult } from '../../shared/fill';
import { bridge } from '../api';
import type { Notice } from '../App';

const INFO_KEY = 'aiFill.info.v1';

interface Props {
  /** 지금 문자 내용 (틀) */
  template: string;
  onTemplate: (t: string) => void;
  recipients: Recipient[];
  onRecipients: (r: Recipient[]) => void;
  onClose: () => void;
  onNotice: (n: Notice) => void;
}

/**
 * AI 로 채우기: 엑셀 한 줄 · 메모를 붙여 넣으면 지금 문자 내용의 값 자리(회차 · 등급 · 매수 …)를 바꾼 미리보기를 보여 주고,
 * "적용"을 눌러야 문자 내용이 바뀐다. 정보에 번호가 하나 있으면 받는 사람도 그 번호로 바꿀 수 있다.
 */
export function AiFillPanel({ template, onTemplate, recipients, onRecipients, onClose, onNotice }: Props) {
  const [info, setInfo] = useState(() => sessionStorage.getItem(INFO_KEY) ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<(FillResult & { base: string }) | null>(null);
  const [setTo, setSetTo] = useState(false);
  const infoRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => sessionStorage.setItem(INFO_KEY, info), [info]);
  useEffect(() => infoRef.current?.focus(), []);

  const number = result && result.numbers.length === 1 ? result.numbers[0] : undefined;
  const sameAsNow = !!number && recipients.length === 1 && recipients[0].number === number;

  const run = async () => {
    if (busy) return;
    if (!template.trim()) return setError('문자 내용(틀)이 비어 있습니다. 위 "템플릿"에서 먼저 고르세요');
    if (!info.trim()) return setError('채울 정보를 붙여 넣어 주세요');
    setBusy(true);
    setError('');
    setResult(null);
    try {
      const r = await bridge().fillMessage(template, info);
      if (!r.ok) return setError(r.error);
      setResult({ ...r.value, base: template });
      // 받는 사람이 없거나 한 명이면 바로 바꾸는 게 보통이라 기본으로 체크, 여러 명이면 실수로 지우지 않게 해제
      setSetTo(r.value.numbers.length === 1 && recipients.length <= 1);
    } finally {
      setBusy(false);
    }
  };

  const apply = () => {
    if (!result) return;
    if (result.base !== template && !window.confirm('AI 에 보낸 뒤 문자 내용이 바뀌었습니다. 그래도 미리보기 내용으로 바꿀까요?')) return;
    onTemplate(result.text);
    const moved = number && setTo && !sameAsNow;
    if (moved) onRecipients([{ number, name: result.name ?? '', line: 1 }]);
    onNotice({ kind: 'info', text: moved ? `문자 내용을 채우고 받는 사람을 ${formatNumber(number)} 한 명으로 바꿨습니다` : '문자 내용을 채웠습니다' });
    setResult(null);
    setInfo('');
    onClose();
  };

  const changed = result ? changedLines(result.base, result.text) : new Set<number>();
  const lost = result ? lostVars(result.base, result.text) : [];

  return (
    <div className="ai-fill">
      <div className="ai-fill-head">
        <strong>AI로 채우기</strong>
        <span className="muted small">엑셀 한 줄 · 메모를 붙여 넣으면 지금 문자 내용의 회차 · 등급 · 매수 같은 값 자리를 바꿉니다</span>
        <button className="small-btn" onClick={onClose} aria-label="AI로 채우기 닫기">
          닫기
        </button>
      </div>
      <textarea
        ref={infoRef}
        className="ai-fill-info"
        value={info}
        onChange={(e) => setInfo(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void run();
          }
        }}
        placeholder={'예) 01월 13일\t19:30\tVIP\t1\t10%\t황재영\t010-0000-0000\n같은 손님의 여러 줄을 한꺼번에 붙여 넣어도 됩니다'}
        rows={3}
      />
      <div className="ai-fill-actions">
        <button className="primary" onClick={() => void run()} disabled={busy}>
          {busy ? '채우는 중…' : '채우기'}
        </button>
        <span className="muted small">Ctrl+Enter · 전화번호는 가려서 보내고, 나머지 내용은 Google Gemini 로 보냅니다</span>
      </div>
      {error && <div className="callout error small">{error}</div>}
      {result && (
        <div className="ai-fill-result">
          <div className="muted small">미리보기 · 바뀐 줄은 칠해 보입니다. 확인하고 "적용"을 누르세요</div>
          <div className="bubble ai-fill-preview">
            {result.text.split('\n').map((line, i) => (
              <div key={i} className={changed.has(i) ? 'changed' : undefined}>
                {line || '\u00a0'}
              </div>
            ))}
          </div>
          {changed.size === 0 && <div className="callout warn small">바뀐 곳이 없습니다. 문자 내용에 값 자리(예: "회차 : 0/00(0) 00:00")가 있는지 확인하세요</div>}
          {result.missing.length > 0 && <div className="callout warn small">정보에 없어 못 채운 값: {result.missing.join(', ')}</div>}
          {lost.length > 0 && <div className="callout warn small">{lost.join(' · ')} 자리가 없어졌습니다. 적용한 뒤 직접 확인하세요</div>}
          {result.numbers.length > 1 && (
            <div className="callout warn small">정보에 번호가 {result.numbers.length}개 있어 받는 사람은 바꾸지 않습니다. 한 손님 것만 붙여 넣으면 받는 사람도 바꿀 수 있습니다</div>
          )}
          {number &&
            (sameAsNow ? (
              <div className="muted small">받는 사람: {formatNumber(number)} (이미 들어 있음)</div>
            ) : (
              <label className="ai-fill-check">
                <input type="checkbox" checked={setTo} onChange={(e) => setSetTo(e.target.checked)} />
                받는 사람을 {formatNumber(number)}
                {result.name ? ` (${result.name})` : ''} 한 명으로 바꾸기
                {recipients.length > 0 && <span className="muted"> · 지금 {recipients.length.toLocaleString()}명은 지워집니다</span>}
              </label>
            ))}
          <div className="ai-fill-actions">
            <button className="primary" onClick={apply}>
              적용
            </button>
            <button onClick={() => setResult(null)}>버리기</button>
          </div>
        </div>
      )}
    </div>
  );
}
