import type { AgentStreamEventMap, SseEventType } from '@twiggy/shared';

export type ParsedSseEvent = {
  [K in SseEventType]: {
    type: K;
    data: AgentStreamEventMap[K];
  };
}[SseEventType];

/**
 * Chunk-safe UTF-8 SSE parser for Fetch ReadableStream responses.
 * Handles arbitrary TCP/chunk boundaries, CRLF/LF newlines, and multi-byte UTF-8 characters (e.g. ₹).
 */
export async function consumeSseStream(
  response: Response,
  onEvent: (event: ParsedSseEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (!response.body) {
    throw new Error('Streaming response body is unavailable');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const dispatchBlock = (rawBlock: string) => {
    const normalized = rawBlock.replace(/\r\n/g, '\n');
    const lines = normalized.split('\n');
    let eventName: string | null = null;
    const dataLines: string[] = [];

    for (const line of lines) {
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }

    if (!eventName || dataLines.length === 0) return;
    try {
      const parsed = JSON.parse(dataLines.join('\n')) as unknown;
      onEvent({
        type: eventName as SseEventType,
        data: parsed,
      } as ParsedSseEvent);
    } catch {
      // Ignore malformed SSE payloads rather than crashing UI rendering.
    }
  };

  try {
    while (true) {
      if (signal?.aborted) break;
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const normalized = buffer.replace(/\r\n/g, '\n');
      const parts = normalized.split('\n\n');
      buffer = parts.pop() ?? '';
      for (const block of parts) {
        if (block.trim().length > 0) {
          dispatchBlock(block);
        }
      }
    }

    buffer += decoder.decode();
    if (buffer.trim().length > 0) {
      dispatchBlock(buffer);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore release errors on cancelled streams.
    }
  }
}
