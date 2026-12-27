import type { CostMeasurement } from '@twiggy/shared';
import type { AppEnv } from '../config/env.js';
import { AgentError } from './agentErrors.js';
import type { LlmToolDeclaration } from './toolRegistry.js';

export interface LlmToolCallProposal {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  /** Optional provider metadata (e.g. Gemini 2.5 thoughtSignature) echoed on multi-turn replay. */
  thoughtSignature?: string;
}

export type LlmChatMessage =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content?: string; toolCalls?: LlmToolCallProposal[] }
  | { role: 'tool'; toolName: string; callId: string; result: Record<string, unknown> };

export interface LlmGenerateRequest {
  systemPrompt: string;
  messages: LlmChatMessage[];
  tools: LlmToolDeclaration[];
  temperature: number;
  maxOutputTokens: number;
  timeoutMs: number;
  /** Optional live incremental text callback; enables true Gemini SSE streaming. */
  onTextDelta?: (delta: string) => void;
}

export interface LlmUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  estimatedCostUsd: number | null;
  costMeasurement: CostMeasurement;
}

export interface LlmGenerateResponse {
  text: string;
  toolCalls: LlmToolCallProposal[];
  usage: LlmUsage;
  provider: string;
  model: string;
}

export interface ILlmProvider {
  readonly providerName: string;
  readonly modelName: string;
  generate(request: LlmGenerateRequest): Promise<LlmGenerateResponse>;
}

/**
 * Documented standard paid-tier list pricing (USD per 1M tokens) used strictly
 * for labeled *estimated* cost reporting (distinct from free-tier actual billed cost).
 * Verified source: https://aistudio.google.com/docs/pricing#gemini-3.5-flash-lite
 * Unknown models return `unavailable` instead of fabricating zero cost.
 */
const MODEL_PRICING_USD_PER_1M: Record<string, { input: number; output: number }> = {
  'gemini-3.5-flash-lite': { input: 0.3, output: 2.5 },
  'gemini-2.5-flash': { input: 0.3, output: 2.5 },
  'gemini-2.5-flash-lite': { input: 0.1, output: 0.4 },
  'gemini-2.0-flash': { input: 0.1, output: 0.4 },
};

export function estimateCostFromUsage(
  model: string,
  inputTokens: number | null,
  outputTokens: number | null,
): Pick<LlmUsage, 'estimatedCostUsd' | 'costMeasurement'> {
  if (inputTokens === null || outputTokens === null) {
    return { estimatedCostUsd: null, costMeasurement: 'unavailable' };
  }
  const pricing = MODEL_PRICING_USD_PER_1M[model];
  if (!pricing) {
    return { estimatedCostUsd: null, costMeasurement: 'unavailable' };
  }
  const cost =
    (inputTokens * pricing.input + outputTokens * pricing.output) / 1_000_000;
  return {
    estimatedCostUsd: Number(cost.toFixed(6)),
    costMeasurement: 'estimated',
  };
}

/**
 * Gemini provider calling the official stable Google Generative Language v1beta
 * REST endpoint with native function calling, timeout, and real token usage tracking.
 */
export class GeminiLlmProvider implements ILlmProvider {
  public readonly providerName = 'gemini';

  constructor(
    private readonly apiKey: string,
    public readonly modelName: string,
  ) {}

  async generate(request: LlmGenerateRequest): Promise<LlmGenerateResponse> {
    if (!this.apiKey) {
      throw new AgentError(
        'PROVIDER_NOT_CONFIGURED',
        'GEMINI_API_KEY is not configured. Set GEMINI_API_KEY in .env to enable live Gemini responses.',
        503,
        false,
      );
    }

    // Group consecutive tool responses into a single `user` turn as required by Gemini API.
    const contents: Array<{ role: 'user' | 'model'; parts: Array<Record<string, unknown>> }> = [];
    for (const msg of request.messages) {
      if (msg.role === 'user') {
        contents.push({ role: 'user', parts: [{ text: msg.content }] });
        continue;
      }
      if (msg.role === 'assistant') {
        const parts: Array<Record<string, unknown>> = [];
        if (msg.content) parts.push({ text: msg.content });
        if (msg.toolCalls) {
          for (const call of msg.toolCalls) {
            const fcPart: Record<string, unknown> = {
              functionCall: {
                name: call.name,
                args: call.arguments,
              },
            };
            if (call.thoughtSignature) {
              fcPart.thoughtSignature = call.thoughtSignature;
            }
            parts.push(fcPart);
          }
        }
        contents.push({ role: 'model', parts: parts.length > 0 ? parts : [{ text: '' }] });
        continue;
      }
      // tool response
      const frPart: Record<string, unknown> = {
        functionResponse: {
          name: msg.toolName,
          response: msg.result,
        },
      };
      const prev = contents[contents.length - 1];
      if (
        prev &&
        prev.role === 'user' &&
        prev.parts.every((p) => 'functionResponse' in p)
      ) {
        prev.parts.push(frPart);
      } else {
        contents.push({ role: 'user', parts: [frPart] });
      }
    }

    const body: Record<string, unknown> = {
      systemInstruction: {
        parts: [{ text: request.systemPrompt }],
      },
      contents,
      generationConfig: {
        temperature: request.temperature,
        maxOutputTokens: request.maxOutputTokens,
      },
    };

    if (request.tools.length > 0) {
      body.tools = [
        {
          functionDeclarations: request.tools.map((t) => ({
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          })),
        },
      ];
      body.toolConfig = {
        functionCallingConfig: { mode: 'AUTO' },
      };
    }

    const useStreaming = typeof request.onTextDelta === 'function';
    const endpointAction = useStreaming
      ? 'streamGenerateContent?alt=sse'
      : 'generateContent';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.modelName)}:${endpointAction}`;
    const maxAttempts = 2;
    let lastError: AgentError | null = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), request.timeoutMs);
      let emittedAnyText = false;

      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': this.apiKey,
            ...(useStreaming ? { Accept: 'text/event-stream' } : {}),
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });

        if (!response.ok) {
          const status = response.status;
          const safeText = await response.text().catch(() => '');
          const retryable = status === 429 || status === 503;
          lastError = new AgentError(
            'PROVIDER_ERROR',
            `Gemini API returned HTTP ${status}: ${safeText.slice(0, 200)}`,
            status === 429 ? 429 : 502,
            retryable,
          );
          if (retryable && attempt < maxAttempts) {
            const retryAfterSec = Number(response.headers.get('retry-after'));
            const waitMs =
              Number.isFinite(retryAfterSec) && retryAfterSec > 0 && retryAfterSec <= 15
                ? retryAfterSec * 1000
                : 3000;
            await new Promise((resolve) => setTimeout(resolve, waitMs));
            continue;
          }
          throw lastError;
        }

        type GeminiPart = {
          text?: string;
          thoughtSignature?: string;
          functionCall?: { name?: string; args?: Record<string, unknown> };
        };
        type GeminiChunk = {
          candidates?: Array<{
            content?: { parts?: GeminiPart[] };
          }>;
          usageMetadata?: {
            promptTokenCount?: number;
            candidatesTokenCount?: number;
            thoughtsTokenCount?: number;
          };
        };

        const textParts: string[] = [];
        const toolCalls: LlmToolCallProposal[] = [];
        let inputTokens: number | null = null;
        let candidateTokens: number | null = null;
        let thoughtsTokens = 0;

        const processChunk = (payload: GeminiChunk): void => {
          const parts = payload.candidates?.[0]?.content?.parts ?? [];
          for (let idx = 0; idx < parts.length; idx++) {
            const part = parts[idx]!;
            if (typeof part.text === 'string' && part.text.length > 0) {
              textParts.push(part.text);
              if (useStreaming && request.onTextDelta) {
                emittedAnyText = true;
                request.onTextDelta(part.text);
              }
            }
            if (part.functionCall && typeof part.functionCall.name === 'string') {
              toolCalls.push({
                id: `call_${Date.now()}_${toolCalls.length}_${idx}`,
                name: part.functionCall.name,
                arguments: part.functionCall.args ?? {},
                ...(typeof part.thoughtSignature === 'string'
                  ? { thoughtSignature: part.thoughtSignature }
                  : {}),
              });
            }
          }
          if (typeof payload.usageMetadata?.promptTokenCount === 'number') {
            inputTokens = payload.usageMetadata.promptTokenCount;
          }
          if (typeof payload.usageMetadata?.candidatesTokenCount === 'number') {
            candidateTokens = payload.usageMetadata.candidatesTokenCount;
          }
          if (typeof payload.usageMetadata?.thoughtsTokenCount === 'number') {
            thoughtsTokens = payload.usageMetadata.thoughtsTokenCount;
          }
        };

        if (useStreaming && response.body) {
          const reader = response.body.getReader();
          const decoder = new TextDecoder('utf-8');
          let buffer = '';
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
            let boundary = buffer.indexOf('\n\n');
            while (boundary !== -1) {
              const rawEvent = buffer.slice(0, boundary);
              buffer = buffer.slice(boundary + 2);
              for (const line of rawEvent.split('\n')) {
                if (!line.startsWith('data:')) continue;
                const dataStr = line.slice(5).trim();
                if (!dataStr || dataStr === '[DONE]') continue;
                try {
                  processChunk(JSON.parse(dataStr) as GeminiChunk);
                } catch {
                  // Ignore malformed SSE keepalive frames.
                }
              }
              boundary = buffer.indexOf('\n\n');
            }
          }
          // Flush any trailing single line without terminating blank line.
          for (const line of (buffer + decoder.decode()).split('\n')) {
            if (!line.startsWith('data:')) continue;
            const dataStr = line.slice(5).trim();
            if (!dataStr || dataStr === '[DONE]') continue;
            try {
              processChunk(JSON.parse(dataStr) as GeminiChunk);
            } catch {
              // Ignore trailing partial frame.
            }
          }
        } else {
          processChunk((await response.json()) as GeminiChunk);
        }

        const outputTokens =
          candidateTokens !== null ? candidateTokens + thoughtsTokens : null;
        const cost = estimateCostFromUsage(this.modelName, inputTokens, outputTokens);

        return {
          text: (useStreaming ? textParts.join('') : textParts.join('\n')).trim(),
          toolCalls,
          usage: {
            inputTokens,
            outputTokens,
            ...cost,
          },
          provider: this.providerName,
          model: this.modelName,
        };
      } catch (err) {
        if (err instanceof AgentError) {
          if (emittedAnyText) throw err;
          throw err;
        }
        if (err instanceof Error && err.name === 'AbortError') {
          throw new AgentError(
            'PROVIDER_TIMEOUT',
            `Gemini request timed out after ${request.timeoutMs}ms`,
            504,
            !emittedAnyText,
          );
        }
        throw new AgentError(
          'PROVIDER_ERROR',
          `Gemini provider failure: ${err instanceof Error ? err.message : String(err)}`,
          502,
          !emittedAnyText,
        );
      } finally {
        clearTimeout(timer);
      }
    }

    throw lastError ?? new AgentError('PROVIDER_ERROR', 'Gemini request failed', 502, true);
  }
}

export function createLlmProvider(env: AppEnv): ILlmProvider {
  if (env.LLM_PROVIDER === 'gemini') {
    return new GeminiLlmProvider(env.GEMINI_API_KEY, env.LLM_MODEL);
  }
  throw new AgentError(
    'PROVIDER_NOT_CONFIGURED',
    `Unsupported LLM_PROVIDER: ${env.LLM_PROVIDER}`,
    500,
    false,
  );
}
