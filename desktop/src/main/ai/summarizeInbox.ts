import { buildInboxPrompt, parseInboxAnswer, type InboxSummary, type SummarizeThread } from '../../shared/inbox';
import { GEMINI_MODEL, generateJsonWithRetry } from './Gemini';

/** 한 번에 AI 에 보낼 번호 수. 넘으면 나눠 보낸다 (버튼 한 번 = 보통 요청 1건) */
const PER_CALL = 60;
/** 번호 하나에서 AI 에 보낼 최근 문자 수 · 글자 수 */
const PER_THREAD_MESSAGES = 8;
const PER_MESSAGE_CHARS = 600;

/** 화면에서 넘어온 값을 검사해 정리한다 (IPC 라 모양을 믿지 않는다) */
export function sanitizeThreads(input: unknown): SummarizeThread[] {
  if (!Array.isArray(input)) return [];
  const out: SummarizeThread[] = [];
  for (const t of input.slice(0, 500)) {
    if (!t || typeof t !== 'object') continue;
    const r = t as Record<string, unknown>;
    const number = String(r.number ?? '');
    if (!number || !Array.isArray(r.messages)) continue;
    const messages = r.messages
      .map((m) => ({ at: Number((m as Record<string, unknown>)?.at) || 0, body: String((m as Record<string, unknown>)?.body ?? '').slice(0, PER_MESSAGE_CHARS) }))
      .filter((m) => m.body.trim())
      .slice(-PER_THREAD_MESSAGES);
    if (messages.length) out.push({ number, messages });
  }
  return out;
}

/** 번호별 문자를 Gemini 로 정리한다. 결과는 번호 → 정리 */
export async function summarizeInbox(
  threads: SummarizeThread[],
  showInfo: string,
  apiKey: string,
  opts: { fetchImpl?: typeof fetch; now?: number; wait?: (ms: number) => Promise<void>; onCall?: (attempts: number) => void } = {},
): Promise<Record<string, InboxSummary>> {
  const result: Record<string, InboxSummary> = {};
  for (let i = 0; i < threads.length; i += PER_CALL) {
    const chunk = threads.slice(i, i + PER_CALL);
    const prompt = buildInboxPrompt(chunk, showInfo, opts.now);
    const { text, attempts } = await generateJsonWithRetry({ apiKey, model: GEMINI_MODEL, prompt, fetchImpl: opts.fetchImpl }, opts.wait);
    opts.onCall?.(attempts);
    for (const [number, s] of parseInboxAnswer(text, chunk)) result[number] = s;
  }
  return result;
}
