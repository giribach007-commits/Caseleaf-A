import { GoogleGenAI } from '@google/genai';
import type { DiscoveredModel } from '../../shared/types.ts';
import { getServerEnv } from './env.ts';

export const DEFAULT_CHAT_MODEL = 'gemini-helium';
export const DEFAULT_VISION_MODEL = 'gemini-helium';
export const DEFAULT_EMBEDDING_MODEL = 'gemini-embedding-2';
export const DEFAULT_TRANSCRIBE_MODEL = 'gemini-3.5-transcribe';

const DEPRECATED_PREFIXES = [
  'gemini-1.0',
  'gemini-1.5',
  'gemini-2.0',
  'gemini-pro',
  'gemini-pro-vision',
  'text-bison',
  'chat-bison',
  'lyria-realtime-exp',
];

export const CURATED_MODELS: DiscoveredModel[] = [
  {
    id: 'gemini-helium',
    displayName: 'Gemini Helium (Recommended)',
    description: 'Balanced speed, structured legal synthesis, and multimodal scan reading.',
    tierHint: 'standard',
    recommended: true,
  },
  {
    id: 'gemini-3.5-flash-lite',
    displayName: 'Gemini 3.5 Flash Lite',
    description: 'Fast, lower-quota model for quick document summaries and student notes.',
    tierHint: 'standard',
  },
  {
    id: 'gemini-4-hydrogen',
    displayName: 'Gemini 4 Hydrogen',
    description: 'High-efficiency general reasoning model.',
    tierHint: 'standard',
  },
];

let cachedKey = '';
let sharedAi: GoogleGenAI | null = null;
let sharedAudioAi: GoogleGenAI | null = null;

function ensureClients(): { ai: GoogleGenAI; audioAi: GoogleGenAI } {
  const { geminiApiKey } = getServerEnv();
  if (!geminiApiKey) {
    throw new GeminiUnavailableError(
      'GEMINI_API_KEY is not configured on the server. Add it in your hosting environment variables, or use Local search below.',
      503,
      'MISSING_KEY'
    );
  }
  if (!sharedAi || !sharedAudioAi || cachedKey !== geminiApiKey) {
    cachedKey = geminiApiKey;
    sharedAi = new GoogleGenAI({
      apiKey: geminiApiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    sharedAudioAi = new GoogleGenAI({
      apiKey: geminiApiKey,
      apiVersion: 'v1beta',
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return { ai: sharedAi, audioAi: sharedAudioAi };
}

export class GeminiUnavailableError extends Error {
  statusCode: number;
  code: string;

  constructor(message: string, statusCode = 503, code = 'GEMINI_ERROR') {
    super(message);
    this.name = 'GeminiUnavailableError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function normalizeGeminiError(err: unknown): GeminiUnavailableError {
  if (err instanceof GeminiUnavailableError) return err;
  const raw = err as { status?: number; code?: string | number; message?: string } | null;
  const status = typeof raw?.status === 'number' ? raw.status : 502;
  const msg = String(raw?.message ?? 'Gemini request failed.');

  if (status === 401 || status === 403 || /PERMISSION_DENIED|API_KEY_INVALID/i.test(msg)) {
    return new GeminiUnavailableError(
      'Gemini rejected the server API key (403). Check GEMINI_API_KEY in your environment settings or Settings > Secrets.',
      403,
      'INVALID_KEY'
    );
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(msg)) {
    return new GeminiUnavailableError(
      'Gemini quota or rate limit was reached (429). Wait briefly, switch to Gemini 3.5 Flash Lite in Settings, or check billing quota.',
      429,
      'RATE_LIMITED'
    );
  }
  if (status === 404 || /NOT_FOUND/i.test(msg)) {
    return new GeminiUnavailableError(
      'The selected Gemini model was not found (404). Open Settings and select another available model.',
      404,
      'MODEL_NOT_FOUND'
    );
  }
  return new GeminiUnavailableError(
    `Gemini could not complete the request (${status}). You can retry or switch to Local search.`,
    status >= 400 && status < 600 ? status : 502,
    'UPSTREAM_ERROR'
  );
}

export function sanitizeModelId(requested?: string | null): string {
  const value = (requested ?? '').trim().replace(/^models\//, '');
  if (!value || value.length > 80) return DEFAULT_CHAT_MODEL;
  if (!/^[a-z0-9._-]+$/i.test(value)) return DEFAULT_CHAT_MODEL;
  const lower = value.toLowerCase();
  if (DEPRECATED_PREFIXES.some((prefix) => lower === prefix || lower.startsWith(`${prefix}-`))) {
    return DEFAULT_CHAT_MODEL;
  }
  return value;
}

async function withRetry<T>(fn: () => Promise<T>, retries = 1): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i <= retries; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const normalized = normalizeGeminiError(err);
      if (normalized.statusCode < 500 && normalized.statusCode !== 429) {
        throw normalized;
      }
      if (i < retries) {
        await new Promise((resolve) => setTimeout(resolve, 600 * (i + 1)));
      }
    }
  }
  throw normalizeGeminiError(lastErr);
}

export async function runStructuredInteraction<T>(params: {
  model: string;
  systemInstruction: string;
  prompt: string;
  schema: Record<string, unknown>;
  thinkingLevel?: 'low' | 'medium' | 'high';
}): Promise<{ data: T; modelUsed: string }> {
  const { ai } = ensureClients();
  const modelUsed = sanitizeModelId(params.model);

  const supportsThinking =
    modelUsed.includes('helium') ||
    modelUsed.includes('gemini-4') ||
    modelUsed.includes('gemini-3');

  const rawText = await withRetry(async () => {
    const request: Record<string, unknown> = {
      model: modelUsed,
      input: params.prompt,
      system_instruction: params.systemInstruction,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: params.schema,
      },
    };
    if (supportsThinking && params.thinkingLevel && !modelUsed.includes('flash-lite')) {
      request.generation_config = { thinking_level: params.thinkingLevel };
    }
    const interaction = await ai.interactions.create(request as never);
    const text = interaction.output_text?.trim();
    if (!text) {
      throw new GeminiUnavailableError('Gemini returned an empty response.', 502, 'EMPTY_RESPONSE');
    }
    return text;
  });

  try {
    const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
    return { data: JSON.parse(cleaned) as T, modelUsed };
  } catch {
    throw new GeminiUnavailableError(
      'Gemini returned unreadable structured output. Retry the request.',
      502,
      'INVALID_JSON'
    );
  }
}

export async function testGeminiConnection(model?: string): Promise<{
  ok: boolean;
  modelUsed: string;
  latencyMs: number;
  message: string;
}> {
  const started = Date.now();
  const modelUsed = sanitizeModelId(model);
  try {
    const { ai } = ensureClients();
    const interaction = await ai.interactions.create({
      model: modelUsed,
      input: 'Reply with the single word: ready',
      store: false,
    });
    const latencyMs = Date.now() - started;
    const reply = (interaction.output_text ?? '').trim();
    if (!reply) {
      return {
        ok: false,
        modelUsed,
        latencyMs,
        message: 'Connected, but Gemini returned an empty reply.',
      };
    }
    return {
      ok: true,
      modelUsed,
      latencyMs,
      message: `Connected to ${modelUsed} in ${latencyMs} ms.`,
    };
  } catch (err) {
    const normalized = normalizeGeminiError(err);
    return {
      ok: false,
      modelUsed,
      latencyMs: Date.now() - started,
      message: normalized.message,
    };
  }
}

export async function discoverGeminiModels(): Promise<{
  models: DiscoveredModel[];
  source: 'live' | 'curated';
  note?: string;
}> {
  const { geminiApiKey } = getServerEnv();
  if (!geminiApiKey) {
    return {
      models: CURATED_MODELS,
      source: 'curated',
      note: 'Showing default compatible models because GEMINI_API_KEY is not configured on the server.',
    };
  }
  try {
    const { ai } = ensureClients();
    const pager = await ai.models.list({ config: { pageSize: 50 } });
    const discovered: DiscoveredModel[] = [];
    const seen = new Set<string>();

    for await (const item of pager) {
      const id = String(item.name ?? '').replace(/^models\//, '');
      if (!id || seen.has(id)) continue;
      const lower = id.toLowerCase();
      if (!lower.startsWith('gemini-')) continue;
      if (DEPRECATED_PREFIXES.some((p) => lower === p || lower.startsWith(`${p}-`))) continue;
      if (
        lower.includes('embedding') ||
        lower.includes('image') ||
        lower.includes('tts') ||
        lower.includes('live') ||
        lower.includes('transcribe') ||
        lower.includes('omni') ||
        lower.includes('decision')
      ) {
        continue;
      }
      seen.add(id);
      const isPaid =
        lower.includes('4-neon') || lower.includes('4-carbon') || lower.includes('4-argon');
      discovered.push({
        id,
        displayName: item.displayName || id,
        description: item.description || 'Discovered Gemini text and multimodal model.',
        tierHint: isPaid ? 'paid' : 'standard',
        recommended: id === DEFAULT_CHAT_MODEL,
      });
    }

    for (const curated of CURATED_MODELS) {
      if (!seen.has(curated.id)) {
        discovered.unshift(curated);
      }
    }

    discovered.sort((a, b) => Number(Boolean(b.recommended)) - Number(Boolean(a.recommended)));
    return {
      models: discovered.slice(0, 20),
      source: 'live',
      note: `Discovered ${discovered.length} compatible Gemini models from your server key.`,
    };
  } catch (err) {
    const normalized = normalizeGeminiError(err);
    return {
      models: CURATED_MODELS,
      source: 'curated',
      note: `${normalized.message} Showing curated defaults instead.`,
    };
  }
}

export async function embedTexts(texts: string[]): Promise<Array<number[] | null>> {
  const { geminiApiKey } = getServerEnv();
  if (!geminiApiKey || texts.length === 0) {
    return texts.map(() => null);
  }
  try {
    const { ai } = ensureClients();
    const results: Array<number[] | null> = [];
    const batchSize = 8;
    for (let i = 0; i < texts.length; i += batchSize) {
      const slice = texts.slice(i, i + batchSize).map((t) => t.slice(0, 4000));
      const response = await ai.models.embedContent({
        model: DEFAULT_EMBEDDING_MODEL,
        contents: slice,
        config: { outputDimensionality: 768 },
      });
      const embeddings = response.embeddings ?? [];
      for (let j = 0; j < slice.length; j++) {
        results.push(embeddings[j]?.values ?? null);
      }
    }
    return results;
  } catch {
    return texts.map(() => null);
  }
}

export async function ocrMediaWithVision(params: {
  base64Data: string;
  mimeType: string;
  model?: string;
}): Promise<string> {
  const { ai } = ensureClients();
  const modelUsed = sanitizeModelId(params.model || DEFAULT_VISION_MODEL);
  const blockType = params.mimeType === 'application/pdf' ? 'document' : 'image';

  const interaction = await withRetry(async () =>
    ai.interactions.create({
      model: modelUsed,
      store: false,
      system_instruction:
        'You transcribe scanned Indian legal documents faithfully. Preserve exact clauses, provisos, dates, exceptions, and negations. If any digit, amount, or name is blurry or illegible, write [illegible] instead of guessing. Never infer whether a signature block is validly signed.',
      input: [
        {
          type: blockType,
          mime_type: params.mimeType,
          data: params.base64Data,
        } as never,
        {
          type: 'text',
          text: 'Transcribe all readable text verbatim from this document page. Do not add commentary or summarize.',
        },
      ],
    })
  );
  return (interaction.output_text ?? '').trim();
}

export async function transcribeMedia(params: {
  base64Data: string;
  mimeType: string;
}): Promise<string> {
  const { audioAi, ai } = ensureClients();
  const isVideo = params.mimeType.startsWith('video/');

  if (!isVideo) {
    const interaction = await withRetry(async () =>
      audioAi.interactions.create({
        model: DEFAULT_TRANSCRIBE_MODEL,
        store: false,
        input: [
          {
            type: 'audio',
            mime_type: params.mimeType,
            data: params.base64Data,
          } as never,
          {
            type: 'text',
            text: 'Transcribe this audio accurately with speaker labels if clear and [MM:SS] timestamps at the start of each utterance. Support English, Hindi, and Hinglish verbatim.',
          },
        ],
      })
    );
    return (interaction.output_text ?? '').trim();
  }

  const interaction = await withRetry(async () =>
    ai.interactions.create({
      model: DEFAULT_VISION_MODEL,
      store: false,
      input: [
        {
          type: 'video',
          mime_type: params.mimeType,
          data: params.base64Data,
        } as never,
        {
          type: 'text',
          text: 'Transcribe spoken dialogue from this video with [MM:SS] timestamps. Do not invent words that are unclear; mark them [inaudible].',
        },
      ],
    })
  );
  return (interaction.output_text ?? '').trim();
}
