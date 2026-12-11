import { useCallback, useEffect, useRef, useState } from 'react';
import type { DeviceView } from '../../shared/state';
import type { MmsStatusMsg } from '../../shared/protocol';
import { describeCarrierStatus, describeSendError } from '../../shared/protocol';
import { evaluateMms, type CheckLevel, type CheckRow } from '../../shared/mmsCheck';
import { formatNumber } from '../../shared/phone';
import { bridge } from '../api';
import type { Notice } from '../App';

const TEST_NUMBER_KEY = 'mms.testNumber.v1';
const TEST_TEXT =
  '[이호원의 시스템] 장문(LMS) 시험 발송입니다. 이 문자가 한 통으로 보이고 내용이 잘리지 않았다면 장문 발송이 정상입니다.';
const ICON: Record<CheckLevel, string> = { ok: '✓', warn: '!', error: '✕', unknown: '?' };

interface Props {
  device: DeviceView | null;
  subId: number | undefined;
  subject: string;
  plannedMms: number;
  plannedTotal: number;
  carrierRejects: number;
  /** 보내는 중이면 시험 발송을 막는다 */
  jobActive: boolean;
  status: MmsStatusMsg | null;
  onStatus: (s: MmsStatusMsg | null) => void;
  onNotice: (n: Notice) => void;
}

/**
 * 장문(LMS) 점검 칸. 보낼 문자에 장문이 있으면 전송 칸에 뜬다.
 * 모바일 데이터 · 통신사 MMS 설정 · 결과 코드 · 보낸 문자함 기록 · 하루 발송량을 ✓ / ! / ✕ 로 보여 주고,
 * "시험 발송"으로 장문 한 통을 실제로 보내 결과를 확인한다.
 */
export function MmsCheckPanel({ device, subId, subject, plannedMms, plannedTotal, carrierRejects, jobActive, status, onStatus, onNotice }: Props) {
  const [busy, setBusy] = useState<'check' | 'test' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [testNumber, setTestNumber] = useState(() => localStorage.getItem(TEST_NUMBER_KEY) ?? '');

  const serial = device?.connected ? device.serial : null;
  const supported = !!device?.features?.includes('mms');

  const run = useCallback(
    async (test?: { number: string; text: string; subject?: string }) => {
      if (!serial) return;
      setBusy(test ? 'test' : 'check');
      setError(null);
      const r = await bridge().checkMms(serial, subId, test);
      setBusy(null);
      if (!r.ok) {
        setError(r.error);
        if (test) onNotice({ kind: 'error', text: r.error });
        return;
      }
      setCheckedAt(Date.now());
      // 시험 발송 결과가 없는 점검이면 앞서 받은 시험 결과를 남겨 둔다
      onStatus(r.value.test || !status?.test ? r.value : { ...r.value, test: status.test });
      if (test && r.value.test) {
        const t = r.value.test;
        onNotice(
          t.ok
            ? { kind: 'info', text: `시험 장문을 보냈습니다 (${describeCarrierStatus(t.carrier)}). 받는 폰에서 한 통으로 왔는지 확인하세요` }
            : { kind: 'error', text: `시험 장문 실패: ${describeSendError(t.error)}` },
        );
      }
    },
    [serial, subId, status, onStatus, onNotice],
  );

  // 장문이 생기거나 폰 · SIM 이 바뀌면 자동으로 한 번 점검한다
  const autoKey = serial && supported ? `${serial}:${subId ?? ''}` : null;
  const lastAuto = useRef<string | null>(null);
  useEffect(() => {
    if (!autoKey || lastAuto.current === autoKey) return;
    lastAuto.current = autoKey;
    onStatus(null);
    void run();
  }, [autoKey, run, onStatus]);

  const sendTest = () => {
    const n = testNumber.trim();
    if (!n) return;
    localStorage.setItem(TEST_NUMBER_KEY, n);
    if (!window.confirm(`${formatNumber(n.replace(/\D/g, '')) || n} 로 시험 장문 한 통을 보냅니다. 계속할까요?`)) return;
    void run({ number: n, text: TEST_TEXT, subject: subject.trim() || '장문 시험 발송' });
  };

  const rows: CheckRow[] = status ? evaluateMms(status, { plannedMms, plannedTotal, jobCarrierRejects: carrierRejects }) : [];
  const worst = rows.some((r) => r.level === 'error') ? 'error' : rows.some((r) => r.level === 'warn' || r.level === 'unknown') ? 'warn' : rows.length ? 'ok' : '';

  return (
    <div className={`mms-check ${worst}`}>
      <div className="mms-check-head">
        <b>장문(LMS) 점검</b>
        <span className="muted small">
          장문 {plannedMms.toLocaleString()}건
          {checkedAt && ` · ${new Date(checkedAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })} 확인`}
        </span>
        <button className="small-btn" disabled={!serial || !supported || !!busy} onClick={() => void run()}>
          {busy === 'check' ? '점검 중…' : '다시 점검'}
        </button>
      </div>

      {!device?.connected ? (
        <div className="muted small">폰이 연결되면 점검합니다.</div>
      ) : !supported ? (
        <div className="callout error small">폰 앱이 옛 버전이라 장문을 보낼 수 없습니다. 설정 → "폰 앱 다시 설치"를 눌러 주세요.</div>
      ) : (
        <>
          {error && <div className="callout error small">{error}</div>}
          {!status && !error && <div className="muted small">점검 중…</div>}
          {rows.length > 0 && (
            <ul className="check-list">
              {rows.map((r) => (
                <li key={r.key} className={`lvl-${r.level}`}>
                  <span className="check-icon" aria-hidden="true">
                    {ICON[r.level]}
                  </span>
                  <b>{r.label}</b>
                  <span>{r.text}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="mms-test">
            <input
              value={testNumber}
              onChange={(e) => setTestNumber(e.target.value)}
              placeholder="시험 받을 번호 (내 다른 폰 등)"
              inputMode="tel"
            />
            <button disabled={!testNumber.trim() || !!busy || jobActive} onClick={sendTest} title={jobActive ? '보내는 중에는 시험 발송을 할 수 없습니다' : ''}>
              {busy === 'test' ? '보내는 중… (최대 2분)' : '시험 발송'}
            </button>
          </div>
          <div className="muted small">
            장문 한 통을 실제로 보내 전송 결과 코드 · 통신사 응답 · 폰 보낸 문자함 기록까지 확인합니다. 처음 장문을 보내기 전에 한 번 해 보세요.
          </div>
        </>
      )}
    </div>
  );
}
