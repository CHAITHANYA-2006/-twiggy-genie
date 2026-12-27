import type { NextFunction, Request, Response } from 'express';
import type { AuthenticatedContext } from '@twiggy/shared';
import { AppError } from '../lib/errors.js';
import { extractBearerToken } from '../lib/tokens.js';
import { AuthService } from '../services/authService.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthenticatedContext;
      requestId?: string;
    }
  }
}

export function createRequireAuth(authService: AuthService = new AuthService()) {
  return async function requireAuth(
    req: Request,
    _res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const rawToken = extractBearerToken(req.headers.authorization);
      if (!rawToken) {
        next(AppError.unauthorized('Missing or malformed Authorization Bearer header'));
        return;
      }
      req.auth = await authService.verifyToken(rawToken);
      next();
    } catch (err) {
      next(err);
    }
  };
}
