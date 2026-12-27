import { Router } from 'express';
import {
  cancelOrderInputSchema,
  placeOrderInputSchema,
  previewOrderInputSchema,
} from '@twiggy/shared';
import { AppError } from '../lib/errors.js';
import { createRequireAuth } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { AuthService } from '../services/authService.js';
import { OrderService } from '../services/orderService.js';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface OrdersRouterOptions {
  authService: AuthService;
  orderService: OrderService;
}

export function createOrdersRouter(options: OrdersRouterOptions): Router {
  const router = Router();
  const requireAuth = createRequireAuth(options.authService);

  router.use(requireAuth);

  router.post(
    '/preview',
    validateBody(previewOrderInputSchema),
    async (req, res, next) => {
      try {
        if (!req.auth) throw AppError.unauthorized();
        const preview = await options.orderService.previewOrder(
          req.auth.userId,
          req.body,
        );
        res.status(200).json(preview);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post('/', validateBody(placeOrderInputSchema), async (req, res, next) => {
    try {
      if (!req.auth) throw AppError.unauthorized();
      const order = await options.orderService.placeOrder(req.auth.userId, req.body);
      res.status(201).json(order);
    } catch (err) {
      next(err);
    }
  });

  router.get('/', async (req, res, next) => {
    try {
      if (!req.auth) throw AppError.unauthorized();
      const orders = await options.orderService.listOrders(req.auth.userId);
      res.status(200).json({ orders });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:orderId', async (req, res, next) => {
    try {
      if (!req.auth) throw AppError.unauthorized();
      const orderId = String(req.params.orderId ?? '').trim();
      if (!UUID_REGEX.test(orderId)) {
        throw AppError.orderNotFound();
      }
      const order = await options.orderService.getOrder(req.auth.userId, orderId);
      res.status(200).json(order);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/:orderId/cancel',
    validateBody(cancelOrderInputSchema),
    async (req, res, next) => {
      try {
        if (!req.auth) throw AppError.unauthorized();
        const orderId = String(req.params.orderId ?? '').trim();
        if (!UUID_REGEX.test(orderId)) {
          throw AppError.orderNotFound();
        }
        const order = await options.orderService.cancelOrder(
          req.auth.userId,
          orderId,
          req.body,
        );
        res.status(200).json(order);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
