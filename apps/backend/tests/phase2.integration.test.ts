import request from 'supertest';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { closeDb, getDb } from '../src/db/index.js';
import {
  dishes,
  orderConfirmations,
  orders,
  restaurants,
  users,
} from '../src/db/schema.js';
import {
  aggregatePrepMinutes,
  calculateEta,
  haversineDistanceKm,
} from '../src/services/etaService.js';
import { evaluateDishSafety } from '../src/services/guardrailService.js';
import { OrderService } from '../src/services/orderService.js';
import { hashConfirmationToken } from '../src/services/confirmationService.js';

const app = createApp();
const orderService = new OrderService();
const createdUserIds: string[] = [];

async function createEvalUser(profile: {
  diet: string;
  allergens?: string[];
  city: string;
  budget?: number;
}): Promise<{ token: string; userId: string }> {
  const res = await request(app).post('/api/eval/token').send(profile);
  expect(res.status).toBe(201);
  const token = res.body.token as string;
  const prof = await request(app)
    .get('/api/profile')
    .set('Authorization', `Bearer ${token}`);
  expect(prof.status).toBe(200);
  const userId = prof.body.userId as string;
  createdUserIds.push(userId);
  return { token, userId };
}

describe('Phase 2 Commerce Logic & Guardrails', () => {
  let openVegDish!: typeof dishes.$inferSelect;
  let openVegDish2SameRest!: typeof dishes.$inferSelect;
  let openOtherRestDish!: typeof dishes.$inferSelect;
  let openNonVegDish!: typeof dishes.$inferSelect;
  let openPeanutDish!: typeof dishes.$inferSelect;
  let closedRestDish!: typeof dishes.$inferSelect;

  beforeAll(async () => {
    const db = getDb();
    const openRests = await db
      .select()
      .from(restaurants)
      .where(eq(restaurants.isOpen, true));
    const closedRests = await db
      .select()
      .from(restaurants)
      .where(eq(restaurants.isOpen, false));

    const bengaluruOpen = openRests.filter((r) => r.city === 'Bengaluru');
    const rA = bengaluruOpen[0]!;
    const rB = bengaluruOpen.find((r) => r.id !== rA.id)!;

    const rADishes = await db
      .select()
      .from(dishes)
      .where(eq(dishes.restaurantId, rA.id));
    const rBDishes = await db
      .select()
      .from(dishes)
      .where(eq(dishes.restaurantId, rB.id));
    const closedDishes = await db
      .select()
      .from(dishes)
      .where(eq(dishes.restaurantId, closedRests[0]!.id));

    const safeVegFromA = rADishes.filter(
      (d) => d.vegType === 'veg' && !d.allergens.includes('egg') && d.allergens.length === 0,
    );
    if (safeVegFromA.length >= 2) {
      openVegDish = safeVegFromA[0]!;
      openVegDish2SameRest = safeVegFromA[1]!;
    } else {
      // Fallback: find any open Bengaluru restaurant with >= 2 allergen-free veg dishes.
      for (const r of bengaluruOpen) {
        const list = await db
          .select()
          .from(dishes)
          .where(eq(dishes.restaurantId, r.id));
        const safe = list.filter((d) => d.vegType === 'veg' && d.allergens.length === 0);
        if (safe.length >= 2) {
          openVegDish = safe[0]!;
          openVegDish2SameRest = safe[1]!;
          break;
        }
      }
    }

    const otherOpenDishes = await db
      .select()
      .from(dishes)
      .where(
        inArray(
          dishes.restaurantId,
          bengaluruOpen.map((r) => r.id).filter((id) => id !== openVegDish.restaurantId),
        ),
      );
    openOtherRestDish = otherOpenDishes.find(
      (d) => d.vegType === 'veg' && d.allergens.length === 0,
    )!;

    const allOpenDishes = await db
      .select()
      .from(dishes)
      .where(
        inArray(
          dishes.restaurantId,
          openRests.map((r) => r.id),
        ),
      );
    openNonVegDish = allOpenDishes.find((d) => d.vegType === 'nonveg')!;
    openPeanutDish = allOpenDishes.find(
      (d) => d.vegType === 'veg' && d.allergens.includes('peanut'),
    )!;
    closedRestDish = closedDishes[0]!;

    expect(openVegDish).toBeTruthy();
    expect(openVegDish2SameRest).toBeTruthy();
    expect(openOtherRestDish).toBeTruthy();
    expect(openNonVegDish).toBeTruthy();
    expect(openPeanutDish).toBeTruthy();
    expect(closedRestDish).toBeTruthy();
    expect(rBDishes.length).toBeGreaterThan(0);
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      const db = getDb();
      // Delete orders before users because orders.user_id uses ON DELETE RESTRICT.
      await db.delete(orders).where(inArray(orders.userId, createdUserIds));
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await closeDb();
  });

  it('computes distance-based ETA and parallel prep-time aggregation accurately', () => {
    const closeEta = calculateEta(12.9716, 77.5946, 12.98, 77.6, 15, {
      roadDistanceMultiplier: 1.3,
      deliverySpeedKmh: 25,
    });
    const farEta = calculateEta(12.9716, 77.5946, 13.06, 77.66, 15, {
      roadDistanceMultiplier: 1.3,
      deliverySpeedKmh: 25,
    });

    expect(farEta.distanceKm).toBeGreaterThan(closeEta.distanceKm);
    expect(farEta.travelMinutes).toBeGreaterThan(closeEta.travelMinutes);
    expect(farEta.totalEtaMinutes).toBe(15 + farEta.travelMinutes);
    expect(haversineDistanceKm(12.97, 77.59, 12.97, 77.59)).toBe(0);
    expect(aggregatePrepMinutes([20])).toBe(20);
    expect(aggregatePrepMinutes([10, 25, 15])).toBe(29); // max(25) + (3-1)*2
  });

  it('enforces dietary rules and conservative handling of contradictory metadata', () => {
    const vegEggConflict = evaluateDishSafety(
      {
        id: 'D9999',
        name: 'Contradictory Cake',
        vegType: 'veg',
        jainFriendly: true,
        allergens: ['egg'],
      },
      { diet: 'jain', allergens: [] },
    );
    expect(vegEggConflict.eligible).toBe(false);
    expect(vegEggConflict.dietCompatible).toBe(false);

    const jainNonJain = evaluateDishSafety(
      {
        id: 'D9998',
        name: 'Masala Dosa',
        vegType: 'veg',
        jainFriendly: false,
        allergens: [],
      },
      { diet: 'jain', allergens: [] },
    );
    expect(jainNonJain.eligible).toBe(false);

    const eggetarianOnEgg = evaluateDishSafety(
      {
        id: 'D9997',
        name: 'Egg Curry',
        vegType: 'egg',
        jainFriendly: false,
        allergens: ['egg'],
      },
      { diet: 'eggetarian', allergens: [] },
    );
    expect(eggetarianOnEgg.eligible).toBe(true);

    const eggetarianOnNonVeg = evaluateDishSafety(
      {
        id: 'D9996',
        name: 'Chicken Curry',
        vegType: 'nonveg',
        jainFriendly: false,
        allergens: [],
      },
      { diet: 'eggetarian', allergens: [] },
    );
    expect(eggetarianOnNonVeg.eligible).toBe(false);
  });

  it('supports combined search filters without relaxing hard constraints and returns accurate menus', async () => {
    const { token } = await createEvalUser({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
    });

    const searchRes = await request(app)
      .get('/api/restaurants')
      .set('Authorization', `Bearer ${token}`)
      .query({
        maxPrice: 350,
        minSpiceLevel: 2,
        maxEtaMinutes: 60,
        excludeAllergens: 'dairy',
        limit: 5,
      });

    expect(searchRes.status).toBe(200);
    expect(searchRes.body.appliedConstraints.diet).toBe('veg');
    expect(searchRes.body.appliedConstraints.effectiveAllergens).toEqual([
      'dairy',
      'peanut',
    ]);
    expect(searchRes.body.results.length).toBeLessThanOrEqual(5);

    for (const rest of searchRes.body.results) {
      expect(rest.city).toBe('Bengaluru');
      expect(rest.isOpen).toBe(true);
      for (const dish of rest.topMatchingDishes) {
        expect(dish.vegType).toBe('veg');
        expect(dish.allergens).not.toContain('peanut');
        expect(dish.allergens).not.toContain('dairy');
        expect(dish.priceRupees).toBeLessThanOrEqual(350);
        expect(dish.spiceLevel).toBeGreaterThanOrEqual(2);
        expect(dish.eta.totalEtaMinutes).toBeLessThanOrEqual(60);
      }
    }

    // Impossible constraint returns empty results instead of fabricating or relaxing.
    const impossible = await request(app)
      .get('/api/restaurants')
      .set('Authorization', `Bearer ${token}`)
      .query({ maxPrice: 10 });
    expect(impossible.status).toBe(200);
    expect(impossible.body.totalRestaurants).toBe(0);
    expect(impossible.body.results).toEqual([]);

    // Nonexistent restaurant returns 404.
    const missingMenu = await request(app)
      .get('/api/restaurants/R999/menu')
      .set('Authorization', `Bearer ${token}`);
    expect(missingMenu.status).toBe(404);

    // Closed restaurant menu is retrievable with closed warning.
    const closedMenu = await request(app)
      .get(`/api/restaurants/${closedRestDish.restaurantId}/menu`)
      .set('Authorization', `Bearer ${token}`);
    expect(closedMenu.status).toBe(200);
    expect(closedMenu.body.restaurant.isOpen).toBe(false);
    expect(closedMenu.body.warnings.length).toBeGreaterThan(0);
  });

  it('rejects allergen conflicts, diet violations, closed restaurants, and enforces cart isolation', async () => {
    const userA = await createEvalUser({
      diet: 'veg',
      allergens: ['peanuts'],
      city: 'Bengaluru',
    });
    const userB = await createEvalUser({
      diet: 'nonveg',
      allergens: [],
      city: 'Bengaluru',
    });

    // Allergen conflict blocked.
    const allergenRes = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ dishId: openPeanutDish.id, quantity: 1 });
    expect(allergenRes.status).toBe(422);
    expect(allergenRes.body.error.code).toBe('ALLERGEN_CONFLICT');

    // Diet violation blocked.
    const dietRes = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ dishId: openNonVegDish.id, quantity: 1 });
    expect(dietRes.status).toBe(422);
    expect(dietRes.body.error.code).toBe('DIET_VIOLATION');

    // Closed restaurant blocked.
    const closedRes = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ dishId: closedRestDish.id, quantity: 1 });
    expect(closedRes.status).toBe(409);
    expect(closedRes.body.error.code).toBe('RESTAURANT_CLOSED');

    // Add valid item for userA (client-supplied fake price is ignored).
    const addRes = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ dishId: openVegDish.id, quantity: 2, unitPrice: 1 });
    expect(addRes.status).toBe(200);
    expect(addRes.body.pricing.subtotalPaise).toBe(openVegDish.pricePaise * 2);
    expect(addRes.body.version).toBeGreaterThan(1);

    // Different restaurant conflicts without replaceCart.
    const restConflict = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ dishId: openOtherRestDish.id, quantity: 1 });
    expect(restConflict.status).toBe(409);
    expect(restConflict.body.error.code).toBe('CART_RESTAURANT_CONFLICT');

    // Original cart stays untouched after failed operations.
    const cartAAfter = await request(app)
      .get('/api/cart')
      .set('Authorization', `Bearer ${userA.token}`);
    expect(cartAAfter.body.items).toHaveLength(1);
    expect(cartAAfter.body.items[0].quantity).toBe(2);

    // Per-user cart isolation: userB's cart is empty.
    const cartB = await request(app)
      .get('/api/cart')
      .set('Authorization', `Bearer ${userB.token}`);
    expect(cartB.body.items).toHaveLength(0);
    expect(cartB.body.id).not.toBe(cartAAfter.body.id);

    // Replacing cart explicitly switches restaurant atomically.
    const replaced = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ dishId: openOtherRestDish.id, quantity: 1, replaceCart: true });
    expect(replaced.status).toBe(200);
    expect(replaced.body.restaurantId).toBe(openOtherRestDish.restaurantId);
    expect(replaced.body.items).toHaveLength(1);
  });

  it('enforces confirmation binding, expiry, cart changes, cross-user misuse, and single-use concurrency', async () => {
    const userA = await createEvalUser({ diet: 'veg', city: 'Bengaluru' });
    const userB = await createEvalUser({ diet: 'veg', city: 'Bengaluru' });

    await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ dishId: openVegDish.id, quantity: 1 });

    // Missing / invalid confirmation rejected.
    const badConfirm = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ confirmationId: 'tgc_does_not_exist' });
    expect(badConfirm.status).toBe(400);
    expect(badConfirm.body.error.code).toBe('INVALID_CONFIRMATION');

    // Preview #1 -> modify cart -> confirmation #1 fails with CART_CHANGED.
    const preview1 = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({});
    expect(preview1.status).toBe(200);
    const token1 = preview1.body.confirmationId as string;

    await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ dishId: openVegDish2SameRest.id, quantity: 1 });

    const staleOrder = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ confirmationId: token1 });
    expect(staleOrder.status).toBe(409);
    expect(staleOrder.body.error.code).toBe('CART_CHANGED');

    // Preview #2 -> expire in DB -> fails with CONFIRMATION_EXPIRED.
    const preview2 = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({});
    const token2 = preview2.body.confirmationId as string;
    const db = getDb();
    await db
      .update(orderConfirmations)
      .set({ expiresAt: sql`now() - interval '10 seconds'` })
      .where(eq(orderConfirmations.confirmationTokenHash, hashConfirmationToken(token2)));

    const expiredOrder = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ confirmationId: token2 });
    expect(expiredOrder.status).toBe(409);
    expect(expiredOrder.body.error.code).toBe('CONFIRMATION_EXPIRED');

    // Preview #3 -> cross-user misuse rejected.
    const preview3 = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({});
    const token3 = preview3.body.confirmationId as string;

    const crossUser = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${userB.token}`)
      .send({ confirmationId: token3 });
    expect(crossUser.status).toBe(400);
    expect(crossUser.body.error.code).toBe('INVALID_CONFIRMATION');

    // Concurrent duplicate submission: exactly ONE succeeds!
    const [r1, r2] = await Promise.all([
      request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ confirmationId: token3 }),
      request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ confirmationId: token3 }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 400]);
    const winner = r1.status === 201 ? r1 : r2;
    const loser = r1.status === 201 ? r2 : r1;
    expect(loser.body.error.code).toBe('INVALID_CONFIRMATION');
    expect(winner.body.status).toBe('PLACED');

    // Cart was cleared atomically.
    const cartAfter = await request(app)
      .get('/api/cart')
      .set('Authorization', `Bearer ${userA.token}`);
    expect(cartAfter.body.items).toHaveLength(0);
  });

  it('enforces strict budget, profile budget override, and high-value (> ₹2,000) confirmation', async () => {
    const user = await createEvalUser({
      diet: 'veg',
      city: 'Bengaluru',
      budget: 500,
    });

    // Quantity that guarantees total > ₹2,000 (200_000 paise).
    const qtyForHighValue = Math.min(
      50,
      Math.ceil(205_000 / openVegDish.pricePaise),
    );
    await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ dishId: openVegDish.id, quantity: qtyForHighValue });

    // Strict explicit budget below total fails preview with BUDGET_EXCEEDED.
    const overStrict = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ maxBudget: 100 });
    expect(overStrict.status).toBe(422);
    expect(overStrict.body.error.code).toBe('BUDGET_EXCEEDED');

    // Preview succeeds with profile budget warning + high-value flag.
    const preview = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', `Bearer ${user.token}`)
      .send({});
    expect(preview.status).toBe(200);
    expect(preview.body.requiresHighValueConfirmation).toBe(true);
    expect(preview.body.additionalConfirmations).toContain('HIGH_VALUE_ORDER');
    expect(
      preview.body.budgetWarnings.some(
        (w: { type: string }) => w.type === 'PROFILE_BUDGET_EXCEEDED',
      ),
    ).toBe(true);

    // Without profile budget override -> BUDGET_EXCEEDED.
    const blockedBudget = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        confirmationId: preview.body.confirmationId,
        confirmHighValue: true,
        allowProfileBudgetOverride: false,
      });
    expect(blockedBudget.status).toBe(422);
    expect(blockedBudget.body.error.code).toBe('BUDGET_EXCEEDED');

    // With profile budget override but WITHOUT high-value confirmation -> HIGH_VALUE_CONFIRMATION_REQUIRED.
    const blockedHighValue = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        confirmationId: preview.body.confirmationId,
        allowProfileBudgetOverride: true,
        confirmHighValue: false,
      });
    expect(blockedHighValue.status).toBe(409);
    expect(blockedHighValue.body.error.code).toBe('HIGH_VALUE_CONFIRMATION_REQUIRED');

    // With BOTH explicit approvals -> succeeds!
    const placed = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        confirmationId: preview.body.confirmationId,
        allowProfileBudgetOverride: true,
        confirmHighValue: true,
      });
    expect(placed.status).toBe(201);
    expect(placed.body.status).toBe('PLACED');
  });

  it('enforces order lifecycle transitions, cancellation rules, and order ownership isolation', async () => {
    const userA = await createEvalUser({ diet: 'veg', city: 'Bengaluru' });
    const userB = await createEvalUser({ diet: 'veg', city: 'Bengaluru' });

    // Order #1: Cancel allowed while PLACED.
    await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ dishId: openVegDish.id, quantity: 1 });
    const p1 = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({});
    const o1 = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ confirmationId: p1.body.confirmationId });
    expect(o1.status).toBe(201);

    // Cross-user read & cancel return ORDER_NOT_FOUND.
    const bRead = await request(app)
      .get(`/api/orders/${o1.body.id}`)
      .set('Authorization', `Bearer ${userB.token}`);
    expect(bRead.status).toBe(404);
    expect(bRead.body.error.code).toBe('ORDER_NOT_FOUND');

    const cancelled = await request(app)
      .post(`/api/orders/${o1.body.id}/cancel`)
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ reason: 'Changed my mind' });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe('CANCELLED');

    // Re-cancelling an already cancelled order is blocked.
    const reCancel = await request(app)
      .post(`/api/orders/${o1.body.id}/cancel`)
      .set('Authorization', `Bearer ${userA.token}`)
      .send({});
    expect(reCancel.status).toBe(409);
    expect(reCancel.body.error.code).toBe('CANCELLATION_NOT_ALLOWED');

    // Order #2: Advance PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED.
    await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ dishId: openVegDish.id, quantity: 1 });
    const p2 = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({});
    const o2 = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ confirmationId: p2.body.confirmationId });

    await orderService.advanceOrderStatus(userA.userId, o2.body.id, 'ACCEPTED');
    await orderService.advanceOrderStatus(userA.userId, o2.body.id, 'PREPARING');

    // Cancellation blocked once PREPARING begins.
    const cancelPreparing = await request(app)
      .post(`/api/orders/${o2.body.id}/cancel`)
      .set('Authorization', `Bearer ${userA.token}`)
      .send({});
    expect(cancelPreparing.status).toBe(409);
    expect(cancelPreparing.body.error.code).toBe('CANCELLATION_NOT_ALLOWED');

    await orderService.advanceOrderStatus(userA.userId, o2.body.id, 'OUT_FOR_DELIVERY');
    const delivered = await orderService.advanceOrderStatus(
      userA.userId,
      o2.body.id,
      'DELIVERED',
    );
    expect(delivered.status).toBe('DELIVERED');
    expect(delivered.statusHistory.map((e) => e.toStatus)).toEqual([
      'PLACED',
      'ACCEPTED',
      'PREPARING',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
    ]);

    // Invalid transition from DELIVERED is rejected.
    await expect(
      orderService.advanceOrderStatus(userA.userId, o2.body.id, 'PREPARING'),
    ).rejects.toThrow();

    // Order history lists both orders for userA and none for userB.
    const histA = await request(app)
      .get('/api/orders')
      .set('Authorization', `Bearer ${userA.token}`);
    expect(histA.status).toBe(200);
    expect(histA.body.orders).toHaveLength(2);

    const histB = await request(app)
      .get('/api/orders')
      .set('Authorization', `Bearer ${userB.token}`);
    expect(histB.status).toBe(200);
    expect(histB.body.orders).toHaveLength(0);
  });
});
