// 문자 본문: 치환({이름}) 과 길이 계산.

export const TEMPLATE_VARS = ['{이름}', '{번호}'] as const;

export function renderTemplate(template: string, vars: { name: string; number: string }): string {
  return template
    .replace(/\{이름\}|\{name\}/g, vars.name)
    .replace(/\{번호\}|\{number\}/g, vars.number);
}

export function usesNameVar(template: string): boolean {
  return /\{이름\}|\{name\}/.test(template);
}

// GSM 03.38 기본 문자 집합. 이 안의 문자만 있으면 7비트(160자)로 간다.
const GSM7_BASIC =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM7_EXT = '^{}\\[~]|€\f';

export interface MessageAnalysis {
  chars: number; // 사람이 보는 글자 수
  encoding: 'GSM7' | 'UCS2';
  /** 안드로이드가 나누는 조각 수 (예상). 실제 값은 폰이 item.status.parts 로 알려 준다. */
  segments: number;
  /** 국내 통신사 기준 바이트 (영문 · 숫자 1, 한글 등 2). 90바이트를 넘으면 받는 쪽에서 여러 통으로 보일 수 있다. */
  krBytes: number;
}

export function analyzeMessage(text: string): MessageAnalysis {
  const chars = Array.from(text).length;
  let gsm = true;
  let gsmUnits = 0;
  let krBytes = 0;
  for (const ch of Array.from(text)) {
    krBytes += ch.charCodeAt(0) < 0x80 ? 1 : 2;
    if (GSM7_BASIC.includes(ch)) gsmUnits += 1;
    else if (GSM7_EXT.includes(ch)) gsmUnits += 2;
    else gsm = false;
  }
  if (chars === 0) return { chars, encoding: 'GSM7', segments: 0, krBytes };
  if (gsm) {
    return { chars, encoding: 'GSM7', segments: gsmUnits <= 160 ? 1 : Math.ceil(gsmUnits / 153), krBytes };
  }
  const units = text.length; // UTF-16 코드 단위
  return { chars, encoding: 'UCS2', segments: units <= 70 ? 1 : Math.ceil(units / 67), krBytes };
}

export const KR_SMS_BYTES = 90;
