// Google Gemini API (AI Studio 키) 호출. Electron 을 모르므로 테스트에서 fetch 를 바꿔 끼워 쓴다.
// 키는 화면으로 보내지 않고 main 프로세스에서만 쓴다.

export const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
/**
 * 쓰는 모델 (고정). 가장 싼 Flash-Lite 다 (2026-12 유료 기준 1M 토큰당 입력 $0.25 · 출력 $1.50, 무료 등급도 있음).
 * 문자 정리는 쉬운 일이라 생각(thinking) 없이 1초 안팎에 정확히 답한다 (실측).
 * -latest 별칭은 Google 이 더 비싼 새 모델로 바꿀 수 있어 쓰지 않는다. 다른 모델로 자동으로 넘어가지도 않는다.
 */
export const GEMINI_MODEL = 'gemini-3.1-flash-lite';
const TIMEOUT_MS = 30_000;
/** 붐빔(5xx) · 시간 초과면 같은 모델로 한 번 더 */
const RETRY_DELAY_MS = 2_000;

/** Gemini 오류. retryable 이면 잠시 뒤 같은 모델로 다시 해 볼 만하다 (서버 붐빔 · 시간 초과) */
export class GeminiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

type FetchLike = typeof fetch;

export interface GeminiCall {
  apiKey: string;
  model: string;
  prompt: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

/** 모델 이름 검사: 영문 · 숫자 · . - _ 만 (주소에 들어가므로) */
export function validModel(model: string): boolean {
  return /^[A-Za-z0-9._-]{1,80}$/.test(model);
}

/** JSON 으로만 답하게 하고 답 글을 돌려준다 */
export async function generateJson({ apiKey, model, prompt, fetchImpl = fetch, timeoutMs = TIMEOUT_MS }: GeminiCall): Promise<string> {
  if (!apiKey) throw new Error('Gemini API 키가 없습니다. 설정 → "AI 정리"에서 키를 넣어 주세요');
  if (!validModel(model)) throw new Error(`모델 이름이 올바르지 않습니다: ${model}`);
  const res = await request(
    fetchImpl,
    `${GEMINI_BASE}/models/${encodeURIComponent(model)}:generateContent`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0 },
      }),
    },
    timeoutMs,
  );
  const body = (await res.json().catch(() => null)) as GeminiResponse | null;
  if (!res.ok) throw new GeminiError(describeGeminiError(res.status, body, model), res.status, res.status >= 500);
  const block = body?.promptFeedback?.blockReason;
  if (block) throw new Error(`Gemini 가 요청을 거절했습니다 (${block})`);
  const cand = body?.candidates?.[0];
  const text = (cand?.content?.parts ?? [])
    .filter((p) => !p.thought)
    .map((p) => p.text ?? '')
    .join('');
  if (!text.trim()) throw new Error(`Gemini 답이 비어 있습니다${cand?.finishReason ? ` (${cand.finishReason})` : ''}`);
  return text;
}

/** 키 확인: 모델 목록을 읽어 본다 (생성 한도를 쓰지 않는다). 이 키로 GEMINI_MODEL 을 쓸 수 있는지 돌려준다 */
export async function checkGeminiKey(apiKey: string, fetchImpl: FetchLike = fetch): Promise<{ model: string; available: boolean }> {
  if (!apiKey) throw new Error('키를 넣어 주세요');
  const res = await request(fetchImpl, `${GEMINI_BASE}/models?pageSize=200`, { headers: { 'x-goog-api-key': apiKey } }, 20_000);
  const body = (await res.json().catch(() => null)) as { models?: { name?: string; supportedGenerationMethods?: string[] }[] } & GeminiResponse | null;
  if (!res.ok) throw new Error(describeGeminiError(res.status, body, ''));
  const names = (body?.models ?? [])
    .filter((m) => m.name && (m.supportedGenerationMethods ?? ['generateContent']).includes('generateContent'))
    .map((m) => m.name!.replace(/^models\//, ''));
  return { model: GEMINI_MODEL, available: names.includes(GEMINI_MODEL) };
}

async function request(fetchImpl: FetchLike, url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: ctl.signal });
  } catch (e) {
    const name = (e as Error).name;
    if (name === 'AbortError' || name === 'TimeoutError') throw new GeminiError(`Gemini 가 ${Math.round(timeoutMs / 1000)}초 안에 답하지 않았습니다`, 0, true);
    throw new GeminiError(`Gemini 에 연결하지 못했습니다. 인터넷 연결을 확인하세요 (${(e as Error).message})`, 0, false);
  } finally {
    clearTimeout(timer);
  }
}

interface GeminiResponse {
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  error?: { code?: number; message?: string; status?: string; details?: { reason?: string }[] };
}

/** 오류 응답을 사람이 읽는 말로 */
export function describeGeminiError(status: number, body: GeminiResponse | null, model: string): string {
  const err = body?.error;
  const reason = err?.details?.map((d) => d.reason).find(Boolean) ?? '';
  const msg = err?.message ? ` (${err.message.slice(0, 200)})` : '';
  if (reason === 'API_KEY_INVALID' || /API key not valid/i.test(err?.message ?? '')) return 'API 키가 맞지 않습니다. 설정 → "AI 정리"에서 키를 다시 넣어 주세요';
  if (status === 429) return '무료 사용 한도를 넘었습니다. 잠시(분당 한도) 또는 내일 오후 5시쯤(하루 한도)까지 기다린 뒤 다시 눌러 주세요';
  if (status === 404) return `모델 "${model}" 을 찾지 못했습니다. 설정 → "AI 정리"에서 모델 이름을 바꿔 주세요${msg}`;
  if (status === 401 || status === 403) return `이 키로는 Gemini 를 쓸 수 없습니다${msg}`;
  if (status === 503) return `모델 "${model}" 이 지금 붐빕니다 (Google 과부하). 잠시 뒤 다시 누르거나 모델을 바꿔 주세요`;
  if (status >= 500) return `Gemini 서버 오류입니다. 잠시 뒤 다시 눌러 주세요 (HTTP ${status})`;
  return `Gemini 오류 (HTTP ${status})${msg}`;
}

/**
 * generateJson 을 부르고, 서버 붐빔(5xx) · 시간 초과면 잠시 뒤 같은 모델로 한 번 더 부른다.
 * 한도(429) · 키 오류는 다시 해도 안 되므로 바로 던진다. 몇 번 불렀는지 같이 돌려준다.
 */
export async function generateJsonWithRetry(
  call: GeminiCall,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<{ text: string; attempts: number }> {
  try {
    return { text: await generateJson(call), attempts: 1 };
  } catch (e) {
    if (!(e instanceof GeminiError) || !e.retryable) throw e;
    await wait(RETRY_DELAY_MS);
    return { text: await generateJson(call), attempts: 2 };
  }
}
