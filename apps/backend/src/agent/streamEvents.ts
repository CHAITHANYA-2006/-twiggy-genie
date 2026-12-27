import type { Response } from 'express';
import type { AgentStreamEventMap, SseEventType } from '@twiggy/shared';

export type TurnEventSink = <K extends SseEventType>(
  type: K,
  data: AgentStreamEventMap[K],
) => void;

export function writeSseEvent<K extends SseEventType>(
  res: Response,
  type: K,
  data: AgentStreamEventMap[K],
): void {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
}

export function initSseHeaders(res: Response): void {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
}

export function createSseEventSink(res: Response): TurnEventSink {
  return (type, data) => {
    writeSseEvent(res, type, data);
  };
}

export function createNoopEventSink(): TurnEventSink {
  return () => undefined;
}
