import { and, asc, desc, eq } from 'drizzle-orm';
import {
  type AgentOutcome,
  type ConversationDetail,
  type ConversationMessage,
  type ConversationSummary,
  type CostMeasurement,
  type MessageRole,
} from '@twiggy/shared';
import { getDb, type AppDatabase } from '../db/index.js';
import { agentTurnLogs, conversations, messages } from '../db/schema.js';
import { AgentError } from './agentErrors.js';
import {
  createInitialConversationState,
  normalizeStoredState,
  sanitizeConversationState,
  type StoredConversationState,
} from './conversationState.js';

export interface LoadedConversation {
  id: string;
  userId: string;
  title: string | null;
  sessionNumber: number;
  state: StoredConversationState;
  internalConfirmationId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AgentTurnLogInput {
  conversationId: string;
  userId: string;
  requestId?: string;
  provider: string;
  model: string;
  modelCallCount: number;
  executedToolCallCount: number;
  blockedToolCallCount: number;
  inputTokens: number | null;
  outputTokens: number | null;
  estimatedCostUsd: number | null;
  costMeasurement: CostMeasurement;
  totalLatencyMs: number;
  toolLatencies: Array<{ toolName: string; durationMs: number; status: string }>;
  errors: Array<{ code: string; message: string }>;
  recoveryAttempts: number;
  outcome: AgentOutcome;
}

const activeConversationLocks = new Map<string, Promise<void>>();

/**
 * Serializes concurrent agent turns for the same conversation ID.
 * Cross-instance duplicate order protection is additionally enforced by PostgreSQL row locks.
 */
export async function withConversationLock<T>(
  conversationId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const previous = activeConversationLocks.get(conversationId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.then(() => current);
  activeConversationLocks.set(conversationId, chained);

  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (activeConversationLocks.get(conversationId) === chained) {
      activeConversationLocks.delete(conversationId);
    }
  }
}

export class ConversationService {
  constructor(private readonly db: AppDatabase = getDb()) {}

  async createConversation(
    userId: string,
    title?: string | null,
  ): Promise<LoadedConversation> {
    const initialState = createInitialConversationState(1);
    const [row] = await this.db
      .insert(conversations)
      .values({
        userId,
        title: title ? title.slice(0, 120) : null,
        sessionNumber: 1,
        state: initialState as unknown as Record<string, unknown>,
        internalConfirmationId: null,
      })
      .returning();

    if (!row) {
      throw new Error('Failed to create conversation');
    }

    return {
      id: row.id,
      userId: row.userId,
      title: row.title,
      sessionNumber: row.sessionNumber,
      state: initialState,
      internalConfirmationId: null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  async loadOwnedConversation(
    userId: string,
    conversationId: string,
  ): Promise<LoadedConversation> {
    const [row] = await this.db
      .select()
      .from(conversations)
      .where(
        and(eq(conversations.id, conversationId), eq(conversations.userId, userId)),
      )
      .limit(1);

    if (!row) {
      throw new AgentError(
        'CONVERSATION_NOT_FOUND',
        'Conversation not found',
        404,
        false,
      );
    }

    return {
      id: row.id,
      userId: row.userId,
      title: row.title,
      sessionNumber: row.sessionNumber,
      state: normalizeStoredState(row.state, row.sessionNumber),
      internalConfirmationId: row.internalConfirmationId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  async saveConversationState(
    userId: string,
    conversationId: string,
    state: StoredConversationState,
    internalConfirmationId: string | null,
    options: { title?: string | null; sessionNumber?: number } = {},
  ): Promise<void> {
    await this.db
      .update(conversations)
      .set({
        state: state as unknown as Record<string, unknown>,
        internalConfirmationId,
        ...(options.title !== undefined ? { title: options.title } : {}),
        ...(options.sessionNumber !== undefined
          ? { sessionNumber: options.sessionNumber }
          : {}),
        updatedAt: new Date(),
      })
      .where(
        and(eq(conversations.id, conversationId), eq(conversations.userId, userId)),
      );
  }

  async appendMessage(
    userId: string,
    conversationId: string,
    role: MessageRole,
    content: string,
    metadata: Record<string, unknown> | null = null,
  ): Promise<ConversationMessage> {
    const [row] = await this.db
      .insert(messages)
      .values({
        userId,
        conversationId,
        role,
        content,
        metadata,
      })
      .returning();

    if (!row) {
      throw new Error('Failed to append message');
    }

    await this.db
      .update(conversations)
      .set({ updatedAt: new Date() })
      .where(
        and(eq(conversations.id, conversationId), eq(conversations.userId, userId)),
      );

    return {
      id: row.id,
      conversationId: row.conversationId,
      role: row.role,
      content: row.content,
      metadata: (row.metadata as Record<string, unknown> | null) ?? null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async getRecentMessages(
    userId: string,
    conversationId: string,
    limit: number,
  ): Promise<ConversationMessage[]> {
    const rows = await this.db
      .select()
      .from(messages)
      .where(
        and(eq(messages.conversationId, conversationId), eq(messages.userId, userId)),
      )
      .orderBy(desc(messages.createdAt))
      .limit(limit);

    return rows.reverse().map((row) => ({
      id: row.id,
      conversationId: row.conversationId,
      role: row.role,
      content: row.content,
      metadata: (row.metadata as Record<string, unknown> | null) ?? null,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  async listConversations(userId: string): Promise<ConversationSummary[]> {
    const rows = await this.db
      .select()
      .from(conversations)
      .where(eq(conversations.userId, userId))
      .orderBy(desc(conversations.updatedAt))
      .limit(50);

    return rows.map((row) => {
      const state = normalizeStoredState(row.state, row.sessionNumber);
      return {
        id: row.id,
        title: row.title,
        confirmationStage: state.confirmationStage,
        sessionNumber: row.sessionNumber,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      };
    });
  }

  async getConversationDetail(
    userId: string,
    conversationId: string,
  ): Promise<ConversationDetail> {
    const conv = await this.loadOwnedConversation(userId, conversationId);
    const msgs = await this.db
      .select()
      .from(messages)
      .where(
        and(eq(messages.conversationId, conversationId), eq(messages.userId, userId)),
      )
      .orderBy(asc(messages.createdAt))
      .limit(100);

    return {
      id: conv.id,
      title: conv.title,
      confirmationStage: conv.state.confirmationStage,
      sessionNumber: conv.sessionNumber,
      createdAt: conv.createdAt.toISOString(),
      updatedAt: conv.updatedAt.toISOString(),
      state: sanitizeConversationState(conv.state),
      messages: msgs.map((m) => ({
        id: m.id,
        conversationId: m.conversationId,
        role: m.role,
        content: m.content,
        metadata: (m.metadata as Record<string, unknown> | null) ?? null,
        createdAt: m.createdAt.toISOString(),
      })),
    };
  }

  async getConversationMessages(
    userId: string,
    conversationId: string,
    limit = 50,
  ): Promise<ConversationMessage[]> {
    await this.loadOwnedConversation(userId, conversationId);
    const bounded = Math.min(Math.max(1, limit), 100);
    const rows = await this.db
      .select()
      .from(messages)
      .where(
        and(eq(messages.conversationId, conversationId), eq(messages.userId, userId)),
      )
      .orderBy(asc(messages.createdAt))
      .limit(bounded);

    return rows.map((row) => ({
      id: row.id,
      conversationId: row.conversationId,
      role: row.role,
      content: row.content,
      metadata: (row.metadata as Record<string, unknown> | null) ?? null,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  async logAgentTurn(entry: AgentTurnLogInput): Promise<void> {
    try {
      await this.db.insert(agentTurnLogs).values({
        conversationId: entry.conversationId,
        userId: entry.userId,
        requestId: entry.requestId ?? null,
        provider: entry.provider,
        model: entry.model,
        modelCallCount: entry.modelCallCount,
        executedToolCallCount: entry.executedToolCallCount,
        blockedToolCallCount: entry.blockedToolCallCount,
        inputTokens: entry.inputTokens,
        outputTokens: entry.outputTokens,
        estimatedCostUsd: entry.estimatedCostUsd,
        costMeasurement: entry.costMeasurement,
        totalLatencyMs: Math.max(0, Math.round(entry.totalLatencyMs)),
        toolLatencies: entry.toolLatencies,
        errors: entry.errors,
        recoveryAttempts: entry.recoveryAttempts,
        outcome: entry.outcome,
      });
    } catch {
      // Best-effort observability; never disrupt completed turn outcomes.
    }
  }
}
