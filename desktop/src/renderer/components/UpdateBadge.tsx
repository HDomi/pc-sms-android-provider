import type { UpdateView } from '../../shared/state';
import { bridge } from '../api';
import type { Notice } from '../App';

export async function checkForUpdate(onNotice: (n: Notice) => void) {
  const r = await bridge().checkUpdate();
  if (!r.ok) onNotice({ kind: 'error', text: r.error });
}

/** 받아 둔 새 버전을 설치한다. 문자 전송 중이면 막는다. */
export async function installUpdate(u: UpdateView, jobRunning: boolean, onNotice: (n: Notice) => void) {
  if (jobRunning) return onNotice({ kind: 'error', text: '문자를 보내는 중입니다. 끝나거나 일시정지한 뒤 업데이트하세요' });
  const msg =
    u.mode === 'auto'
      ? `v${u.latest} 로 업데이트합니다.\n\n앱이 종료되고 설치가 진행된 뒤, 끝나면 자동으로 다시 열립니다.`
      : `v${u.latest} 설치 파일을 엽니다.\n\n앱이 종료됩니다. ${navigator.platform.startsWith('Mac') ? '열린 창에서 앱을 "응용 프로그램" 폴더로 끌어 놓아 바꿔 주세요.' : '새 실행 파일로 실행해 주세요.'}`;
  if (!window.confirm(msg)) return;
  const r = await bridge().installUpdate();
  if (!r.ok) onNotice({ kind: 'error', text: r.error });
}

/** 상단 오른쪽 업데이트 표시. 윈도우 설치형은 "업데이트" 한 번으로 종료 → 설치 → 자동 재실행. */
export function UpdateBadge({ u, jobRunning, onNotice }: { u: UpdateView; jobRunning: boolean; onNotice: (n: Notice) => void }) {
  if (u.mode === 'off') return <span className="pill" title="개발 실행">v{u.current}</span>;

  const check = () => checkForUpdate(onNotice);
  const install = () => installUpdate(u, jobRunning, onNotice);

  switch (u.status) {
    case 'checking':
      return <span className="pill">업데이트 확인 중…</span>;
    case 'available':
    case 'downloading':
      return (
        <span className="pill accent" title="새 버전을 받는 중입니다">
          v{u.latest} 받는 중 {u.progress ?? 0}%
        </span>
      );
    case 'ready':
      return (
        <button className="primary small-btn" onClick={() => void install()} title={`현재 v${u.current}`}>
          {u.mode === 'auto' ? `v${u.latest} 업데이트` : `v${u.latest} 설치 파일 열기`}
        </button>
      );
    case 'error':
      return (
        <button className="pill bad pill-btn" onClick={() => void check()} title={`${u.error ?? ''}\n누르면 다시 확인합니다`}>
          업데이트 확인 실패
        </button>
      );
    default:
      return (
        <button className="pill ok pill-btn" onClick={() => void check()} title="누르면 업데이트를 다시 확인합니다">
          v{u.current}
          {u.status === 'latest' ? ' 최신' : ''}
        </button>
      );
  }
}
