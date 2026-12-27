import crypto from 'node:crypto';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  formatInr,
  paiseToRupees,
  rupeesToPaise,
  type CancelOrderInput,
  type IOrderService,
  type OrderPreviewResponse,
  type OrderStatus,
  type OrderSummary,
  type OrderView,
  type PlaceOrderInput,
  type PreviewOrderInput,
} from '@twiggy/shared';
import { getEnv, type AppEnv } from '../config/env.js';
import { getDb, type AppDatabase } from '../db/index.js';
import {
  cartItems,
  carts,
  dishes,
  orderConfirmations,
  orderItems,
  orders,
  orderStatusEvents,
  profiles,
  restaurants,
} from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { CartService, type DbOrTx } from './cartService.js';
import {
  computeCartFingerprint,
  generateConfirmationToken,
  hashConfirmationToken,
  invalidateUserConfirmations,
} from './confirmationService.js';
import { aggregatePrepMinutes, calculateEta } from './etaService.js';
import {
  assertDishSafe,
  assertRestaurantOpen,
  evaluateDishSafety,
  mergeEffectiveAllergens,
  pickStricterDiet,
} from './guardrailService.js';
import {
  calculatePricing,
  describeFeePolicy,
  evaluateBudgetWarnings,
  getPricingConfig,
  isHighValueOrder,
} from './pricingService.js';

const FORWARD_LIFECYCLE: OrderStatus[] = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
];

const CANCELLABLE_STATUSES = new Set<OrderStatus>(['PLACED', 'ACCEPTED']);

const ALLOWED_MANUAL_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  PLACED: ['ACCEPTED', 'CANCELLED'],
  ACCEPTED: ['PREPARING', 'CANCELLED'],
  PREPARING: ['OUT_FOR_DELIVERY'],
  OUT_FOR_DELIVERY: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
};

function generateOrderNumber(): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `TWG-${datePart}-${rand}`;
}

export class OrderService implements IOrderService {
  private readonly cartService: CartService;

  constructor(
    private readonly db: AppDatabase = getDb(),
    private readonly env: AppEnv = getEnv(),
  ) {
    this.cartService = new CartService(db);
  }

  private getSimulatedStageStatus(placedAt: Date, now: Date): OrderStatus {
    const elapsedSec = Math.max(0, (now.getTime() - placedAt.getTime()) / 1000);
    if (elapsedSec >= this.env.ORDER_STAGE_DELIVERED_SEC) return 'DELIVERED';
    if (elapsedSec >= this.env.ORDER_STAGE_OUT_FOR_DELIVERY_SEC) return 'OUT_FOR_DELIVERY';
    if (elapsedSec >= this.env.ORDER_STAGE_PREPARING_SEC) return 'PREPARING';
    if (elapsedSec >= this.env.ORDER_STAGE_ACCEPTED_SEC) return 'ACCEPTED';
    return 'PLACED';
  }

  /**
   * Advances an order deterministically based on elapsed wall-clock time since `placedAt`.
   * Persists intermediate status events so progression stays consistent across restarts.
   */
  private async syncOrderLifecycle(
    executor: DbOrTx,
    order: typeof orders.$inferSelect,
    now: Date = new Date(),
  ): Promise<typeof orders.$inferSelect> {
    if (order.status === 'DELIVERED' || order.status === 'CANCELLED') {
      return order;
    }

    const currentIdx = FORWARD_LIFECYCLE.indexOf(order.status);
    const targetStatus = this.getSimulatedStageStatus(order.placedAt, now);
    const targetIdx = FORWARD_LIFECYCLE.indexOf(targetStatus);

    if (targetIdx <= currentIdx) {
      return order;
    }

    const eventsToInsert: (typeof orderStatusEvents.$inferInsert)[] = [];
    for (let i = currentIdx + 1; i <= targetIdx; i++) {
      const fromStatus = FORWARD_LIFECYCLE[i - 1]!;
      const toStatus = FORWARD_LIFECYCLE[i]!;
      eventsToInsert.push({
        orderId: order.id,
        fromStatus,
        toStatus,
        actorType: 'system',
        actorId: 'simulator',
        note: `Simulated lifecycle progression to ${toStatus}`,
        createdAt: now,
      });
    }

    if (eventsToInsert.length > 0) {
      await executor.insert(orderStatusEvents).values(eventsToInsert);
    }

    const [updated] = await executor
      .update(orders)
      .set({ status: targetStatus, updatedAt: now })
      .where(and(eq(orders.id, order.id), eq(orders.status, order.status)))
      .returning();

    return updated ?? order;
  }

  /**
   * Explicit transition helper for administrative/test control adhering strictly
   * to allowed lifecycle state transitions.
   */
  async advanceOrderStatus(
    userId: string,
    orderId: string,
    nextStatus: OrderStatus,
    note?: string,
  ): Promise<OrderView> {
    await this.db.transaction(async (tx) => {
      const [order] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.userId, userId)))
        .for('update');

      if (!order) {
        throw AppError.orderNotFound();
      }

      const allowed = ALLOWED_MANUAL_TRANSITIONS[order.status];
      if (!allowed.includes(nextStatus)) {
        throw AppError.conflict(
          `Invalid order status transition from ${order.status} to ${nextStatus}`,
          { currentStatus: order.status, nextStatus, allowedTransitions: allowed },
        );
      }

      const now = new Date();
      await tx
        .update(orders)
        .set({
          status: nextStatus,
          ...(nextStatus === 'CANCELLED' ? { cancelledAt: now, cancellationReason: note ?? null } : {}),
          updatedAt: now,
        })
        .where(eq(orders.id, order.id));

      await tx.insert(orderStatusEvents).values({
        orderId: order.id,
        fromStatus: order.status,
        toStatus: nextStatus,
        actorType: 'system',
        actorId: 'lifecycle-controller',
        note: note ?? `Status transitioned from ${order.status} to ${nextStatus}`,
        createdAt: now,
      });
    });

    return this.getOrder(userId, orderId);
  }

  private async buildOrderView(
    executor: DbOrTx,
    order: typeof orders.$inferSelect,
  ): Promise<OrderView> {
    const [restaurant] = await executor
      .select({ name: restaurants.name })
      .from(restaurants)
      .where(eq(restaurants.id, order.restaurantId))
      .limit(1);

    const items = await executor
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, order.id));

    const history = await executor
      .select()
      .from(orderStatusEvents)
      .where(eq(orderStatusEvents.orderId, order.id));

    history.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

    return {
      id: order.id,
      orderNumber: order.orderNumber,
      restaurantId: order.restaurantId,
      restaurantName: restaurant?.name ?? order.restaurantId,
      status: order.status,
      items: items
        .sort((a, b) => a.dishId.localeCompare(b.dishId))
        .map((item) => ({
          dishId: item.dishId,
          dishName: item.dishNameSnapshot,
          vegType: item.vegTypeSnapshot,
          allergens: item.allergensSnapshot,
          unitPricePaise: item.unitPricePaise,
          unitPriceRupees: paiseToRupees(item.unitPricePaise),
          quantity: item.quantity,
          lineTotalPaise: item.lineTotalPaise,
          lineTotalRupees: paiseToRupees(item.lineTotalPaise),
        })),
      pricing: {
        subtotalPaise: order.subtotalPaise,
        subtotalRupees: paiseToRupees(order.subtotalPaise),
        deliveryFeePaise: order.deliveryFeePaise,
        deliveryFeeRupees: paiseToRupees(order.deliveryFeePaise),
        taxPaise: order.taxPaise,
        taxRupees: paiseToRupees(order.taxPaise),
        totalPaise: order.totalPaise,
        totalRupees: paiseToRupees(order.totalPaise),
        feePolicy: describeFeePolicy({
          deliveryFeeBasePaise: this.env.DELIVERY_FEE_BASE_PAISE,
          deliveryFeePerKmPaise: this.env.DELIVERY_FEE_PER_KM_PAISE,
          taxRateBps: this.env.TAX_RATE_BPS,
        }),
      },
      deliveryAddress: order.deliveryAddress,
      deliveryLat: order.deliveryLat,
      deliveryLng: order.deliveryLng,
      etaMinutes: order.etaMinutes,
      specialInstructions: order.specialInstructions,
      cancellationReason: order.cancellationReason,
      cancelledAt: order.cancelledAt ? order.cancelledAt.toISOString() : null,
      placedAt: order.placedAt.toISOString(),
      updatedAt: order.updatedAt.toISOString(),
      statusHistory: history.map((ev) => ({
        fromStatus: ev.fromStatus,
        toStatus: ev.toStatus,
        actorType: ev.actorType,
        note: ev.note,
        createdAt: ev.createdAt.toISOString(),
      })),
    };
  }

  async previewOrder(
    userId: string,
    input: PreviewOrderInput = {},
  ): Promise<OrderPreviewResponse> {
    return this.db.transaction(async (tx) => {
      const [profile] = await tx
        .select()
        .from(profiles)
        .where(eq(profiles.userId, userId))
        .limit(1);
      if (!profile) {
        throw AppError.notFound('User profile not found');
      }

      const [cart] = await tx
        .select()
        .from(carts)
        .where(eq(carts.userId, userId))
        .for('update');
      if (!cart) {
        throw AppError.badRequest('Cart is empty');
      }

      const rows = await tx
        .select({ item: cartItems, dish: dishes })
        .from(cartItems)
        .innerJoin(dishes, eq(dishes.id, cartItems.dishId))
        .where(eq(cartItems.cartId, cart.id));

      if (rows.length === 0) {
        throw AppError.badRequest('Cannot preview an empty cart');
      }

      const restaurantId = cart.restaurantId ?? rows[0]!.dish.restaurantId;
      const [restaurant] = await tx
        .select()
        .from(restaurants)
        .where(eq(restaurants.id, restaurantId))
        .limit(1);
      if (!restaurant) {
        throw AppError.notFound(`Restaurant "${restaurantId}" not found`);
      }

      assertRestaurantOpen(restaurant);

      const cartConstraints = cart.activeConstraints ?? {};
      const effectiveAllergens = mergeEffectiveAllergens(
        [...profile.allergens, ...(cartConstraints.extraAllergens ?? [])],
        input.extraAllergens,
      );
      const effectiveDiet = pickStricterDiet(
        profile.diet,
        cartConstraints.strictDiet,
        cartConstraints.jainOnly ? 'jain' : undefined,
      );
      const safetyProfile = { diet: effectiveDiet, allergens: effectiveAllergens };

      // Revalidate every single item in the cart against current diet + combined allergens.
      let subtotalPaise = 0;
      const prepList: number[] = [];
      const itemViews = rows
        .sort((a, b) => a.dish.id.localeCompare(b.dish.id))
        .map(({ item, dish }) => {
          assertDishSafe(dish, safetyProfile);
          const unitPricePaise = dish.pricePaise;
          const lineTotalPaise = unitPricePaise * item.quantity;
          subtotalPaise += lineTotalPaise;
          prepList.push(dish.prepMinutes);
          return {
            dishId: dish.id,
            dishName: dish.name,
            vegType: dish.vegType,
            jainFriendly: dish.jainFriendly,
            allergens: dish.allergens,
            prepMinutes: dish.prepMinutes,
            quantity: item.quantity,
            unitPricePaise,
            unitPriceRupees: paiseToRupees(unitPricePaise),
            lineTotalPaise,
            lineTotalRupees: paiseToRupees(lineTotalPaise),
            eligibility: evaluateDishSafety(dish, safetyProfile),
          };
        });

      const deliveryAddress =
        input.deliveryAddress ??
        profile.deliveryAddress ??
        `${profile.city} (simulated default)`;
      const deliveryLat = input.lat ?? profile.lat;
      const deliveryLng = input.lng ?? profile.lng;

      const totalPrepMinutes = aggregatePrepMinutes(prepList);
      const eta = calculateEta(
        restaurant.lat,
        restaurant.lng,
        deliveryLat,
        deliveryLng,
        totalPrepMinutes,
      );
      const pricing = calculatePricing(subtotalPaise, eta.roadDistanceKm, getPricingConfig(this.env));

      const requestedBudgetPaise =
        input.maxBudget !== undefined ? rupeesToPaise(input.maxBudget) : undefined;
      const strictBudgetPaise =
        cartConstraints.maxBudgetPaise !== undefined && requestedBudgetPaise !== undefined
          ? Math.min(cartConstraints.maxBudgetPaise, requestedBudgetPaise)
          : (requestedBudgetPaise ?? cartConstraints.maxBudgetPaise ?? null);

      const maxEtaMinutes =
        cartConstraints.maxEtaMinutes !== undefined && input.maxEtaMinutes !== undefined
          ? Math.min(cartConstraints.maxEtaMinutes, input.maxEtaMinutes)
          : (input.maxEtaMinutes ?? cartConstraints.maxEtaMinutes ?? null);

      if (strictBudgetPaise !== null && pricing.totalPaise > strictBudgetPaise) {
        throw AppError.budgetExceeded(
          `Order total ${formatInr(pricing.totalPaise)} exceeds explicit budget ${formatInr(strictBudgetPaise)}`,
          {
            totalPaise: pricing.totalPaise,
            totalRupees: pricing.totalRupees,
            budgetPaise: strictBudgetPaise,
            budgetRupees: paiseToRupees(strictBudgetPaise),
            overByRupees: paiseToRupees(pricing.totalPaise - strictBudgetPaise),
          },
        );
      }

      if (maxEtaMinutes !== null && eta.totalEtaMinutes > maxEtaMinutes) {
        throw AppError.etaExceeded(
          `Estimated delivery time ${eta.totalEtaMinutes} min exceeds maximum requested ETA ${maxEtaMinutes} min`,
          {
            totalEtaMinutes: eta.totalEtaMinutes,
            maxEtaMinutes,
          },
        );
      }

      const budgetWarnings = evaluateBudgetWarnings(
        pricing.totalPaise,
        profile.defaultBudgetPaise,
        strictBudgetPaise,
      );
      const requiresHighValue = isHighValueOrder(pricing.totalPaise);

      // Invalidate any previous unconsumed confirmation before issuing a fresh one.
      await invalidateUserConfirmations(tx, userId);

      const fingerprint = computeCartFingerprint({
        userId,
        cartId: cart.id,
        cartVersion: cart.version,
        restaurantId: restaurant.id,
        items: itemViews.map((i) => ({
          dishId: i.dishId,
          quantity: i.quantity,
          unitPricePaise: i.unitPricePaise,
        })),
        totalPaise: pricing.totalPaise,
        deliveryAddress,
        deliveryLat,
        deliveryLng,
        userDiet: effectiveDiet,
        effectiveAllergens,
        strictBudgetPaise,
        maxEtaMinutes,
      });

      const { rawToken, tokenHash } = generateConfirmationToken();
      const expiresAt = new Date(
        Date.now() + this.env.CONFIRMATION_TTL_SECONDS * 1000,
      );

      await tx.insert(orderConfirmations).values({
        userId,
        cartId: cart.id,
        cartVersion: cart.version,
        cartFingerprint: fingerprint,
        restaurantId: restaurant.id,
        subtotalPaise: pricing.subtotalPaise,
        deliveryFeePaise: pricing.deliveryFeePaise,
        taxPaise: pricing.taxPaise,
        totalPaise: pricing.totalPaise,
        deliveryAddress,
        deliveryLat,
        deliveryLng,
        etaMinutes: eta.totalEtaMinutes,
        userDiet: effectiveDiet,
        effectiveAllergens,
        strictBudgetPaise,
        maxEtaMinutes,
        specialInstructions: input.specialInstructions ?? null,
        requiresHighValueReconfirm: requiresHighValue,
        confirmationTokenHash: tokenHash,
        status: 'pending',
        expiresAt,
      });

      return {
        confirmationId: rawToken,
        expiresAt: expiresAt.toISOString(),
        cartVersion: cart.version,
        restaurantId: restaurant.id,
        restaurantName: restaurant.name,
        items: itemViews,
        pricing,
        deliveryAddress,
        deliveryLat,
        deliveryLng,
        eta,
        strictBudgetRupees:
          strictBudgetPaise !== null ? paiseToRupees(strictBudgetPaise) : null,
        maxEtaMinutes,
        effectiveAllergens,
        budgetWarnings,
        requiresHighValueConfirmation: requiresHighValue,
        additionalConfirmations: requiresHighValue ? ['HIGH_VALUE_ORDER'] : [],
      };
    });
  }

  async placeOrder(userId: string, input: PlaceOrderInput): Promise<OrderView> {
    if (!input.confirmationId) {
      throw AppError.invalidConfirmation('A valid confirmationId is required to place an order');
    }

    const createdOrderId = await this.db.transaction(async (tx) => {
      // Idempotency replay support scoped strictly to the authenticated user.
      if (input.idempotencyKey) {
        const [existingByKey] = await tx
          .select()
          .from(orders)
          .where(
            and(
              eq(orders.userId, userId),
              eq(orders.idempotencyKey, input.idempotencyKey),
            ),
          )
          .limit(1);
        if (existingByKey) {
          return existingByKey.id;
        }
      }

      const tokenHash = hashConfirmationToken(input.confirmationId);
      const [confirmation] = await tx
        .select()
        .from(orderConfirmations)
        .where(eq(orderConfirmations.confirmationTokenHash, tokenHash))
        .for('update');

      // Reject missing tokens and cross-user confirmation misuse identically.
      if (!confirmation || confirmation.userId !== userId) {
        throw AppError.invalidConfirmation('Invalid order confirmation ID');
      }

      if (confirmation.status === 'consumed') {
        throw AppError.invalidConfirmation(
          'This confirmation ID has already been used for an order',
        );
      }

      if (confirmation.status === 'cancelled') {
        throw AppError.cartChanged(
          'This confirmation is no longer valid because your cart or profile changed. Please preview the order again.',
        );
      }

      const now = new Date();
      if (confirmation.status === 'expired' || confirmation.expiresAt <= now) {
        await tx
          .update(orderConfirmations)
          .set({ status: 'expired' })
          .where(eq(orderConfirmations.id, confirmation.id));
        throw AppError.confirmationExpired(
          'Order confirmation has expired. Please preview your order again.',
        );
      }

      const [profile] = await tx
        .select()
        .from(profiles)
        .where(eq(profiles.userId, userId))
        .limit(1);
      if (!profile) {
        throw AppError.notFound('User profile not found');
      }

      const [cart] = await tx
        .select()
        .from(carts)
        .where(and(eq(carts.id, confirmation.cartId), eq(carts.userId, userId)))
        .for('update');

      if (!cart || cart.version !== confirmation.cartVersion) {
        throw AppError.cartChanged(
          'Your cart was modified after preview. Please preview the order again.',
          {
            expectedCartVersion: confirmation.cartVersion,
            currentCartVersion: cart?.version ?? null,
          },
        );
      }

      const rows = await tx
        .select({ item: cartItems, dish: dishes })
        .from(cartItems)
        .innerJoin(dishes, eq(dishes.id, cartItems.dishId))
        .where(eq(cartItems.cartId, cart.id));

      if (rows.length === 0) {
        throw AppError.cartChanged('Your cart is empty. Please add items and preview again.');
      }

      const restaurantId = cart.restaurantId ?? rows[0]!.dish.restaurantId;
      if (restaurantId !== confirmation.restaurantId) {
        throw AppError.cartChanged(
          'Cart restaurant changed after preview. Please preview your order again.',
        );
      }

      const [restaurant] = await tx
        .select()
        .from(restaurants)
        .where(eq(restaurants.id, restaurantId))
        .limit(1);
      if (!restaurant) {
        throw AppError.notFound(`Restaurant "${restaurantId}" not found`);
      }

      // Revalidate restaurant availability.
      assertRestaurantOpen(restaurant);

      // Combine saved profile allergens + preview allergens + cart allergens + any extra checkout allergens.
      const cartConstraints = cart.activeConstraints ?? {};
      const effectiveAllergens = mergeEffectiveAllergens(
        [
          ...profile.allergens,
          ...confirmation.effectiveAllergens,
          ...(cartConstraints.extraAllergens ?? []),
        ],
        input.extraAllergens,
      );
      const effectiveDiet = pickStricterDiet(
        profile.diet,
        confirmation.userDiet,
        cartConstraints.strictDiet,
        cartConstraints.jainOnly ? 'jain' : undefined,
      );
      const safetyProfile = { diet: effectiveDiet, allergens: effectiveAllergens };

      let subtotalPaise = 0;
      const prepList: number[] = [];
      for (const { item, dish } of rows) {
        assertDishSafe(dish, safetyProfile);
        subtotalPaise += dish.pricePaise * item.quantity;
        prepList.push(dish.prepMinutes);
      }

      const totalPrepMinutes = aggregatePrepMinutes(prepList);
      const eta = calculateEta(
        restaurant.lat,
        restaurant.lng,
        confirmation.deliveryLat,
        confirmation.deliveryLng,
        totalPrepMinutes,
      );
      const pricing = calculatePricing(subtotalPaise, eta.roadDistanceKm, getPricingConfig(this.env));

      const recomputedFingerprint = computeCartFingerprint({
        userId,
        cartId: cart.id,
        cartVersion: cart.version,
        restaurantId: restaurant.id,
        items: rows.map(({ item, dish }) => ({
          dishId: dish.id,
          quantity: item.quantity,
          unitPricePaise: dish.pricePaise,
        })),
        totalPaise: pricing.totalPaise,
        deliveryAddress: confirmation.deliveryAddress,
        deliveryLat: confirmation.deliveryLat,
        deliveryLng: confirmation.deliveryLng,
        userDiet: effectiveDiet,
        effectiveAllergens,
        strictBudgetPaise: confirmation.strictBudgetPaise,
        maxEtaMinutes: confirmation.maxEtaMinutes,
      });

      if (recomputedFingerprint !== confirmation.cartFingerprint) {
        throw AppError.cartChanged(
          'Cart contents, prices, or safety restrictions changed after preview. Please preview your order again.',
        );
      }

      // Enforce explicit strict budget (cannot be bypassed at checkout).
      if (
        confirmation.strictBudgetPaise !== null &&
        pricing.totalPaise > confirmation.strictBudgetPaise
      ) {
        throw AppError.budgetExceeded(
          `Order total ${formatInr(pricing.totalPaise)} exceeds explicit budget ${formatInr(confirmation.strictBudgetPaise)}`,
        );
      }

      // Enforce explicit maximum requested delivery ETA.
      if (
        confirmation.maxEtaMinutes !== null &&
        eta.totalEtaMinutes > confirmation.maxEtaMinutes
      ) {
        throw AppError.etaExceeded(
          `Estimated delivery time ${eta.totalEtaMinutes} min exceeds maximum requested ETA ${confirmation.maxEtaMinutes} min`,
        );
      }

      // Enforce saved profile budget unless explicitly approved.
      if (
        profile.defaultBudgetPaise !== null &&
        pricing.totalPaise > profile.defaultBudgetPaise &&
        !input.allowProfileBudgetOverride
      ) {
        throw AppError.budgetExceeded(
          `Order total ${formatInr(pricing.totalPaise)} exceeds saved profile budget ${formatInr(profile.defaultBudgetPaise)}. Explicit approval (allowProfileBudgetOverride: true) is required.`,
          {
            totalPaise: pricing.totalPaise,
            totalRupees: pricing.totalRupees,
            profileBudgetPaise: profile.defaultBudgetPaise,
            profileBudgetRupees: paiseToRupees(profile.defaultBudgetPaise),
          },
        );
      }

      // Enforce high-value (> ₹2,000) additional confirmation requirement.
      const requiresHighValue =
        confirmation.requiresHighValueReconfirm || isHighValueOrder(pricing.totalPaise);
      if (requiresHighValue && !input.confirmHighValue) {
        throw AppError.highValueConfirmationRequired(
          `Orders above ₹2,000 require explicit additional confirmation (confirmHighValue: true). Order total is ${formatInr(pricing.totalPaise)}.`,
          {
            totalPaise: pricing.totalPaise,
            totalRupees: pricing.totalRupees,
            thresholdRupees: 2000,
          },
        );
      }

      // Single-use atomic confirmation consumption.
      const [consumed] = await tx
        .update(orderConfirmations)
        .set({
          status: 'consumed',
          consumedAt: now,
          ...(requiresHighValue ? { reconfirmedAt: now } : {}),
        })
        .where(
          and(
            eq(orderConfirmations.id, confirmation.id),
            inArray(orderConfirmations.status, ['pending', 'confirmed']),
          ),
        )
        .returning({ id: orderConfirmations.id });

      if (!consumed) {
        throw AppError.invalidConfirmation(
          'This confirmation ID has already been consumed',
        );
      }

      // Create immutable order & item snapshots.
      const [order] = await tx
        .insert(orders)
        .values({
          orderNumber: generateOrderNumber(),
          userId,
          restaurantId: restaurant.id,
          confirmationId: confirmation.id,
          idempotencyKey: input.idempotencyKey ?? null,
          status: 'PLACED',
          subtotalPaise: pricing.subtotalPaise,
          deliveryFeePaise: pricing.deliveryFeePaise,
          taxPaise: pricing.taxPaise,
          totalPaise: pricing.totalPaise,
          deliveryAddress: confirmation.deliveryAddress,
          deliveryLat: confirmation.deliveryLat,
          deliveryLng: confirmation.deliveryLng,
          etaMinutes: eta.totalEtaMinutes,
          specialInstructions:
            input.specialInstructions ?? confirmation.specialInstructions ?? null,
          placedAt: now,
          updatedAt: now,
        })
        .returning();

      if (!order) {
        throw new Error('Failed to create order');
      }

      await tx.insert(orderItems).values(
        rows.map(({ item, dish }) => ({
          orderId: order.id,
          dishId: dish.id,
          dishNameSnapshot: dish.name,
          vegTypeSnapshot: dish.vegType,
          allergensSnapshot: dish.allergens,
          unitPricePaise: dish.pricePaise,
          quantity: item.quantity,
          lineTotalPaise: dish.pricePaise * item.quantity,
        })),
      );

      await tx.insert(orderStatusEvents).values({
        orderId: order.id,
        fromStatus: null,
        toStatus: 'PLACED',
        actorType: 'user',
        actorId: userId,
        note: 'Order placed after confirmation verification (simulated, no real payment)',
        createdAt: now,
      });

      // Clear cart, active request constraints & increment version atomically.
      await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
      await tx
        .update(carts)
        .set({
          restaurantId: null,
          activeConstraints: null,
          version: sql`${carts.version} + 1`,
          updatedAt: now,
        })
        .where(eq(carts.id, cart.id));

      return order.id;
    });

    return this.getOrder(userId, createdOrderId);
  }

  async listOrders(userId: string): Promise<OrderSummary[]> {
    const userOrders = await this.db
      .select()
      .from(orders)
      .where(eq(orders.userId, userId))
      .orderBy(desc(orders.createdAt));

    if (userOrders.length === 0) return [];

    const now = new Date();
    const syncedOrders = await Promise.all(
      userOrders.map((o) => this.syncOrderLifecycle(this.db, o, now)),
    );

    const restaurantIds = [...new Set(syncedOrders.map((o) => o.restaurantId))];
    const orderIds = syncedOrders.map((o) => o.id);

    const [restRows, itemRows] = await Promise.all([
      this.db
        .select({ id: restaurants.id, name: restaurants.name })
        .from(restaurants)
        .where(inArray(restaurants.id, restaurantIds)),
      this.db
        .select({ orderId: orderItems.orderId, quantity: orderItems.quantity })
        .from(orderItems)
        .where(inArray(orderItems.orderId, orderIds)),
    ]);

    const restNameById = new Map(restRows.map((r) => [r.id, r.name]));
    const countByOrderId = new Map<string, number>();
    for (const row of itemRows) {
      countByOrderId.set(
        row.orderId,
        (countByOrderId.get(row.orderId) ?? 0) + row.quantity,
      );
    }

    return syncedOrders.map((o) => ({
      id: o.id,
      orderNumber: o.orderNumber,
      restaurantId: o.restaurantId,
      restaurantName: restNameById.get(o.restaurantId) ?? o.restaurantId,
      status: o.status,
      itemCount: countByOrderId.get(o.id) ?? 0,
      totalPaise: o.totalPaise,
      totalRupees: paiseToRupees(o.totalPaise),
      etaMinutes: o.etaMinutes,
      placedAt: o.placedAt.toISOString(),
    }));
  }

  async getOrder(userId: string, orderId: string): Promise<OrderView> {
    const [order] = await this.db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.userId, userId)))
      .limit(1);

    if (!order) {
      throw AppError.orderNotFound();
    }

    const synced = await this.syncOrderLifecycle(this.db, order, new Date());
    return this.buildOrderView(this.db, synced);
  }

  async cancelOrder(
    userId: string,
    orderId: string,
    input: CancelOrderInput = {},
  ): Promise<OrderView> {
    await this.db.transaction(async (tx) => {
      const [order] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.userId, userId)))
        .for('update');

      if (!order) {
        throw AppError.orderNotFound();
      }

      const now = new Date();
      const synced = await this.syncOrderLifecycle(tx, order, now);

      if (!CANCELLABLE_STATUSES.has(synced.status)) {
        throw AppError.cancellationNotAllowed(
          `Order ${synced.orderNumber} cannot be cancelled in status ${synced.status}. Cancellation is only permitted before preparation begins (PLACED or ACCEPTED).`,
          { orderId: synced.id, currentStatus: synced.status },
        );
      }

      await tx
        .update(orders)
        .set({
          status: 'CANCELLED',
          cancellationReason: input.reason ?? 'Cancelled by user',
          cancelledAt: now,
          updatedAt: now,
        })
        .where(eq(orders.id, synced.id));

      await tx.insert(orderStatusEvents).values({
        orderId: synced.id,
        fromStatus: synced.status,
        toStatus: 'CANCELLED',
        actorType: 'user',
        actorId: userId,
        note: input.reason ?? 'Cancelled by user',
        createdAt: now,
      });
    });

    const [reloaded] = await this.db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.userId, userId)))
      .limit(1);

    if (!reloaded) {
      throw AppError.orderNotFound();
    }
    return this.buildOrderView(this.db, reloaded);
  }
}
