import { useState } from 'react';
import type { HistoryResultMsg, HistorySourceKey } from '../../shared/protocol';
import type { Recipient } from '../../shared/phone';
import { formatNumber } from '../../shared/phone';
import { MARK_LABEL, describeSource, type HistoryCheck, type HistoryMark } from '../../shared/history';

interface Props {
  result: HistoryResultMsg;
  /** 조회한 기간(일). 0 = 전체 */
  days: number;
  at: number;
  recipients: Recipient[];
  checks: Map<string, HistoryCheck>;
  extraWords: string;
  onExtraWords: (s: string) => void;
  onOpen: (number: string) => void;
  onClose: () => void;
}

const MARKS: HistoryMark[] = ['talked', 'none', 'deposit'];
const SHOW_MAX = 300;

function fmtAt(t: number): string {
  const d = new Date(t);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 문자 기록 확인 결과. 노랑(기록만 있음)을 먼저 보여 주고, 줄을 누르면 폰의 문자 앱에서 그 대화가 열린다.
 * 위에는 저장소별(일반 · 장문 · 채팅+)로 실제로 읽었는지를 보여 준다. 채팅+를 못 읽는 폰이면 여기서 알 수 있다.
 */
export function HistoryPanel({ result, days, at, recipients, checks, extraWords, onExtraWords, onOpen, onClose }: Props) {
  const [filter, setFilter] = useState<HistoryMark>('talked');
  const rows = recipients.filter((r) => checks.get(r.number)?.mark === filter);
  const count = (m: HistoryMark) => recipients.filter((r) => checks.get(r.number)?.mark === m).length;
  const unchecked = recipients.filter((r) => !checks.has(r.number)).length;

  return (
    <div className="history">
      <div className="history-head">
        <b>문자 기록 확인</b>
        <span className="muted small">
          {days > 0 ? `최근 ${days}일` : '전체 기간'} · {fmtAt(at)} 확인
        </span>
        <button className="link-btn" onClick={onClose}>
          닫기
        </button>
      </div>
      <div className="history-sources small">
        {(['sms', 'mms', 'rcs'] as HistorySourceKey[]).map((k) => {
          const s = result.sources?.[k];
          const d = describeSource(k, s);
          return (
            <span key={k} className={d.ok ? 'ok-text' : 'bad-text'} title={s?.detail ?? ''}>
              {d.ok ? '✓' : '✗'} {d.text}
            </span>
          );
        })}
      </div>
      {result.sources?.rcs && result.sources.rcs.state !== 'ok' && (
        <div className="muted small">채팅+로 주고받은 문자는 이 폰에서 읽을 수 없어 빠져 있습니다. 노랑 · 빨강은 폰에서 직접 확인해 주세요.</div>
      )}

      <div className="filter">
        {MARKS.map((m) => (
          <button key={m} className={`${filter === m ? 'on' : ''} mark-btn`} onClick={() => setFilter(m)}>
            <i className={`dot dot-${m}`} />
            {MARK_LABEL[m]} {count(m)}
          </button>
        ))}
        {unchecked > 0 && <span className="muted small">확인 뒤 추가된 {unchecked}명은 다시 확인을 눌러 주세요</span>}
      </div>

      <label className="history-extra small">
        입금 문구로 더 볼 단어
        <input value={extraWords} onChange={(e) => onExtraWords(e.target.value)} placeholder="예: 입금야스, 보냈어용 (쉼표로 구분)" spellCheck={false} />
      </label>

      {rows.length === 0 ? (
        <div className="muted small">해당하는 번호가 없습니다.</div>
      ) : (
        <ul className="history-list">
          {rows.slice(0, SHOW_MAX).map((r) => {
            const c = checks.get(r.number)!;
            const recent = c.item?.messages.slice(0, 5) ?? [];
            return (
              <li key={r.number}>
                <button
                  className="history-row"
                  onClick={() => onOpen(r.number)}
                  title={
                    recent.length
                      ? recent.map((m) => `${fmtAt(m.at)} ${m.dir === 'in' ? '받음' : '보냄'}: ${m.body}`).join('\n') + '\n\n누르면 폰에서 이 대화를 엽니다'
                      : '누르면 폰에서 이 번호의 문자 창을 엽니다'
                  }
                >
                  <i className={`dot dot-${c.mark}`} />
                  <span className="who">
                    {r.name && <b>{r.name} </b>}
                    <span className="mono">{formatNumber(r.number)}</span>
                  </span>
                  <span className="why">
                    {c.hit ? (
                      <>
                        <span className="muted">{fmtAt(c.hit.at)} 받음 · </span>
                        {c.hit.body}
                      </>
                    ) : (
                      c.reason
                    )}
                  </span>
                  <span className="open">폰에서 열기 ↗</span>
                </button>
              </li>
            );
          })}
          {rows.length > SHOW_MAX && <li className="muted small">화면에는 {SHOW_MAX}명까지만 보입니다.</li>}
        </ul>
      )}
    </div>
  );
}
