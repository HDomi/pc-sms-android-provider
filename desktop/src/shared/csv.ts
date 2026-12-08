export function csvCell(v: string | number | undefined | null): string {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/** 엑셀에서 한글이 깨지지 않도록 BOM 을 붙인 CSV 문자열 */
export function toCsv(rows: (string | number | undefined | null)[][]): string {
  return '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
