import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addGrade, addRecent, applyCapture, applyChanges, changeGrade, countGrades, countSections, editedCount, GREY, hasSeats, makeLook, missingGrades, removeGrade, SEATS,
  type Brush, type Grade, type Look, type SeatCode, type SeatPlan, type SeatSession, type Tool,
} from '../../shared/seat/plan';
import { withRo } from '../../shared/josa';
import { inkOn } from '../../shared/seat/color';
import { bridge } from '../api';
import type { Notice } from '../App';
import type { CaptureResult } from '../../shared/seat/capture';
import { readCaptureFile } from './draw';
import { GradePanel, MARK } from './GradePanel';
import { SeatMap } from './SeatMap';
import { ReportModal, SeatHelp } from './SeatModals';
import { useSeatPlan } from './useSeatPlan';
import './seat.css';

interface Toast {
  text: string;
  bad?: boolean;
  /** 직접 닫을 때까지 둔다 */
  stay?: boolean;
  action?: { label: string; run: () => void };
  /** 이 상태일 때만 되돌릴 수 있다. 다른 것을 바꾸면 알림도 사라진다 */
  only?: SeatPlan;
}
type Filters = { mark: Brush['filter']; paint: Brush['filter'] };

/** 좌석 이미지 탭. active: 지금 보이는 탭인가 (다른 탭에 있는 동안에도 상태는 유지된다) */
export function SeatTab({ active, onNotice }: { active: boolean; onNotice: (n: Notice) => void }) {
  const store = useSeatPlan();
  const { plan, loadError, brokenFile } = store;
  useEffect(() => {
    if (brokenFile) onNotice({ kind: 'error', text: `좌석 작업 파일이 깨져 새로 시작합니다. 깨진 파일은 ${brokenFile} 로 남겨 두었습니다` });
  }, [brokenFile, onNotice]);
  if (loadError) return <div className="loading">{loadError}</div>;
  if (!plan) return <div className="loading">불러오는 중…</div>;
  return <SeatWorkspace active={active} onNotice={onNotice} store={store} plan={plan} />;
}

function SeatWorkspace({ active, onNotice, store, plan }: { active: boolean; onNotice: (n: Notice) => void; store: ReturnType<typeof useSeatPlan>; plan: SeatPlan }) {
  const { setPlan, setSession, update, undo, redo } = store;
  const cur = plan.cur;
  const session = plan.sessions[cur];
  const [tool, setTool] = useState<Tool>('check');
  const [paintColor, setPaintColor] = useState<Brush['color']>('0');
  // 체크 도구와 색 도구는 적용할 좌석을 따로 기억한다
  const [filters, setFilters] = useState<Filters>({ mark: '', paint: '' });
  const [toast, setToast] = useState<Toast | null>(null);
  const [modal, setModal] = useState<'report' | 'help' | null>(null);
  const [manual, setManual] = useState<ReadonlySet<number>>(new Set());
  const [dropping, setDropping] = useState(false);
  const [gradesOpen, setGradesOpen] = useState(false);
  /** 컬러 피커를 펼친 등급 id 또는 MARK. 스포이드도 여기에 색을 넣는다 */
  const [colorKey, setColorKey] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const closeModal = useCallback(() => setModal(null), []);

  const look = useMemo(() => makeLook(plan.grades, plan.mark), [plan.grades, plan.mark]);
  /** 지워진 등급을 가리키고 있으면 기본값으로 */
  const alive = (c: string) => c === '' || c === '0' || c === 'base' || plan.grades.some((g) => g.id === c);
  const filterKey = tool === 'paint' ? 'paint' : 'mark';
  const filter = alive(filters[filterKey]) ? filters[filterKey] : '';
  const color = alive(paintColor) ? paintColor : '0';
  const brush = useMemo<Brush>(() => ({ tool, color, filter }), [tool, color, filter]);
  const setFilter = (v: Brush['filter']) => setFilters((f) => ({ ...f, [filterKey]: v }));
  const startPaint = (color: SeatCode) => {
    setTool('paint');
    setPaintColor(color);
    setFilters((f) => ({ ...f, paint: '' }));
  };

  useEffect(() => {
    if (!toast || toast.stay) return;
    const t = setTimeout(() => setToast(null), 7000);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    if (toast?.only && toast.only !== plan) setToast(null);
  }, [toast, plan]);

  const doUndo = useCallback(() => (setToast(null), undo()), [undo]);
  const doRedo = useCallback(() => (setToast(null), redo()), [redo]);

  /* ---- 등급 ---- */
  const closeGrades = useCallback(() => {
    setGradesOpen(false);
    setPicking(false);
    setColorKey(null);
  }, []);
  const setColor = (key: string, c: string) => update((p) => (key === MARK ? { ...p, mark: c } : changeGrade(p, key, { color: c })));
  const rememberColor = (c: string) => update((p) => ({ ...p, recent: addRecent(p.recent, c) }));
  const deleteGrade = (g: Grade, to: SeatCode) => {
    const after = removeGrade(plan, g.id, to);
    const restore = store.rewrite(() => after, g.id);
    setColorKey(null);
    setToast({ text: `${g.name} 등급을 삭제했습니다.`, stay: true, only: after, action: { label: '되돌리기', run: restore } });
  };

  /* ---- 캡처 ---- */
  const latest = useRef(plan);
  latest.current = plan;
  const loadCapture = useCallback(
    async (f: File | null | undefined) => {
      if (!f) return;
      if (!f.type.startsWith('image/')) return setToast({ text: '이미지 파일만 넣을 수 있습니다.', bad: true });
      const index = latest.current.cur;
      let read: CaptureResult | null;
      try {
        read = await readCaptureFile(f);
      } catch {
        return setToast({ text: '이미지 파일을 열 수 없습니다.', bad: true, stay: true });
      }
      if (!read) return setToast({ text: '좌석표를 읽지 못했습니다. 1~3층이 모두 보이는 원본 캡처(PNG)를 넣어 주세요.', bad: true, stay: true });
      const now = latest.current.sessions[index];
      if (latest.current.cur !== index || !now) return;
      const edited = editedCount(now);
      if (edited > 0 && !window.confirm(`${now.title} 회차에서 직접 바꾼 좌석 색 ${edited}석이 새 캡처의 색으로 바뀝니다. 체크는 유지됩니다.\n\n새 캡처로 바꿀까요?`)) return;
      const { states: got, doubtful } = read;
      const restored = missingGrades(latest.current, got);
      if (restored.length > 0) update((p) => ({ ...p, grades: [...p.grades, ...restored] }));
      setSession(index, (s) => applyCapture(s, got).session, true);
      const { lost } = applyCapture(now, got);
      setToast({
        text: `캡처를 읽었습니다. 오른쪽 현재 잔여가 예매 사이트와 같은지 확인하세요.${doubtful ? ` ${doubtful}석은 색이 번지거나 가려져 틀릴 수 있습니다. 원본 PNG 캡처가 가장 정확합니다.` : ''}${lost ? ` 체크한 좌석 중 ${lost}석은 회색이 되어 체크에서 빠졌습니다.` : ''}${restored.length ? ` 삭제했던 ${restored.map((g) => g.name).join(', ')} 등급이 캡처에 있어 다시 추가했습니다.` : ''}`,
        stay: true,
        action: { label: '되돌리기', run: undo },
      });
    },
    [setSession, update, undo],
  );

  // 붙여넣기 · 끌어다 놓기 · 단축키는 이 탭이 보이고 다른 창이 떠 있지 않을 때만
  useEffect(() => {
    if (!active) return;
    const blocked = () => !!document.querySelector('.modal-dim');
    const onPaste = (e: ClipboardEvent) => {
      const f = e.clipboardData?.files[0];
      if (!f || blocked()) return;
      e.preventDefault();
      void loadCapture(f);
    };
    let t: ReturnType<typeof setTimeout>;
    const onOver = (e: DragEvent) => {
      e.preventDefault();
      if (blocked() || !e.dataTransfer?.types.includes('Files')) return;
      setDropping(true);
      clearTimeout(t);
      t = setTimeout(() => setDropping(false), 250);
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      setDropping(false);
      if (!blocked()) void loadCapture(e.dataTransfer?.files[0]);
    };
    const onKey = (e: KeyboardEvent) => {
      if (blocked()) return;
      if (e.key === 'Escape') {
        if (picking) setPicking(false);
        else if (gradesOpen) closeGrades();
        else setToast(null);
        return;
      }
      const el = e.target as HTMLElement;
      const typing = el instanceof HTMLInputElement && el.type !== 'range';
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z' || typing) return;
      e.preventDefault();
      if (e.shiftKey) doRedo();
      else doUndo();
    };
    window.addEventListener('paste', onPaste);
    window.addEventListener('dragover', onOver);
    window.addEventListener('drop', onDrop);
    window.addEventListener('keydown', onKey);
    return () => {
      clearTimeout(t);
      window.removeEventListener('paste', onPaste);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('keydown', onKey);
    };
  }, [active, loadCapture, picking, gradesOpen, closeGrades, doUndo, doRedo]);

  /* ---- 작업 파일 ---- */
  const exportPlan = async () => {
    const r = await bridge().exportSeatPlan(plan);
    if (!r.ok) onNotice({ kind: 'error', text: r.error });
    else if (r.value) onNotice({ kind: 'info', text: `작업 파일을 저장했습니다: ${r.value}` });
  };
  const importPlan = async () => {
    const r = await bridge().importSeatPlan();
    if (!r.ok) return onNotice({ kind: 'error', text: r.error });
    if (!r.value) return;
    if (plan.sessions.some(hasSeats) && !window.confirm('지금 모든 회차의 작업이 파일 내용으로 바뀌고, 되돌릴 수 없습니다.\n\n작업 파일을 열까요?')) return;
    store.replacePlan(r.value);
    closeGrades();
    setManual(new Set());
    setToast({ text: '작업 파일을 열었습니다.' });
  };

  const switchTo = (i: number) => {
    setPlan({ cur: i });
    setToast(null);
    setPicking(false);
  };
  const clearMarks = () => {
    const n = session.marks.length;
    setSession(cur, (s) => ({ ...s, marks: [] }), true);
    setToast({ text: `${n}석의 체크를 지웠습니다.`, action: { label: '되돌리기', run: undo } });
  };

  const counts = useMemo(() => countGrades(plan.grades, session.st, session.marks), [plan.grades, session.st, session.marks]);
  const sections = useMemo(() => countSections(look, session.st, session.marks), [look, session.st, session.marks]);
  const edited = useMemo(() => editedCount(session), [session]);
  const total = counts.reduce((n, c) => n + c.all, 0);
  const marked = session.marks.length;
  const goal = goalOf(session);
  const empty = !hasSeats(session) && !manual.has(cur);
  const dot = (c: string) => <i className="seat-dot" style={{ background: c }} />;
  const gradeIds = plan.grades.map((g) => g.id);
  const pickingName = colorKey === MARK ? '체크 표시' : look.name(colorKey ?? '0');

  return (
    <div className="seat-tab" style={{ '--seat-mark': plan.mark, '--seat-ink': inkOn(plan.mark) } as React.CSSProperties}>
      <div className="seat-bar">
        <nav className="seat-sessions" aria-label="회차">
          {plan.sessions.map((s, i) => (
            <button key={i} aria-current={i === cur} onClick={() => switchTo(i)}>
              <b>{s.title || '이름 없음'}</b>
              <small>{sessionStatus(s)}</small>
            </button>
          ))}
        </nav>
        <span className={`small ${typeof store.save === 'object' ? 'bad-text' : 'muted'}`} role="status">
          {store.save === 'saved' ? '이 PC에 저장됨' : store.save === 'saving' ? '저장 중…' : `저장 실패: ${store.save.error}`}
        </span>
        <button className="header-btn" onClick={() => void exportPlan()} title="모든 회차 작업을 파일 하나로 저장합니다. 다른 PC로 옮기거나 백업할 때 쓰세요">
          작업 파일 저장
        </button>
        <button className="header-btn" onClick={() => void importPlan()} title="저장해 둔 작업 파일을 엽니다">
          작업 파일 열기
        </button>
        <button className="header-btn" onClick={() => setModal('help')}>
          사용법
        </button>
      </div>

      <div className="seat-body">
        <aside className="seat-side">
          <section>
            <h3>캡처</h3>
            <p className="muted small">{!session.loaded ? '이 회차에는 아직 캡처가 없습니다.' : edited ? `캡처에서 ${edited}석의 색을 직접 바꿨습니다.` : '캡처 색 그대로입니다.'}</p>
            <button className="seat-wide" onClick={() => file.current!.click()}>
              {session.loaded ? '새 캡처로 업데이트' : '캡처 불러오기'}
            </button>
            <input
              ref={file}
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                void loadCapture(f);
              }}
            />
          </section>
          <section>
            <h3>도구</h3>
            <ToolButton on={tool === 'check'} onClick={() => setTool('check')} name="체크하기" desc="확보할 좌석 표시" icon={<CheckIcon />} />
            <ToolButton on={tool === 'uncheck'} onClick={() => setTool('uncheck')} name="체크 지우기" desc="체크만 빼고 색은 그대로" icon={<UncheckIcon />} />
            <ToolButton on={tool === 'paint'} onClick={() => setTool('paint')} name="좌석 색 바꾸기" desc="회색 ↔ 등급 색 수정" icon={<PaintIcon look={look} />} />
            {tool === 'paint' && (
              <div className="seat-paint">
                <div className="seat-label">
                  바꿀 색
                  <button className="link-btn" onClick={() => setGradesOpen(true)}>
                    등급 관리
                  </button>
                </div>
                <div className="seat-chips">
                  {['0', ...gradeIds].map((g) => (
                    <button
                      key={g}
                      className="seat-chip"
                      aria-pressed={color === g}
                      onClick={() => {
                        setPaintColor(g);
                        if (filter === g) setFilter('');
                      }}
                    >
                      {dot(look.color(g))}
                      <span title={look.name(g)}>{look.name(g)}</span>
                    </button>
                  ))}
                  <button className="seat-chip seat-full" aria-pressed={color === 'base'} onClick={() => setPaintColor('base')}>
                    캡처 원래 색으로
                  </button>
                </div>
              </div>
            )}
          </section>
          <section>
            <h3>적용할 좌석</h3>
            <div className="seat-chips">
              <button className="seat-chip seat-full" aria-pressed={filter === ''} onClick={() => setFilter('')}>
                모든 좌석
              </button>
              {(tool === 'paint' ? [...gradeIds, '0'] : gradeIds).map((g) => (
                <button key={g} className="seat-chip" aria-pressed={filter === g} disabled={tool === 'paint' && color === g} onClick={() => setFilter(g)}>
                  {dot(look.color(g))}
                  <span title={look.name(g)}>{look.name(g)}</span>
                </button>
              ))}
            </div>
          </section>
        </aside>

        <SeatMap
          session={session}
          look={look}
          brush={brush}
          active={active}
          picking={picking}
          onPick={(c) => {
            setPicking(false);
            if (!colorKey) return;
            setColor(colorKey, c);
            rememberColor(c);
          }}
          onApply={(changes) => {
            setToast(null);
            setSession(cur, (s) => applyChanges(s, changes), true);
          }}
          onNothing={(ids, click) => {
            if (tool === 'check' && ids.every((i) => session.st[i] === '0'))
              setToast({ text: '회색은 이미 나간 좌석이라 체크할 수 없습니다. 먼저 등급 색으로 바꾸세요.', action: { label: '좌석 색 바꾸기', run: () => startPaint(color === '0' || color === 'base' ? gradeIds[0] : color) } });
            else if (click && filter && session.st[ids[0]] !== filter)
              setToast({ text: `지금은 ${look.name(filter)}에만 적용됩니다.`, action: { label: '모든 좌석에 적용', run: () => setFilter('') } });
          }}
          toolbar={
            <>
              <div className="seat-say">{picking ? `${pickingName}에 쓸 색을 좌석표에서 클릭하세요.` : brushText(brush, look)}</div>
              {picking && (
                <button className="primary" onClick={() => setPicking(false)}>
                  스포이드 취소
                </button>
              )}
              <button disabled={!store.canUndo} onClick={doUndo} title="Ctrl+Z (맥 ⌘Z)">
                되돌리기
              </button>
              <button disabled={!store.canRedo} onClick={doRedo} title="Ctrl+Shift+Z (맥 ⇧⌘Z)">
                다시 실행
              </button>
            </>
          }
        >
          {empty && (
            <div className="seat-empty">
              <h3>{session.title} 회차에 캡처를 넣어 주세요</h3>
              <p>예매 사이트의 좌석표를 캡처해서 넣으면 좌석 색을 자동으로 읽습니다. 파일을 끌어다 놓거나 붙여넣어도 됩니다.</p>
              <button className="primary seat-wide" onClick={() => file.current!.click()}>
                캡처 불러오기
              </button>
              <button
                className="seat-wide"
                onClick={() => {
                  setManual((m) => new Set(m).add(cur));
                  startPaint(gradeIds[0]);
                }}
              >
                캡처 없이 직접 칠하기
              </button>
            </div>
          )}
          {gradesOpen && (
            <GradePanel
              plan={plan}
              open={colorKey}
              hidden={picking}
              onOpen={setColorKey}
              onRename={(id, name) => update((p) => changeGrade(p, id, { name }))}
              onColor={setColor}
              onUsedColor={rememberColor}
              onAdd={() => {
                setColorKey(null);
                update(addGrade);
              }}
              onRemove={deleteGrade}
              onEyedropper={() => setPicking(true)}
              onClose={closeGrades}
            />
          )}
          {toast && (
            <div className={`seat-toast ${toast.bad ? 'bad' : ''}`} role="status">
              <span>{toast.text}</span>
              {toast.action && (
                <button
                  onClick={() => {
                    setToast(null);
                    toast.action!.run();
                  }}
                >
                  {toast.action.label}
                </button>
              )}
              <button onClick={() => setToast(null)}>닫기</button>
            </div>
          )}
        </SeatMap>

        <aside className="seat-side seat-result">
          <section>
            <div className="seat-big">
              <div>
                <span className="small">체크</span>
                <b>{marked}석</b>
              </div>
              <div>
                <span className="small">남는 좌석</span>
                <b>{total - marked}석</b>
              </div>
            </div>
            <div className="seat-goal">
              <label>
                목표
                <input type="number" min={0} placeholder="60" value={session.target} onChange={(e) => setSession(cur, (s) => ({ ...s, target: e.target.value }), false)} />석
              </label>
              <button disabled={marked === 0} onClick={clearMarks}>
                체크 모두 지우기
              </button>
            </div>
            {goal > 0 && (
              <>
                <div className={`seat-progress ${marked === goal ? 'ok' : marked > goal ? 'over' : ''}`}>
                  <i style={{ width: `${Math.min(100, (marked / goal) * 100)}%` }} />
                </div>
                <span>{marked === goal ? '목표를 채웠습니다' : marked > goal ? `목표보다 ${marked - goal}석 많습니다` : `${goal - marked}석 더 체크하면 됩니다`}</span>
              </>
            )}
          </section>
          <section>
            <table className="seat-table">
              <thead>
                <tr>
                  <th>등급</th>
                  <th>현재 잔여</th>
                  <th>체크</th>
                  <th>남는 좌석</th>
                </tr>
              </thead>
              <tbody>
                {counts.map((c) => (
                  <tr key={c.grade.id}>
                    <td title={c.grade.name}>
                      {dot(c.grade.color)}
                      {c.grade.name}
                    </td>
                    <td>{c.all}</td>
                    <td>{c.marked}</td>
                    <td>{c.all - c.marked}</td>
                  </tr>
                ))}
                <tr className="seat-total">
                  <td>합계</td>
                  <td>{total}</td>
                  <td>{marked}</td>
                  <td>{total - marked}</td>
                </tr>
                <tr className="seat-sold">
                  <td>
                    {dot(GREY)}회색
                  </td>
                  <td>{SEATS.length - total}</td>
                  <td />
                  <td />
                </tr>
              </tbody>
            </table>
            <button className="seat-wide" aria-expanded={gradesOpen} onClick={() => (gradesOpen ? closeGrades() : setGradesOpen(true))}>
              등급 관리 (이름 · 색 · 추가)
            </button>
          </section>
          <section>
            <button className="primary seat-wide" onClick={() => setModal('report')}>
              보고용 이미지 만들기
            </button>
          </section>
          <section>
            <h3>구역별 체크</h3>
            {sections.length === 0 && <span className="muted small">체크하면 구역별 좌석 수가 나옵니다.</span>}
            {sections.map(([name, n]) => (
              <div key={name} className="seat-section-row">
                <span>{name}</span>
                <b>{n}석</b>
              </div>
            ))}
          </section>
        </aside>
      </div>

      {dropping && <div className="seat-drop">여기에 놓으면 {session.title} 회차에 들어갑니다</div>}
      {modal === 'report' && (
        <ReportModal plan={plan} onTitle={(title) => setSession(cur, (s) => ({ ...s, title }), false)} onName={(name) => setPlan({ name })} onClose={closeModal} onNotice={onNotice} />
      )}
      {modal === 'help' && <SeatHelp onClose={closeModal} />}
    </div>
  );
}

function sessionStatus(s: SeatSession): string {
  if (!hasSeats(s)) return '캡처 필요';
  return `체크 ${s.marks.length}석${goalOf(s) ? ` / 목표 ${goalOf(s)}석` : ''}`;
}
/** 목표 좌석 수. 비었거나 0 이하이면 0 (목표 없음) */
function goalOf(s: SeatSession): number {
  return Math.max(0, Math.floor(Number(s.target)) || 0);
}

/** 지금 도구로 무엇을 할 수 있는지 한 문장 */
function brushText(b: Brush, look: Look): string {
  const who = b.filter ? `${look.name(b.filter)}만` : '좌석을';
  if (b.tool === 'check') return `클릭하거나 드래그해서 ${who} 체크하세요. 체크한 좌석을 다시 클릭하면 지워집니다.`;
  if (b.tool === 'uncheck') return `클릭하거나 드래그해서 ${b.filter ? look.name(b.filter) : '좌석'}의 체크를 지우세요.`;
  return `클릭하거나 드래그해서 ${who} ${b.color === 'base' ? '캡처 원래 색으로 되돌리세요' : `${withRo(look.name(b.color))} 바꾸세요`}.`;
}

function ToolButton({ on, onClick, name, desc, icon }: { on: boolean; onClick: () => void; name: string; desc: string; icon: React.ReactNode }) {
  return (
    <button className="seat-tool" aria-pressed={on} onClick={onClick}>
      {icon}
      <span>
        <b>{name}</b>
        <small>{desc}</small>
      </span>
    </button>
  );
}

const CheckIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <rect x="2" y="2" width="20" height="20" rx="4" fill="var(--seat-mark)" stroke="#000" strokeWidth="2" />
    <path d="M7 12.5l3.5 3.5L17 8.5" fill="none" stroke="var(--seat-ink)" strokeWidth="2.5" />
  </svg>
);
const UncheckIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
    <rect x="2" y="2" width="20" height="20" rx="4" strokeWidth="2" />
    <path d="M8 8l8 8M16 8l-8 8" strokeWidth="2.5" />
  </svg>
);
const PaintIcon = ({ look }: { look: Look }) => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M2 2h10v10H2z" fill={GREY} />
    <path d="M12 2h10v10H12z" fill={look.grades[0]?.color ?? GREY} />
    <path d="M2 12h10v10H2z" fill={look.grades[1]?.color ?? GREY} />
    <path d="M12 12h10v10H12z" fill={look.grades[2]?.color ?? GREY} />
  </svg>
);
