import { Router } from 'express';
import { AppError } from '../lib/errors.js';
import { createRequireAuth } from '../middleware/auth.js';
import { AuthService } from '../services/authService.js';
import { ContextRecommendationService } from '../services/contextRecommendationService.js';
import { PreferenceService } from '../services/preferenceService.js';

export interface RecommendationsRouterOptions {
  authService: AuthService;
  preferenceService: PreferenceService;
  contextService: ContextRecommendationService;
}

export function createRecommendationsRouter(
  options: RecommendationsRouterOptions,
): Router {
  const router = Router();
  const requireAuth = createRequireAuth(options.authService);

  router.use(requireAuth);

  router.get('/preferences', async (req, res, next) => {
    try {
      if (!req.auth) throw AppError.unauthorized();
      const prefs = await options.preferenceService.getUserPreferences(req.auth.userId);
      res.status(200).json(prefs);
    } catch (err) {
      next(err);
    }
  });

  router.get('/recommendations', async (req, res, next) => {
    try {
      if (!req.auth) throw AppError.unauthorized();
      const hourRaw = req.query.localHour;
      const localHour =
        typeof hourRaw === 'string' && /^\d{1,2}$/.test(hourRaw)
          ? Number(hourRaw)
          : undefined;
      const includeWeather = req.query.weather !== 'false';

      const [contextual, preferences] = await Promise.all([
        options.contextService.getContextualRecommendations(req.auth.userId, {
          localHour,
          includeWeather,
        }),
        options.preferenceService.getUserPreferences(req.auth.userId),
      ]);

      res.status(200).json({
        contextual,
        preferences,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
