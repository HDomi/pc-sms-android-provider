import { useCallback, useEffect, useMemo, useState } from 'react';
import type { DeviceView } from '../../shared/state';
import type { InboxResultMsg, InboxScope, HistorySourceKey } from '../../shared/protocol';
import { formatNumber } from '../../shared/phone';
import { analyzeMessage, renderTemplate } from '../../shared/message';
import { describeSource } from '../../shared/history';
import {
  INBOX_PERIOD_DAYS,
  INQUIRY_VARS,
  fillInquiryTemplate,
  groupInbox,
  hasMissingValue,
  summaryLines,
  threadKey,
  type InboxSummary,
  type InboxThread,
} from '../../shared/inbox';
import type { MessageTemplate } from '../templates';
import { bridge } from '../api';
import type { Notice } from '../App';

const HIDDEN_KEY = 'inbox.hidden.v1';
const SHOW_INFO_KEY = 'inbox.showInfo.v1';
const DAYS_KEY = 'inbox.days.v1';
const REPLY_TEMPLATE_KEY = 'inbox.replyTemplate.v1';
const SCOPE_KEY = 'inbox.scope.v1';

const SCOPES: { key: InboxScope; label: string }[] = [
  { key: 'unread', label: '안 읽은 문자' },
  { key: 'read', label: '읽은 문자' },
  { key: 'all', label: '모든 문자' },
];
function loadScope(): InboxScope {
  const v = localStorage.getItem(SCOPE_KEY);
  return v === 'read' || v === 'all' ? v : 'unread';
}
/** 처리 완료로 숨긴 문자 id 를 이만큼만 기억한다 (오래된 것부터 버림) */
const HIDDEN_MAX = 3000;

function loadHidden(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
function loadDays(): number {
  const v = Number(localStorage.getItem(DAYS_KEY));
  return (INBOX_PERIOD_DAYS as readonly number[]).includes(v) ? v : 7;
}

/**
 * 안 읽은 문자 정리의 데이터. 창을 닫았다 열어도 목록 · AI 정리가 남도록 App 이 들고 있는다.
 */
export function useInbox() {
  const [result, setResult] = useState<{ msg: InboxResultMsg; at: number; serial: string; scope: InboxScope } | null>(null);
  /** threadKey → AI 정리. 같은 문자 묶음은 다시 AI 에 보내지 않는다 */
  const [summaries, setSummaries] = useState<Map<string, InboxSummary>>(new Map());
  const [hiddenList, setHiddenList] = useState<string[]>(loadHidden);
  const hidden = useMemo(() => new Set(hiddenList), [hiddenList]);
  const [showInfo, setShowInfo] = useState(() => localStorage.getItem(SHOW_INFO_KEY) ?? '');
  const [days, setDays] = useState(loadDays);
  const [scope, setScope] = useState<InboxScope>(loadScope);
  useEffect(() => localStorage.setItem(SCOPE_KEY, scope), [scope]);
  useEffect(() => localStorage.setItem(SHOW_INFO_KEY, showInfo), [showInfo]);
  useEffect(() => localStorage.setItem(DAYS_KEY, String(days)), [days]);

  const hide = useCallback((ids: string[]) => {
    setHiddenList((prev) => {
      const next = [...prev.filter((x) => !ids.includes(x)), ...ids].slice(-HIDDEN_MAX);
      localStorage.setItem(HIDDEN_KEY, JSON.stringify(next));
      return next;
    });
  }, []);
  const unhide = useCallback((ids: string[]) => {
    setHiddenList((prev) => {
      const next = prev.filter((x) => !ids.includes(x));
      localStorage.setItem(HIDDEN_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  return { result, setResult, summaries, setSummaries, hidden, hide, unhide, showInfo, setShowInfo, days, setDays, scope, setScope };
}

export type InboxStore = ReturnType<typeof useInbox>;

interface Props {
  store: InboxStore;
  device: DeviceView | null;
  subId: number | undefined;
  jobActive: boolean;
  templates: MessageTemplate[];
  onOpenSettings: () => void;
  onClose: () => void;
  /** 위에 설정 창이 떠 있다. Esc 는 그 창만 닫는다 */
  covered: boolean;
  onNotice: (n: Notice) => void;
}

type Busy = 'load' | 'ai' | null;

function fmtAt(t: number): string {
  const d = new Date(t);
  const pad = (n: number) => String(n).padStart(2, '0');
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 목록 묶음: 예매 요청을 맨 위에 따로 */
type Section = 'booking' | 'inquiry' | 'pending' | 'other';
const SECTION_LABEL: Record<Section, string> = { booking: '예매 요청', inquiry: '문의', pending: '정리 전', other: '기타 (광고 · 인증번호 등)' };
const SECTION_ORDER: Section[] = ['booking', 'inquiry', 'pending', 'other'];

/**
 * 받은 문자 정리 창.
 * "불러오기"를 누르면 폰에서 받은 문자(안 읽은 · 읽은 · 모든)를 가져와 번호별로 묶고, Gemini 로
 * "정성운 / 010-… / 1/13(수) 19:30 VIP석 3매, R석 2매" 처럼 압축한다. 예매 요청은 맨 위에 따로 모은다.
 * 줄을 누르면 전체 문자가 펼쳐지고, 번호를 누르면 폰에서 그 대화가 열린다.
 * "답장"은 템플릿의 {예매내역} {회차} {날짜} {시간} {등급} {매수} 를 채워 바로 보낸다. 오른쪽 체크는 처리 완료(목록에서 숨김).
 */
export function InboxModal({ store, device, subId, jobActive, templates, onOpenSettings, onClose, covered, onNotice }: Props) {
  const { result, setResult, summaries, setSummaries, hidden, hide, unhide, showInfo, setShowInfo, days, setDays, scope, setScope } = store;
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [hasKey, setHasKey] = useState<boolean | null>(null);
  const [showInfoOpen, setShowInfoOpen] = useState(() => !showInfo.trim());
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [replyFor, setReplyFor] = useState<string | null>(null);

  useEffect(() => {
    if (covered) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, covered]);

  useEffect(() => {
    void bridge()
      .getAiSettings()
      .then((r) => setHasKey(r.ok ? r.value.hasKey : false));
  }, []);

  const threads = useMemo(() => (result ? groupInbox(result.msg.items, hidden) : []), [result, hidden]);
  const hiddenHere = useMemo(() => (result ? result.msg.items.filter((m) => hidden.has(m.id)).map((m) => m.id) : []), [result, hidden]);
  const serial = device?.connected ? device.serial : null;

  const summarize = useCallback(
    async (list: InboxThread[], force = false) => {
      const need = force ? list : list.filter((t) => !summaries.has(threadKey(t)));
      if (need.length === 0) return;
      setBusy('ai');
      setAiError(null);
      const r = await bridge().summarizeInbox(
        need.map((t) => ({ number: t.number, messages: t.messages.map((m) => ({ at: m.at, body: m.body })) })),
        showInfo,
      );
      setBusy(null);
      if (!r.ok) return setAiError(r.error);
      setSummaries((prev) => {
        const next = new Map(prev);
        for (const t of need) {
          const s = r.value[t.number];
          if (s) next.set(threadKey(t), s);
        }
        return next;
      });
    },
    [summaries, setSummaries, showInfo],
  );

  const load = async () => {
    if (!serial) return;
    setBusy('load');
    setError(null);
    const since = Date.now() - days * 24 * 60 * 60 * 1000;
    const r = await bridge().queryInbox(serial, since, scope);
    setBusy(null);
    if (!r.ok) return setError(r.error);
    setResult({ msg: r.value, at: Date.now(), serial, scope });
    const list = groupInbox(r.value.items, hidden);
    if (list.length === 0) return onNotice({ kind: 'info', text: `${SCOPES.find((x) => x.key === scope)!.label}가 없습니다` });
    if (hasKey) await summarize(list);
  };

  const openOnPhone = async (number: string) => {
    if (!device) return;
    const r = await bridge().openConversation(device.serial, number);
    if (!r.ok) onNotice({ kind: 'error', text: r.error });
    else onNotice({ kind: 'info', text: `폰에서 ${formatNumber(number)} 대화를 열었습니다` });
  };

  const done = (t: InboxThread) => {
    hide(t.ids);
    if (replyFor === t.number) setReplyFor(null);
    if (openRow === t.number) setOpenRow(null);
  };

  const sections = useMemo(() => {
    const out: Record<Section, InboxThread[]> = { booking: [], inquiry: [], pending: [], other: [] };
    for (const t of threads) {
      const s = summaries.get(threadKey(t));
      out[s ? s.type : 'pending'].push(t);
    }
    return out;
  }, [threads, summaries]);

  const scopeLabel = SCOPES.find((x) => x.key === (result?.scope ?? scope))!.label;
  const sourceSuffix = result?.scope === 'read' ? '건 읽음' : result?.scope === 'all' ? '건' : '건 안 읽음';

  return (
    <div className="modal-dim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal modal-inbox" role="dialog" aria-modal="true" aria-label="받은 문자 정리">
        <div className="modal-head">
          <h2>받은 문자 정리</h2>
          <button className="icon-btn" onClick={onClose} aria-label="닫기" title="닫기 (Esc)">
            ✕
          </button>
        </div>
        <div className="modal-body inbox-body">
          <div className="inbox-toolbar">
            <div className="filter" role="radiogroup" aria-label="검색 범위">
              {SCOPES.map((x) => (
                <button key={x.key} role="radio" aria-checked={scope === x.key} className={scope === x.key ? 'on' : ''} onClick={() => setScope(x.key)} disabled={!!busy}>
                  {x.label}
                </button>
              ))}
            </div>
            <label className="small">
              최근
              <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
                {INBOX_PERIOD_DAYS.map((d) => (
                  <option key={d} value={d}>
                    {d}일
                  </option>
                ))}
              </select>
            </label>
            <button className="primary" disabled={!serial || !!busy} onClick={() => void load()} title={serial ? '' : '폰을 연결해 주세요'}>
              {busy === 'load' ? '폰에서 읽는 중…' : busy === 'ai' ? 'AI 정리 중…' : result ? '다시 불러오기' : '불러오기 · AI 정리'}
            </button>
            {result && threads.length > 0 && hasKey && (
              <button disabled={!!busy} onClick={() => void summarize(threads, true)} title="공연 정보를 고쳤거나 정리가 이상할 때 다시 정리합니다">
                AI 다시 정리
              </button>
            )}
            <button className="link-btn" onClick={() => setShowInfoOpen((v) => !v)}>
              공연 정보 {showInfoOpen ? '접기' : showInfo.trim() ? '보기' : '넣기'}
            </button>
            {result && (
              <span className="muted small inbox-at">
                {scopeLabel} · {fmtAt(result.at)} 확인
              </span>
            )}
          </div>
          {result && result.scope !== scope && <div className="muted small">검색 범위를 바꿨습니다. "다시 불러오기"를 누르면 {SCOPES.find((x) => x.key === scope)!.label}로 다시 읽습니다.</div>}

          {showInfoOpen && (
            <label className="inbox-showinfo small">
              <span className="muted">AI 가 회차 · 등급 이름을 맞추는 데 씁니다. 날짜별 시간 · 등급 이름을 적어 두세요 (이 PC에 저장).</span>
              <textarea
                value={showInfo}
                onChange={(e) => setShowInfo(e.target.value)}
                rows={3}
                placeholder={'예) 공연: ○○ 콘서트\n회차: 1/13(수) 19:30, 1/17(일) 15:00\n등급: VIP석, R석, S석'}
              />
            </label>
          )}

          {!serial && <div className="callout warn small">폰이 연결돼 있지 않습니다. 폰을 연결하면 불러올 수 있습니다.</div>}
          {hasKey === false && (
            <div className="callout warn small">
              Gemini API 키가 없어 AI 정리 없이 받은 문자만 보여 줍니다.{' '}
              <button className="link-btn" onClick={onOpenSettings}>
                설정 → AI 정리에서 키 넣기
              </button>
            </div>
          )}
          {error && <div className="callout error small">{error}</div>}
          {aiError && <div className="callout error small">AI 정리 실패: {aiError}</div>}

          {result && (
            <div className="history-sources small">
              {(['sms', 'mms', 'rcs'] as HistorySourceKey[]).map((k) => {
                const s = result.msg.sources?.[k];
                const d = describeSource(k, s);
                return (
                  <span key={k} className={d.ok ? 'ok-text' : 'bad-text'} title={s?.detail ?? ''}>
                    {d.ok ? '✓' : '✗'} {d.text.replace(/건$/, sourceSuffix)}
                  </span>
                );
              })}
              {result.msg.contacts && result.msg.contacts !== 'ok' && (
                <span className="bad-text" title="폰 앱의 연락처 권한">
                  ✗ 이름 못 읽음 ({result.msg.contacts === 'no_permission' ? '연락처 권한 없음' : '오류'})
                </span>
              )}
            </div>
          )}

          {result && (
            <div className="inbox-summary-bar small">
              <span>
                <b>{threads.length}</b>명 · 예매 {sections.booking.length} · 문의 {sections.inquiry.length}
                {sections.other.length > 0 && ` · 기타 ${sections.other.length}`}
                {sections.pending.length > 0 && hasKey && ` · 정리 전 ${sections.pending.length}`}
              </span>
              {hiddenHere.length > 0 && (
                <button className="link-btn" onClick={() => unhide(hiddenHere)} title="처리 완료로 숨긴 문자를 다시 목록에 보입니다">
                  처리 완료 {hiddenHere.length}건 다시 보기
                </button>
              )}
            </div>
          )}

          {result && threads.length === 0 && <div className="muted small">정리할 문자가 없습니다.</div>}

          {SECTION_ORDER.filter((k) => sections[k].length > 0).map((k) => (
            <div key={k} className={`inbox-section sec-${k}`}>
              <div className="inbox-section-head small">
                {SECTION_LABEL[k]} <span className="muted">{sections[k].length}</span>
              </div>
              <ul className="inbox-list">
                {sections[k].map((t) => {
                  const s = summaries.get(threadKey(t));
                  const last = t.messages[t.messages.length - 1];
                  const lines = s ? summaryLines(s) : [busy === 'ai' ? '정리 중…' : last.body];
                  const open = openRow === t.number;
                  return (
                    <li key={t.number} className={open ? 'open' : ''}>
                      <div
                        className="inbox-row"
                        role="button"
                        tabIndex={0}
                        aria-expanded={open}
                        onClick={() => setOpenRow(open ? null : t.number)}
                        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget && (e.preventDefault(), setOpenRow(open ? null : t.number))}
                        title={open ? '누르면 접습니다' : '누르면 받은 문자 전체를 봅니다'}
                      >
                        <span className={`inbox-unread ${t.unread ? 'on' : ''}`} title={t.unread ? '안 읽은 문자 있음' : '모두 읽음'} />
                        <span className="inbox-who">
                          {t.name && <b className="inbox-name">{t.name}</b>}
                          <button
                            className="inbox-num mono"
                            onClick={(e) => (e.stopPropagation(), void openOnPhone(t.number))}
                            title="폰의 문자 앱에서 이 대화를 엽니다"
                          >
                            {formatNumber(t.number)}
                          </button>
                        </span>
                        <span className={`inbox-lines ${s ? `type-${s.type}` : 'muted'}`}>
                          {lines.map((l, i) => (
                            <span key={i} className={`inbox-line ${l.startsWith('※') ? 'note' : ''}`}>
                              {l}
                            </span>
                          ))}
                        </span>
                        <span className="muted small inbox-time">
                          {t.messages.length > 1 && `${t.messages.length}통 · `}
                          {fmtAt(t.lastAt)}
                        </span>
                        <button
                          className={`small-btn ${replyFor === t.number ? 'on' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setReplyFor(replyFor === t.number ? null : t.number);
                            setOpenRow(t.number);
                          }}
                          title="템플릿에 예매 내역을 채워 답장합니다"
                        >
                          답장
                        </button>
                        <input
                          type="checkbox"
                          className="inbox-done"
                          checked={false}
                          onClick={(e) => e.stopPropagation()}
                          onChange={() => done(t)}
                          title="처리 완료 · 목록에서 숨깁니다 (폰의 읽음 표시는 바뀌지 않습니다)"
                          aria-label={`${t.name ?? formatNumber(t.number)} 처리 완료`}
                        />
                      </div>
                      {open && (
                        <div className="inbox-detail">
                          <div className="inbox-msgs small">
                            {t.messages.map((m) => (
                              <div key={m.id} className={m.read ? '' : 'unread'}>
                                <span className="muted">{fmtAt(m.at)}</span> {m.body}
                              </div>
                            ))}
                          </div>
                          {replyFor === t.number && (
                            <ReplyBox
                              thread={t}
                              summary={s}
                              templates={templates}
                              device={device}
                              subId={subId}
                              jobActive={jobActive}
                              onOpenSettings={onOpenSettings}
                              onNotice={onNotice}
                              onSent={() => setReplyFor(null)}
                            />
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}

          <p className="muted small inbox-foot">
            AI 에는 전화번호 · 이름을 보내지 않고 #1 · #2 로 바꿔 보냅니다 (본문 속 번호도 가림). 무료 키는 보낸 문자 내용이 Google 제품 개선에 쓰일 수 있습니다.
            AI 정리는 양식이 가끔 다르게 나올 수 있으니 보내기 전에 줄을 눌러 원래 문자를 확인하세요. 체크하면 이 목록에서만 숨깁니다.
          </p>
        </div>
      </div>
    </div>
  );
}

interface ReplyProps {
  thread: InboxThread;
  summary: InboxSummary | undefined;
  templates: MessageTemplate[];
  device: DeviceView | null;
  subId: number | undefined;
  jobActive: boolean;
  onOpenSettings: () => void;
  onNotice: (n: Notice) => void;
  onSent: () => void;
}

/** 답장: 템플릿을 고르면 회차 · 등급 · 매수를 채운 글이 들어오고, 고친 뒤 이 번호로 한 통 보낸다 */
function ReplyBox({ thread, summary, templates, device, subId, jobActive, onOpenSettings, onNotice, onSent }: ReplyProps) {
  const userTemplates = templates.filter((t) => !t.builtin);
  const [templateId, setTemplateId] = useState(() => {
    const saved = localStorage.getItem(REPLY_TEMPLATE_KEY);
    return userTemplates.some((t) => t.id === saved) ? saved! : (userTemplates[0]?.id ?? '');
  });
  const fill = (id: string) => {
    const t = userTemplates.find((x) => x.id === id);
    return t ? renderTemplate(fillInquiryTemplate(t.body, summary), { name: thread.name ?? '', number: formatNumber(thread.number) }) : '';
  };
  const [text, setText] = useState(() => fill(templateId));
  const [sending, setSending] = useState(false);

  const pick = (id: string) => {
    setTemplateId(id);
    localStorage.setItem(REPLY_TEMPLATE_KEY, id);
    setText(fill(id));
  };

  const a = analyzeMessage(text);
  const missing = hasMissingValue(text);
  const blocker = !device?.connected ? '폰이 연결돼 있지 않습니다' : jobActive ? '보내는 중인 작업이 끝난 뒤에 보낼 수 있습니다' : !text.trim() ? '보낼 내용을 입력하세요' : '';

  const send = async () => {
    if (!device || blocker) return;
    const lines = [`${thread.name ? `${thread.name} (${formatNumber(thread.number)})` : formatNumber(thread.number)} 에게 답장을 보냅니다.`, '', text];
    if (missing) lines.push('', '⚠ 채우지 못한 자리(○)가 남아 있습니다.');
    if (!window.confirm(lines.join('\n'))) return;
    setSending(true);
    const r = await bridge().startJob({
      serial: device.serial,
      intervalMs: 1000,
      subId,
      items: [{ number: thread.number, name: thread.name ?? '', text, kind: a.kind }],
    });
    setSending(false);
    if (!r.ok) return onNotice({ kind: 'error', text: r.error });
    onNotice({ kind: 'info', text: '답장을 보냈습니다. 결과는 오른쪽 전송 칸에 보입니다. 처리가 끝나면 오른쪽 체크를 눌러 주세요' });
    onSent();
  };

  return (
    <div className="inbox-reply">
      {userTemplates.length === 0 ? (
        <div className="muted small">
          답장 템플릿이 없습니다. 템플릿에 {INQUIRY_VARS.join(' ')} 를 넣으면 AI 가 정리한 값으로 채워집니다.{' '}
          <button className="link-btn" onClick={onOpenSettings}>
            템플릿 만들기
          </button>
        </div>
      ) : (
        <label className="inbox-reply-template small">
          템플릿
          <select value={templateId} onChange={(e) => pick(e.target.value)}>
            {userTemplates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          <span className="muted">{INQUIRY_VARS.join(' ')} 자리가 채워집니다</span>
        </label>
      )}
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} placeholder="보낼 내용" />
      <div className="inbox-reply-foot small">
        <span className={`pill ${a.kind === 'mms' ? 'accent' : ''}`}>{a.kind === 'mms' ? '장문 LMS' : '단문 SMS'}</span>
        <span className="muted">{a.krBytes} byte</span>
        {missing && <span className="bad-text">○ 자리를 채워 주세요</span>}
        <button className="primary" disabled={!!blocker || sending} title={blocker} onClick={() => void send()}>
          {sending ? '보내는 중…' : '보내기'}
        </button>
      </div>
    </div>
  );
}
