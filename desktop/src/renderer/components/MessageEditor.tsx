import { useRef } from 'react';
import type { Recipient } from '../../shared/phone';
import { formatNumber } from '../../shared/phone';
import { analyzeMessage, KR_SMS_BYTES, renderTemplate } from '../../shared/message';
import { applyTemplate, type MessageTemplate } from '../templates';

const MANAGE = '__manage__';

interface Props {
  template: string;
  onTemplate: (t: string) => void;
  sample?: Recipient;
  templates: MessageTemplate[];
  onManageTemplates: () => void;
}

export function MessageEditor({ template, onTemplate, sample, templates, onManageTemplates }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const preview = sample ? renderTemplate(template, { name: sample.name, number: formatNumber(sample.number) }) : template;
  const a = analyzeMessage(preview);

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
        </span>
      </h2>
      <textarea
        ref={ref}
        className="message"
        value={template}
        onChange={(e) => onTemplate(e.target.value)}
        placeholder="보낼 내용을 입력하세요. {이름} 은 받는 사람 이름으로 바뀝니다."
      />
      <div className="summary">
        <span>{a.chars}자</span>
        <span className={a.krBytes > KR_SMS_BYTES ? 'warn-text' : ''}>
          {a.krBytes} / {KR_SMS_BYTES} byte
        </span>
        {a.segments > 1 && <span className="warn-text">{a.segments}통으로 나뉘어 전송</span>}
        <button
          className="danger small-btn clear-btn"
          onClick={() => (onTemplate(''), ref.current?.focus())}
          disabled={template.length === 0}
          title="문자 내용을 모두 지웁니다"
        >
          전부 삭제
        </button>
      </div>
      {a.krBytes > KR_SMS_BYTES && (
        <div className="callout warn small">
          90바이트(한글 약 45자)를 넘으면 장문 한 통이 아니라 짧은 문자 여러 통으로 나뉘어 갑니다. 받는 폰에 따라 합쳐 보이거나 따로 보입니다. 요금도
          통 수만큼 듭니다.
        </div>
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
