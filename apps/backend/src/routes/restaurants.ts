import { Router, type Request } from 'express';
import {
  menuFilterInputSchema,
  searchRestaurantsInputSchema,
  type MenuFilterInput,
  type SearchRestaurantsInput,
} from '@twiggy/shared';
import { AppError } from '../lib/errors.js';
import { createRequireAuth } from '../middleware/auth.js';
import { validateQuery } from '../middleware/validate.js';
import { AuthService } from '../services/authService.js';
import { CatalogService } from '../services/catalogService.js';

export interface RestaurantsRouterOptions {
  authService: AuthService;
  catalogService: CatalogService;
}

export function createRestaurantsRouter(options: RestaurantsRouterOptions): Router {
  const router = Router();
  const requireAuth = createRequireAuth(options.authService);

  router.use(requireAuth);

  router.get(
    '/',
    validateQuery(searchRestaurantsInputSchema),
    async (req: Request, res, next) => {
      try {
        if (!req.auth) throw AppError.unauthorized();
        const input = (req as Request & { validatedQuery: SearchRestaurantsInput })
          .validatedQuery;
        const result = await options.catalogService.searchRestaurants(
          req.auth.userId,
          input,
        );
        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/:restaurantId/menu',
    validateQuery(menuFilterInputSchema),
    async (req: Request, res, next) => {
      try {
        if (!req.auth) throw AppError.unauthorized();
        const restaurantId = String(req.params.restaurantId ?? '').trim();
        const filters = (req as Request & { validatedQuery: MenuFilterInput })
          .validatedQuery;
        const result = await options.catalogService.getRestaurantMenu(
          req.auth.userId,
          restaurantId,
          filters,
        );
        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
