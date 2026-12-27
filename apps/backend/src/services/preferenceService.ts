import { desc, eq, inArray } from 'drizzle-orm';
import { paiseToRupees, type RecommendationCard } from '@twiggy/shared';
import { getDb, type AppDatabase } from '../db/index.js';
import { dishes, orderItems, orders, profiles, restaurants } from '../db/schema.js';
import { calculateEta } from './etaService.js';
import { evaluateDishSafety } from './guardrailService.js';

export interface PreferenceSummary {
  totalPastOrders: number;
  averageOrderRupees: number | null;
  topCuisines: Array<{ cuisine: string; count: number }>;
  topRestaurants: Array<{ restaurantId: string; name: string; count: number }>;
  topDishes: Array<{ dishId: string; dishName: string; restaurantId: string; count: number }>;
  preferredSpiceLevel: number | null;
  lastOrder: {
    orderId: string;
    orderNumber: string;
    restaurantId: string;
    restaurantName: string;
    totalRupees: number;
    placedAt: string;
    items: Array<{ dishId: string; dishName: string; quantity: number }>;
  } | null;
  revalidatedRecommendations: RecommendationCard[];
  promptSummary: string | null;
}

/**
 * Derives personalized preference memory strictly from the authenticated user's
 * persisted order history. Always revalidates recommendations against current
 * restaurant availability, diet, allergens, and live DB prices.
 */
export class PreferenceService {
  constructor(private readonly db: AppDatabase = getDb()) {}

  async getUserPreferences(userId: string): Promise<PreferenceSummary> {
    const [profile] = await this.db
      .select()
      .from(profiles)
      .where(eq(profiles.userId, userId))
      .limit(1);

    if (!profile) {
      return {
        totalPastOrders: 0,
        averageOrderRupees: null,
        topCuisines: [],
        topRestaurants: [],
        topDishes: [],
        preferredSpiceLevel: null,
        lastOrder: null,
        revalidatedRecommendations: [],
        promptSummary: null,
      };
    }

    const userOrders = await this.db
      .select()
      .from(orders)
      .where(eq(orders.userId, userId))
      .orderBy(desc(orders.placedAt))
      .limit(30);

    const validOrders = userOrders.filter((o) => o.status !== 'CANCELLED');
    if (validOrders.length === 0) {
      return {
        totalPastOrders: 0,
        averageOrderRupees: null,
        topCuisines: [],
        topRestaurants: [],
        topDishes: [],
        preferredSpiceLevel: null,
        lastOrder: null,
        revalidatedRecommendations: [],
        promptSummary: null,
      };
    }

    const orderIds = validOrders.map((o) => o.id);
    const items = await this.db
      .select()
      .from(orderItems)
      .where(inArray(orderItems.orderId, orderIds));

    const restIds = [...new Set(validOrders.map((o) => o.restaurantId))];
    const restRows = await this.db
      .select()
      .from(restaurants)
      .where(inArray(restaurants.id, restIds));
    const restMap = new Map(restRows.map((r) => [r.id, r]));

    const dishIds = [...new Set(items.map((i) => i.dishId))];
    const dishRows =
      dishIds.length > 0
        ? await this.db.select().from(dishes).where(inArray(dishes.id, dishIds))
        : [];
    const dishMap = new Map(dishRows.map((d) => [d.id, d]));

    const orderById = new Map(validOrders.map((o) => [o.id, o]));
    const cuisineCounts = new Map<string, number>();
    const restCounts = new Map<string, { name: string; count: number }>();
    const dishCounts = new Map<
      string,
      { dishName: string; restaurantId: string; count: number }
    >();
    let totalSpentPaise = 0;
    let spiceSum = 0;
    let spiceCount = 0;

    for (const o of validOrders) {
      totalSpentPaise += o.totalPaise;
      const r = restMap.get(o.restaurantId);
      if (r) {
        cuisineCounts.set(r.cuisine, (cuisineCounts.get(r.cuisine) ?? 0) + 1);
        const cur = restCounts.get(r.id) ?? { name: r.name, count: 0 };
        cur.count += 1;
        restCounts.set(r.id, cur);
      }
    }

    for (const item of items) {
      const ord = orderById.get(item.orderId);
      if (!ord) continue;
      const cur = dishCounts.get(item.dishId) ?? {
        dishName: item.dishNameSnapshot,
        restaurantId: ord.restaurantId,
        count: 0,
      };
      cur.count += item.quantity;
      dishCounts.set(item.dishId, cur);

      const liveDish = dishMap.get(item.dishId);
      if (liveDish) {
        spiceSum += liveDish.spiceLevel * item.quantity;
        spiceCount += item.quantity;
      }
    }

    const topCuisines = [...cuisineCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([cuisine, count]) => ({ cuisine, count }));

    const topRestaurants = [...restCounts.entries()]
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, 3)
      .map(([restaurantId, v]) => ({ restaurantId, name: v.name, count: v.count }));

    const topDishes = [...dishCounts.entries()]
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, 5)
      .map(([dishId, v]) => ({
        dishId,
        dishName: v.dishName,
        restaurantId: v.restaurantId,
        count: v.count,
      }));

    const latest = validOrders[0]!;
    const latestItems = items
      .filter((i) => i.orderId === latest.id)
      .map((i) => ({
        dishId: i.dishId,
        dishName: i.dishNameSnapshot,
        quantity: i.quantity,
      }));

    const lastOrder = {
      orderId: latest.id,
      orderNumber: latest.orderNumber,
      restaurantId: latest.restaurantId,
      restaurantName: restMap.get(latest.restaurantId)?.name ?? latest.restaurantId,
      totalRupees: paiseToRupees(latest.totalPaise),
      placedAt: latest.placedAt.toISOString(),
      items: latestItems,
    };

    // Revalidate top dishes against CURRENT open status, city, diet, allergens & live prices.
    const safetyProfile = { diet: profile.diet, allergens: profile.allergens };
    const revalidatedRecommendations: RecommendationCard[] = [];
    for (const candidate of topDishes) {
      const liveDish = dishMap.get(candidate.dishId);
      const liveRest = restMap.get(candidate.restaurantId);
      if (!liveDish || !liveRest || !liveRest.isOpen) continue;
      if (liveRest.city.toLowerCase() !== profile.city.toLowerCase()) continue;
      const safety = evaluateDishSafety(liveDish, safetyProfile);
      if (!safety.eligible) continue;
      if (
        profile.defaultBudgetPaise !== null &&
        liveDish.pricePaise > profile.defaultBudgetPaise
      ) {
        continue;
      }
      const eta = calculateEta(
        liveRest.lat,
        liveRest.lng,
        profile.lat,
        profile.lng,
        liveDish.prepMinutes,
      );
      revalidatedRecommendations.push({
        dishId: liveDish.id,
        dishName: liveDish.name,
        restaurantId: liveRest.id,
        restaurantName: liveRest.name,
        priceRupees: paiseToRupees(liveDish.pricePaise),
        vegType: liveDish.vegType,
        jainFriendly: liveDish.jainFriendly,
        allergens: liveDish.allergens,
        spiceLevel: liveDish.spiceLevel,
        rating: liveDish.rating,
        etaMinutes: eta.totalEtaMinutes,
      });
    }

    const avgOrderRupees = paiseToRupees(Math.round(totalSpentPaise / validOrders.length));
    const preferredSpiceLevel =
      spiceCount > 0 ? Math.round((spiceSum / spiceCount) * 10) / 10 : null;

    const lines = [
      `- Past non-cancelled orders: ${validOrders.length} (avg spend: ₹${avgOrderRupees})`,
      `- Last order (${lastOrder.orderNumber}, ₹${lastOrder.totalRupees}): ${lastOrder.items.map((i) => `${i.quantity}x ${i.dishName} [${i.dishId}]`).join(', ')} from ${lastOrder.restaurantName} [${lastOrder.restaurantId}]`,
    ];
    if (topCuisines.length > 0) {
      lines.push(
        `- Favorite cuisines: ${topCuisines.map((c) => `${c.cuisine} (${c.count})`).join(', ')}`,
      );
    }
    if (topDishes.length > 0) {
      lines.push(
        `- Frequently ordered dishes: ${topDishes.slice(0, 3).map((d) => `${d.dishName} [${d.dishId}] x${d.count}`).join(', ')}`,
      );
    }
    if (preferredSpiceLevel !== null) {
      lines.push(`- Inferred avg spice level: ${preferredSpiceLevel}/5`);
    }
    if (revalidatedRecommendations.length > 0) {
      lines.push(
        `- Currently eligible & open favorites: ${revalidatedRecommendations.map((r) => `${r.dishName} [${r.dishId}] ₹${r.priceRupees} (${r.etaMinutes}m)`).join('; ')}`,
      );
    }

    return {
      totalPastOrders: validOrders.length,
      averageOrderRupees: avgOrderRupees,
      topCuisines,
      topRestaurants,
      topDishes,
      preferredSpiceLevel,
      lastOrder,
      revalidatedRecommendations,
      promptSummary: lines.join('\n'),
    };
  }
}
