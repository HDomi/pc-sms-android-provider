import { useMemo, useState } from 'react';
import type { DeviceView, ItemView, JobView, JobViewState } from '../../shared/state';
import type { Recipient } from '../../shared/phone';
import { formatNumber } from '../../shared/phone';
import { analyzeMessage, KR_LMS_BYTES, renderTemplate, usesNameVar } from '../../shared/message';
import type { ItemStatus, MmsStatusMsg } from '../../shared/protocol';
import { describeCarrierStatus } from '../../shared/protocol';
import { blockingWarnings, evaluateMms } from '../../shared/mmsCheck';
import { MmsCheckPanel } from './MmsCheckPanel';
import { bridge } from '../api';
import type { Notice } from '../App';

interface Props {
  job: JobView | null;
  device: DeviceView | null;
  recipients: Recipient[];
  template: string;
  subject: string;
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

/** 장문은 데이터망을 열고 통신사 답을 기다려 단문보다 오래 걸린다 (예상 시간 계산용) */
const MMS_EXTRA_MS = 4000;

export function SendPanel({ job, device, recipients, template, subject, subId, onNotice }: Props) {
  const [intervalSec, setIntervalSec] = useState(5);
  /** 입력 중인 글자. 지우고 새로 쓰는 동안 1 로 되돌리면 7 이 17 이 된다 */
  const [intervalDraft, setIntervalDraft] = useState<string | null>(null);
  const [mmsStatus, setMmsStatus] = useState<MmsStatusMsg | null>(null);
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

  // 받는 사람마다 {이름} 을 넣어 완성한 문자. 사람마다 길이가 달라 단문 · 장문이 섞일 수 있다
  const planned = useMemo(
    () =>
      recipients.map((r) => {
        const vars = { name: r.name, number: formatNumber(r.number) };
        const text = renderTemplate(template, vars);
        const a = analyzeMessage(text);
        return { number: r.number, name: r.name, text, kind: a.kind, bytes: a.krBytes, subject: a.kind === 'mms' ? renderTemplate(subject, vars).trim() : '' };
      }),
    [recipients, template, subject],
  );
  const mmsCount = planned.filter((p) => p.kind === 'mms').length;
  const smsCount = planned.length - mmsCount;
  const overLimit = planned.filter((p) => p.bytes > KR_LMS_BYTES).length;
  const mmsSupported = !!device?.features?.includes('mms');
  if (overLimit > 0) blockers.push(`장문 최대 ${KR_LMS_BYTES.toLocaleString()}바이트를 넘는 문자가 ${overLimit}건 있습니다`);
  if (mmsCount > 0 && device?.connected && !mmsSupported) blockers.push('폰 앱이 옛 버전이라 장문을 보낼 수 없습니다. 설정 → "폰 앱 다시 설치"를 눌러 주세요');

  const noName = usesNameVar(template) ? recipients.filter((r) => !r.name).length : 0;
  const estimate = recipients.length * (Math.max(1, intervalSec) * 1000 + 1500) + mmsCount * MMS_EXTRA_MS;

  const send = async () => {
    if (!device) return;
    const lines = [`${recipients.length.toLocaleString()}명에게 문자를 보냅니다.`];
    if (mmsCount > 0) lines.push(`단문 ${smsCount.toLocaleString()}건 · 장문(LMS) ${mmsCount.toLocaleString()}건`);
    lines.push(`간격 ${intervalSec}초 · 예상 ${fmtDuration(estimate)}`);
    if (mmsCount > 0) {
      const warns = mmsStatus
        ? blockingWarnings(evaluateMms(mmsStatus, { plannedMms: mmsCount, plannedTotal: planned.length, jobCarrierRejects: job?.carrierRejects }))
        : ['· 장문 점검을 아직 마치지 못했습니다'];
      if (warns.length) lines.push('', '⚠ 장문 점검에서 문제가 있습니다:', ...warns);
    }
    lines.push('', '계속할까요?');
    if (!window.confirm(lines.join('\n'))) return;
    await call(
      bridge().startJob({
        serial: device.serial,
        intervalMs: Math.max(1, intervalSec) * 1000,
        subId,
        items: planned.map((p) => ({
          number: p.number,
          name: p.name,
          text: p.text,
          kind: p.kind,
          ...(p.kind === 'mms' && p.subject ? { subject: p.subject } : {}),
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
            value={intervalDraft ?? intervalSec}
            onChange={(e) => {
              setIntervalDraft(e.target.value);
              const v = Math.floor(Number(e.target.value));
              if (v >= 1) setIntervalSec(Math.min(600, v));
            }}
            onBlur={() => setIntervalDraft(null)}
          />
          초
        </label>
        <span className="muted small">{recipients.length > 0 && `예상 ${fmtDuration(estimate)}`}</span>
        <button className="primary" disabled={blockers.length > 0} onClick={() => void send()} title={blockers.join('\n')}>
          {recipients.length > 0 ? `${recipients.length.toLocaleString()}명에게 보내기` : '보내기'}
        </button>
      </div>
      {blockers.length > 0 && !active && <div className="muted small">{blockers[0]}</div>}
      {mmsCount > 0 && (
        <div className="muted small">
          단문 {smsCount.toLocaleString()}건 · <b>장문(LMS) {mmsCount.toLocaleString()}건</b>
          {smsCount > 0 && ' · 이름 길이에 따라 90바이트를 넘는 사람만 장문으로 갑니다'}
        </div>
      )}
      {noName > 0 && <div className="callout warn small">이름이 없는 {noName}명은 {'{이름}'} 자리가 빈칸으로 들어갑니다.</div>}
      {mmsCount > 0 && (
        <MmsCheckPanel
          device={device}
          subId={subId}
          subject={subject}
          plannedMms={mmsCount}
          plannedTotal={planned.length}
          carrierRejects={job?.carrierRejects ?? 0}
          jobActive={active}
          status={mmsStatus}
          onStatus={setMmsStatus}
          onNotice={onNotice}
        />
      )}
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
                      {i.kind === 'mms' ? (
                        <span className="kind-tag" title={mmsDetail(i)}>
                          장문
                        </span>
                      ) : i.parts && i.parts > 1 ? (
                        <span className="muted small"> ({i.parts}통)</span>
                      ) : null}
                    </td>
                    <td className="small">
                      {i.error}
                      {i.kind === 'mms' && i.status === 'sent' && i.mms && !i.mms.carrier && <span className="muted"> 통신사 응답 없음</span>}
                      {i.kind === 'mms' && i.status === 'sent' && i.mms?.recorded === false && <span className="muted"> 보낸 문자함 기록 없음</span>}
                    </td>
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

/** 장문 결과 상세 (표의 "장문" 표시에 마우스를 올리면 보인다) */
function mmsDetail(i: ItemView): string {
  const m = i.mms;
  if (!m) return '장문(LMS)';
  const parts = ['장문(LMS)', describeCarrierStatus(m.carrier)];
  if (m.http) parts.push(`HTTP ${m.http}`);
  if (m.recorded !== undefined) parts.push(m.recorded ? '보낸 문자함에 남음' : '보낸 문자함 기록 없음');
  return parts.join(' · ');
}
