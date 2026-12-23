import { useEffect, useState } from 'react';
import type { AppState, DeviceView, UpdateView } from '../../shared/state';
import { bridge } from '../api';
import type { Notice } from '../App';
import { BUILTIN_TEMPLATES, newTemplateId, type MessageTemplate } from '../templates';
import { INQUIRY_VARS } from '../../shared/inbox';
import type { AiSettingsView } from '../../main/ai/AiSettings';
import { checkForUpdate, installUpdate } from './UpdateBadge';
import { resetConnection } from './DevicePanel';

interface Props {
  state: AppState;
  jobRunning: boolean;
  userTemplates: MessageTemplate[];
  onUserTemplates: (list: MessageTemplate[]) => void;
  onClose: () => void;
  onNotice: (n: Notice) => void;
}

/** 전체 화면을 어둡게 덮고 그 위에 띄우는 설정 창. 바깥을 누르거나 Esc 로 닫는다. */
export function SettingsModal({ state, jobRunning, userTemplates, onUserTemplates, onClose, onNotice }: Props) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-dim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="설정">
        <div className="modal-head">
          <h2>설정</h2>
          <button className="icon-btn" onClick={onClose} aria-label="닫기" title="닫기 (Esc)">
            ✕
          </button>
        </div>
        <div className="modal-body">
          <TemplateSection userTemplates={userTemplates} onUserTemplates={onUserTemplates} />
          <AiSection onNotice={onNotice} />
          <UpdateSection u={state.update} jobRunning={jobRunning} onNotice={onNotice} />
          <PhoneAppSection state={state} jobRunning={jobRunning} onNotice={onNotice} />
          <InfoSection state={state} />
        </div>
      </div>
    </div>
  );
}

function TemplateSection({ userTemplates, onUserTemplates }: { userTemplates: MessageTemplate[]; onUserTemplates: (list: MessageTemplate[]) => void }) {
  // editing: null = 새로 추가, id = 그 템플릿 수정 중
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [body, setBody] = useState('');

  const reset = () => (setEditing(null), setName(''), setBody(''));
  const startEdit = (t: MessageTemplate) => (setEditing(t.id), setName(t.name), setBody(t.body));
  const canSave = name.trim().length > 0 && body.trim().length > 0;

  const save = () => {
    if (!canSave) return;
    const n = name.trim();
    if (editing) onUserTemplates(userTemplates.map((t) => (t.id === editing ? { ...t, name: n, body } : t)));
    else onUserTemplates([...userTemplates, { id: newTemplateId(), name: n, body }]);
    reset();
  };
  const remove = (t: MessageTemplate) => {
    if (!window.confirm(`"${t.name}" 템플릿을 삭제할까요?`)) return;
    onUserTemplates(userTemplates.filter((x) => x.id !== t.id));
    if (editing === t.id) reset();
  };

  return (
    <section className="settings-section">
      <h3>문자 템플릿</h3>
      <p className="muted small">
        문자 내용의 "템플릿"에서 고르면 적용됩니다. 기본 템플릿은 수정 · 삭제할 수 없습니다. 이 PC에 저장되어 앱을 업데이트해도 남습니다.
        <br />
        "받은 문자 정리"의 답장에서는 {INQUIRY_VARS.join(' ')} 가 AI 가 정리한 값으로 채워집니다. {'{예매내역}'} 은 회차마다 한 줄(예: 1/13(수) 19:30 VIP석 3매, R석 2매), 나머지는 첫 회차 기준이고 {'{이름}'} 은 폰에 저장된 이름입니다.
      </p>
      <ul className="template-list">
        {[...BUILTIN_TEMPLATES, ...userTemplates].map((t) => (
          <li key={t.id} className={editing === t.id ? 'editing' : ''}>
            <div className="template-text">
              <div className="template-name">
                {t.name}
                {t.builtin && <span className="pill">기본</span>}
              </div>
              <div className="template-body muted small">{t.body}</div>
            </div>
            {!t.builtin && (
              <div className="template-actions">
                <button className="small-btn" onClick={() => startEdit(t)}>
                  수정
                </button>
                <button className="small-btn danger" onClick={() => remove(t)}>
                  삭제
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>

      <div className="template-form">
        <div className="strong small">{editing ? '템플릿 수정' : '새 템플릿'}</div>
        <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="이름 (예: 배송 안내)" maxLength={40} />
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder={'문자 내용. {이름} 은 받는 사람 이름으로 바뀝니다.\n답장용 예) {이름}님 예매 확인되었습니다.\n{예매내역}'}
          rows={4}
        />
        <div className="template-form-actions">
          {editing && <button onClick={reset}>취소</button>}
          <button className="primary" onClick={save} disabled={!canSave}>
            {editing ? '저장' : '추가'}
          </button>
        </div>
      </div>
    </section>
  );
}

function AiSection({ onNotice }: { onNotice: (n: Notice) => void }) {
  const [view, setView] = useState<AiSettingsView | null>(null);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    void bridge()
      .getAiSettings()
      .then((r) => {
        if (!r.ok) return;
        setView(r.value);
      });
  }, []);

  const save = async (change: { apiKey?: string }, okText: string) => {
    setBusy(true);
    const r = await bridge().setAiSettings(change);
    setBusy(false);
    if (!r.ok) return onNotice({ kind: 'error', text: r.error });
    setView(r.value);
    setKey('');
    setChecked(null);
    onNotice({ kind: 'info', text: okText });
  };

  const check = async () => {
    setBusy(true);
    const r = await bridge().checkAiKey();
    setBusy(false);
    if (!r.ok) return setChecked({ ok: false, text: r.error });
    setChecked(
      r.value.available
        ? { ok: true, text: `키가 정상입니다. ${r.value.model} 을 쓸 수 있습니다.` }
        : { ok: false, text: `키는 맞지만 이 키로는 ${r.value.model} 을 쓸 수 없습니다. AI Studio 에서 새 키를 만들어 보세요.` },
    );
  };

  return (
    <section className="settings-section">
      <h3>AI 정리 (Google Gemini)</h3>
      <p className="muted small">
        "받은 문자 정리"에서 문자를 회차 · 등급 · 매수로 압축 정리할 때 씁니다.{' '}
        <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">
          Google AI Studio
        </a>{' '}
        에서 무료 API 키를 만들어 붙여 넣으세요. 키는 이 PC에만 암호화해 저장합니다. 무료 키는 보낸 문자 내용이 Google 제품 개선에 쓰일 수 있습니다 (전화번호는 보내지 않음).
      </p>
      <div className="settings-row">
        <div>
          <div>API 키</div>
          <div className="muted small">
            {view?.hasKey ? `저장됨 (…${view.keyHint})${view.encrypted ? '' : ' · 이 PC는 암호화를 못 써서 그대로 저장됨'}` : '없음'}
          </div>
        </div>
        <div className="settings-actions">
          {view?.hasKey && (
            <>
              <button onClick={() => void check()} disabled={busy}>
                키 확인
              </button>
              <button className="danger" onClick={() => window.confirm('저장한 API 키를 지울까요?') && void save({ apiKey: '' }, 'API 키를 지웠습니다')} disabled={busy}>
                지우기
              </button>
            </>
          )}
        </div>
      </div>
      {checked && <div className={`callout small ${checked.ok ? 'ok' : 'error'}`}>{checked.text}</div>}
      <div className="ai-form">
        <input
          type="password"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder={view?.hasKey ? '새 키로 바꾸려면 붙여 넣기' : 'AIza… 로 시작하는 키 붙여 넣기'}
          autoComplete="off"
          spellCheck={false}
        />
        <button className="primary" disabled={!key.trim() || busy} onClick={() => void save({ apiKey: key }, 'API 키를 저장했습니다')}>
          저장
        </button>
      </div>
      <p className="muted small">
        모델: <b className="mono">{view?.model ?? 'gemini-3.1-flash-lite'}</b> (고정). 가장 싼 Flash-Lite 로, 정리 한 번에 1초 안팎이 걸립니다. 서버가 붐비면 같은 모델로 한 번 더 시도합니다.
      </p>
    </section>
  );
}

const UPDATE_TEXT: Record<UpdateView['status'], string> = {
  idle: '확인 전',
  checking: '확인 중…',
  latest: '최신 버전입니다',
  available: '새 버전을 받는 중',
  downloading: '새 버전을 받는 중',
  ready: '새 버전을 설치할 수 있습니다',
  error: '확인 실패',
};

function UpdateSection({ u, jobRunning, onNotice }: { u: UpdateView; jobRunning: boolean; onNotice: (n: Notice) => void }) {
  const busy = u.status === 'checking' || u.status === 'available' || u.status === 'downloading';
  let status = u.mode === 'off' ? '개발 실행이라 업데이트를 확인하지 않습니다' : UPDATE_TEXT[u.status];
  if (u.mode !== 'off' && (u.status === 'available' || u.status === 'downloading')) status += ` (v${u.latest} · ${u.progress ?? 0}%)`;
  if (u.mode !== 'off' && u.status === 'ready') status += ` (v${u.latest})`;

  return (
    <section className="settings-section">
      <h3>업데이트</h3>
      <div className="settings-row">
        <div>
          <div>
            현재 버전 <b>v{u.current}</b>
          </div>
          <div className={`small ${u.status === 'error' ? 'bad-text' : 'muted'}`}>
            {status}
            {u.status === 'error' && u.error ? ` · ${u.error}` : ''}
          </div>
        </div>
        <div className="settings-actions">
          <button onClick={() => void checkForUpdate(onNotice)} disabled={u.mode === 'off' || busy}>
            업데이트 확인
          </button>
          {u.mode !== 'off' && u.status === 'ready' && (
            <button className="primary" onClick={() => void installUpdate(u, jobRunning, onNotice)}>
              {u.mode === 'auto' ? `v${u.latest} 업데이트` : `v${u.latest} 설치 파일 열기`}
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

function PhoneAppSection({ state, jobRunning, onNotice }: { state: AppState; jobRunning: boolean; onNotice: (n: Notice) => void }) {
  const phones = state.devices.filter((d) => d.adbState === 'device');
  const bundled = state.apk.available ? `v${state.apk.versionName ?? state.apk.versionCode ?? '?'}` : null;

  const reinstall = async (d: DeviceView) => {
    if (!window.confirm(`${deviceName(d)}에 폰 앱을 다시 설치합니다.\n\n설치하는 동안 연결이 잠시 끊깁니다.`)) return;
    const r = await bridge().reprovision(d.serial, true);
    if (!r.ok) onNotice({ kind: 'error', text: r.error });
    else onNotice({ kind: 'info', text: '폰 앱을 다시 설치합니다. 폰에 확인 창이 뜨면 허용을 눌러 주세요' });
  };

  const disabledReason = !bundled ? 'PC 앱에 폰 앱 설치 파일이 없습니다' : jobRunning ? '문자를 보내는 중에는 다시 설치할 수 없습니다' : undefined;

  return (
    <section className="settings-section">
      <h3>폰 앱</h3>
      <div className="settings-row">
        <div>
          <div>연결 초기화</div>
          <div className="muted small">폰이 안 잡히거나 오프라인 · 연결 끊김이 풀리지 않으면, 연결을 모두 끊고 adb 를 다시 띄워 처음부터 연결합니다.</div>
        </div>
        <div className="settings-actions">
          <button onClick={() => void resetConnection(state, onNotice)} disabled={jobRunning || !!state.adb.resetting} title={jobRunning ? '문자를 보내는 중에는 초기화할 수 없습니다' : undefined}>
            {state.adb.resetting ? '초기화 중…' : '연결 초기화'}
          </button>
        </div>
      </div>
      <p className="muted small">폰 앱이 이상하게 동작하면 다시 설치해 보세요. 설치할 버전: {bundled ?? '없음'}</p>
      {phones.length === 0 ? (
        <div className="muted small">USB로 연결된 폰이 없습니다.</div>
      ) : (
        phones.map((d) => (
          <div key={d.serial} className="settings-row">
            <div>
              <div>{deviceName(d)}</div>
              <div className="muted small">
                {d.info ? `설치된 앱 v${d.info.appVersionName}` : d.steps.install.detail ?? '앱 상태 확인 중'}
              </div>
            </div>
            <div className="settings-actions">
              <button onClick={() => void reinstall(d)} disabled={!!disabledReason || d.steps.install.status === 'running'} title={disabledReason}>
                {d.steps.install.status === 'running' ? '설치 중…' : '폰 앱 다시 설치'}
              </button>
            </div>
          </div>
        ))
      )}
    </section>
  );
}

function InfoSection({ state }: { state: AppState }) {
  const adbVersion = state.adb.version?.match(/version\s*([\d.]+)/i)?.[1];
  return (
    <section className="settings-section">
      <h3>정보</h3>
      <dl className="info-grid small">
        <dt>PC 앱</dt>
        <dd>v{state.update.current}</dd>
        <dt>adb</dt>
        <dd>
          {state.adb.ok ? `v${adbVersion ?? '?'}` : '실행 실패'} · <span className="mono">{state.adb.path}</span>
        </dd>
        <dt>연결 서버</dt>
        <dd>
          포트 {state.bridge.port} · {state.bridge.listening ? '동작 중' : state.bridge.error ?? '멈춤'}
        </dd>
      </dl>
    </section>
  );
}

function deviceName(d: DeviceView): string {
  return d.info ? `${d.info.manufacturer} ${d.info.model}` : d.model ?? d.serial;
}
