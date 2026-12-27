import { getDb, type AppDatabase } from '../db/index.js';
import { toolCallLogs } from '../db/schema.js';
import { logger } from '../lib/logger.js';

const REDACTED_KEYS = new Set([
  'token',
  'authorization',
  'password',
  'confirmation_id',
  'confirmationid',
  'confirmation_token',
  'secret',
  'api_key',
  'apikey',
  'delivery_address',
  'deliveryaddress',
  'address',
  'email',
]);

function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (/^(tg_|tge_|tgc_|Bearer\s+)/i.test(value)) return '[REDACTED_TOKEN]';
    return value.length > 200 ? `${value.slice(0, 200)}...[TRUNCATED]` : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.slice(0, 10).map((item) => redactValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (REDACTED_KEYS.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactValue(v, depth + 1);
      }
    }
    return out;
  }
  return '[UNSERIALIZABLE]';
}

export interface ToolAuditEntry {
  userId: string;
  source: 'mcp' | 'agent' | 'rest';
  toolName: string;
  input: unknown;
  output?: unknown;
  status: 'success' | 'error' | 'blocked';
  errorCode?: string;
  durationMs: number;
  requestId?: string;
}

/**
 * Best-effort audit logger for tool calls.
 * Never throws so logging issues can never corrupt or duplicate commerce transactions.
 */
export async function logToolCall(
  entry: ToolAuditEntry,
  db: AppDatabase = getDb(),
): Promise<void> {
  try {
    await db.insert(toolCallLogs).values({
      userId: entry.userId,
      conversationId: null,
      source: entry.source,
      toolName: entry.toolName,
      inputSummary: redactValue(entry.input) as Record<string, unknown>,
      outputSummary:
        entry.output !== undefined
          ? (redactValue(entry.output) as Record<string, unknown>)
          : null,
      status: entry.status,
      errorCode: entry.errorCode ?? null,
      durationMs: Math.max(0, Math.round(entry.durationMs)),
      requestId: entry.requestId ?? null,
    });
  } catch (err) {
    logger.warn('Failed to persist tool call audit log', {
      toolName: entry.toolName,
      requestId: entry.requestId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
