import { useCallback, useEffect, useState } from 'react';
import type { AppState } from '../shared/state';
import type { InvalidLine, Recipient } from '../shared/phone';
import { bridge } from './api';
import { DevicePanel } from './components/DevicePanel';
import { NumberInput } from './components/NumberInput';
import { MessageEditor } from './components/MessageEditor';
import { SendPanel } from './components/SendPanel';
import { UpdateBadge } from './components/UpdateBadge';
import { SettingsModal } from './components/SettingsModal';
import { DiagnosticsModal } from './components/DiagnosticsModal';
import { TroubleshootModal } from './components/TroubleshootModal';
import { SplitHandle } from './components/SplitHandle';
import { InboxModal, useInbox } from './components/InboxModal';
import { SeatTab } from './seat/SeatTab';
import { applyTheme, loadTheme, type Theme } from './theme';
import { BUILTIN_TEMPLATES, loadUserTemplates, saveUserTemplates, type MessageTemplate } from './templates';

export interface Notice {
  kind: 'error' | 'info';
  text: string;
}

/** 오른쪽 전송 칸의 폭 (화면 안쪽 폭 대비). 기본 1/3, 가운데 핸들로 바꾸면 저장한다 */
const SEND_RATIO_KEY = 'layout.sendRatio.v1';
const SEND_RATIO_DEFAULT = 1 / 3;
const SEND_RATIO_MIN = 0.22;
const SEND_RATIO_MAX = 0.6;
function loadSendRatio(): number {
  const v = Number(localStorage.getItem(SEND_RATIO_KEY));
  return v >= SEND_RATIO_MIN && v <= SEND_RATIO_MAX ? v : SEND_RATIO_DEFAULT;
}

export function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [invalid, setInvalid] = useState<InvalidLine[]>([]);
  const [template, setTemplate] = useState('');
  const [subject, setSubject] = useState('');
  const [selectedSerial, setSelectedSerial] = useState<string | null>(null);
  const [subId, setSubId] = useState<number | undefined>(undefined);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [theme, setTheme] = useState<Theme>(loadTheme);
  const [sendRatio, setSendRatio] = useState(loadSendRatio);
  const saveSendRatio = useCallback((r: number) => localStorage.setItem(SEND_RATIO_KEY, String(r)), []);

  useEffect(() => applyTheme(theme), [theme]);
  const [tab, setTab] = useState<'sms' | 'seat'>('sms');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  // 진단 창: undefined = 닫힘, null = adb · PC 전체, 문자열 = 그 폰
  const [diagSerial, setDiagSerial] = useState<string | null | undefined>(undefined);
  const closeDiag = useCallback(() => setDiagSerial(undefined), []);
  const [troubleOpen, setTroubleOpen] = useState(false);
  const openTrouble = useCallback(() => setTroubleOpen(true), []);
  const closeTrouble = useCallback(() => setTroubleOpen(false), []);
  const [inboxOpen, setInboxOpen] = useState(false);
  const closeInbox = useCallback(() => setInboxOpen(false), []);
  const inbox = useInbox();
  const [userTemplates, setUserTemplates] = useState<MessageTemplate[]>(loadUserTemplates);
  const changeUserTemplates = (list: MessageTemplate[]) => (setUserTemplates(list), saveUserTemplates(list));

  useEffect(() => {
    void bridge().getState().then(setState);
    return bridge().onState(setState);
  }, []);

  // 연결된 폰이 하나뿐이면 자동 선택, 선택한 폰이 빠지면 해제
  useEffect(() => {
    if (!state) return;
    const connected = state.devices.filter((d) => d.connected);
    if (selectedSerial && !state.devices.some((d) => d.serial === selectedSerial)) setSelectedSerial(null);
    if (!selectedSerial && connected.length > 0) setSelectedSerial(connected[0].serial);
  }, [state, selectedSerial]);

  const selected = state?.devices.find((d) => d.serial === selectedSerial) ?? null;

  // SIM 이 여러 개면 첫 번째를 기본으로
  useEffect(() => {
    const sims = selected?.sims ?? [];
    if (sims.length <= 1) setSubId(undefined);
    else if (subId === undefined || !sims.some((s) => s.subId === subId)) setSubId(sims[0].subId);
  }, [selected, subId]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), notice.kind === 'error' ? 8000 : 4000);
    return () => clearTimeout(t);
  }, [notice]);

  if (!state) return <div className="loading">불러오는 중…</div>;

  const jobRunning = !!state.job && (state.job.state === 'running' || state.job.state === 'starting');

  return (
    <div className="app">
      <header className="topbar">
        <h1>이호원의 시스템</h1>
        <nav className="app-tabs" aria-label="기능">
          <button aria-current={tab === 'sms'} onClick={() => setTab('sms')} title="USB로 연결한 안드로이드 폰으로 문자 일괄 전송">
            문자
            {tab !== 'sms' && <JobBadge state={state} />}
          </button>
          <button aria-current={tab === 'seat'} onClick={() => setTab('seat')} title="좌석 캡처에 체크해서 보고용 이미지로 저장">
            좌석 이미지
          </button>
        </nav>
        <div className="pills">
          {tab === 'sms' && (
            <>
              <button
                className={`pill pill-btn ${state.adb.ok ? 'ok' : 'bad'}`}
                title={`${state.adb.path}\n누르면 adb 진단 로그를 봅니다`}
                onClick={() => setDiagSerial(null)}
              >
                adb{state.adb.ok ? '' : ' 없음'}
              </button>
              <span className={`pill ${state.apk.available ? 'ok' : 'warn'}`}>
                폰 앱 {state.apk.available ? `v${state.apk.versionName ?? state.apk.versionCode ?? '?'}` : '미동봉'}
              </span>
            </>
          )}
          <UpdateBadge
            u={state.update}
            jobRunning={jobRunning}
            onNotice={setNotice}
          />
          <button
            className="theme-toggle"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            title={theme === 'dark' ? '라이트 모드로 바꿉니다' : '다크 모드로 바꿉니다'}
            aria-label={theme === 'dark' ? '라이트 모드로 전환' : '다크 모드로 전환'}
          >
            {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
          </button>
          {tab === 'sms' && (
            <>
              <button
                className="header-btn"
                onClick={() => setInboxOpen(true)}
                title="폰의 받은 문자(안 읽은 · 읽은 · 모든)를 AI 로 압축 정리하고 템플릿으로 답장합니다"
              >
                받은 문자 정리
              </button>
              <button
                className={`header-btn ${hasTrouble(state) ? 'trouble' : ''}`}
                onClick={openTrouble}
                title="폰이 안 잡히거나 연결이 안 될 때 원인을 찾아 버튼 하나로 고칩니다"
              >
                {hasTrouble(state) ? '⚠ ' : ''}문제 해결
              </button>
            </>
          )}
          <button className="header-btn" onClick={() => setSettingsOpen(true)} title="템플릿 편집 · 업데이트 확인 · 폰 앱 다시 설치">
            <GearIcon /> 설정
          </button>
        </div>
      </header>

      {notice && (
        <div className={`notice ${notice.kind}`} onClick={() => setNotice(null)}>
          {notice.text}
        </div>
      )}

      {/* 탭을 옮겨도 입력하던 내용이 남도록 두 화면 모두 띄워 두고 숨기기만 한다 */}
      <main className="grid" hidden={tab !== 'sms'} style={{ '--send-w': `${(sendRatio * 100).toFixed(2)}%` } as React.CSSProperties}>
        <div className="col">
          <DevicePanel
            state={state}
            selectedSerial={selectedSerial}
            onSelect={setSelectedSerial}
            subId={subId}
            onSubId={setSubId}
            onNotice={setNotice}
            onShowDiag={setDiagSerial}
            onTroubleshoot={openTrouble}
          />
          <NumberInput
            recipients={recipients}
            invalid={invalid}
            onChange={(r, i) => (setRecipients(r), setInvalid(i))}
            onNotice={setNotice}
            device={selected}
          />
          <MessageEditor
            template={template}
            onTemplate={setTemplate}
            sample={recipients[0]}
            templates={[...BUILTIN_TEMPLATES, ...userTemplates]}
            onManageTemplates={() => setSettingsOpen(true)}
            subject={subject}
            onSubject={setSubject}
            onNotice={setNotice}
            recipients={recipients}
            onRecipients={(r) => (setRecipients(r), setInvalid([]))}
          />
        </div>
        <SplitHandle
          ratio={sendRatio}
          onRatio={setSendRatio}
          onCommit={saveSendRatio}
          min={SEND_RATIO_MIN}
          max={SEND_RATIO_MAX}
          initial={SEND_RATIO_DEFAULT}
        />
        <div className="col">
          <SendPanel
            job={state.job}
            device={selected}
            recipients={recipients}
            template={template}
            subject={subject}
            subId={subId}
            onNotice={setNotice}
          />
        </div>
      </main>
      <main className="seat-main" hidden={tab !== 'seat'}>
        <SeatTab active={tab === 'seat'} onNotice={setNotice} />
      </main>

      {diagSerial !== undefined && <DiagnosticsModal state={state} serial={diagSerial} onClose={closeDiag} onNotice={setNotice} />}

      {troubleOpen && (
        <TroubleshootModal state={state} onClose={closeTrouble} onNotice={setNotice} onShowLogs={() => (setTroubleOpen(false), setDiagSerial(state.devices[0]?.serial ?? null))} />
      )}
      {inboxOpen && (
        <InboxModal
          store={inbox}
          device={selected}
          subId={subId}
          jobActive={!!state.job && ['starting', 'running', 'paused'].includes(state.job.state)}
          templates={[...BUILTIN_TEMPLATES, ...userTemplates]}
          onOpenSettings={() => setSettingsOpen(true)}
          onClose={closeInbox}
          covered={settingsOpen}
          onNotice={setNotice}
        />
      )}
      {settingsOpen && (
        <SettingsModal
          state={state}
          jobRunning={jobRunning}
          userTemplates={userTemplates}
          onUserTemplates={changeUserTemplates}
          onClose={closeSettings}
          onNotice={setNotice}
        />
      )}
    </div>
  );
}

/** 다른 탭을 보는 동안 문자 탭에 붙는 전송 상태 */
function JobBadge({ state }: { state: AppState }) {
  const job = state.job;
  if (!job || !['starting', 'running', 'paused'].includes(job.state)) return null;
  const { total, pending } = job.counts;
  return (
    <span className={`pill state-${job.state}`}>
      {job.state === 'paused' ? '일시정지' : '보내는 중'} {total - pending}/{total}
    </span>
  );
}

/** 연결에 문제가 있어 보이면 "문제 해결" 버튼을 빨갛게 */
function hasTrouble(s: AppState): boolean {
  if (!s.adb.ok || s.bridge.error || s.devices.length === 0) return true;
  return s.devices.every((d) => !d.connected) && s.devices.some((d) => d.adbState !== 'device' || Object.values(d.steps).some((x) => x.status === 'error'));
}

function SunIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
    </svg>
  );
}

function GearIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  );
}
