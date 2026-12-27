import crypto from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import type { Diet } from '@twiggy/shared';
import type { AppDatabase } from '../db/index.js';
import { orderConfirmations } from '../db/schema.js';

export interface FingerprintInput {
  userId: string;
  cartId: string;
  cartVersion: number;
  restaurantId: string;
  items: ReadonlyArray<{
    dishId: string;
    quantity: number;
    unitPricePaise: number;
  }>;
  totalPaise: number;
  deliveryAddress: string;
  deliveryLat: number;
  deliveryLng: number;
  userDiet: Diet;
  effectiveAllergens: readonly string[];
  strictBudgetPaise: number | null;
  maxEtaMinutes?: number | null;
}

export function generateConfirmationToken(): {
  rawToken: string;
  tokenHash: string;
} {
  const rawToken = `tgc_${crypto.randomBytes(32).toString('base64url')}`;
  return {
    rawToken,
    tokenHash: hashConfirmationToken(rawToken),
  };
}

export function hashConfirmationToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

/**
 * Computes a deterministic SHA-256 fingerprint tying an order confirmation
 * to the exact user, cart state, authoritative prices, delivery destination,
 * dietary/allergen safety snapshot, explicit budget, and ETA constraint.
 */
export function computeCartFingerprint(input: FingerprintInput): string {
  const canonical = {
    userId: input.userId,
    cartId: input.cartId,
    cartVersion: input.cartVersion,
    restaurantId: input.restaurantId,
    items: [...input.items]
      .map((i) => ({
        dishId: i.dishId,
        quantity: i.quantity,
        unitPricePaise: i.unitPricePaise,
      }))
      .sort((a, b) => a.dishId.localeCompare(b.dishId)),
    totalPaise: input.totalPaise,
    deliveryAddress: input.deliveryAddress,
    deliveryLat: Number(input.deliveryLat.toFixed(6)),
    deliveryLng: Number(input.deliveryLng.toFixed(6)),
    userDiet: input.userDiet,
    effectiveAllergens: [...input.effectiveAllergens].sort(),
    strictBudgetPaise: input.strictBudgetPaise,
    maxEtaMinutes: input.maxEtaMinutes ?? null,
  };

  return crypto
    .createHash('sha256')
    .update(JSON.stringify(canonical), 'utf8')
    .digest('hex');
}

type DbExecutor = Pick<AppDatabase, 'update'>;

/**
 * Invalidates all pending/confirmed (unconsumed) order confirmations for a user.
 * Called whenever cart items change or user safety/address/budget settings change.
 */
export async function invalidateUserConfirmations(
  executor: DbExecutor,
  userId: string,
): Promise<void> {
  await executor
    .update(orderConfirmations)
    .set({ status: 'cancelled' })
    .where(
      and(
        eq(orderConfirmations.userId, userId),
        inArray(orderConfirmations.status, ['pending', 'confirmed']),
      ),
    );
}
