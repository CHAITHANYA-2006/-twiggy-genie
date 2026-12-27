import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  formatInr,
  paiseToRupees,
  rupeesToPaise,
  type ActiveCartConstraints,
  type AddToCartInput,
  type CartItemView,
  type CartView,
  type ICartService,
  type ReplaceCartItemsInput,
  type UpdateCartItemInput,
} from '@twiggy/shared';
import { getDb, type AppDatabase } from '../db/index.js';
import { cartItems, carts, dishes, profiles, restaurants } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { invalidateUserConfirmations } from './confirmationService.js';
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
  evaluateBudgetWarnings,
  isHighValueOrder,
} from './pricingService.js';

export type DbOrTx = Pick<
  AppDatabase,
  'select' | 'insert' | 'update' | 'delete'
>;

export class CartService implements ICartService {
  constructor(private readonly db: AppDatabase = getDb()) {}

  private async ensureCartForUpdate(
    executor: DbOrTx,
    userId: string,
  ): Promise<typeof carts.$inferSelect> {
    const [existing] = await executor
      .select()
      .from(carts)
      .where(eq(carts.userId, userId))
      .for('update');

    if (existing) return existing;

    const [created] = await executor
      .insert(carts)
      .values({ userId, restaurantId: null, version: 1 })
      .onConflictDoNothing()
      .returning();

    if (created) return created;

    const [reloaded] = await executor
      .select()
      .from(carts)
      .where(eq(carts.userId, userId))
      .for('update');

    if (!reloaded) {
      throw new Error('Failed to initialize user cart');
    }
    return reloaded;
  }

  private async getProfile(executor: DbOrTx, userId: string) {
    const [profile] = await executor
      .select()
      .from(profiles)
      .where(eq(profiles.userId, userId))
      .limit(1);
    if (!profile) {
      throw AppError.notFound('User profile not found');
    }
    return profile;
  }

  /**
   * Builds a rich CartView computed strictly from authoritative DB dish prices,
   * current restaurant availability, distance-based ETA, and safety checks.
   */
  async buildCartView(
    executor: DbOrTx,
    userId: string,
    options: { extraAllergens?: readonly string[]; strictBudgetPaise?: number | null } = {},
  ): Promise<CartView> {
    const profile = await this.getProfile(executor, userId);
    const [cart] = await executor
      .select()
      .from(carts)
      .where(eq(carts.userId, userId))
      .limit(1);

    if (!cart) {
      const created = await this.ensureCartForUpdate(executor, userId);
      return this.emptyCartView(created);
    }

    const rows = await executor
      .select({ item: cartItems, dish: dishes })
      .from(cartItems)
      .innerJoin(dishes, eq(dishes.id, cartItems.dishId))
      .where(eq(cartItems.cartId, cart.id));

    if (rows.length === 0) {
      return this.emptyCartView(cart);
    }

    const restaurantId = cart.restaurantId ?? rows[0]!.dish.restaurantId;
    const [restaurant] = await executor
      .select()
      .from(restaurants)
      .where(eq(restaurants.id, restaurantId))
      .limit(1);

    const storedConstraints: ActiveCartConstraints = cart.activeConstraints ?? {};
    const effectiveAllergens = mergeEffectiveAllergens(
      [...profile.allergens, ...(storedConstraints.extraAllergens ?? [])],
      options.extraAllergens,
    );
    const effectiveDiet = pickStricterDiet(
      profile.diet,
      storedConstraints.strictDiet,
      storedConstraints.jainOnly ? 'jain' : undefined,
    );
    const safetyProfile = { diet: effectiveDiet, allergens: effectiveAllergens };

    const safetyWarnings: string[] = [];
    const availabilityWarnings: string[] = [];

    if (restaurant && !restaurant.isOpen) {
      availabilityWarnings.push(
        `Restaurant "${restaurant.name}" (${restaurant.id}) is currently closed and cannot accept orders.`,
      );
    }

    let subtotalPaise = 0;
    let itemCount = 0;
    const prepList: number[] = [];

    const items: CartItemView[] = rows
      .sort((a, b) => a.dish.id.localeCompare(b.dish.id))
      .map(({ item, dish }) => {
        // Always use authoritative dish price from catalogue DB.
        const unitPricePaise = dish.pricePaise;
        const lineTotalPaise = unitPricePaise * item.quantity;
        subtotalPaise += lineTotalPaise;
        itemCount += item.quantity;
        prepList.push(dish.prepMinutes);

        const eligibility = evaluateDishSafety(dish, safetyProfile);
        if (!eligibility.eligible) {
          safetyWarnings.push(...eligibility.reasons);
        }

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
          eligibility,
        };
      });

    const totalPrepMinutes = aggregatePrepMinutes(prepList);
    const eta = restaurant
      ? calculateEta(
          restaurant.lat,
          restaurant.lng,
          profile.lat,
          profile.lng,
          totalPrepMinutes,
        )
      : null;

    const pricing = calculatePricing(subtotalPaise, eta?.roadDistanceKm ?? 0);
    const strictBudgetPaise =
      options.strictBudgetPaise ?? storedConstraints.maxBudgetPaise ?? null;
    const budgetWarnings = evaluateBudgetWarnings(
      pricing.totalPaise,
      profile.defaultBudgetPaise,
      strictBudgetPaise,
    );

    if (
      storedConstraints.maxEtaMinutes !== undefined &&
      eta !== null &&
      eta.totalEtaMinutes > storedConstraints.maxEtaMinutes
    ) {
      availabilityWarnings.push(
        `Estimated delivery time (${eta.totalEtaMinutes} min) exceeds requested max ETA (${storedConstraints.maxEtaMinutes} min).`,
      );
    }

    return {
      id: cart.id,
      restaurantId: restaurant?.id ?? restaurantId,
      restaurantName: restaurant?.name ?? null,
      restaurantIsOpen: restaurant?.isOpen ?? null,
      version: cart.version,
      itemCount,
      items,
      pricing,
      eta,
      requiresHighValueConfirmation: isHighValueOrder(pricing.totalPaise),
      budgetWarnings,
      safetyWarnings,
      availabilityWarnings,
      activeConstraints: Object.keys(storedConstraints).length > 0 ? storedConstraints : null,
      updatedAt: cart.updatedAt.toISOString(),
    };
  }

  private emptyCartView(cart: typeof carts.$inferSelect): CartView {
    return {
      id: cart.id,
      restaurantId: null,
      restaurantName: null,
      restaurantIsOpen: null,
      version: cart.version,
      itemCount: 0,
      items: [],
      pricing: calculatePricing(0, 0),
      eta: null,
      requiresHighValueConfirmation: false,
      budgetWarnings: [],
      safetyWarnings: [],
      availabilityWarnings: [],
      activeConstraints: null,
      updatedAt: cart.updatedAt.toISOString(),
    };
  }

  async getCart(userId: string, extraAllergens?: string[]): Promise<CartView> {
    return this.buildCartView(this.db, userId, { extraAllergens });
  }

  /**
   * Single-restaurant active cart policy:
   * Attempting to add a dish from a different restaurant throws CART_RESTAURANT_CONFLICT
   * unless `replaceCart: true` is explicitly passed.
   */
  async addItem(userId: string, input: AddToCartInput): Promise<CartView> {
    if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > 50) {
      throw AppError.invalidQuantity('Quantity must be an integer between 1 and 50');
    }

    return this.db.transaction(async (tx) => {
      const profile = await this.getProfile(tx, userId);
      const cart = await this.ensureCartForUpdate(tx, userId);

      const [dish] = await tx
        .select()
        .from(dishes)
        .where(eq(dishes.id, input.dishId))
        .limit(1);
      if (!dish) {
        throw AppError.notFound(`Dish "${input.dishId}" not found`);
      }

      const [restaurant] = await tx
        .select()
        .from(restaurants)
        .where(eq(restaurants.id, dish.restaurantId))
        .limit(1);
      if (!restaurant) {
        throw AppError.notFound(`Restaurant "${dish.restaurantId}" not found`);
      }

      const existingConstraints: ActiveCartConstraints = cart.activeConstraints ?? {};
      const mergedExtraAllergens = mergeEffectiveAllergens(
        existingConstraints.extraAllergens ?? [],
        input.extraAllergens,
      );
      const requestedBudgetPaise =
        input.maxBudget !== undefined ? rupeesToPaise(input.maxBudget) : undefined;
      const mergedMaxBudgetPaise =
        existingConstraints.maxBudgetPaise !== undefined && requestedBudgetPaise !== undefined
          ? Math.min(existingConstraints.maxBudgetPaise, requestedBudgetPaise)
          : (requestedBudgetPaise ?? existingConstraints.maxBudgetPaise);
      const mergedMaxEtaMinutes =
        existingConstraints.maxEtaMinutes !== undefined && input.maxEtaMinutes !== undefined
          ? Math.min(existingConstraints.maxEtaMinutes, input.maxEtaMinutes)
          : (input.maxEtaMinutes ?? existingConstraints.maxEtaMinutes);
      const mergedJainOnly = Boolean(existingConstraints.jainOnly || input.jainOnly);
      const mergedStrictDiet = mergedJainOnly
        ? 'jain'
        : pickStricterDiet(
            profile.diet,
            existingConstraints.strictDiet,
            input.strictDiet,
          );
      const persistStrictDiet =
        mergedStrictDiet !== profile.diet ? mergedStrictDiet : undefined;

      const nextConstraints: ActiveCartConstraints = {
        ...(mergedExtraAllergens.length > 0 ? { extraAllergens: mergedExtraAllergens } : {}),
        ...(persistStrictDiet ? { strictDiet: persistStrictDiet } : {}),
        ...(mergedMaxBudgetPaise !== undefined ? { maxBudgetPaise: mergedMaxBudgetPaise } : {}),
        ...(mergedMaxEtaMinutes !== undefined ? { maxEtaMinutes: mergedMaxEtaMinutes } : {}),
        ...(mergedJainOnly ? { jainOnly: true } : {}),
      };

      // Enforce closed-restaurant and dietary/allergen guardrails BEFORE mutating cart.
      assertRestaurantOpen(restaurant);
      assertDishSafe(
        dish,
        { diet: mergedStrictDiet, allergens: profile.allergens },
        mergedExtraAllergens,
      );

      const existingItems = await tx
        .select()
        .from(cartItems)
        .where(eq(cartItems.cartId, cart.id));

      const isDifferentRestaurant =
        existingItems.length > 0 &&
        cart.restaurantId !== null &&
        cart.restaurantId !== dish.restaurantId;

      if (isDifferentRestaurant) {
        if (!input.replaceCart) {
          throw AppError.cartRestaurantConflict(
            `Your cart currently contains items from restaurant ${cart.restaurantId}. Clear the cart or pass replaceCart: true to switch to ${restaurant.id}.`,
            {
              currentRestaurantId: cart.restaurantId,
              requestedRestaurantId: restaurant.id,
              requestedDishId: dish.id,
            },
          );
        }
        await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
      }

      const currentRow = isDifferentRestaurant
        ? undefined
        : existingItems.find((i) => i.dishId === dish.id);

      const nextQuantity = (currentRow?.quantity ?? 0) + input.quantity;
      if (nextQuantity > 50) {
        throw AppError.invalidQuantity(
          `Total quantity for "${dish.name}" (${dish.id}) cannot exceed 50 (requested ${nextQuantity})`,
        );
      }

      if (currentRow) {
        await tx
          .update(cartItems)
          .set({
            quantity: nextQuantity,
            unitPricePaise: dish.pricePaise,
            updatedAt: new Date(),
          })
          .where(eq(cartItems.id, currentRow.id));
      } else {
        await tx.insert(cartItems).values({
          cartId: cart.id,
          dishId: dish.id,
          quantity: input.quantity,
          unitPricePaise: dish.pricePaise,
        });
      }

      await tx
        .update(carts)
        .set({
          restaurantId: restaurant.id,
          activeConstraints: Object.keys(nextConstraints).length > 0 ? nextConstraints : null,
          version: sql`${carts.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(carts.id, cart.id));

      await invalidateUserConfirmations(tx, userId);

      const view = await this.buildCartView(tx, userId);

      // Roll back the transaction if adding violates persisted strict budget or ETA constraints.
      if (
        mergedMaxBudgetPaise !== undefined &&
        view.pricing.totalPaise > mergedMaxBudgetPaise
      ) {
        throw AppError.budgetExceeded(
          `Cart total ${formatInr(view.pricing.totalPaise)} exceeds explicit budget ${formatInr(mergedMaxBudgetPaise)}`,
          {
            totalPaise: view.pricing.totalPaise,
            totalRupees: view.pricing.totalRupees,
            budgetPaise: mergedMaxBudgetPaise,
            budgetRupees: paiseToRupees(mergedMaxBudgetPaise),
          },
        );
      }
      if (
        mergedMaxEtaMinutes !== undefined &&
        view.eta !== null &&
        view.eta.totalEtaMinutes > mergedMaxEtaMinutes
      ) {
        throw AppError.etaExceeded(
          `Estimated delivery time ${view.eta.totalEtaMinutes} min exceeds maximum requested ETA ${mergedMaxEtaMinutes} min`,
          {
            totalEtaMinutes: view.eta.totalEtaMinutes,
            maxEtaMinutes: mergedMaxEtaMinutes,
          },
        );
      }

      return view;
    });
  }

  async setItemQuantity(
    userId: string,
    dishId: string,
    input: UpdateCartItemInput,
  ): Promise<CartView> {
    if (!Number.isInteger(input.quantity) || input.quantity < 0 || input.quantity > 50) {
      throw AppError.invalidQuantity('Quantity must be an integer between 0 and 50');
    }

    return this.db.transaction(async (tx) => {
      const profile = await this.getProfile(tx, userId);
      const cart = await this.ensureCartForUpdate(tx, userId);

      const [existing] = await tx
        .select()
        .from(cartItems)
        .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, dishId)))
        .limit(1);

      if (!existing) {
        throw AppError.notFound(`Dish "${dishId}" is not in your cart`);
      }

      const storedConstraints: ActiveCartConstraints = cart.activeConstraints ?? {};
      if (input.quantity === 0) {
        await tx.delete(cartItems).where(eq(cartItems.id, existing.id));
      } else {
        // Revalidate safety & restaurant availability when setting positive quantity (especially increases).
        const [dish] = await tx
          .select()
          .from(dishes)
          .where(eq(dishes.id, dishId))
          .limit(1);
        if (!dish) {
          throw AppError.notFound(`Dish "${dishId}" not found`);
        }
        const [restaurant] = await tx
          .select()
          .from(restaurants)
          .where(eq(restaurants.id, dish.restaurantId))
          .limit(1);
        if (!restaurant) {
          throw AppError.notFound(`Restaurant "${dish.restaurantId}" not found`);
        }

        if (input.quantity > existing.quantity) {
          const mergedExtra = mergeEffectiveAllergens(
            storedConstraints.extraAllergens ?? [],
            input.extraAllergens,
          );
          const effectiveDiet = pickStricterDiet(
            profile.diet,
            storedConstraints.strictDiet,
            storedConstraints.jainOnly ? 'jain' : undefined,
          );
          assertRestaurantOpen(restaurant);
          assertDishSafe(
            dish,
            {
              diet: effectiveDiet,
              allergens: profile.allergens,
            },
            mergedExtra,
          );
        }

        await tx
          .update(cartItems)
          .set({
            quantity: input.quantity,
            unitPricePaise: dish.pricePaise,
            updatedAt: new Date(),
          })
          .where(eq(cartItems.id, existing.id));
      }

      const remaining = await tx
        .select({ id: cartItems.id })
        .from(cartItems)
        .where(eq(cartItems.cartId, cart.id))
        .limit(1);

      await tx
        .update(carts)
        .set({
          restaurantId: remaining.length === 0 ? null : cart.restaurantId,
          activeConstraints: remaining.length === 0 ? null : cart.activeConstraints,
          version: sql`${carts.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(carts.id, cart.id));

      await invalidateUserConfirmations(tx, userId);

      const view = await this.buildCartView(tx, userId, {
        extraAllergens: input.extraAllergens,
      });

      if (
        input.quantity > existing.quantity &&
        storedConstraints.maxBudgetPaise !== undefined &&
        view.pricing.totalPaise > storedConstraints.maxBudgetPaise
      ) {
        throw AppError.budgetExceeded(
          `Cart total ${formatInr(view.pricing.totalPaise)} exceeds explicit budget ${formatInr(storedConstraints.maxBudgetPaise)}`,
        );
      }

      return view;
    });
  }

  async removeItem(userId: string, dishId: string): Promise<CartView> {
    return this.setItemQuantity(userId, dishId, { quantity: 0 });
  }

  async replaceItems(
    userId: string,
    input: ReplaceCartItemsInput,
  ): Promise<CartView> {
    return this.db.transaction(async (tx) => {
      const profile = await this.getProfile(tx, userId);
      const cart = await this.ensureCartForUpdate(tx, userId);

      if (input.items.length === 0) {
        await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
        await tx
          .update(carts)
          .set({
            restaurantId: null,
            version: sql`${carts.version} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(carts.id, cart.id));
        await invalidateUserConfirmations(tx, userId);
        return this.buildCartView(tx, userId, { extraAllergens: input.extraAllergens });
      }

      // Deduplicate & aggregate quantities if duplicate dishIds are passed.
      const qtyByDish = new Map<string, number>();
      for (const item of input.items) {
        const nextQty = (qtyByDish.get(item.dishId) ?? 0) + item.quantity;
        if (!Number.isInteger(nextQty) || nextQty < 1 || nextQty > 50) {
          throw AppError.invalidQuantity(
            `Quantity for dish "${item.dishId}" must be between 1 and 50`,
          );
        }
        qtyByDish.set(item.dishId, nextQty);
      }

      const dishIds = [...qtyByDish.keys()];
      const fetchedDishes = await tx
        .select()
        .from(dishes)
        .where(inArray(dishes.id, dishIds));

      if (fetchedDishes.length !== dishIds.length) {
        const found = new Set(fetchedDishes.map((d) => d.id));
        const missing = dishIds.filter((id) => !found.has(id));
        throw AppError.notFound(`Dish(es) not found: ${missing.join(', ')}`);
      }

      const restaurantIds = [...new Set(fetchedDishes.map((d) => d.restaurantId))];
      if (restaurantIds.length > 1) {
        throw AppError.cartRestaurantConflict(
          'All items in a cart must belong to the same restaurant',
          { restaurantIds },
        );
      }

      const restaurantId = restaurantIds[0]!;
      const [restaurant] = await tx
        .select()
        .from(restaurants)
        .where(eq(restaurants.id, restaurantId))
        .limit(1);
      if (!restaurant) {
        throw AppError.notFound(`Restaurant "${restaurantId}" not found`);
      }

      // Validate EVERYTHING before deleting existing cart items (atomic safety).
      assertRestaurantOpen(restaurant);
      for (const dish of fetchedDishes) {
        assertDishSafe(dish, profile, input.extraAllergens);
      }

      await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
      await tx.insert(cartItems).values(
        fetchedDishes.map((dish) => ({
          cartId: cart.id,
          dishId: dish.id,
          quantity: qtyByDish.get(dish.id)!,
          unitPricePaise: dish.pricePaise,
        })),
      );

      await tx
        .update(carts)
        .set({
          restaurantId: restaurant.id,
          version: sql`${carts.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(carts.id, cart.id));

      await invalidateUserConfirmations(tx, userId);

      return this.buildCartView(tx, userId, { extraAllergens: input.extraAllergens });
    });
  }

  async clearCart(userId: string): Promise<CartView> {
    return this.db.transaction(async (tx) => {
      const cart = await this.ensureCartForUpdate(tx, userId);
      await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
      await tx
        .update(carts)
        .set({
          restaurantId: null,
          activeConstraints: null,
          version: sql`${carts.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(carts.id, cart.id));
      await invalidateUserConfirmations(tx, userId);
      return this.buildCartView(tx, userId);
    });
  }

  /**
   * Controlled update of request-level cart constraints (e.g. when the user explicitly
   * increases budget from ₹300 to ₹500 or accepts a longer ETA in conversation).
   * Saved profile restrictions (diet, allergens) can NEVER be loosened here.
   */
  async updateConstraints(
    userId: string,
    patch: {
      maxBudgetPaise?: number | null;
      maxEtaMinutes?: number | null;
      extraAllergens?: string[];
      strictDiet?: 'veg' | 'jain' | 'eggetarian' | 'nonveg' | null;
      jainOnly?: boolean;
    },
  ): Promise<CartView> {
    return this.db.transaction(async (tx) => {
      const profile = await this.getProfile(tx, userId);
      const cart = await this.ensureCartForUpdate(tx, userId);
      const current: ActiveCartConstraints = { ...(cart.activeConstraints ?? {}) };

      if (patch.maxBudgetPaise === null) {
        delete current.maxBudgetPaise;
      } else if (patch.maxBudgetPaise !== undefined) {
        current.maxBudgetPaise = patch.maxBudgetPaise;
      }

      if (patch.maxEtaMinutes === null) {
        delete current.maxEtaMinutes;
      } else if (patch.maxEtaMinutes !== undefined) {
        current.maxEtaMinutes = patch.maxEtaMinutes;
      }

      if (patch.extraAllergens !== undefined) {
        const merged = mergeEffectiveAllergens(
          current.extraAllergens ?? [],
          patch.extraAllergens,
        );
        if (merged.length > 0) {
          current.extraAllergens = merged;
        }
      }

      if (patch.jainOnly !== undefined) {
        if (patch.jainOnly) {
          current.jainOnly = true;
          current.strictDiet = 'jain';
        } else {
          delete current.jainOnly;
          if (current.strictDiet === 'jain') {
            delete current.strictDiet;
          }
        }
      }

      if (patch.strictDiet === null) {
        delete current.strictDiet;
        delete current.jainOnly;
      } else if (patch.strictDiet !== undefined) {
        const effective = pickStricterDiet(profile.diet, patch.strictDiet);
        if (effective !== profile.diet) {
          current.strictDiet = effective;
          if (effective === 'jain') current.jainOnly = true;
        } else {
          delete current.strictDiet;
          delete current.jainOnly;
        }
      }

      await tx
        .update(carts)
        .set({
          activeConstraints: Object.keys(current).length > 0 ? current : null,
          version: sql`${carts.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(carts.id, cart.id));

      await invalidateUserConfirmations(tx, userId);
      return this.buildCartView(tx, userId);
    });
  }

  /**
   * Resets order-specific request-level constraints when an explicitly authorized
   * new ordering session begins. Saved profile restrictions always remain enforced.
   */
  async resetRequestConstraints(userId: string): Promise<CartView> {
    return this.db.transaction(async (tx) => {
      const cart = await this.ensureCartForUpdate(tx, userId);
      await tx
        .update(carts)
        .set({
          activeConstraints: null,
          version: sql`${carts.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(carts.id, cart.id));
      await invalidateUserConfirmations(tx, userId);
      return this.buildCartView(tx, userId);
    });
  }
}
