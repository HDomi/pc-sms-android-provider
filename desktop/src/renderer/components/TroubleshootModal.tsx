import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppState } from '../../shared/state';
import type { Finding, FixAction } from '../../shared/troubleshoot';
import { bridge } from '../api';
import type { Notice } from '../App';

interface Props {
  state: AppState;
  onClose: () => void;
  onNotice: (n: Notice) => void;
  /** 자세한 로그 창 열기 */
  onShowLogs: () => void;
}

/** 버튼을 누른 뒤 결과가 화면에 반영될 때까지 기다리는 시간 */
const SETTLE_MS: Partial<Record<FixAction['kind'], number>> = { reset: 5000, resetKillOthers: 5000, fixOffline: 4000, reprovision: 4000, reinstall: 4000, openPhoneApp: 1500 };

const ICON: Record<Finding['level'], string> = { error: '✕', warn: '!', info: 'i' };

/** 상태가 바뀌면(폰을 꽂거나 허용을 누르면) 저절로 다시 진단하기 위한 요약 */
function signature(s: AppState): string {
  return JSON.stringify([
    s.adb.ok,
    s.adb.otherServer,
    s.adb.resetting,
    s.bridge.listening,
    s.devices.map((d) => [d.serial, d.adbState, d.authPending, d.offlineGaveUp, d.connected, d.permissions?.sendSms, Object.values(d.steps).map((x) => x.status)]),
  ]);
}

/**
 * 연결 문제 해결 창. adb 를 모르는 사람도 쓸 수 있게: 진단 → 쉬운 말의 문제 → 버튼 하나로 해결 → 저절로 다시 확인.
 * 문제가 여러 개면 위에서부터 하나씩 풀게 첫 문제만 강조한다.
 */
export function TroubleshootModal({ state, onClose, onNotice, onShowLogs }: Props) {
  const [findings, setFindings] = useState<Finding[] | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const busyRef = useRef(false);

  const diagnose = useCallback(async () => {
    setChecking(true);
    const r = await bridge().diagnose();
    setChecking(false);
    if (r.ok) setFindings(r.value);
    else onNotice({ kind: 'error', text: r.error });
    return r.ok ? r.value : null;
  }, [onNotice]);

  useEffect(() => {
    void diagnose();
  }, [diagnose]);

  // 폰을 꽂거나 폰에서 허용을 누르면 상태가 바뀐다 → 잠시 뒤 저절로 다시 진단
  const sig = signature(state);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (busyRef.current) return;
    const t = setTimeout(
      () =>
        void diagnose().then((next) => {
          // 저절로 풀렸으면(폰을 다시 꽂는 등) 남아 있던 "아직 그대로입니다"를 바꿔 준다
          if (next && next.every((x) => x.level === 'info')) setResult((prev) => (prev ? { ok: true, text: '해결됐습니다' } : prev));
        }),
      1200,
    );
    return () => clearTimeout(t);
  }, [sig, diagnose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const fix = async (f: Finding) => {
    const a = f.action;
    if (!a) return;
    if (a.confirm && !window.confirm(a.confirm)) return;
    setBusy(f.id);
    busyRef.current = true;
    setResult(null);
    const r = await bridge().applyFix(a);
    if (!r.ok) {
      busyRef.current = false;
      setBusy(null);
      setResult({ ok: false, text: r.error });
      return;
    }
    if (a.kind === 'openUrl') {
      busyRef.current = false;
      setBusy(null);
      setResult({ ok: true, text: '브라우저에서 페이지를 열었습니다. 설치가 끝나면 케이블을 다시 꽂고 "다시 확인"을 눌러 주세요' });
      return;
    }
    await new Promise((res) => setTimeout(res, SETTLE_MS[a.kind] ?? 300));
    const after = await diagnose();
    busyRef.current = false;
    setBusy(null);
    if (!after) return;
    const still = after.some((x) => x.id === f.id);
    setResult(
      after.every((x) => x.level === 'info')
        ? { ok: true, text: '해결됐습니다' }
        : still
          ? { ok: false, text: f.todo?.length ? '아직 그대로입니다. 위의 "직접 할 일"을 해 본 뒤 다시 눌러 주세요' : '아직 그대로입니다. 잠시 뒤 다시 눌러 보세요' }
          : { ok: true, text: `"${f.title}" 문제는 해결됐습니다. 남은 문제를 이어서 해결해 주세요` },
    );
  };

  const ready = state.devices.some((d) => d.connected);
  const errors = findings?.filter((f) => f.level !== 'info') ?? [];

  return (
    <div className="modal-dim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal modal-wide" role="dialog" aria-modal="true" aria-label="연결 문제 해결">
        <div className="modal-head">
          <h2>연결 문제 해결</h2>
          <button className="icon-btn" onClick={onClose} aria-label="닫기" title="닫기 (Esc)">
            ✕
          </button>
        </div>
        <div className="modal-body">
          {findings === null ? (
            <div className="fix-summary">PC와 폰 상태를 확인하는 중…</div>
          ) : findings.length === 0 ? (
            <div className="fix-summary ok">
              <span className="fix-big">✓</span>
              <div>
                <div className="strong">문제가 없습니다</div>
                <div className="muted small">{ready ? '폰이 연결돼 있고 문자를 보낼 수 있습니다.' : '폰 연결을 준비하는 중입니다.'}</div>
              </div>
            </div>
          ) : (
            <div className={`fix-summary ${errors.length ? 'bad' : ''}`}>
              {errors.length ? `해결할 문제가 ${errors.length}개 있습니다. 위에서부터 하나씩 버튼을 눌러 주세요.` : '참고할 내용이 있습니다.'}
              {checking && <span className="muted small"> · 다시 확인하는 중…</span>}
            </div>
          )}

          {result && <div className={`callout ${result.ok ? 'ok' : 'error'}`}>{result.text}</div>}

          {findings?.map((f, i) => {
            const main = i === 0 && f.level !== 'info';
            return (
              <section key={f.id} className={`fix-card ${f.level} ${main ? 'main' : ''}`}>
                <div className="fix-head">
                  <span className={`fix-icon ${f.level}`}>{ICON[f.level]}</span>
                  <div className="fix-title">{f.title}</div>
                </div>
                <p className="fix-why">{f.why}</p>
                {f.todo && f.todo.length > 0 && (
                  <div className="fix-todo">
                    <div className="small strong">직접 할 일</div>
                    <ol className="small">
                      {f.todo.map((t) => (
                        <li key={t}>{t}</li>
                      ))}
                    </ol>
                  </div>
                )}
                {f.action && (
                  <div className="fix-actions">
                    <button className={main ? 'primary' : ''} disabled={!!busy} onClick={() => void fix(f)}>
                      {busy === f.id ? '해결하는 중…' : f.action.label}
                    </button>
                  </div>
                )}
              </section>
            );
          })}

          <div className="fix-footer">
            <button onClick={() => (setResult(null), void diagnose())} disabled={checking || !!busy}>
              {checking ? '확인 중…' : '다시 확인'}
            </button>
            <span className="muted small">그래도 안 되면</span>
            <button className="link" onClick={onShowLogs}>
              자세한 로그 보기 · 복사해서 보내기
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
