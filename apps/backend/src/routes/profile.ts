import { Router } from 'express';
import { updateProfileSchema } from '@twiggy/shared';
import { AppError } from '../lib/errors.js';
import { createRequireAuth } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { AuthService } from '../services/authService.js';
import { ProfileService } from '../services/profileService.js';

export interface ProfileRouterOptions {
  authService: AuthService;
  profileService: ProfileService;
}

export function createProfileRouter(options: ProfileRouterOptions): Router {
  const router = Router();
  const requireAuth = createRequireAuth(options.authService);

  router.use(requireAuth);

  router.get('/', async (req, res, next) => {
    try {
      if (!req.auth) {
        throw AppError.unauthorized();
      }
      const profile = await options.profileService.getProfileByUserId(req.auth.userId);
      res.status(200).json(profile);
    } catch (err) {
      next(err);
    }
  });

  router.patch('/', validateBody(updateProfileSchema), async (req, res, next) => {
    try {
      if (!req.auth) {
        throw AppError.unauthorized();
      }
      const profile = await options.profileService.updateProfileByUserId(
        req.auth.userId,
        req.body,
      );
      res.status(200).json(profile);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
