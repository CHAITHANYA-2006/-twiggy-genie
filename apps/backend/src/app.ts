import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { getEnv, type AppEnv } from './config/env.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { AgentService } from './agent/agentService.js';
import { ConversationService } from './agent/conversationService.js';
import { createAuthRouter } from './routes/auth.js';
import { createCartRouter } from './routes/cart.js';
import { createChatRouter } from './routes/chat.js';
import { createEvalRouter } from './routes/eval.js';
import { createGroupsRouter } from './routes/groups.js';
import { createHealthRouter } from './routes/health.js';
import { createMcpRouter } from './routes/mcp.js';
import { createOrdersRouter } from './routes/orders.js';
import { createProfileRouter } from './routes/profile.js';
import { createRecommendationsRouter } from './routes/recommendations.js';
import { createRestaurantsRouter } from './routes/restaurants.js';
import { createSystemRouter } from './routes/system.js';
import { AuthService } from './services/authService.js';
import { CartService } from './services/cartService.js';
import { CatalogService } from './services/catalogService.js';
import { ContextRecommendationService } from './services/contextRecommendationService.js';
import { EvalService } from './services/evalService.js';
import { GroupOrderService } from './services/groupOrderService.js';
import { OrderService } from './services/orderService.js';
import { PreferenceService } from './services/preferenceService.js';
import { ProfileService } from './services/profileService.js';

export interface AppDependencies {
  env?: AppEnv;
  authService?: AuthService;
  profileService?: ProfileService;
  evalService?: EvalService;
  catalogService?: CatalogService;
  cartService?: CartService;
  orderService?: OrderService;
  conversationService?: ConversationService;
  agentService?: AgentService;
}

export function createApp(deps: AppDependencies = {}): Express {
  const env = deps.env ?? getEnv();
  const authService = deps.authService ?? new AuthService();
  const profileService = deps.profileService ?? new ProfileService();
  const evalService = deps.evalService ?? new EvalService();
  const catalogService = deps.catalogService ?? new CatalogService();
  const cartService = deps.cartService ?? new CartService();
  const orderService = deps.orderService ?? new OrderService(undefined, env);
  const preferenceService = new PreferenceService();
  const contextService = new ContextRecommendationService();
  const groupOrderService = new GroupOrderService();
  const conversationService = deps.conversationService ?? new ConversationService();
  const agentService =
    deps.agentService ??
    new AgentService({
      env,
      profileService,
      cartService,
      conversationService,
    });

  const app = express();
  app.disable('x-powered-by');
  const trustProxyHops =
    env.TRUST_PROXY !== undefined ? env.TRUST_PROXY : env.NODE_ENV === 'production' ? 1 : 0;
  if (trustProxyHops > 0) {
    app.set('trust proxy', trustProxyHops);
  }
  app.use(
    helmet({
      referrerPolicy: { policy: 'no-referrer' },
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'https:'],
          connectSrc: ["'self'"],
          fontSrc: ["'self'", 'data:'],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          frameAncestors: ["'none'"],
        },
      },
    }),
  );

  const allowedOriginSet = new Set(
    env.CORS_ORIGIN.split(',')
      .map((o) => o.trim().replace(/\/+$/, ''))
      .filter(Boolean),
  );
  if (env.PUBLIC_APP_URL) {
    allowedOriginSet.add(env.PUBLIC_APP_URL.trim().replace(/\/+$/, ''));
  }
  const allowedOrigins = [...allowedOriginSet];
  app.use(
    cors({
      origin: allowedOrigins.length > 0 ? allowedOrigins : false,
      credentials: true,
    }),
  );

  app.use((req, res, next) => {
    const incomingId = req.headers['x-request-id'];
    const requestId =
      typeof incomingId === 'string' && incomingId.length > 0 && incomingId.length <= 128
        ? incomingId
        : crypto.randomUUID();
    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);
    next();
  });

  app.use(express.json({ limit: '100kb' }));

  app.use(createHealthRouter());
  app.use(
    '/api/auth',
    createAuthRouter({
      authService,
      rateLimitMax: env.AUTH_RATE_LIMIT_MAX,
      rateLimitWindowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
    }),
  );
  app.use(
    '/api/profile',
    createProfileRouter({
      authService,
      profileService,
    }),
  );
  app.use(
    '/api/eval',
    createEvalRouter({
      evalService,
      rateLimitMax: env.EVAL_TOKEN_RATE_LIMIT_MAX,
      rateLimitWindowMs: env.EVAL_TOKEN_RATE_LIMIT_WINDOW_MS,
    }),
  );
  app.use(
    '/api/restaurants',
    createRestaurantsRouter({
      authService,
      catalogService,
    }),
  );
  app.use(
    '/api/cart',
    createCartRouter({
      authService,
      cartService,
    }),
  );
  app.use(
    '/api/orders',
    createOrdersRouter({
      authService,
      orderService,
    }),
  );
  app.use(
    '/mcp',
    createMcpRouter({
      authService,
      catalogService,
      cartService,
      orderService,
      allowedOrigins,
    }),
  );
  app.use(
    '/api/groups',
    createGroupsRouter({
      authService,
      groupOrderService,
    }),
  );
  app.use(
    '/api',
    createRecommendationsRouter({
      authService,
      preferenceService,
      contextService,
    }),
  );
  app.use(
    '/api/system',
    createSystemRouter({
      authService,
      env,
    }),
  );
  app.use(
    '/api',
    createChatRouter({
      authService,
      agentService,
      conversationService,
    }),
  );

  // Serve compiled React SPA in single-service production deployments (and when dist exists in auto mode).
  const frontendDistDir = path.resolve(env.FRONTEND_DIST_DIR);
  const indexHtmlPath = path.join(frontendDistDir, 'index.html');
  const shouldServeFrontend =
    env.SERVE_FRONTEND === 'true' ||
    (env.SERVE_FRONTEND === 'auto' &&
      env.NODE_ENV === 'production' &&
      fs.existsSync(indexHtmlPath));

  if (shouldServeFrontend && fs.existsSync(indexHtmlPath)) {
    app.use(
      express.static(frontendDistDir, {
        index: false,
        maxAge: '1h',
      }),
    );
    app.get('*', (req, res, next) => {
      if (
        req.path.startsWith('/api/') ||
        req.path === '/api' ||
        req.path === '/mcp' ||
        req.path.startsWith('/mcp/') ||
        req.path === '/health'
      ) {
        next();
        return;
      }
      res.sendFile(indexHtmlPath);
    });
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
