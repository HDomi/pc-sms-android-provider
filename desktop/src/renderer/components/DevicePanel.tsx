import type { AppState, DeviceView, StepStatus } from '../../shared/state';
import { STEP_LABELS, STEP_ORDER } from '../../shared/state';
import { bridge } from '../api';
import type { Notice } from '../App';

const ICON: Record<StepStatus, string> = { pending: '○', running: '◌', ok: '●', warn: '▲', error: '✕' };

/**
 * "연결 초기화": 폰 연결을 모두 끊고 adb 를 다시 띄워 처음부터 준비한다.
 * 다른 프로그램의 adb 가 떠 있으면 그것도 끌지 따로 묻는다 (그 프로그램의 폰 연결이 끊기므로).
 */
export async function resetConnection(state: AppState, onNotice: (n: Notice) => void): Promise<void> {
  if (!window.confirm('폰 연결을 모두 끊고 처음부터 다시 연결합니다.\n\n폰이 안 잡히거나 오프라인 · 연결 끊김이 풀리지 않을 때 쓰세요.')) return;
  const killOthers =
    !!state.adb.otherServer &&
    window.confirm(
      `다른 프로그램의 adb 도 끌까요?\n${state.adb.otherServerDetail ?? ''}\n\n윈도우에서는 adb 가 둘 이상 돌면 폰을 서로 잡으려 해 오프라인이 됩니다. 에뮬레이터 · 안드로이드 스튜디오 · 미러링 프로그램의 폰 연결은 끊깁니다.`,
    );
  const r = await bridge().resetConnection(killOthers);
  if (!r.ok) onNotice({ kind: 'error', text: r.error });
  else onNotice({ kind: 'info', text: '연결을 초기화했습니다. 폰을 다시 찾는 중입니다' });
}

function ResetButton({ state, onNotice, label = '연결 초기화' }: { state: AppState; onNotice: (n: Notice) => void; label?: string }) {
  return (
    <button className="small-btn" disabled={!!state.adb.resetting} onClick={(e) => (e.stopPropagation(), void resetConnection(state, onNotice))}>
      {state.adb.resetting ? '초기화 중…' : label}
    </button>
  );
}

interface Props {
  state: AppState;
  selectedSerial: string | null;
  onSelect: (serial: string) => void;
  subId: number | undefined;
  onSubId: (id: number) => void;
  onNotice: (n: Notice) => void;
  onShowDiag: (serial: string) => void;
}

export function DevicePanel({ state, selectedSerial, onSelect, subId, onSubId, onNotice, onShowDiag }: Props) {
  const isWin = state.platform === 'win32';
  const anyConnected = state.devices.some((d) => d.connected);
  // USB 로는 연결됐는데 폰 앱이 없거나 설치에 실패한 폰
  const needsInstall = state.devices.find((d) => d.adbState === 'device' && d.steps.install.status === 'error');
  const reinstall = async (serial: string) => {
    const r = await bridge().reprovision(serial);
    if (!r.ok) onNotice({ kind: 'error', text: r.error });
  };
  return (
    <section className="panel">
      <h2>
        <span className="num">1</span> 폰 연결
        {(needsInstall || anyConnected) && (
          <span className="actions">
            {needsInstall ? (
              <button
                className="pill bad pill-btn"
                onClick={() => void reinstall(needsInstall.serial)}
                title={`${needsInstall.steps.install.detail ?? ''}\n누르면 폰 앱을 다시 설치합니다`}
              >
                앱 다시 설치
              </button>
            ) : (
              <span className="pill ok">연결됨</span>
            )}
          </span>
        )}
      </h2>

      {!state.adb.ok && (
        <div className="callout error">
          adb를 실행할 수 없습니다. {state.adb.error}
          <div className="muted small">경로: {state.adb.path}</div>
          <div className="offline-actions">
            <ResetButton state={state} onNotice={onNotice} label="다시 시도" />
          </div>
        </div>
      )}
      {state.bridge.error && <div className="callout error">{state.bridge.error}</div>}

      {state.adb.ok && state.devices.length === 0 && (
        <div className="empty">
          <p className="strong">USB 디버깅을 켠 안드로이드 폰을 케이블로 연결하세요.</p>
          <ol className="howto">
            <li>폰 설정 → 휴대전화 정보 → 소프트웨어 정보 → <b>빌드번호</b>를 7번 누르기</li>
            <li>설정 → 개발자 옵션 → <b>USB 디버깅</b> 켜기</li>
            <li>케이블 연결 후 폰에 뜨는 "USB 디버깅을 허용하시겠습니까?"에서 <b>허용</b></li>
          </ol>
          {isWin && (
            <p className="muted small">
              폰을 꽂아도 여기 안 나오면 USB 드라이버가 필요합니다 (삼성: Samsung USB Driver, 픽셀: Google USB Driver).
            </p>
          )}
          {state.adb.otherServer && (
            <p className="small bad-text">다른 프로그램의 adb가 돌고 있어 폰을 가로챌 수 있습니다: {state.adb.otherServerDetail}</p>
          )}
          <div className="offline-actions">
            <span className="muted small">드라이버도 있고 허용도 눌렀는데 안 나오면</span>
            <ResetButton state={state} onNotice={onNotice} />
          </div>
        </div>
      )}

      {state.devices.map((d) => (
        <DeviceCard
          key={d.serial}
          d={d}
          selected={d.serial === selectedSerial}
          onSelect={() => onSelect(d.serial)}
          otherAdb={!!state.adb.otherServer}
          state={state}
          onShowDiag={() => onShowDiag(d.serial)}
          subId={subId}
          onSubId={onSubId}
          onNotice={onNotice}
        />
      ))}
    </section>
  );
}

function DeviceCard({
  d,
  selected,
  onSelect,
  otherAdb,
  state,
  onShowDiag,
  subId,
  onSubId,
  onNotice,
}: {
  d: DeviceView;
  selected: boolean;
  onSelect: () => void;
  otherAdb: boolean;
  state: AppState;
  onShowDiag: () => void;
  subId: number | undefined;
  onSubId: (id: number) => void;
  onNotice: (n: Notice) => void;
}) {
  const name = d.info ? `${d.info.manufacturer} ${d.info.model}` : d.model ?? d.serial;
  const hasError = STEP_ORDER.some((k) => d.steps[k].status === 'error');
  // 윈도우에서는 허용을 기다리는 동안 unauthorized ↔ offline 을 오간다. 그 offline 은 허용 문제로 안내한다.
  const needsAuth = d.adbState === 'unauthorized' || (d.adbState === 'offline' && !!d.authPending);
  const visibleSteps = d.connected
    ? STEP_ORDER.filter((k) => d.steps[k].status === 'warn' || d.steps[k].status === 'error')
    : STEP_ORDER;
  const fixOffline = async () => {
    if (otherAdb && !window.confirm('다른 프로그램의 adb 를 끄고 폰을 다시 연결합니다.\n\n에뮬레이터 · 안드로이드 스튜디오 · 미러링 프로그램 등 그 adb 를 쓰던 프로그램의 폰 연결은 끊깁니다.')) return;
    const r = await bridge().fixOffline();
    if (!r.ok) onNotice({ kind: 'error', text: r.error });
  };
  const reprovision = async () => {
    const r = await bridge().reprovision(d.serial);
    if (!r.ok) onNotice({ kind: 'error', text: r.error });
  };

  return (
    <div className={`device ${selected ? 'selected' : ''} ${d.connected ? 'connected' : ''}`} onClick={d.connected ? onSelect : undefined}>
      <div className="device-head">
        <div>
          <div className="device-name">
            {d.connected && <input type="radio" checked={selected} onChange={onSelect} aria-label="이 폰으로 보내기" />}
            {name}
          </div>
          <div className="muted small">{d.serial}</div>
        </div>
        <div className="device-badge">
          {needsAuth ? (
            <StatusChip className="warn" label="폰에서 허용 필요" onClick={onShowDiag} />
          ) : d.adbState === 'offline' ? (
            <StatusChip className="bad" label="오프라인" onClick={onShowDiag} />
          ) : d.adbState !== 'device' ? (
            <StatusChip className="bad" label={d.adbState || '확인 중'} onClick={onShowDiag} />
          ) : d.connected ? null : (
            <StatusChip className={hasError ? 'bad' : ''} label={hasError ? '준비 실패' : '준비 중'} onClick={onShowDiag} />
          )}
          <button className="link" onClick={(e) => (e.stopPropagation(), onShowDiag())} title="이 폰의 연결 로그와 진단">
            로그
          </button>
          {d.adbState === 'device' && (
            <button className="link" onClick={(e) => (e.stopPropagation(), void reprovision())}>
              다시 연결
            </button>
          )}
        </div>
      </div>

      {needsAuth && (
        <div className="callout warn">
          폰 잠금을 풀고, 화면에 뜬 "USB 디버깅을 허용하시겠습니까?"에서 <b>이 컴퓨터에서 항상 허용</b>을 체크한 뒤 허용을 눌러 주세요.
          <ol className="small">
            <li>창이 안 보이면 케이블을 뺐다 다시 꽂기</li>
            <li>그래도 안 보이면 폰 개발자 옵션 → "USB 디버깅 권한 승인 취소" → USB 디버깅 껐다 켜기 → 다시 꽂기</li>
            <li>삼성: 설정 → 보안 및 개인정보 보호 → "자동 차단" 끄기</li>
          </ol>
        </div>
      )}

      {/* 연결 완료 뒤에는 단계 설명을 숨기고, 경고 · 오류 단계만 남긴다 */}
      {d.adbState === 'offline' && !d.authPending && (
        <div className="callout error offline-help" onClick={(e) => e.stopPropagation()}>
          {otherAdb ? (
            <>
              다른 프로그램의 adb(에뮬레이터 · 안드로이드 스튜디오 · 미러링 프로그램 등)가 이 폰을 잡고 있어 연결되지 않습니다. 그 프로그램을 끄거나 아래 버튼을 눌러 주세요.
              {state.adb.otherServerDetail && <div className="muted small">{state.adb.otherServerDetail}</div>}
            </>
          ) : d.offlineGaveUp ? (
            <>
              자동으로 다시 붙여 봤지만 오프라인이 풀리지 않습니다. 아래 순서로 해 보세요.
              <ol className="small">
                <li>"연결 초기화" 누르기</li>
                <li>케이블을 뺐다 다시 꽂기 (허브 말고 PC 본체 포트 · 데이터 전송되는 케이블)</li>
                <li>폰 개발자 옵션에서 USB 디버깅 껐다 켜기</li>
                {isWinPlatform(state) && <li>PC가 절전 뒤 깨어났다면: 제어판 → 전원 옵션 → USB 선택적 일시 중단 "사용 안 함"</li>}
              </ol>
            </>
          ) : (
            <>
              폰이 오프라인 상태라 앱을 설치할 수 없습니다. 자동으로 다시 붙여 보는 중입니다. 계속 이러면 케이블을 뺐다 다시 꽂거나, 폰에서 USB 디버깅을 껐다 켜 주세요.
            </>
          )}
          <div className="offline-actions">
            <button className="small-btn" onClick={() => void fixOffline()}>
              {otherAdb ? '다른 adb 끄고 다시 연결' : '다시 연결'}
            </button>
            <ResetButton state={state} onNotice={onNotice} />
          </div>
        </div>
      )}

      {d.adbState === 'device' && visibleSteps.length > 0 && (
        <ul className="steps">
          {visibleSteps.map((k) => {
            const s = d.steps[k];
            return (
              <li key={k} className={`step ${s.status}`}>
                <span className="icon">{ICON[s.status]}</span>
                <span className="label">{STEP_LABELS[k]}</span>
                {s.detail && <span className="detail">{s.detail}</span>}
              </li>
            );
          })}
        </ul>
      )}

      {d.connected && d.sims.length > 1 && (
        <div className="sim-select" onClick={(e) => e.stopPropagation()}>
          <span>보낼 SIM</span>
          {d.sims.map((s) => (
            <label key={s.subId}>
              <input type="radio" name={`sim-${d.serial}`} checked={subId === s.subId} onChange={() => onSubId(s.subId)} />
              SIM {s.slot + 1} · {s.carrier || s.displayName}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

function isWinPlatform(state: AppState): boolean {
  return state.platform === 'win32';
}

/** 상태 칩. 누르면 진단 창(자세한 로그)을 연다. */
function StatusChip({ className, label, onClick }: { className: string; label: string; onClick: () => void }) {
  return (
    <button className={`pill pill-btn ${className}`} onClick={(e) => (e.stopPropagation(), onClick())} title="누르면 자세한 로그를 봅니다">
      {label}
    </button>
  );
}
