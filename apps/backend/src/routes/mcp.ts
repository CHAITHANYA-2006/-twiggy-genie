import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { AppError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { createTwiggyMcpServer, type McpServerDependencies } from '../mcp/serverFactory.js';
import { createRequireAuth } from '../middleware/auth.js';
import { AuthService } from '../services/authService.js';

export interface McpRouterOptions extends McpServerDependencies {
  authService: AuthService;
  allowedOrigins: string[];
}

function isOriginAllowed(origin: string | undefined, allowedOrigins: string[]): boolean {
  // Legitimate non-browser MCP clients omit the Origin header.
  if (!origin) return true;
  if (allowedOrigins.includes('*') || allowedOrigins.includes(origin)) return true;
  // Allow localhost / 127.0.0.1 dev origins (e.g. MCP Inspector UI).
  try {
    const parsed = new URL(origin);
    return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

export function createMcpRouter(options: McpRouterOptions): Router {
  const router = Router();
  const requireAuth = createRequireAuth(options.authService);

  // Origin check protects browser-based clients against DNS rebinding / CSRF
  // without breaking non-browser MCP clients that omit Origin.
  const checkOrigin = (req: Request, _res: Response, next: NextFunction): void => {
    const origin = req.headers.origin;
    if (!isOriginAllowed(origin, options.allowedOrigins)) {
      next(AppError.forbidden(`Origin "${origin}" is not allowed on /mcp`));
      return;
    }
    next();
  };

  router.post('/', checkOrigin, requireAuth, async (req: Request, res: Response) => {
    if (!req.auth) {
      res.status(401).json({
        jsonrpc: '2.0',
        error: { code: -32001, message: 'Authentication required' },
        id: null,
      });
      return;
    }

    const server = createTwiggyMcpServer(req.auth, req.requestId, {
      catalogService: options.catalogService,
      cartService: options.cartService,
      orderService: options.orderService,
    });

    // Stateless Streamable HTTP: commerce state is persisted in PostgreSQL,
    // eliminating session hijacking and cross-user session reuse risks.
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    res.on('close', () => {
      void transport.close();
      void server.close();
    });

    try {
      await server.connect(transport);
      // Auth is already verified and bound directly to `createTwiggyMcpServer(req.auth, ...)`.
      // Our Express `req.auth` shape differs from the SDK's OAuth `AuthInfo` type.
      await transport.handleRequest(
        req as unknown as Parameters<typeof transport.handleRequest>[0],
        res,
        req.body,
      );
    } catch (err) {
      logger.error('MCP transport error', {
        requestId: req.requestId,
        userId: req.auth.userId,
        error: err instanceof Error ? err.message : String(err),
      });
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: {
            code: -32603,
            message: 'Internal MCP server error',
          },
          id: null,
        });
      }
    }
  });

  // In stateless Streamable HTTP mode, standalone SSE GET and session DELETE are not supported.
  const methodNotAllowed = (req: Request, res: Response): void => {
    res.setHeader('Allow', 'POST');
    res.status(405).json({
      jsonrpc: '2.0',
      error: {
        code: -32000,
        message: `Method ${req.method} not allowed on stateless /mcp endpoint. Use POST.`,
      },
      id: null,
    });
  };

  router.get('/', checkOrigin, requireAuth, methodNotAllowed);
  router.delete('/', checkOrigin, requireAuth, methodNotAllowed);

  return router;
}
