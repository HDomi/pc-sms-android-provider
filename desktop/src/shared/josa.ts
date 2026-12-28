/** 앞말의 받침에 맞는 "으로/로". 한글로 끝나지 않으면 "(으)로" */
export function withRo(word: string): string {
  const c = word.trim().charCodeAt(word.trim().length - 1) - 0xac00;
  if (!(c >= 0 && c <= 11171)) return `${word}(으)로`;
  const last = c % 28;
  return `${word}${last === 0 || last === 8 ? '로' : '으로'}`;
}
