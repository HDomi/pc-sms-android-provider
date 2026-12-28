const toRgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

export const isHex = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/.test(v);

/** 이 바탕 위에서 잘 보이는 검정 · 흰색 */
export function inkOn(hex: string): string {
  const [r, g, b] = toRgb(hex);
  return 0.299 * r + 0.587 * g + 0.114 * b > 110 ? '#000' : '#fff';
}

function distance(a: string, b: string): number {
  const q = toRgb(b);
  return Math.hypot(...toRgb(a).map((v, i) => v - q[i]));
}

/** 좌석표에서 헷갈릴 만큼 비슷한가 */
export const isSimilar = (a: string, b: string): boolean => distance(a, b) < 55;

/** 이미 쓴 색들과 가장 덜 비슷한 색 */
export function farColor(used: string[]): string {
  const steps = ['00', '40', '80', 'c0', 'ff'];
  const all = steps.flatMap((r) => steps.flatMap((g) => steps.map((b) => `#${r}${g}${b}`)));
  const room = (c: string) => Math.min(...used.map((u) => distance(u, c)));
  return all.reduce((best, c) => (room(c) > room(best) ? c : best));
}
