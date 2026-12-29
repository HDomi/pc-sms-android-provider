import { FILL_INFO_MAX, FILL_TEMPLATE_MAX, annotateWeekdays, buildFillPrompt, maskNumbers, parseFillAnswer, type FillResult } from '../../shared/fill';
import { GEMINI_MODEL, generateJsonWithRetry } from './Gemini';

/** 붙여 넣은 정보로 문자 내용의 값 자리를 채운다 (요청 1건). 전화번호는 가려서 보낸다 */
export async function fillMessage(
  template: string,
  info: string,
  apiKey: string,
  opts: { fetchImpl?: typeof fetch; now?: number; wait?: (ms: number) => Promise<void> } = {},
): Promise<FillResult & { attempts: number }> {
  const now = opts.now ?? Date.now();
  const t = template.slice(0, FILL_TEMPLATE_MAX);
  if (!t.trim()) throw new Error('문자 내용(틀)을 먼저 넣어 주세요. 템플릿을 고르면 됩니다');
  if (!info.trim()) throw new Error('채울 정보를 붙여 넣어 주세요');
  const { masked, numbers } = maskNumbers(info.slice(0, FILL_INFO_MAX));
  const prompt = buildFillPrompt(t, annotateWeekdays(masked, now), now);
  const { text, attempts } = await generateJsonWithRetry({ apiKey, model: GEMINI_MODEL, prompt, fetchImpl: opts.fetchImpl }, opts.wait);
  return { ...parseFillAnswer(text, numbers, now), numbers, attempts };
}
