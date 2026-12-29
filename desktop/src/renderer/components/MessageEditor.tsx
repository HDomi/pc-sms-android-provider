import { useEffect, useRef, useState } from 'react';
import type { Recipient } from '../../shared/phone';
import { formatNumber } from '../../shared/phone';
import { analyzeMessage, KR_LMS_BYTES, KR_SMS_BYTES, renderTemplate } from '../../shared/message';
import { applyTemplate, type MessageTemplate } from '../templates';
import type { Notice } from '../App';
import { AiFillPanel } from './AiFillPanel';

const MANAGE = '__manage__';

interface Props {
  template: string;
  onTemplate: (t: string) => void;
  sample?: Recipient;
  templates: MessageTemplate[];
  onManageTemplates: () => void;
  /** 장문 제목 (장문일 때만 보낸다) */
  subject: string;
  onSubject: (s: string) => void;
  onNotice: (n: Notice) => void;
  /** AI 로 채우기에서 받는 사람을 바꿀 때 쓴다 */
  recipients: Recipient[];
  onRecipients: (r: Recipient[]) => void;
}

export function MessageEditor({ template, onTemplate, sample, templates, onManageTemplates, subject, onSubject, onNotice, recipients, onRecipients }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [fillOpen, setFillOpen] = useState(false);
  const preview = sample ? renderTemplate(template, { name: sample.name, number: formatNumber(sample.number) }) : template;
  const a = analyzeMessage(preview);
  const isMms = a.kind === 'mms';
  const limit = isMms ? KR_LMS_BYTES : KR_SMS_BYTES;

  // 90바이트를 넘으면 장문, 다시 줄면 단문으로 바뀐다. 바뀔 때마다 알린다 (내용을 지울 때는 알리지 않는다)
  const prevKind = useRef(a.kind);
  useEffect(() => {
    const prev = prevKind.current;
    prevKind.current = a.kind;
    if (prev === a.kind || !template.trim()) return;
    onNotice(
      a.kind === 'mms'
        ? { kind: 'info', text: `${KR_SMS_BYTES}바이트를 넘어 장문(LMS)으로 바뀌었습니다. 여러 통으로 나누지 않고 한 통으로 보냅니다` }
        : { kind: 'info', text: `${KR_SMS_BYTES}바이트 이하로 줄어 단문(SMS)으로 돌아왔습니다` },
    );
  }, [a.kind, template, onNotice]);

  const insert = (token: string) => {
    const el = ref.current;
    if (!el) return onTemplate(template + token);
    const { selectionStart: s, selectionEnd: e } = el;
    const next = template.slice(0, s) + token + template.slice(e);
    onTemplate(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(s + token.length, s + token.length);
    });
  };

  const pickTemplate = (value: string) => {
    if (value === MANAGE) return onManageTemplates();
    const t = templates.find((x) => x.id === value);
    if (!t) return;
    // 사용자 템플릿은 내용을 통째로 바꾸므로, 쓰던 내용이 있으면 먼저 묻는다
    if (!t.builtin && template.trim() && template !== t.body && !window.confirm(`지금 쓴 내용을 "${t.name}" 템플릿으로 바꿀까요?`)) return;
    onTemplate(applyTemplate(t, template));
    requestAnimationFrame(() => {
      const el = ref.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  };

  return (
    <section className="panel fill">
      <h2>
        <span className="num">3</span> 문자 내용
        <span className="actions">
          {/* 고르면 바로 적용하고 다시 '템플릿'으로 돌아간다 */}
          <select className="template-select" value="" onChange={(e) => pickTemplate(e.target.value)} aria-label="템플릿">
            <option value="" disabled>
              템플릿
            </option>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.builtin ? `${t.name} (기본)` : t.name}
              </option>
            ))}
            <option value={MANAGE}>템플릿 관리…</option>
          </select>
          <button onClick={() => insert('{이름}')} title="받는 사람 이름으로 바뀝니다">
            {'{이름}'} 넣기
          </button>
          <button
            className={fillOpen ? 'active' : undefined}
            onClick={() => setFillOpen((v) => !v)}
            aria-expanded={fillOpen}
            title="엑셀 한 줄 · 메모를 붙여 넣으면 AI 가 회차 · 등급 · 매수 같은 값 자리를 채웁니다"
          >
            AI로 채우기
          </button>
        </span>
      </h2>
      {fillOpen && (
        <AiFillPanel
          template={template}
          onTemplate={onTemplate}
          recipients={recipients}
          onRecipients={onRecipients}
          onClose={() => setFillOpen(false)}
          onNotice={onNotice}
        />
      )}
      <textarea
        ref={ref}
        className="message"
        value={template}
        onChange={(e) => onTemplate(e.target.value)}
        placeholder="보낼 내용을 입력하세요. {이름} 은 받는 사람 이름으로 바뀝니다."
      />
      <div className="summary">
        <span
          className={`pill kind-pill ${isMms ? 'accent' : ''}`}
          title={isMms ? `${KR_SMS_BYTES}바이트를 넘어 장문(LMS) 한 통으로 보냅니다` : `${KR_SMS_BYTES}바이트 이하라 단문(SMS) 한 통으로 보냅니다`}
        >
          {isMms ? '장문 LMS' : '단문 SMS'}
        </span>
        <span>{a.chars}자</span>
        <span className={a.krBytes > limit ? 'bad-text' : ''}>
          {a.krBytes} / {limit} byte
        </span>
        <button
          className="danger small-btn clear-btn"
          onClick={() => (onTemplate(''), ref.current?.focus())}
          disabled={template.length === 0}
          title="문자 내용을 모두 지웁니다"
        >
          전부 삭제
        </button>
      </div>
      {isMms && (
        <label className="subject-row">
          제목
          <input
            value={subject}
            maxLength={40}
            onChange={(e) => onSubject(e.target.value)}
            placeholder="장문 제목 (선택). {이름} 도 쓸 수 있습니다"
          />
        </label>
      )}
      {a.krBytes > KR_LMS_BYTES ? (
        <div className="callout error small">
          장문은 한 통에 {KR_LMS_BYTES.toLocaleString()}바이트(한글 약 1,000자)까지입니다. {(a.krBytes - KR_LMS_BYTES).toLocaleString()}바이트를 줄여 주세요.
        </div>
      ) : (
        isMms && (
          <div className="callout warn small">
            {KR_SMS_BYTES}바이트(한글 약 45자)를 넘어 장문(LMS) 한 통으로 보냅니다. 장문은 모바일 데이터망으로 나가므로 폰의 모바일 데이터가 켜져 있어야 하고,
            요금은 요금제에 따라 단문보다 비쌀 수 있습니다. 오른쪽 "장문 점검"을 확인하세요.
          </div>
        )
      )}
      {/\(광고\)/.test(template) || template.length === 0 ? null : (
        <div className="muted small">광고성 문자라면 맨 앞에 "(광고)"와 무료 수신거부 방법을 넣어야 합니다 (정보통신망법).</div>
      )}
      {sample && template && (
        <div className="preview">
          <div className="muted small">미리보기 · {sample.name || formatNumber(sample.number)}</div>
          <div className="bubble">{preview}</div>
        </div>
      )}
    </section>
  );
}
