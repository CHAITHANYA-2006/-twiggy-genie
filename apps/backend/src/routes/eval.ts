import { Router } from 'express';
import { evalTokenRequestSchema } from '@twiggy/shared';
import { createRateLimit } from '../middleware/rateLimit.js';
import { validateBody } from '../middleware/validate.js';
import { EvalService } from '../services/evalService.js';

export interface EvalRouterOptions {
  evalService: EvalService;
  rateLimitMax: number;
  rateLimitWindowMs: number;
}

export function createEvalRouter(options: EvalRouterOptions): Router {
  const router = Router();
  const evalRateLimit = createRateLimit({
    keyPrefix: 'eval-token',
    max: options.rateLimitMax,
    windowMs: options.rateLimitWindowMs,
  });

  router.post(
    '/token',
    evalRateLimit,
    validateBody(evalTokenRequestSchema),
    async (req, res, next) => {
      try {
        const result = await options.evalService.createEvalToken(req.body);
        res.status(201).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
