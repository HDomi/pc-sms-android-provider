import { useEffect, useState } from 'react';
import type { AppState, DeviceView, UpdateView } from '../../shared/state';
import { bridge } from '../api';
import type { Notice } from '../App';
import { BUILTIN_TEMPLATES, newTemplateId, type MessageTemplate } from '../templates';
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
      <p className="muted small">문자 내용의 "템플릿"에서 고르면 적용됩니다. 기본 템플릿은 수정 · 삭제할 수 없습니다. 이 PC에 저장되어 앱을 업데이트해도 남습니다.</p>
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
        <textarea value={body} onChange={(e) => setBody(e.target.value)} placeholder="문자 내용. {이름} 은 받는 사람 이름으로 바뀝니다." rows={4} />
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
