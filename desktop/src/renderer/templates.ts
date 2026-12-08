// 문자 내용 템플릿. 기본 템플릿은 코드에 고정, 사용자 템플릿은 localStorage 에 저장한다.
// localStorage 는 PC 앱 사용자 데이터 폴더에 남아서 앱을 업데이트해도 유지된다.

export interface MessageTemplate {
  id: string;
  name: string;
  body: string;
  /** 기본 템플릿: 수정 · 삭제 불가 */
  builtin?: boolean;
}

export const WEB_HEADER = '[Web 발신]';

export const BUILTIN_TEMPLATES: MessageTemplate[] = [
  { id: 'builtin:web-header', name: WEB_HEADER, body: `맨 위에 ${WEB_HEADER} 줄을 넣습니다`, builtin: true },
];

const KEY = 'messageTemplates.v1';

/** 템플릿을 적용한 새 문자 내용. 기본([Web 발신])은 맨 위에 붙이고, 사용자 템플릿은 내용을 통째로 바꾼다. */
export function applyTemplate(t: MessageTemplate, text: string): string {
  if (t.id === 'builtin:web-header') {
    if (text.startsWith(WEB_HEADER)) return text;
    return `${WEB_HEADER}\n${text}`;
  }
  return t.body;
}

export function loadUserTemplates(): MessageTemplate[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const list: unknown = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    return list
      .filter((t): t is MessageTemplate => !!t && typeof t.id === 'string' && typeof t.name === 'string' && typeof t.body === 'string')
      .map(({ id, name, body }) => ({ id, name, body }));
  } catch {
    return [];
  }
}

export function saveUserTemplates(list: MessageTemplate[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.map(({ id, name, body }) => ({ id, name, body }))));
  } catch {
    // 저장 공간 문제 등. 이번 실행 동안은 화면에 남아 있다.
  }
}

export function newTemplateId(): string {
  return `user:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}
