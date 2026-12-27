import crypto from 'node:crypto';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  normalizeAllergens,
  paiseToRupees,
  type CartView,
  type Diet,
} from '@twiggy/shared';
import { getDb, type AppDatabase } from '../db/index.js';
import {
  cartItems,
  carts,
  dishes,
  groupOrderItems,
  groupOrderParticipants,
  groupOrders,
  profiles,
  restaurants,
} from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { CartService } from './cartService.js';
import { invalidateUserConfirmations } from './confirmationService.js';
import {
  assertDishSafe,
  assertRestaurantOpen,
  evaluateDishSafety,
  mergeEffectiveAllergens,
  pickStricterDiet,
} from './guardrailService.js';

function hashSecret(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

function generateInviteToken(): { raw: string; hash: string } {
  const raw = `tgg_${crypto.randomBytes(24).toString('base64url')}`;
  return { raw, hash: hashSecret(raw) };
}

function generateParticipantToken(): { raw: string; hash: string } {
  const raw = `tgp_${crypto.randomBytes(24).toString('base64url')}`;
  return { raw, hash: hashSecret(raw) };
}

export interface GroupOrderView {
  id: string;
  title: string;
  status: 'open' | 'locked' | 'checked_out' | 'cancelled' | 'expired';
  version: number;
  restaurantId: string | null;
  restaurantName: string | null;
  expiresAt: string;
  isOwner: boolean;
  myParticipantId: string | null;
  participants: Array<{
    id: string;
    displayName: string;
    diet: Diet;
    allergens: string[];
    isOwner: boolean;
  }>;
  items: Array<{
    id: string;
    participantId: string;
    participantName: string;
    dishId: string;
    dishName: string;
    vegType: string;
    allergens: string[];
    quantity: number;
    unitPriceRupees: number;
    lineTotalRupees: number;
  }>;
  totalRupees: number;
  itemCount: number;
  combinedAllergens: string[];
  strictestDiet: Diet;
  updatedAt: string;
}

export class GroupOrderService {
  private readonly cartService: CartService;

  constructor(private readonly db: AppDatabase = getDb()) {
    this.cartService = new CartService(db);
  }

  private async buildView(
    group: typeof groupOrders.$inferSelect,
    viewerParticipantId: string | null,
    isOwner: boolean,
  ): Promise<GroupOrderView> {
    const now = new Date();
    const effectiveStatus =
      group.status === 'open' && group.expiresAt <= now ? 'expired' : group.status;

    const [parts, rows] = await Promise.all([
      this.db
        .select()
        .from(groupOrderParticipants)
        .where(eq(groupOrderParticipants.groupOrderId, group.id)),
      this.db
        .select({ item: groupOrderItems, dish: dishes })
        .from(groupOrderItems)
        .innerJoin(dishes, eq(dishes.id, groupOrderItems.dishId))
        .where(eq(groupOrderItems.groupOrderId, group.id)),
    ]);

    const partMap = new Map(parts.map((p) => [p.id, p]));
    let restName: string | null = null;
    if (group.restaurantId) {
      const [rest] = await this.db
        .select({ name: restaurants.name })
        .from(restaurants)
        .where(eq(restaurants.id, group.restaurantId))
        .limit(1);
      restName = rest?.name ?? group.restaurantId;
    }

    let totalPaise = 0;
    let itemCount = 0;
    const itemViews = rows.map(({ item, dish }) => {
      const linePaise = dish.pricePaise * item.quantity;
      totalPaise += linePaise;
      itemCount += item.quantity;
      return {
        id: item.id,
        participantId: item.participantId,
        participantName: partMap.get(item.participantId)?.displayName ?? 'Guest',
        dishId: dish.id,
        dishName: dish.name,
        vegType: dish.vegType,
        allergens: dish.allergens,
        quantity: item.quantity,
        unitPriceRupees: paiseToRupees(dish.pricePaise),
        lineTotalRupees: paiseToRupees(linePaise),
      };
    });

    const combinedAllergens = mergeEffectiveAllergens(
      parts.flatMap((p) => p.allergens),
      [],
    );
    const strictestDiet = parts.reduce<Diet>(
      (acc, p) => pickStricterDiet(acc, p.diet),
      'nonveg',
    );

    return {
      id: group.id,
      title: group.title,
      status: effectiveStatus,
      version: group.version,
      restaurantId: group.restaurantId,
      restaurantName: restName,
      expiresAt: group.expiresAt.toISOString(),
      isOwner,
      myParticipantId: viewerParticipantId,
      participants: parts.map((p) => ({
        id: p.id,
        displayName: p.displayName,
        diet: p.diet,
        allergens: p.allergens,
        isOwner: p.isOwner,
      })),
      items: itemViews,
      totalRupees: paiseToRupees(totalPaise),
      itemCount,
      combinedAllergens,
      strictestDiet,
      updatedAt: group.updatedAt.toISOString(),
    };
  }

  async listOwnerGroups(ownerUserId: string): Promise<GroupOrderView[]> {
    const groups = await this.db
      .select()
      .from(groupOrders)
      .where(eq(groupOrders.ownerUserId, ownerUserId))
      .orderBy(desc(groupOrders.createdAt))
      .limit(20);
    return Promise.all(
      groups.map(async (g) => {
        const [ownerPart] = await this.db
          .select({ id: groupOrderParticipants.id })
          .from(groupOrderParticipants)
          .where(
            and(
              eq(groupOrderParticipants.groupOrderId, g.id),
              eq(groupOrderParticipants.isOwner, true),
            ),
          )
          .limit(1);
        return this.buildView(g, ownerPart?.id ?? null, true);
      }),
    );
  }

  async createGroupOrder(
    ownerUserId: string,
    input: { title: string; ttlMinutes?: number; restaurantId?: string | null },
  ): Promise<{ group: GroupOrderView; inviteToken: string }> {
    const [profile] = await this.db
      .select()
      .from(profiles)
      .where(eq(profiles.userId, ownerUserId))
      .limit(1);
    if (!profile) {
      throw AppError.notFound('User profile not found');
    }

    if (input.restaurantId) {
      const [rest] = await this.db
        .select()
        .from(restaurants)
        .where(eq(restaurants.id, input.restaurantId))
        .limit(1);
      if (!rest) throw AppError.notFound(`Restaurant "${input.restaurantId}" not found`);
      assertRestaurantOpen(rest);
    }

    const ttlMin = Math.max(5, Math.min(24 * 60, input.ttlMinutes ?? 120));
    const expiresAt = new Date(Date.now() + ttlMin * 60_000);
    const invite = generateInviteToken();
    const ownerPartTok = generateParticipantToken();

    const created = await this.db.transaction(async (tx) => {
      const [group] = await tx
        .insert(groupOrders)
        .values({
          ownerUserId,
          title: input.title.trim().slice(0, 80) || 'Group Order',
          restaurantId: input.restaurantId ?? null,
          inviteTokenHash: invite.hash,
          status: 'open',
          version: 1,
          expiresAt,
        })
        .returning();

      const [ownerPart] = await tx
        .insert(groupOrderParticipants)
        .values({
          groupOrderId: group!.id,
          userId: ownerUserId,
          displayName: profile.name,
          diet: profile.diet,
          allergens: profile.allergens,
          participantTokenHash: ownerPartTok.hash,
          isOwner: true,
        })
        .returning();

      return { group: group!, ownerPartId: ownerPart!.id };
    });

    const view = await this.buildView(created.group, created.ownerPartId, true);
    return { group: view, inviteToken: invite.raw };
  }

  async joinByInviteToken(
    inviteToken: string,
    input: { displayName: string; diet: Diet; allergens: string[] },
  ): Promise<{ group: GroupOrderView; participantToken: string }> {
    const hash = hashSecret(inviteToken.trim());
    const [group] = await this.db
      .select()
      .from(groupOrders)
      .where(eq(groupOrders.inviteTokenHash, hash))
      .limit(1);

    if (!group) {
      throw AppError.notFound('Invalid group order invitation link');
    }
    if (group.status !== 'open' || group.expiresAt <= new Date()) {
      throw AppError.conflict('This group order invitation has expired or closed');
    }

    const partTok = generateParticipantToken();
    const normalized = normalizeAllergens(input.allergens ?? []);
    const [participant] = await this.db
      .insert(groupOrderParticipants)
      .values({
        groupOrderId: group.id,
        userId: null,
        displayName: input.displayName.trim().slice(0, 50) || 'Guest',
        diet: input.diet,
        allergens: normalized,
        participantTokenHash: partTok.hash,
        isOwner: false,
      })
      .returning();

    const view = await this.buildView(group, participant!.id, false);
    return { group: view, participantToken: partTok.raw };
  }

  private async resolveCaller(
    groupId: string,
    ownerUserId: string | null,
    participantToken: string | null,
  ): Promise<{
    group: typeof groupOrders.$inferSelect;
    participant: typeof groupOrderParticipants.$inferSelect;
    isOwner: boolean;
  }> {
    const [group] = await this.db
      .select()
      .from(groupOrders)
      .where(eq(groupOrders.id, groupId))
      .limit(1);
    if (!group) {
      throw AppError.notFound('Group order not found');
    }

    if (ownerUserId && group.ownerUserId === ownerUserId) {
      const [ownerPart] = await this.db
        .select()
        .from(groupOrderParticipants)
        .where(
          and(
            eq(groupOrderParticipants.groupOrderId, group.id),
            eq(groupOrderParticipants.isOwner, true),
          ),
        )
        .limit(1);
      if (!ownerPart) throw AppError.forbidden('Owner participant record missing');
      return { group, participant: ownerPart, isOwner: true };
    }

    if (participantToken) {
      const hash = hashSecret(participantToken.trim());
      const [part] = await this.db
        .select()
        .from(groupOrderParticipants)
        .where(
          and(
            eq(groupOrderParticipants.groupOrderId, group.id),
            eq(groupOrderParticipants.participantTokenHash, hash),
          ),
        )
        .limit(1);
      if (part) {
        return { group, participant: part, isOwner: part.isOwner && ownerUserId === group.ownerUserId };
      }
    }

    throw AppError.forbidden('You do not have access to this group order');
  }

  async getGroupView(
    groupId: string,
    ownerUserId: string | null,
    participantToken: string | null,
  ): Promise<GroupOrderView> {
    const ctx = await this.resolveCaller(groupId, ownerUserId, participantToken);
    return this.buildView(ctx.group, ctx.participant.id, ctx.isOwner);
  }

  async setParticipantItem(
    groupId: string,
    ownerUserId: string | null,
    participantToken: string | null,
    input: { dishId: string; quantity: number },
  ): Promise<GroupOrderView> {
    if (!Number.isInteger(input.quantity) || input.quantity < 0 || input.quantity > 50) {
      throw AppError.invalidQuantity('Quantity must be an integer between 0 and 50');
    }

    const ctx = await this.resolveCaller(groupId, ownerUserId, participantToken);
    const updatedGroup = await this.db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(groupOrders)
        .where(eq(groupOrders.id, ctx.group.id))
        .for('update');
      if (!locked || locked.status !== 'open' || locked.expiresAt <= new Date()) {
        throw AppError.conflict('This group order is no longer accepting edits');
      }

      if (input.quantity === 0) {
        await tx
          .delete(groupOrderItems)
          .where(
            and(
              eq(groupOrderItems.groupOrderId, locked.id),
              eq(groupOrderItems.participantId, ctx.participant.id),
              eq(groupOrderItems.dishId, input.dishId),
            ),
          );
      } else {
        const [dish] = await tx
          .select()
          .from(dishes)
          .where(eq(dishes.id, input.dishId))
          .limit(1);
        if (!dish) throw AppError.notFound(`Dish "${input.dishId}" not found`);

        const [rest] = await tx
          .select()
          .from(restaurants)
          .where(eq(restaurants.id, dish.restaurantId))
          .limit(1);
        if (!rest) throw AppError.notFound(`Restaurant "${dish.restaurantId}" not found`);
        assertRestaurantOpen(rest);

        // Enforce single-restaurant group cart policy.
        if (locked.restaurantId && locked.restaurantId !== rest.id) {
          throw AppError.conflict(
            `This group order is locked to restaurant ${locked.restaurantId}. All items must come from the same restaurant.`,
          );
        }

        // Validate against this participant's own diet and allergens.
        assertDishSafe(dish, {
          diet: ctx.participant.diet,
          allergens: ctx.participant.allergens,
        });

        await tx
          .insert(groupOrderItems)
          .values({
            groupOrderId: locked.id,
            participantId: ctx.participant.id,
            dishId: dish.id,
            quantity: input.quantity,
            unitPricePaise: dish.pricePaise,
          })
          .onConflictDoUpdate({
            target: [
              groupOrderItems.groupOrderId,
              groupOrderItems.participantId,
              groupOrderItems.dishId,
            ],
            set: {
              quantity: input.quantity,
              unitPricePaise: dish.pricePaise,
              updatedAt: new Date(),
            },
          });

        if (!locked.restaurantId) {
          await tx
            .update(groupOrders)
            .set({ restaurantId: rest.id, updatedAt: new Date() })
            .where(eq(groupOrders.id, locked.id));
        }
      }

      const [next] = await tx
        .update(groupOrders)
        .set({
          version: sql`${groupOrders.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(groupOrders.id, locked.id))
        .returning();
      return next!;
    });

    return this.buildView(updatedGroup, ctx.participant.id, ctx.isOwner);
  }

  async cancelGroupOrder(ownerUserId: string, groupId: string): Promise<GroupOrderView> {
    const [group] = await this.db
      .select()
      .from(groupOrders)
      .where(eq(groupOrders.id, groupId))
      .limit(1);
    if (!group) throw AppError.notFound('Group order not found');
    if (group.ownerUserId !== ownerUserId) {
      throw AppError.forbidden('Only the group order owner can cancel this session');
    }

    const [updated] = await this.db
      .update(groupOrders)
      .set({
        status: 'cancelled',
        version: sql`${groupOrders.version} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(groupOrders.id, group.id))
      .returning();

    return this.buildView(updated!, null, true);
  }

  async revokeInviteLink(
    ownerUserId: string,
    groupId: string,
  ): Promise<{ group: GroupOrderView; inviteToken: string }> {
    const [group] = await this.db
      .select()
      .from(groupOrders)
      .where(eq(groupOrders.id, groupId))
      .limit(1);
    if (!group) throw AppError.notFound('Group order not found');
    if (group.ownerUserId !== ownerUserId) {
      throw AppError.forbidden('Only the group order owner can revoke the invite link');
    }
    if (group.status !== 'open') {
      throw AppError.conflict('Cannot rotate invite link for a closed group order');
    }
    const freshInvite = generateInviteToken();
    const [updated] = await this.db
      .update(groupOrders)
      .set({
        inviteTokenHash: freshInvite.hash,
        updatedAt: new Date(),
      })
      .where(eq(groupOrders.id, group.id))
      .returning();
    const [ownerPart] = await this.db
      .select({ id: groupOrderParticipants.id })
      .from(groupOrderParticipants)
      .where(
        and(
          eq(groupOrderParticipants.groupOrderId, group.id),
          eq(groupOrderParticipants.isOwner, true),
        ),
      )
      .limit(1);
    return {
      group: await this.buildView(updated!, ownerPart?.id ?? null, true),
      inviteToken: freshInvite.raw,
    };
  }

  /**
   * Real catalogue dish search scoped to the group's locked restaurant (or open
   * restaurants in the owner's city) and filtered strictly by the caller's own
   * diet and allergen exclusions. Never exposes private owner profile data.
   */
  async searchGroupCatalog(
    groupId: string,
    ownerUserId: string | null,
    participantToken: string | null,
    query: string,
    limit = 20,
  ): Promise<{
    restaurantLocked: boolean;
    restaurantId: string | null;
    dishes: Array<{
      dishId: string;
      dishName: string;
      restaurantId: string;
      restaurantName: string;
      cuisine: string;
      priceRupees: number;
      vegType: string;
      jainFriendly: boolean;
      spiceLevel: number;
      allergens: string[];
      rating: number;
    }>;
  }> {
    const ctx = await this.resolveCaller(groupId, ownerUserId, participantToken);
    const [ownerProfile] = await this.db
      .select({ city: profiles.city })
      .from(profiles)
      .where(eq(profiles.userId, ctx.group.ownerUserId))
      .limit(1);

    const openRests = ctx.group.restaurantId
      ? await this.db
          .select()
          .from(restaurants)
          .where(and(eq(restaurants.id, ctx.group.restaurantId), eq(restaurants.isOpen, true)))
      : await this.db
          .select()
          .from(restaurants)
          .where(
            and(
              eq(restaurants.city, ownerProfile?.city ?? 'Bengaluru'),
              eq(restaurants.isOpen, true),
            ),
          );

    if (openRests.length === 0) {
      return {
        restaurantLocked: Boolean(ctx.group.restaurantId),
        restaurantId: ctx.group.restaurantId,
        dishes: [],
      };
    }

    const restIds = openRests.map((r) => r.id);
    const restMap = new Map(openRests.map((r) => [r.id, r]));
    const candidateDishes = await this.db
      .select()
      .from(dishes)
      .where(inArray(dishes.restaurantId, restIds));

    const normQ = query.trim().toLowerCase();
    const safety = {
      diet: ctx.participant.diet,
      allergens: ctx.participant.allergens,
    };

    const matches = candidateDishes
      .filter((d) => evaluateDishSafety(d, safety).eligible)
      .filter((d) => {
        if (!normQ) return true;
        const rest = restMap.get(d.restaurantId);
        return (
          d.name.toLowerCase().includes(normQ) ||
          d.id.toLowerCase().includes(normQ) ||
          (rest?.name.toLowerCase().includes(normQ) ?? false) ||
          (rest?.cuisine.toLowerCase().includes(normQ) ?? false)
        );
      })
      .sort((a, b) => b.rating - a.rating || a.pricePaise - b.pricePaise)
      .slice(0, Math.max(1, Math.min(40, limit)))
      .map((d) => {
        const rest = restMap.get(d.restaurantId)!;
        return {
          dishId: d.id,
          dishName: d.name,
          restaurantId: rest.id,
          restaurantName: rest.name,
          cuisine: rest.cuisine,
          priceRupees: paiseToRupees(d.pricePaise),
          vegType: d.vegType,
          jainFriendly: d.jainFriendly,
          spiceLevel: d.spiceLevel,
          allergens: d.allergens,
          rating: d.rating,
        };
      });

    return {
      restaurantLocked: Boolean(ctx.group.restaurantId),
      restaurantId: ctx.group.restaurantId,
      dishes: matches,
    };
  }

  /**
   * Owner-ONLY: aggregates all group items into the owner's real Twiggy cart so the
   * owner completes standard preview_order + explicit confirmation (incl. >₹2,000 approval!).
   * Prevents silently overwriting a non-empty personal cart unless `replacePersonalCart: true`.
   */
  async checkoutGroupToOwnerCart(
    ownerUserId: string,
    groupId: string,
    expectedGroupVersion?: number,
    replacePersonalCart = false,
  ): Promise<{ group: GroupOrderView; cart: CartView }> {
    const [group] = await this.db
      .select()
      .from(groupOrders)
      .where(eq(groupOrders.id, groupId))
      .limit(1);
    if (!group) throw AppError.notFound('Group order not found');
    if (group.ownerUserId !== ownerUserId) {
      throw AppError.forbidden('Only the group order owner can send this group order to checkout');
    }

    const updatedGroup = await this.db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(groupOrders)
        .where(eq(groupOrders.id, group.id))
        .for('update');
      if (!locked || locked.status !== 'open' || locked.expiresAt <= new Date()) {
        throw AppError.conflict('This group order is expired or already checked out');
      }
      if (expectedGroupVersion !== undefined && locked.version !== expectedGroupVersion) {
        throw AppError.cartChanged('Group order changed since you viewed it. Please refresh.');
      }

      const [profile] = await tx
        .select()
        .from(profiles)
        .where(eq(profiles.userId, ownerUserId))
        .limit(1);
      if (!profile) throw AppError.notFound('Owner profile not found');

      const [participants, gItems] = await Promise.all([
        tx
          .select()
          .from(groupOrderParticipants)
          .where(eq(groupOrderParticipants.groupOrderId, locked.id)),
        tx
          .select()
          .from(groupOrderItems)
          .where(eq(groupOrderItems.groupOrderId, locked.id)),
      ]);
      if (gItems.length === 0) {
        throw AppError.badRequest('Group order has no items yet');
      }

      const dishIds = [...new Set(gItems.map((i) => i.dishId))];
      const dishRows = await tx
        .select()
        .from(dishes)
        .where(inArray(dishes.id, dishIds));
      const dishMap = new Map(dishRows.map((d) => [d.id, d]));

      const restId = locked.restaurantId ?? dishRows[0]!.restaurantId;
      const [rest] = await tx
        .select()
        .from(restaurants)
        .where(eq(restaurants.id, restId))
        .limit(1);
      if (!rest) throw AppError.notFound('Group order restaurant not found');
      assertRestaurantOpen(rest);

      // Aggregate quantities by dishId & revalidate every item under owner safety profile.
      const qtyByDish = new Map<string, number>();
      const allergensPresentInGroupItems = new Set<string>();
      for (const item of gItems) {
        const d = dishMap.get(item.dishId);
        if (!d) throw AppError.notFound(`Dish "${item.dishId}" not found`);
        assertDishSafe(d, { diet: profile.diet, allergens: profile.allergens });
        for (const al of d.allergens) allergensPresentInGroupItems.add(al);
        const nextQty = (qtyByDish.get(item.dishId) ?? 0) + item.quantity;
        if (nextQty > 50) {
          throw AppError.invalidQuantity(
            `Combined quantity for "${d.name}" (${nextQty}) exceeds the maximum limit of 50`,
          );
        }
        qtyByDish.set(item.dishId, nextQty);
      }

      // Preserve participant allergen exclusions that are satisfied across all group items
      // so subsequent owner cart edits cannot accidentally violate them.
      const combinedGroupAllergens = mergeEffectiveAllergens(
        participants.flatMap((p) => p.allergens),
        [],
      );
      const preservedExtraAllergens = combinedGroupAllergens.filter(
        (al) => !allergensPresentInGroupItems.has(al),
      );

      // Lock owner cart and refuse to silently wipe an existing non-empty personal cart.
      const [cart] = await tx
        .select()
        .from(carts)
        .where(eq(carts.userId, ownerUserId))
        .for('update');
      if (!cart) {
        throw AppError.notFound('Owner cart not initialized');
      }

      const existingPersonalItems = await tx
        .select({ id: cartItems.id })
        .from(cartItems)
        .where(eq(cartItems.cartId, cart.id))
        .limit(1);

      if (existingPersonalItems.length > 0 && !replacePersonalCart) {
        throw AppError.conflict(
          'Your personal cart already has items. Confirm replacePersonalCart=true to replace it with this group order.',
        );
      }

      await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
      for (const [dishId, quantity] of qtyByDish.entries()) {
        const d = dishMap.get(dishId)!;
        await tx.insert(cartItems).values({
          cartId: cart.id,
          dishId,
          quantity,
          unitPricePaise: d.pricePaise,
        });
      }
      await tx
        .update(carts)
        .set({
          restaurantId: rest.id,
          activeConstraints:
            preservedExtraAllergens.length > 0
              ? { extraAllergens: preservedExtraAllergens }
              : null,
          version: sql`${carts.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(carts.id, cart.id));

      await invalidateUserConfirmations(tx, ownerUserId);

      const [checkedOut] = await tx
        .update(groupOrders)
        .set({
          status: 'checked_out',
          version: sql`${groupOrders.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(groupOrders.id, locked.id))
        .returning();
      return checkedOut!;
    });

    const [view, cartView] = await Promise.all([
      this.buildView(updatedGroup, null, true),
      this.cartService.getCart(ownerUserId),
    ]);
    return { group: view, cart: cartView };
  }
}
