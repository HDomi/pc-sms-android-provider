import { useEffect, useState } from 'react';
import type { AppState } from '../shared/state';
import type { InvalidLine, Recipient } from '../shared/phone';
import { bridge } from './api';
import { DevicePanel } from './components/DevicePanel';
import { NumberInput } from './components/NumberInput';
import { MessageEditor } from './components/MessageEditor';
import { SendPanel } from './components/SendPanel';
import { UpdateBadge } from './components/UpdateBadge';
import { applyTheme, loadTheme, type Theme } from './theme';

export interface Notice {
  kind: 'error' | 'info';
  text: string;
}

export function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [invalid, setInvalid] = useState<InvalidLine[]>([]);
  const [template, setTemplate] = useState('');
  const [selectedSerial, setSelectedSerial] = useState<string | null>(null);
  const [subId, setSubId] = useState<number | undefined>(undefined);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [theme, setTheme] = useState<Theme>(loadTheme);

  useEffect(() => applyTheme(theme), [theme]);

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

  return (
    <div className="app">
      <header className="topbar">
        <h1>이호원의 시스템</h1>
        <span className="sub">USB로 연결한 안드로이드 폰으로 문자 일괄 전송</span>
        <div className="pills">
          <span className={`pill ${state.adb.ok ? 'ok' : 'bad'}`} title={state.adb.path}>
            adb {state.adb.ok ? (state.adb.version?.replace(/^Android Debug Bridge version\s*/, 'v') ?? '') : '없음'}
          </span>
          <span className={`pill ${state.bridge.listening ? 'ok' : 'bad'}`}>연결 서버 :{state.bridge.port}</span>
          <span className={`pill ${state.apk.available ? 'ok' : 'warn'}`}>
            폰 앱 {state.apk.available ? `v${state.apk.versionName ?? state.apk.versionCode ?? '?'}` : '미동봉'}
          </span>
          <UpdateBadge
            u={state.update}
            jobRunning={!!state.job && (state.job.state === 'running' || state.job.state === 'starting')}
            onNotice={setNotice}
          />
          <button
            className="theme-toggle"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            title={theme === 'dark' ? '라이트 모드로 바꿉니다' : '다크 모드로 바꿉니다'}
          >
            {theme === 'dark' ? '☀ 라이트' : '☾ 다크'}
          </button>
        </div>
      </header>

      {notice && (
        <div className={`notice ${notice.kind}`} onClick={() => setNotice(null)}>
          {notice.text}
        </div>
      )}

      <main className="grid">
        <div className="col">
          <DevicePanel
            state={state}
            selectedSerial={selectedSerial}
            onSelect={setSelectedSerial}
            subId={subId}
            onSubId={setSubId}
            onNotice={setNotice}
          />
          <NumberInput
            recipients={recipients}
            invalid={invalid}
            onChange={(r, i) => (setRecipients(r), setInvalid(i))}
            onNotice={setNotice}
          />
          <MessageEditor template={template} onTemplate={setTemplate} sample={recipients[0]} />
        </div>
        <div className="col">
          <SendPanel
            job={state.job}
            device={selected}
            recipients={recipients}
            template={template}
            subId={subId}
            onNotice={setNotice}
          />
        </div>
      </main>
    </div>
  );
}
