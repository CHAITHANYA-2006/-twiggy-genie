import { Router } from 'express';
import { MCP_TOOL_NAMES } from '@twiggy/shared';
import { connectAuthenticatedMcpSession } from '../agent/mcpClient.js';
import type { AppEnv } from '../config/env.js';
import { AppError } from '../lib/errors.js';
import { extractBearerToken } from '../lib/tokens.js';
import { createRequireAuth } from '../middleware/auth.js';
import { AuthService } from '../services/authService.js';

export interface SystemRouterOptions {
  authService: AuthService;
  env: AppEnv;
}

export function createSystemRouter(options: SystemRouterOptions): Router {
  const router = Router();
  const requireAuth = createRequireAuth(options.authService);

  router.get('/info', requireAuth, async (req, res, next) => {
    try {
      if (!req.auth) throw AppError.unauthorized();
      const token = extractBearerToken(req.headers.authorization);
      const mcpUrl =
        options.env.MCP_SERVER_URL || `http://127.0.0.1:${options.env.PORT}/mcp`;

      let mcpConnected = false;
      let discoveredTools: string[] = [];
      let mcpError: string | null = null;

      if (token) {
        try {
          const session = await connectAuthenticatedMcpSession(mcpUrl, token);
          try {
            const tools = await session.listTools();
            discoveredTools = tools.map((t) => t.name);
            mcpConnected = true;
          } finally {
            await session.close();
          }
        } catch (err) {
          mcpError =
            err instanceof Error ? err.message : 'Unable to reach MCP server';
        }
      }

      const normalizedPublicBase = options.env.PUBLIC_APP_URL
        ? options.env.PUBLIC_APP_URL.trim().replace(/\/+$/, '')
        : '';

      res.status(200).json({
        provider: options.env.LLM_PROVIDER,
        model: options.env.LLM_MODEL,
        llmConfigured: Boolean(options.env.GEMINI_API_KEY),
        mcpEndpoint: '/mcp',
        publicMcpUrl: normalizedPublicBase ? `${normalizedPublicBase}/mcp` : null,
        mcpConnected,
        registeredTools: discoveredTools.length > 0 ? discoveredTools : [...MCP_TOOL_NAMES],
        mcpError,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
