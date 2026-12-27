import { Router } from 'express';
import { chatRequestSchema } from '@twiggy/shared';
import { AgentError } from '../agent/agentErrors.js';
import type { AgentService } from '../agent/agentService.js';
import type { ConversationService } from '../agent/conversationService.js';
import {
  createSseEventSink,
  initSseHeaders,
  writeSseEvent,
} from '../agent/streamEvents.js';
import { AppError } from '../lib/errors.js';
import { extractBearerToken } from '../lib/tokens.js';
import { createRequireAuth } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { AuthService } from '../services/authService.js';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ChatRouterOptions {
  authService: AuthService;
  agentService: AgentService;
  conversationService: ConversationService;
}

export function createChatRouter(options: ChatRouterOptions): Router {
  const router = Router();
  const requireAuth = createRequireAuth(options.authService);

  router.use(requireAuth);

  router.post('/chat', validateBody(chatRequestSchema), async (req, res, next) => {
    if (!req.auth) {
      next(AppError.unauthorized());
      return;
    }
    const bearerToken = extractBearerToken(req.headers.authorization);
    if (!bearerToken) {
      next(AppError.unauthorized());
      return;
    }

    // Verify ownership BEFORE opening SSE stream so unauthorized access returns clean HTTP 404.
    if (req.body.conversationId) {
      try {
        await options.conversationService.loadOwnedConversation(
          req.auth.userId,
          req.body.conversationId,
        );
      } catch (err) {
        if (err instanceof AgentError && err.code === 'CONVERSATION_NOT_FOUND') {
          next(AppError.notFound('Conversation not found'));
          return;
        }
        next(err);
        return;
      }
    }

    initSseHeaders(res);
    const emit = createSseEventSink(res);

    try {
      await options.agentService.runTurn({
        userId: req.auth.userId,
        bearerToken,
        requestId: req.requestId ?? 'unknown',
        request: req.body,
        emit,
      });
    } catch (err) {
      const code = err instanceof AgentError ? err.code : 'INTERNAL_ERROR';
      const message =
        err instanceof AgentError
          ? err.message
          : 'An unexpected error occurred while running Genie.';
      const recoverable = err instanceof AgentError ? err.recoverable : false;
      writeSseEvent(res, 'error', { code, message, recoverable });
      writeSseEvent(res, 'done', {
        conversationId: req.body.conversationId ?? '',
        outcome: 'error',
        confirmationStage: 'idle',
        metrics: {
          provider: 'gemini',
          model: 'unavailable',
          modelCallCount: 0,
          executedToolCallCount: 0,
          blockedToolCallCount: 0,
          inputTokens: null,
          outputTokens: null,
          estimatedCostUsd: null,
          costMeasurement: 'unavailable',
          totalLatencyMs: 0,
        },
      });
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  router.get('/conversations', async (req, res, next) => {
    try {
      if (!req.auth) throw AppError.unauthorized();
      const items = await options.conversationService.listConversations(req.auth.userId);
      res.status(200).json({ conversations: items });
    } catch (err) {
      next(err);
    }
  });

  router.get('/conversations/:id', async (req, res, next) => {
    try {
      if (!req.auth) throw AppError.unauthorized();
      const id = String(req.params.id ?? '').trim();
      if (!UUID_REGEX.test(id)) throw AppError.notFound('Conversation not found');
      const detail = await options.conversationService.getConversationDetail(
        req.auth.userId,
        id,
      );
      res.status(200).json(detail);
    } catch (err) {
      if (err instanceof AgentError && err.code === 'CONVERSATION_NOT_FOUND') {
        next(AppError.notFound('Conversation not found'));
        return;
      }
      next(err);
    }
  });

  router.get('/conversations/:id/messages', async (req, res, next) => {
    try {
      if (!req.auth) throw AppError.unauthorized();
      const id = String(req.params.id ?? '').trim();
      if (!UUID_REGEX.test(id)) throw AppError.notFound('Conversation not found');
      const limit = Number(req.query.limit ?? 50);
      const msgs = await options.conversationService.getConversationMessages(
        req.auth.userId,
        id,
        Number.isFinite(limit) ? limit : 50,
      );
      res.status(200).json({ messages: msgs });
    } catch (err) {
      if (err instanceof AgentError && err.code === 'CONVERSATION_NOT_FOUND') {
        next(AppError.notFound('Conversation not found'));
        return;
      }
      next(err);
    }
  });

  return router;
}
