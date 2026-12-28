import { useEffect, useMemo, useRef, useState } from 'react';
import { hasSeats, makeLook, type SeatPlan } from '../../shared/seat/plan';
import { bridge } from '../api';
import type { Notice } from '../App';
import { drawReport, toJpeg } from './draw';

function Modal({ title, wide, onClose, children }: { title: string; wide?: boolean; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-dim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="닫기" title="닫기 (Esc)">
            ✕
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

interface ReportProps {
  plan: SeatPlan;
  onTitle: (v: string) => void;
  onName: (v: string) => void;
  onClose: () => void;
  onNotice: (n: Notice) => void;
}

/** 보고용 이미지: 저장 전에 미리 보고 제목을 고친다 */
export function ReportModal({ plan, onTitle, onName, onClose, onNotice }: ReportProps) {
  const holder = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const session = plan.sessions[plan.cur];
  const ready = plan.sessions.filter(hasSeats);
  const look = useMemo(() => makeLook(plan.grades, plan.mark), [plan.grades, plan.mark]);

  useEffect(() => {
    let live = true;
    const t = setTimeout(async () => {
      const c = await drawReport(session, plan.name, look);
      if (!live) return;
      c.setAttribute('role', 'img');
      c.setAttribute('aria-label', '보고용 이미지 미리보기');
      holder.current?.replaceChildren(c);
    }, 100);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [session, plan.name, look]);

  const save = async (list: typeof ready) => {
    setBusy(true);
    try {
      const images = [];
      for (const s of list) images.push({ name: `좌석현황_${s.title}`, data: await toJpeg(await drawReport(s, plan.name, look)) });
      const r = await bridge().saveSeatImages(images);
      if (!r.ok) return onNotice({ kind: 'error', text: r.error });
      if (!r.value) return; // 저장 창에서 취소
      onNotice({ kind: 'info', text: `${list.length > 1 ? `${list.length}개 회차 이미지를` : '보고용 이미지를'} 저장했습니다: ${r.value}` });
      onClose();
    } catch (e) {
      onNotice({ kind: 'error', text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="보고용 이미지" wide onClose={onClose}>
      <div className="seat-fields">
        <label>
          제목 (회차 이름도 함께 바뀝니다)
          <input type="text" value={session.title} onChange={(e) => onTitle(e.target.value)} />
        </label>
        <label>
          체크한 좌석을 부를 이름
          <input type="text" value={plan.name} placeholder="체크 좌석" onChange={(e) => onName(e.target.value)} />
        </label>
      </div>
      <div className="seat-preview" ref={holder} />
      <div className="seat-row seat-row-end">
        <button onClick={onClose}>닫기</button>
        {ready.length > 1 && (
          <button disabled={busy} onClick={() => void save(ready)}>
            좌석이 있는 {ready.length}개 회차 모두 저장
          </button>
        )}
        <button className="primary" disabled={busy} onClick={() => void save([session])}>
          이 회차 JPG 저장
        </button>
      </div>
    </Modal>
  );
}

export function SeatHelp({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="좌석 이미지 사용법" onClose={onClose}>
      <dl className="seat-help">
        <dt>1. 회차를 고르고 캡처를 넣습니다</dt>
        <dd>1~3층이 모두 보이는 원본 PNG가 가장 정확합니다. 넣은 뒤 오른쪽 현재 잔여가 예매 사이트 숫자와 같은지 확인하세요.</dd>
        <dt>2. 확보할 좌석을 체크합니다</dt>
        <dd>한 석은 클릭, 여러 석은 드래그입니다. 적용할 좌석에서 VIP석을 고르면 드래그한 곳에서 VIP석만 체크됩니다.</dd>
        <dt>3. 필요하면 좌석 색을 바꿉니다</dt>
        <dd>회색은 이미 나간 좌석입니다. 회색 좌석을 체크하려면 먼저 등급 색으로 바꾸세요.</dd>
        <dt>4. 보고용 이미지를 저장합니다</dt>
        <dd>좌석표와 집계표가 한 장의 JPG로 저장됩니다.</dd>
        <dt>등급의 이름과 색을 바꾸거나 등급을 추가하려면</dt>
        <dd>등급 관리를 여세요. 모든 회차와 보고용 이미지에 적용됩니다. 이름과 색을 바꿔도 캡처는 그대로 읽힙니다.</dd>
        <dt>저장</dt>
        <dd>작업은 이 PC에 자동으로 저장됩니다. 다른 PC로 옮길 때만 작업 파일 저장과 열기를 쓰세요. 브라우저용 HTML에서 저장한 작업 파일도 열 수 있습니다.</dd>
        <dt>단축키</dt>
        <dd>Ctrl+Z 되돌리기, Ctrl+Shift+Z 다시 실행 (맥은 ⌘). Esc는 드래그 취소, Shift를 누르고 드래그하면 체크와 지우기가 서로 바뀝니다.</dd>
      </dl>
    </Modal>
  );
}
