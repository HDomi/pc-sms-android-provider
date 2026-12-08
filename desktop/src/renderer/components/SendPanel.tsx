import { useState } from 'react';
import type { DeviceView, ItemView, JobView, JobViewState } from '../../shared/state';
import type { Recipient } from '../../shared/phone';
import { formatNumber } from '../../shared/phone';
import { renderTemplate, usesNameVar } from '../../shared/message';
import type { ItemStatus } from '../../shared/protocol';
import { bridge } from '../api';
import type { Notice } from '../App';

interface Props {
  job: JobView | null;
  device: DeviceView | null;
  recipients: Recipient[];
  template: string;
  subId: number | undefined;
  onNotice: (n: Notice) => void;
}

const JOB_LABEL: Record<JobViewState, string> = {
  starting: '시작하는 중',
  running: '보내는 중',
  paused: '일시정지',
  cancelled: '취소됨',
  done: '완료',
  interrupted: '중단됨',
};
const ITEM_LABEL: Record<ItemStatus, string> = { queued: '대기', sending: '전송 중', sent: '성공', failed: '실패', cancelled: '취소' };

function fmtDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}초`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}분 ${s % 60}초`;
  return `${Math.floor(m / 60)}시간 ${m % 60}분`;
}

export function SendPanel({ job, device, recipients, template, subId, onNotice }: Props) {
  const [intervalSec, setIntervalSec] = useState(5);
  const [filter, setFilter] = useState<'all' | 'failed' | 'pending'>('all');
  const active = !!job && ['starting', 'running', 'paused'].includes(job.state);

  const call = async (p: Promise<{ ok: boolean; error?: string }>, okText?: string) => {
    const r = await p;
    if (!r.ok) onNotice({ kind: 'error', text: r.error ?? '실패' });
    else if (okText) onNotice({ kind: 'info', text: okText });
  };

  const blockers: string[] = [];
  if (!device) blockers.push('연결된 폰이 없습니다');
  else if (!device.connected) blockers.push('폰이 아직 준비되지 않았습니다');
  if (recipients.length === 0) blockers.push('받는 사람을 입력하세요');
  if (!template.trim()) blockers.push('문자 내용을 입력하세요');
  if (active) blockers.push('진행 중인 작업이 있습니다');

  const noName = usesNameVar(template) ? recipients.filter((r) => !r.name).length : 0;
  const estimate = recipients.length * (Math.max(1, intervalSec) * 1000 + 1500);

  const send = async () => {
    if (!device) return;
    const msg = `${recipients.length.toLocaleString()}명에게 문자를 보냅니다.\n간격 ${intervalSec}초 · 예상 ${fmtDuration(estimate)}\n\n계속할까요?`;
    if (!window.confirm(msg)) return;
    await call(
      bridge().startJob({
        serial: device.serial,
        intervalMs: Math.max(1, intervalSec) * 1000,
        subId,
        items: recipients.map((r) => ({
          number: r.number,
          name: r.name,
          text: renderTemplate(template, { name: r.name, number: formatNumber(r.number) }),
        })),
      }),
    );
  };

  const exportCsv = async () => {
    const r = await bridge().exportJob();
    if (!r.ok) onNotice({ kind: 'error', text: r.error });
    else if (r.value) onNotice({ kind: 'info', text: `저장했습니다: ${r.value}` });
  };

  const rows: ItemView[] = !job
    ? []
    : filter === 'failed'
      ? job.items.filter((i) => i.status === 'failed' || i.status === 'cancelled')
      : filter === 'pending'
        ? job.items.filter((i) => i.status === 'queued' || i.status === 'sending')
        : job.items;
  const c = job?.counts;
  const done = c ? c.sent + c.failed + c.cancelled : 0;
  const unsent = c ? c.total - c.sent : 0;

  return (
    <section className="panel send">
      <h2>
        <span className="num">4</span> 전송
      </h2>

      <div className="send-form">
        <label>
          발송 간격
          <input
            type="number"
            min={1}
            max={600}
            value={intervalSec}
            onChange={(e) => setIntervalSec(Math.max(1, Math.min(600, Number(e.target.value) || 1)))}
          />
          초
        </label>
        <span className="muted small">{recipients.length > 0 && `예상 ${fmtDuration(estimate)}`}</span>
        <button className="primary" disabled={blockers.length > 0} onClick={() => void send()} title={blockers.join('\n')}>
          {recipients.length > 0 ? `${recipients.length.toLocaleString()}명에게 보내기` : '보내기'}
        </button>
      </div>
      {blockers.length > 0 && !active && <div className="muted small">{blockers[0]}</div>}
      {noName > 0 && <div className="callout warn small">이름이 없는 {noName}명은 {'{이름}'} 자리가 빈칸으로 들어갑니다.</div>}
      <div className="muted small">
        개인 회선은 통신사가 하루 발송량을 제한하거나 스팸으로 막을 수 있습니다. 간격을 3~10초로 두고, 하루 수백 건 이상은 나눠 보내세요.
      </div>

      {job && c && (
        <div className="job">
          <div className="job-head">
            <span className={`pill state-${job.state}`}>{JOB_LABEL[job.state]}</span>
            {!job.connected && active && <span className="pill warn">폰 연결 끊김 · 다시 꽂으면 이어서 보낼 수 있습니다</span>}
            <span className="counts">
              성공 <b className="ok-text">{c.sent}</b> · 실패 <b className="bad-text">{c.failed}</b>
              {c.cancelled > 0 && <> · 취소 {c.cancelled}</>} · 남음 {c.pending} / 전체 {c.total}
            </span>
          </div>
          <div className="progress">
            <div className="bar sent" style={{ width: `${(c.sent / c.total) * 100}%` }} />
            <div className="bar failed" style={{ width: `${((c.failed + c.cancelled) / c.total) * 100}%` }} />
          </div>
          <div className="muted small">
            {Math.round((done / c.total) * 100)}% 처리
            {job.state === 'running' && c.pending > 0 && ` · 남은 시간 약 ${fmtDuration(c.pending * (job.intervalMs + 1500))}`}
          </div>
          {job.lastError && <div className="callout warn small">{job.lastError}</div>}

          <div className="job-actions">
            {job.state === 'running' && <button onClick={() => void call(bridge().pauseJob())}>일시정지</button>}
            {job.state === 'paused' && (
              <button className="primary" disabled={!job.connected} onClick={() => void call(bridge().resumeJob())}>
                이어서 보내기
              </button>
            )}
            {active && (
              <button className="danger" onClick={() => window.confirm('남은 문자를 모두 취소할까요?') && void call(bridge().cancelJob())}>
                취소
              </button>
            )}
            {!active && unsent > 0 && (
              <button
                className="primary"
                disabled={!device?.connected}
                onClick={() => window.confirm(`보내지 못한 ${unsent}건을 다시 보낼까요?`) && void call(bridge().retryJob(device?.serial))}
              >
                못 보낸 {unsent}건 다시 보내기
              </button>
            )}
            <button onClick={() => void exportCsv()}>결과 CSV 저장</button>
            {!active && <button onClick={() => void call(bridge().clearJob())}>목록 지우기</button>}
          </div>

          <div className="filter">
            {(['all', 'pending', 'failed'] as const).map((f) => (
              <button key={f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>
                {f === 'all' ? '전체' : f === 'pending' ? '남은 것' : '실패 · 취소'}
              </button>
            ))}
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  <th>이름</th>
                  <th>번호</th>
                  <th>결과</th>
                  <th>사유</th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, 3000).map((i) => (
                  <tr key={i.id} className={`row-${i.status}`}>
                    <td>{i.id}</td>
                    <td>{i.name}</td>
                    <td className="mono">{formatNumber(i.number)}</td>
                    <td>
                      <span className={`st st-${i.status}`}>{ITEM_LABEL[i.status]}</span>
                      {i.parts && i.parts > 1 ? <span className="muted small"> ({i.parts}통)</span> : null}
                    </td>
                    <td className="small">{i.error}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {rows.length > 3000 && <div className="muted small">화면에는 3,000건까지만 표시합니다. 전체는 CSV로 저장하세요.</div>}
          </div>
        </div>
      )}
    </section>
  );
}
