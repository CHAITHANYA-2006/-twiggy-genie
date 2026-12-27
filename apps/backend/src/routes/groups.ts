import { Router, type Request } from 'express';
import { z } from 'zod';
import { DIETS } from '@twiggy/shared';
import { AppError } from '../lib/errors.js';
import { validateBody } from '../middleware/validate.js';
import { AuthService } from '../services/authService.js';
import { GroupOrderService } from '../services/groupOrderService.js';
import { extractBearerToken } from '../lib/tokens.js';

const createGroupSchema = z.object({
  title: z.string().trim().min(1).max(80),
  ttlMinutes: z.number().int().min(5).max(1440).optional(),
  restaurantId: z.string().trim().min(1).max(32).nullable().optional(),
});

const joinGroupSchema = z.object({
  displayName: z.string().trim().min(1).max(50),
  diet: z.enum(DIETS).default('veg'),
  allergens: z.array(z.string().trim().min(1).max(32)).max(12).default([]),
});

const itemSchema = z.object({
  dishId: z.string().trim().min(1).max(32),
  quantity: z.number().int().min(0).max(50),
});

const checkoutSchema = z.object({
  expectedVersion: z.number().int().min(1).optional(),
  replacePersonalCart: z.boolean().optional(),
});

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface GroupsRouterOptions {
  authService: AuthService;
  groupOrderService: GroupOrderService;
}

export function createGroupsRouter(options: GroupsRouterOptions): Router {
  const router = Router();

  const tryGetUserId = async (req: Request): Promise<string | null> => {
    const token = extractBearerToken(req.headers.authorization);
    if (!token) return null;
    try {
      const auth = await options.authService.verifyToken(token);
      return auth.userId;
    } catch {
      return null;
    }
  };

  const getParticipantToken = (req: Request): string | null => {
    const raw = req.headers['x-group-participant-token'];
    return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
  };

  // List owner's group orders (requires owner auth).
  router.get('/', async (req, res, next) => {
    try {
      const userId = await tryGetUserId(req);
      if (!userId) throw AppError.unauthorized();
      const groups = await options.groupOrderService.listOwnerGroups(userId);
      res.status(200).json({ groups });
    } catch (err) {
      next(err);
    }
  });

  // Create a new group order session (requires owner auth).
  router.post('/', validateBody(createGroupSchema), async (req, res, next) => {
    try {
      const userId = await tryGetUserId(req);
      if (!userId) throw AppError.unauthorized();
      const result = await options.groupOrderService.createGroupOrder(userId, req.body);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  // Guest join via unguessable expiring invite token (NO owner access granted!).
  router.post(
    '/join/:inviteToken',
    validateBody(joinGroupSchema),
    async (req, res, next) => {
      try {
        const inviteToken = String(req.params.inviteToken ?? '').trim();
        if (!inviteToken.startsWith('tgg_')) {
          throw AppError.notFound('Invalid group order invitation link');
        }
        const result = await options.groupOrderService.joinByInviteToken(
          inviteToken,
          req.body,
        );
        res.status(201).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  // Get sanitized group cart (owner Bearer token OR valid participant token).
  router.get('/:groupId', async (req, res, next) => {
    try {
      const groupId = String(req.params.groupId ?? '').trim();
      if (!UUID_REGEX.test(groupId)) throw AppError.notFound('Group order not found');
      const userId = await tryGetUserId(req);
      const partToken = getParticipantToken(req);
      const group = await options.groupOrderService.getGroupView(
        groupId,
        userId,
        partToken,
      );
      res.status(200).json(group);
    } catch (err) {
      next(err);
    }
  });

  // Add/update/remove caller's own items (owner or participant scoped to self).
  router.post('/:groupId/items', validateBody(itemSchema), async (req, res, next) => {
    try {
      const groupId = String(req.params.groupId ?? '').trim();
      if (!UUID_REGEX.test(groupId)) throw AppError.notFound('Group order not found');
      const userId = await tryGetUserId(req);
      const partToken = getParticipantToken(req);
      const group = await options.groupOrderService.setParticipantItem(
        groupId,
        userId,
        partToken,
        req.body,
      );
      res.status(200).json(group);
    } catch (err) {
      next(err);
    }
  });

  // Real catalogue dish search scoped to group restaurant & caller diet/allergens.
  router.get('/:groupId/catalog', async (req, res, next) => {
    try {
      const groupId = String(req.params.groupId ?? '').trim();
      if (!UUID_REGEX.test(groupId)) throw AppError.notFound('Group order not found');
      const userId = await tryGetUserId(req);
      const partToken = getParticipantToken(req);
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const result = await options.groupOrderService.searchGroupCatalog(
        groupId,
        userId,
        partToken,
        q,
      );
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  // Owner-ONLY: rotate invite link to immediately invalidate a leaked invitation URL.
  router.post('/:groupId/revoke-invite', async (req, res, next) => {
    try {
      const groupId = String(req.params.groupId ?? '').trim();
      if (!UUID_REGEX.test(groupId)) throw AppError.notFound('Group order not found');
      const userId = await tryGetUserId(req);
      if (!userId) throw AppError.forbidden('Only the group order owner can revoke the invite link');
      const result = await options.groupOrderService.revokeInviteLink(userId, groupId);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  // Owner-ONLY: copy group items into owner's Twiggy cart for normal preview + confirmation.
  router.post(
    '/:groupId/checkout-to-cart',
    validateBody(checkoutSchema),
    async (req, res, next) => {
      try {
        const groupId = String(req.params.groupId ?? '').trim();
        if (!UUID_REGEX.test(groupId)) throw AppError.notFound('Group order not found');
        const userId = await tryGetUserId(req);
        if (!userId) throw AppError.forbidden('Only the group order owner can check out');
        const result = await options.groupOrderService.checkoutGroupToOwnerCart(
          userId,
          groupId,
          req.body.expectedVersion,
          Boolean(req.body.replacePersonalCart),
        );
        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  // Owner-ONLY cancel.
  router.post('/:groupId/cancel', async (req, res, next) => {
    try {
      const groupId = String(req.params.groupId ?? '').trim();
      if (!UUID_REGEX.test(groupId)) throw AppError.notFound('Group order not found');
      const userId = await tryGetUserId(req);
      if (!userId) throw AppError.forbidden('Only the group order owner can cancel');
      const group = await options.groupOrderService.cancelGroupOrder(userId, groupId);
      res.status(200).json(group);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
