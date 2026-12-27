import { Router } from 'express';
import { loginRequestSchema, signupRequestSchema } from '@twiggy/shared';
import { createRequireAuth } from '../middleware/auth.js';
import { createRateLimit } from '../middleware/rateLimit.js';
import { validateBody } from '../middleware/validate.js';
import { AuthService } from '../services/authService.js';
import { AppError } from '../lib/errors.js';

export interface AuthRouterOptions {
  authService: AuthService;
  rateLimitMax: number;
  rateLimitWindowMs: number;
}

export function createAuthRouter(options: AuthRouterOptions): Router {
  const router = Router();
  const requireAuth = createRequireAuth(options.authService);
  const authRateLimit = createRateLimit({
    keyPrefix: 'auth',
    max: options.rateLimitMax,
    windowMs: options.rateLimitWindowMs,
  });

  router.post(
    '/signup',
    authRateLimit,
    validateBody(signupRequestSchema),
    async (req, res, next) => {
      try {
        const result = await options.authService.signup(req.body);
        res.status(201).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/login',
    authRateLimit,
    validateBody(loginRequestSchema),
    async (req, res, next) => {
      try {
        const result = await options.authService.login(req.body);
        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post('/logout', requireAuth, async (req, res, next) => {
    try {
      if (!req.auth) {
        throw AppError.unauthorized();
      }
      await options.authService.revokeToken(req.auth.tokenId, req.auth.userId);
      res.status(200).json({ loggedOut: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
