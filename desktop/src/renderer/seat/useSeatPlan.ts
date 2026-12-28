import { useCallback, useEffect, useRef, useState } from 'react';
import type { SeatPlan, SeatSession } from '../../shared/seat/plan';
import { bridge } from '../api';

const MAX_UNDO = 100;
interface History {
  undo: SeatSession[];
  redo: SeatSession[];
}
interface Data {
  plan: SeatPlan;
  /** 회차별 되돌리기 기록 (저장하지 않는다) */
  history: Record<number, History>;
}
export type SaveState = 'saved' | 'saving' | { error: string };

const NONE: History = { undo: [], redo: [] };
/** 되돌리기는 좌석 상태만 바꾼다. 제목 · 목표는 지금 값을 둔다 */
const keepLabels = (to: SeatSession, now: SeatSession): SeatSession => ({ ...to, title: now.title, target: now.target });

/** 좌석 작업 상태. 바뀔 때마다 PC 파일에 저장한다 */
export function useSeatPlan() {
  const [data, setData] = useState<Data | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [brokenFile, setBrokenFile] = useState<string | null>(null);
  const [save, setSave] = useState<SaveState>('saved');
  /** 아직 저장하지 않은 최신 값 */
  const pending = useRef<SeatPlan | null>(null);
  const saved = useRef<SeatPlan | null>(null);

  useEffect(() => {
    void bridge()
      .loadSeatPlan()
      .then((r) => {
        // 못 읽었으면 화면을 열지 않는다. 빈 작업으로 기존 파일을 덮어쓰면 안 된다
        if (!r.ok) return setLoadError(r.error);
        saved.current = r.value.plan;
        setBrokenFile(r.value.brokenFile ?? null);
        setData({ plan: r.value.plan, history: {} });
      });
  }, []);

  const flush = useCallback(() => {
    const p = pending.current;
    if (!p) return;
    pending.current = null;
    void bridge()
      .saveSeatPlan(p)
      .then((r) => {
        if (!r.ok) setSave({ error: r.error });
        else if (!pending.current) setSave('saved');
      });
  }, []);

  const plan = data?.plan;
  useEffect(() => {
    if (!plan || plan === saved.current) return;
    saved.current = plan;
    pending.current = plan;
    setSave('saving');
    const t = setTimeout(flush, 200);
    return () => clearTimeout(t);
  }, [plan, flush]);
  useEffect(() => {
    window.addEventListener('beforeunload', flush);
    return () => window.removeEventListener('beforeunload', flush);
  }, [flush]);

  /** 회차 · 체크가 아닌 값 (이름 · 색 · 보고 있는 회차) */
  const setPlan = useCallback((change: Partial<SeatPlan>) => setData((d) => d && { ...d, plan: { ...d.plan, ...change } }), []);

  /** 등급 이름 · 색 · 추가처럼 좌석 상태는 그대로인 변경 */
  const update = useCallback((fn: (p: SeatPlan) => SeatPlan) => setData((d) => d && { ...d, plan: fn(d.plan) }), []);

  /**
   * 등급 삭제처럼 모든 회차의 좌석이 바뀌는 변경. 지금이나 이전 기록에 그 등급(gone)이 쓰였으면 회차별 되돌리기를 비운다.
   * 대신 바꾸기 직전으로 통째로 되돌리는 함수를 돌려준다.
   */
  const rewrite = useCallback((fn: (p: SeatPlan) => SeatPlan, gone: string): (() => void) => {
    let before: Data | null = null;
    setData((d) => {
      if (!d) return d;
      before = d;
      const uses = (s: SeatSession) => s.st.includes(gone) || s.base.includes(gone);
      const used = d.plan.sessions.some(uses) || Object.values(d.history).some((h) => h.undo.some(uses) || h.redo.some(uses));
      return { plan: fn(d.plan), history: used ? {} : d.history };
    });
    return () => before && setData(before);
  }, []);

  /** 작업 파일로 통째로 바꾼다 */
  const replacePlan = useCallback((p: SeatPlan) => setData({ plan: p, history: {} }), []);

  const setSession = useCallback((index: number, fn: (s: SeatSession) => SeatSession, record: boolean) => {
    setData((d) => {
      const before = d?.plan.sessions[index];
      if (!d || !before) return d;
      const after = fn(before);
      const h = d.history[index] ?? NONE;
      return {
        plan: { ...d.plan, sessions: d.plan.sessions.map((s, i) => (i === index ? after : s)) },
        history: record ? { ...d.history, [index]: { undo: [...h.undo, before].slice(-MAX_UNDO), redo: [] } } : d.history,
      };
    });
  }, []);

  const step = useCallback((from: 'undo' | 'redo') => {
    setData((d) => {
      if (!d) return d;
      const i = d.plan.cur;
      const h = d.history[i] ?? NONE;
      const to = h[from].at(-1);
      if (!to) return d;
      const now = d.plan.sessions[i];
      const other = from === 'undo' ? 'redo' : 'undo';
      return {
        plan: { ...d.plan, sessions: d.plan.sessions.map((s, n) => (n === i ? keepLabels(to, now) : s)) },
        history: { ...d.history, [i]: { ...h, [from]: h[from].slice(0, -1), [other]: [...h[other], now] } as History },
      };
    });
  }, []);

  const h = (data && data.history[data.plan.cur]) ?? NONE;
  return {
    plan: plan ?? null,
    loadError,
    brokenFile,
    save,
    setPlan,
    update,
    rewrite,
    replacePlan,
    setSession,
    undo: useCallback(() => step('undo'), [step]),
    redo: useCallback(() => step('redo'), [step]),
    canUndo: h.undo.length > 0,
    canRedo: h.redo.length > 0,
  };
}
