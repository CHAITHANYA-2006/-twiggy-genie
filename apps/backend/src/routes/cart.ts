import { Router } from 'express';
import {
  addToCartInputSchema,
  replaceCartItemsInputSchema,
  updateCartItemInputSchema,
} from '@twiggy/shared';
import { AppError } from '../lib/errors.js';
import { createRequireAuth } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { AuthService } from '../services/authService.js';
import { CartService } from '../services/cartService.js';

export interface CartRouterOptions {
  authService: AuthService;
  cartService: CartService;
}

export function createCartRouter(options: CartRouterOptions): Router {
  const router = Router();
  const requireAuth = createRequireAuth(options.authService);

  router.use(requireAuth);

  router.get('/', async (req, res, next) => {
    try {
      if (!req.auth) throw AppError.unauthorized();
      const cart = await options.cartService.getCart(req.auth.userId);
      res.status(200).json(cart);
    } catch (err) {
      next(err);
    }
  });

  router.post('/items', validateBody(addToCartInputSchema), async (req, res, next) => {
    try {
      if (!req.auth) throw AppError.unauthorized();
      const cart = await options.cartService.addItem(req.auth.userId, req.body);
      res.status(200).json(cart);
    } catch (err) {
      next(err);
    }
  });

  router.put(
    '/items',
    validateBody(replaceCartItemsInputSchema),
    async (req, res, next) => {
      try {
        if (!req.auth) throw AppError.unauthorized();
        const cart = await options.cartService.replaceItems(req.auth.userId, req.body);
        res.status(200).json(cart);
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/items/:dishId',
    validateBody(updateCartItemInputSchema),
    async (req, res, next) => {
      try {
        if (!req.auth) throw AppError.unauthorized();
        const dishId = String(req.params.dishId ?? '').trim();
        const cart = await options.cartService.setItemQuantity(
          req.auth.userId,
          dishId,
          req.body,
        );
        res.status(200).json(cart);
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete('/items/:dishId', async (req, res, next) => {
    try {
      if (!req.auth) throw AppError.unauthorized();
      const dishId = String(req.params.dishId ?? '').trim();
      const cart = await options.cartService.removeItem(req.auth.userId, dishId);
      res.status(200).json(cart);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/', async (req, res, next) => {
    try {
      if (!req.auth) throw AppError.unauthorized();
      const cart = await options.cartService.clearCart(req.auth.userId);
      res.status(200).json(cart);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
