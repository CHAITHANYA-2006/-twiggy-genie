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

  // Authenticated real-time order-status SSE stream (stops cleanly at terminal status or disconnect).
  router.get('/:orderId/stream', async (req, res, next) => {
    try {
      if (!req.auth) throw AppError.unauthorized();
      const userId = req.auth.userId;
      const orderId = String(req.params.orderId ?? '').trim();
      if (!UUID_REGEX.test(orderId)) {
        throw AppError.orderNotFound();
      }

      // Verify ownership and existence before committing SSE headers.
      let lastOrder = await options.orderService.getOrder(userId, orderId);

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      const send = (event: string, data: unknown) => {
        if (res.writableEnded || res.destroyed) return;
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      const isTerminal = (s: string) => s === 'DELIVERED' || s === 'CANCELLED';
      let lastStatus = lastOrder.status;
      let lastEventCount = lastOrder.statusHistory.length;
      send('order_status', { order: lastOrder, ts: new Date().toISOString() });

      if (isTerminal(lastStatus)) {
        send('done', { orderId, status: lastStatus });
        res.end();
        return;
      }

      let closed = false;
      const maxStreamMs = 4 * 60_000;
      const startedAt = Date.now();
      let polling = false;

      const interval = setInterval(() => {
        if (closed || polling || res.writableEnded || res.destroyed) return;
        if (Date.now() - startedAt > maxStreamMs) {
          send('done', { orderId, status: lastStatus, reason: 'timeout' });
          cleanup();
          return;
        }
        polling = true;
        options.orderService
          .getOrder(userId, orderId)
          .then((fresh) => {
            if (closed) return;
            lastOrder = fresh;
            if (
              fresh.status !== lastStatus ||
              fresh.statusHistory.length !== lastEventCount
            ) {
              lastStatus = fresh.status;
              lastEventCount = fresh.statusHistory.length;
              send('order_status', { order: fresh, ts: new Date().toISOString() });
            }
            if (isTerminal(fresh.status)) {
              send('done', { orderId, status: fresh.status });
              cleanup();
            }
          })
          .catch(() => {
            // Keep stream alive for transient read errors; client can reconnect or poll.
          })
          .finally(() => {
            polling = false;
          });
      }, 2000);

      const keepAlive = setInterval(() => {
        if (!closed && !res.writableEnded && !res.destroyed) {
          res.write(': ping\n\n');
        }
      }, 15_000);

      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(interval);
        clearInterval(keepAlive);
        if (!res.writableEnded && !res.destroyed) {
          res.end();
        }
      };

      req.on('close', cleanup);
      res.on('close', cleanup);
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
