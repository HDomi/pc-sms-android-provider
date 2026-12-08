import { useCallback, useEffect, useState } from 'react';
import type { AppState, DeviceView, LogEntry } from '../../shared/state';
import { STEP_LABELS, STEP_ORDER } from '../../shared/state';
import { bridge } from '../api';
import type { Notice } from '../App';

interface Props {
  state: AppState;
  /** null 이면 adb · PC 전체 진단 */
  serial: string | null;
  onClose: () => void;
  onNotice: (n: Notice) => void;
}

/** adb 상태마다 무슨 뜻인지, 무엇을 해 보면 되는지 */
function explain(state: AppState, d: DeviceView | undefined): { title: string; tips: string[] } {
  if (!d) {
    if (!state.adb.ok) {
      return {
        title: 'adb 를 실행할 수 없습니다',
        tips: ['PC 앱을 다시 설치해 보세요 (adb 가 앱 안에 들어 있습니다)', '백신 · 보안 프로그램이 adb.exe 를 막고 있지 않은지 확인하세요'],
      };
    }
    return { title: 'adb · PC 상태', tips: [] };
  }
  const authTips = [
    '폰 잠금을 풀고 "USB 디버깅을 허용하시겠습니까?"에서 "이 컴퓨터에서 항상 허용"을 체크하고 허용',
    '창이 안 보이면 케이블을 뺐다 다시 꽂기',
    '그래도 안 보이면: 폰 개발자 옵션 → "USB 디버깅 권한 승인 취소" → USB 디버깅 껐다 켜기 → 다시 꽂기',
    '삼성: 설정 → 보안 및 개인정보 보호 → "자동 차단" 끄기',
    '"진단 실행"의 adb 키 지문이 폰의 허용 창 지문과 같은지, 키 파일이 있는지 확인 (키가 매번 바뀌면 "항상 허용"이 소용없습니다)',
  ];
  if (d.adbState === 'offline' && d.authPending) {
    return { title: '폰에서 USB 디버깅 허용을 기다리는 중입니다 (오프라인으로 보이는 건 허용 전이라서입니다)', tips: authTips };
  }
  switch (d.adbState) {
    case 'offline':
      return {
        title: '오프라인: USB 로 폰은 보이지만 adb 통신이 안 됩니다',
        tips: [
          '케이블을 뺐다 다시 꽂기 (허용을 누른 뒤 오프라인에 걸린 채 멈추는 경우가 가장 흔합니다)',
          '다른 데이터 케이블로, 본체 뒷면 USB 포트에 직접 꽂기 (허브 · 앞면 포트 피하기)',
          '폰: 개발자 옵션 → "USB 디버깅 권한 승인 취소" → USB 디버깅 껐다 켜기 → 다시 꽂고 허용',
          '삼성: 설정 → 보안 및 개인정보 보호 → "자동 차단" 끄기',
          state.adb.otherServer
            ? '다른 프로그램의 adb 가 돌고 있습니다 (에뮬레이터 · 안드로이드 스튜디오 · 미러링 프로그램). 그 프로그램을 끄세요'
            : '에뮬레이터 · 미러링 프로그램처럼 adb 를 쓰는 다른 프로그램이 켜져 있으면 끄기',
          '윈도우: 장치 관리자에서 "Android ADB Interface" 로 잡히는지 확인, 안 되면 제조사 USB 드라이버 다시 설치',
          '회사 PC 라면 USB 통제 · 보안 프로그램이 막고 있을 수 있습니다',
        ],
      };
    case 'unauthorized':
      return { title: '폰에서 USB 디버깅을 허용하지 않았습니다', tips: authTips };
    case 'authorizing':
    case 'connecting':
      return { title: '폰과 연결하는 중입니다', tips: ['잠시 기다려도 그대로면 케이블을 다시 꽂아 보세요'] };
    case 'device':
      return { title: 'adb 로 연결돼 있습니다', tips: [] };
    default:
      return {
        title: `adb 상태: ${d.adbState || '알 수 없음'}`,
        tips: [d.adbState.startsWith('no permissions') ? 'USB 권한 문제입니다. 케이블을 다시 꽂거나 PC 를 다시 시작해 보세요' : '폰이 일반 모드로 켜져 있는지 확인하고 케이블을 다시 꽂아 보세요'],
      };
  }
}

const LEVEL_TEXT: Record<LogEntry['level'], string> = { info: '정보', warn: '경고', error: '오류' };

function formatTime(t: number): string {
  const d = new Date(t);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

function formatLog(list: LogEntry[]): string {
  return list.map((e) => `${formatTime(e.t)} [${LEVEL_TEXT[e.level]}] ${e.msg}`).join('\n');
}

/** 오류 칩을 누르면 뜨는 진단 창: 상태 설명 · 준비 단계 · 로그 · 진단 실행 · 로그 복사 */
export function DiagnosticsModal({ state, serial, onClose, onNotice }: Props) {
  const d = serial ? state.devices.find((x) => x.serial === serial) : undefined;
  const [device, setDevice] = useState<LogEntry[]>([]);
  const [global, setGlobal] = useState<LogEntry[]>([]);
  const [diag, setDiag] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const info = explain(state, d);

  const load = useCallback(async () => {
    const r = await bridge().getLogs(serial);
    if (r.ok) {
      setDevice(r.value.device);
      setGlobal(r.value.global);
    }
  }, [serial]);

  // 열려 있는 동안 2초마다 새 로그를 받는다
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 2000);
    return () => clearInterval(timer);
  }, [load]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const run = async () => {
    setRunning(true);
    const r = await bridge().runDiagnostics(serial);
    setRunning(false);
    if (r.ok) setDiag(r.value);
    else onNotice({ kind: 'error', text: r.error });
    void load();
  };

  const reconnect = async () => {
    const r = d?.adbState === 'device' ? await bridge().reprovision(d.serial) : await bridge().fixOffline();
    if (!r.ok) onNotice({ kind: 'error', text: r.error });
    void load();
  };

  const fullText = () => {
    const parts = [
      `# 이호원의 시스템 진단 로그 (PC 앱 v${state.update.current})`,
      `상태: ${info.title}`,
      d ? `기기: ${d.serial} · adb 상태 ${d.adbState}${d.authPending ? ' (허용 대기)' : ''} · 모델 ${d.model ?? '-'}` : '',
      d ? STEP_ORDER.map((k) => `- ${STEP_LABELS[k]}: ${d.steps[k].status}${d.steps[k].detail ? ` · ${d.steps[k].detail}` : ''}`).join('\n') : '',
      `adb: ${state.adb.ok ? state.adb.version ?? '' : `실행 실패 ${state.adb.error ?? ''}`} · ${state.adb.path} · 포트 ${state.adb.serverPort}`,
      diag ? `\n## 진단 실행 결과\n${diag}` : '',
      d ? `\n## 기기 로그\n${formatLog(device) || '(없음)'}` : '',
      `\n## 전체 로그\n${formatLog(global) || '(없음)'}`,
    ];
    return parts.filter(Boolean).join('\n');
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(fullText());
      onNotice({ kind: 'info', text: '진단 로그를 복사했습니다. 메신저 등에 붙여 넣어 보내 주세요' });
    } catch {
      onNotice({ kind: 'error', text: '복사하지 못했습니다' });
    }
  };

  const title = d ? `진단 · ${d.info ? `${d.info.manufacturer} ${d.info.model}` : d.model ?? d.serial}` : '진단 · adb / PC';

  return (
    <div className="modal-dim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal modal-wide" role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="닫기" title="닫기 (Esc)">
            ✕
          </button>
        </div>
        <div className="modal-body">
          <section className="settings-section">
            <h3 className={d && d.adbState !== 'device' ? 'bad-text' : !d && !state.adb.ok ? 'bad-text' : ''}>{info.title}</h3>
            {info.tips.length > 0 && (
              <ol className="diag-tips small">
                {info.tips.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ol>
            )}
            <div className="diag-actions">
              <button onClick={() => void run()} disabled={running}>
                {running ? '진단 중…' : '진단 실행'}
              </button>
              {d && (
                <button onClick={() => void reconnect()} disabled={d.adbState === 'unauthorized'}>
                  다시 연결
                </button>
              )}
              <button className="primary" onClick={() => void copy()}>
                로그 복사
              </button>
            </div>
          </section>

          {d && (
            <section className="settings-section">
              <h3>기기 정보</h3>
              <dl className="info-grid small">
                <dt>시리얼</dt>
                <dd className="mono">{d.serial}</dd>
                <dt>adb 상태</dt>
                <dd className="mono">{d.adbState || '-'}</dd>
                <dt>모델</dt>
                <dd>{d.model ?? '아직 모름 (adb 연결이 돼야 알 수 있음)'}</dd>
                {STEP_ORDER.map((k) => (
                  <Step key={k} label={STEP_LABELS[k]} status={d.steps[k].status} detail={d.steps[k].detail} />
                ))}
              </dl>
            </section>
          )}

          {diag && (
            <section className="settings-section">
              <h3>진단 실행 결과</h3>
              <pre className="log-box">{diag}</pre>
            </section>
          )}

          {d && (
            <section className="settings-section">
              <h3>기기 로그</h3>
              <LogBox list={device} />
            </section>
          )}

          <section className="settings-section">
            <h3>adb · PC 로그</h3>
            <LogBox list={global} />
          </section>
        </div>
      </div>
    </div>
  );
}

function Step({ label, status, detail }: { label: string; status: string; detail?: string }) {
  const cls = status === 'error' ? 'bad-text' : status === 'warn' ? 'warn-text' : status === 'ok' ? 'ok-text' : 'muted';
  const text: Record<string, string> = { pending: '대기', running: '진행 중', ok: '완료', warn: '경고', error: '실패' };
  return (
    <>
      <dt>{label}</dt>
      <dd>
        <span className={cls}>{text[status] ?? status}</span>
        {detail ? ` · ${detail}` : ''}
      </dd>
    </>
  );
}

function LogBox({ list }: { list: LogEntry[] }) {
  if (list.length === 0) return <div className="muted small">아직 기록이 없습니다.</div>;
  return (
    <div className="log-box">
      {list.map((e, i) => (
        <div key={i} className={`log-line log-${e.level}`}>
          <span className="log-time">{formatTime(e.t)}</span> {e.msg}
        </div>
      ))}
    </div>
  );
}
