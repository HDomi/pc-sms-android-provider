// 번호 목록 붙여넣기 · 파일 내용을 받는 사람 목록으로 바꾼다.
// 엑셀에서 복사한 내용(탭 구분), CSV(쉼표), 번호만 한 줄씩 모두 받는다.

export interface Recipient {
  number: string; // 숫자만 (국내는 0으로 시작, 해외는 + 로 시작)
  name: string;
  line: number; // 1부터
}

export interface InvalidLine {
  line: number;
  raw: string;
  reason: string;
}

export interface ParseResult {
  recipients: Recipient[];
  invalid: InvalidLine[];
  duplicates: number;
}

/** 번호 하나를 정규화한다. 번호로 볼 수 없으면 null. */
export function normalizeNumber(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // 번호에 쓰이는 문자 외의 글자가 섞여 있으면 번호가 아니다 (이름 칸 등).
  if (!/^[+\d\s\-().]+$/.test(trimmed)) return null;
  const plus = trimmed.startsWith('+');
  let digits = trimmed.replace(/\D/g, '');
  if (!digits) return null;

  // +82 10 1234 5678 / 82-10-... → 010...
  if (plus && digits.startsWith('82')) digits = '0' + digits.slice(2).replace(/^0/, '');
  else if (!plus && digits.startsWith('82') && digits.length >= 11 && digits[2] === '1') digits = '0' + digits.slice(2);
  else if (plus) return /^\d{7,15}$/.test(digits) ? '+' + digits : null;

  // 엑셀이 앞자리 0을 지운 경우: 1012345678 → 01012345678
  if (/^1[016789]\d{7,8}$/.test(digits)) digits = '0' + digits;

  if (/^01[016789]\d{7,8}$/.test(digits)) return digits; // 휴대폰
  if (/^0[2-9]\d{7,9}$/.test(digits)) return digits; // 지역번호 · 인터넷전화
  if (/^1[5-9]\d{6}$/.test(digits)) return digits; // 1588-xxxx 등 대표번호
  return null;
}

/** 화면 표시용: 01012345678 → 010-1234-5678 */
export function formatNumber(n: string): string {
  if (n.startsWith('+')) return n;
  if (/^02\d{7,8}$/.test(n)) return n.replace(/^(02)(\d{3,4})(\d{4})$/, '$1-$2-$3');
  if (/^0\d{9,10}$/.test(n)) return n.replace(/^(0\d{2})(\d{3,4})(\d{4})$/, '$1-$2-$3');
  if (/^1\d{7}$/.test(n)) return n.replace(/^(\d{4})(\d{4})$/, '$1-$2');
  return n;
}

// 칸 구분: 탭(엑셀) · 쉼표 · 세미콜론. 줄 구분: 줄바꿈. 칸 안에서는 공백으로 한 번 더 나눈다.
const CELL_SPLIT = /[\t,;]/;
const NUMBERISH = /^[+\d\-().]+$/;

interface CellParse {
  numbers: string[];
  names: string[];
  bad: string[]; // 숫자처럼 생겼지만 번호가 아닌 조각
}

/**
 * 칸 하나를 공백으로 나눠 번호와 이름을 가른다.
 * 공백 구분 목록("01011112222 01033334444")과 띄어 쓴 번호("010 1234 5678")를 둘 다 받기 위해,
 * 숫자 조각은 그 자체로 번호가 되면 바로 끊고, 아니면 다음 숫자 조각과 이어 붙여 본다.
 */
function parseCell(cell: string): CellParse {
  const out: CellParse = { numbers: [], names: [], bad: [] };
  let buf = '';
  const flush = () => {
    if (!buf) return;
    const n = normalizeNumber(buf);
    if (n) out.numbers.push(n);
    else out.bad.push(buf);
    buf = '';
  };
  for (const tok of cell.split(/\s+/).filter(Boolean)) {
    if (!NUMBERISH.test(tok) || !/\d/.test(tok)) {
      flush();
      out.names.push(tok);
      continue;
    }
    if (buf && normalizeNumber(buf)) flush(); // 앞 조각이 이미 번호면 끊는다
    buf = buf ? buf + ' ' + tok : tok;
  }
  flush();
  return out;
}

/**
 * 붙여넣은 텍스트를 받는 사람 목록으로 바꾼다. 같은 번호는 처음 것만 남긴다.
 * - 줄바꿈 · 쉼표 · 세미콜론 · 탭 · 공백으로 구분
 * - 엑셀에서 [이름, 번호] 행을 복사하면 이름이 붙는다 ("홍길동 010-1234-5678" 처럼 한 칸에 같이 있어도 됨)
 * - 숫자가 없는 줄은 머리글로 보고 넘긴다
 */
export function parseRecipientList(text: string): ParseResult {
  const recipients: Recipient[] = [];
  const invalid: InvalidLine[] = [];
  const seen = new Set<string>();
  let duplicates = 0;

  const add = (number: string, name: string, line: number) => {
    if (seen.has(number)) {
      duplicates++;
      return;
    }
    seen.add(number);
    recipients.push({ number, name, line });
  };

  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  lines.forEach((rawLine, idx) => {
    const line = idx + 1;
    const raw = rawLine.trim();
    if (!raw) return;
    const cells = raw
      .split(CELL_SPLIT)
      .map((c) => c.trim().replace(/^"(.*)"$/, '$1').trim())
      .filter(Boolean);

    const entries: { number: string; name: string }[] = [];
    const rowNames: string[] = [];
    for (const cell of cells) {
      const p = parseCell(cell);
      for (const b of p.bad) invalid.push({ line, raw: b, reason: '번호 형식이 아님' });
      const name = p.names.join(' ');
      if (p.numbers.length === 0) {
        if (name) rowNames.push(name);
      } else if (p.numbers.length === 1) {
        entries.push({ number: p.numbers[0], name });
      } else {
        // 한 칸에 번호가 여러 개면 이름을 누구 것인지 알 수 없으므로 붙이지 않는다.
        for (const n of p.numbers) entries.push({ number: n, name: '' });
      }
    }
    // 엑셀 행처럼 이름 칸과 번호 칸이 따로면, 번호가 하나일 때 그 행의 이름을 붙인다.
    if (entries.length === 1 && !entries[0].name && rowNames.length) entries[0].name = rowNames[0];
    for (const e of entries) add(e.number, e.name, line);
  });

  return { recipients, invalid, duplicates };
}

/** 이미 있는 목록에 새로 파싱한 목록을 붙인다 (중복 번호는 건너뜀). */
export function mergeRecipients(existing: Recipient[], incoming: Recipient[]): { list: Recipient[]; added: number; duplicates: number } {
  const seen = new Set(existing.map((r) => r.number));
  const list = existing.slice();
  let duplicates = 0;
  for (const r of incoming) {
    if (seen.has(r.number)) {
      duplicates++;
      continue;
    }
    seen.add(r.number);
    list.push(r);
  }
  return { list, added: list.length - existing.length, duplicates };
}
