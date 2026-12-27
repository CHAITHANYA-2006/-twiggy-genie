import { and, eq, inArray } from 'drizzle-orm';
import {
  paiseToRupees,
  rupeesToPaise,
  type Diet,
  type ICatalogService,
  type MenuDishView,
  type MenuFilterInput,
  type MenuResponse,
  type RestaurantSearchResult,
  type SearchRestaurantsInput,
  type SearchRestaurantsResponse,
  type SupportedCity,
} from '@twiggy/shared';
import { getDb, type AppDatabase } from '../db/index.js';
import { dishes, profiles, restaurants, users } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { calculateEta, calculateTravelEstimate } from './etaService.js';
import { evaluateDishSafety, mergeEffectiveAllergens } from './guardrailService.js';

const DIET_STRICTNESS: Record<Diet, number> = {
  nonveg: 0,
  eggetarian: 1,
  veg: 2,
  jain: 3,
};

const DISH_VARIANT_TOKENS = new Set([
  'regular',
  'large',
  'small',
  'medium',
  'combo',
  'special',
  'half',
  'full',
  'mini',
  'classic',
]);

function normalizeSearchText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeQuery(text: string): string[] {
  const norm = normalizeSearchText(text);
  if (!norm) return [];
  return norm.split(' ').filter(Boolean);
}

/**
 * Strips common portion/combo suffixes ("Regular", "Large", "Combo", "Special")
 * to improve matching across dish variants while still rewarding exact token hits.
 */
function coreDishName(text: string): string {
  return tokenizeQuery(text)
    .filter((tok) => !DISH_VARIANT_TOKENS.has(tok))
    .join(' ');
}

function textMatchScore(haystack: string, query: string): number {
  const normQ = normalizeSearchText(query);
  if (!normQ) return 0;
  const normH = normalizeSearchText(haystack);
  if (normH === normQ) return 10;
  if (normH.includes(normQ)) return 7;

  const coreQ = coreDishName(normQ);
  const coreH = coreDishName(normH);
  if (coreQ && coreH && coreH.includes(coreQ)) return 5;

  const qTokens = tokenizeQuery(normQ);
  if (qTokens.length === 0) return 0;
  const matched = qTokens.filter((t) => normH.includes(t)).length;
  if (matched === qTokens.length) return 4;
  if (matched > 0 && qTokens.some((t) => !DISH_VARIANT_TOKENS.has(t) && normH.includes(t))) {
    // Require core (non-variant) token matches when partially matching.
    return matched >= Math.ceil(qTokens.length / 2) ? 2 : 0;
  }
  return 0;
}

/**
 * Picks the stricter diet between the saved profile diet and an optional request filter.
 * Request filters can narrow results (e.g. nonveg asking for jain/veg), never loosen saved restrictions.
 */
function resolveEffectiveDiet(profileDiet: Diet, requestedDiet?: Diet): Diet {
  if (!requestedDiet) return profileDiet;
  return DIET_STRICTNESS[requestedDiet] >= DIET_STRICTNESS[profileDiet]
    ? requestedDiet
    : profileDiet;
}

export class CatalogService implements ICatalogService {
  constructor(private readonly db: AppDatabase = getDb()) {}

  private async getUserProfile(userId: string) {
    const [row] = await this.db
      .select({ user: users, profile: profiles })
      .from(users)
      .innerJoin(profiles, eq(profiles.userId, users.id))
      .where(eq(users.id, userId))
      .limit(1);

    if (!row) {
      throw AppError.notFound('User profile not found');
    }
    return row.profile;
  }

  async searchRestaurants(
    userId: string,
    input: SearchRestaurantsInput,
  ): Promise<SearchRestaurantsResponse> {
    const profile = await this.getUserProfile(userId);
    const targetCity = input.city ?? (profile.city as SupportedCity);

    let effectiveDiet = resolveEffectiveDiet(profile.diet, input.diet);
    if (input.jainOnly) {
      effectiveDiet = 'jain';
    }
    const effectiveAllergens = mergeEffectiveAllergens(
      profile.allergens,
      input.excludeAllergens,
    );

    const maxPricePaise =
      input.maxPrice !== undefined ? rupeesToPaise(input.maxPrice) : null;
    const maxBudgetPaise =
      input.maxBudget !== undefined ? rupeesToPaise(input.maxBudget) : null;
    const effectiveDishPriceCapPaise =
      maxPricePaise !== null && maxBudgetPaise !== null
        ? Math.min(maxPricePaise, maxBudgetPaise)
        : (maxPricePaise ?? maxBudgetPaise);

    const conditions = [eq(restaurants.city, targetCity)];
    if (input.openOnly) {
      conditions.push(eq(restaurants.isOpen, true));
    }

    const candidateRestaurants = await this.db
      .select()
      .from(restaurants)
      .where(and(...conditions));

    // Apply hard restaurant-level filters.
    const filteredRestaurants = candidateRestaurants.filter((r) => {
      if (input.cuisine) {
        if (r.cuisine.toLowerCase() !== input.cuisine.toLowerCase()) {
          return false;
        }
      }
      if (input.minRating !== undefined && r.rating < input.minRating) {
        return false;
      }
      if (input.maxPriceBand !== undefined && r.priceBand > input.maxPriceBand) {
        return false;
      }
      if (input.restaurantName) {
        if (textMatchScore(r.name, input.restaurantName) === 0) {
          return false;
        }
      }
      return true;
    });

    if (filteredRestaurants.length === 0) {
      return {
        totalRestaurants: 0,
        limit: input.limit,
        offset: input.offset,
        appliedConstraints: {
          city: targetCity,
          diet: effectiveDiet,
          effectiveAllergens,
          openOnly: input.openOnly,
          maxBudgetRupees: input.maxBudget ?? null,
          maxPriceRupees: input.maxPrice ?? null,
          maxEtaMinutes: input.maxEtaMinutes ?? null,
        },
        results: [],
      };
    }

    const restaurantIds = filteredRestaurants.map((r) => r.id);
    const allDishes = await this.db
      .select()
      .from(dishes)
      .where(inArray(dishes.restaurantId, restaurantIds));

    const dishesByRestaurant = new Map<string, (typeof dishes.$inferSelect)[]>();
    for (const d of allDishes) {
      const list = dishesByRestaurant.get(d.restaurantId) ?? [];
      list.push(d);
      dishesByRestaurant.set(d.restaurantId, list);
    }

    const safetyProfile = { diet: effectiveDiet, allergens: effectiveAllergens };
    const results: RestaurantSearchResult[] = [];

    for (const r of filteredRestaurants) {
      const rDishes = dishesByRestaurant.get(r.id) ?? [];
      const travel = calculateTravelEstimate(r.lat, r.lng, profile.lat, profile.lng);

      const restQueryScore = input.query
        ? Math.max(
            textMatchScore(r.name, input.query),
            textMatchScore(r.cuisine, input.query),
          )
        : 0;
      const restNameScore = input.restaurantName
        ? textMatchScore(r.name, input.restaurantName)
        : 0;

      const scoredDishes: Array<{ view: MenuDishView; score: number }> = [];

      for (const d of rDishes) {
        // Hard safety check: never silently relax diet or allergens.
        const eligibility = evaluateDishSafety(d, safetyProfile);
        if (!eligibility.eligible) continue;

        if (input.minDishRating !== undefined && d.rating < input.minDishRating) {
          continue;
        }
        if (
          effectiveDishPriceCapPaise !== null &&
          d.pricePaise > effectiveDishPriceCapPaise
        ) {
          continue;
        }
        if (input.minSpiceLevel !== undefined && d.spiceLevel < input.minSpiceLevel) {
          continue;
        }
        if (input.maxSpiceLevel !== undefined && d.spiceLevel > input.maxSpiceLevel) {
          continue;
        }

        const eta = calculateEta(r.lat, r.lng, profile.lat, profile.lng, d.prepMinutes);
        if (
          input.maxEtaMinutes !== undefined &&
          eta.totalEtaMinutes > input.maxEtaMinutes
        ) {
          continue;
        }

        if (input.dishName) {
          if (textMatchScore(d.name, input.dishName) === 0) continue;
        }

        let dishScore = d.rating;
        if (input.query) {
          const dMatch = textMatchScore(d.name, input.query);
          if (dMatch === 0 && restQueryScore === 0) continue;
          dishScore += dMatch * 2;
        }
        if (input.dishName) {
          dishScore += textMatchScore(d.name, input.dishName) * 2;
        }

        scoredDishes.push({
          score: dishScore,
          view: {
            id: d.id,
            restaurantId: d.restaurantId,
            name: d.name,
            vegType: d.vegType,
            jainFriendly: d.jainFriendly,
            spiceLevel: d.spiceLevel,
            allergens: d.allergens,
            pricePaise: d.pricePaise,
            priceRupees: paiseToRupees(d.pricePaise),
            prepMinutes: d.prepMinutes,
            rating: d.rating,
            eta,
            eligibility,
          },
        });
      }

      // Every returned restaurant must have at least one eligible dish matching all hard constraints.
      if (scoredDishes.length === 0) continue;

      scoredDishes.sort(
        (a, b) =>
          b.score - a.score ||
          b.view.rating - a.view.rating ||
          a.view.eta.totalEtaMinutes - b.view.eta.totalEtaMinutes ||
          a.view.pricePaise - b.view.pricePaise,
      );

      const topDishScore = scoredDishes[0]?.score ?? 0;
      const totalScore = Number(
        (
          restQueryScore * 2 +
          restNameScore * 2 +
          topDishScore +
          r.rating -
          travel.distanceKm * 0.1
        ).toFixed(3),
      );

      results.push({
        id: r.id,
        name: r.name,
        city: r.city as SupportedCity,
        cuisine: r.cuisine,
        description: r.description, // Untrusted source data returned verbatim as data
        lat: r.lat,
        lng: r.lng,
        rating: r.rating,
        openHours: r.openHours,
        isOpen: r.isOpen,
        priceBand: r.priceBand,
        distanceKm: travel.distanceKm,
        travelMinutes: travel.travelMinutes,
        matchingDishCount: scoredDishes.length,
        topMatchingDishes: scoredDishes.slice(0, 5).map((x) => x.view),
        score: totalScore,
      });
    }

    results.sort(
      (a, b) =>
        b.score - a.score ||
        b.rating - a.rating ||
        a.distanceKm - b.distanceKm ||
        a.id.localeCompare(b.id),
    );

    const paged = results.slice(input.offset, input.offset + input.limit);

    return {
      totalRestaurants: results.length,
      limit: input.limit,
      offset: input.offset,
      appliedConstraints: {
        city: targetCity,
        diet: effectiveDiet,
        effectiveAllergens,
        openOnly: input.openOnly,
        maxBudgetRupees: input.maxBudget ?? null,
        maxPriceRupees: input.maxPrice ?? null,
        maxEtaMinutes: input.maxEtaMinutes ?? null,
      },
      results: paged,
    };
  }

  async getRestaurantMenu(
    userId: string,
    restaurantId: string,
    filters: Partial<MenuFilterInput> = {},
  ): Promise<MenuResponse> {
    const profile = await this.getUserProfile(userId);
    const [restaurant] = await this.db
      .select()
      .from(restaurants)
      .where(eq(restaurants.id, restaurantId))
      .limit(1);

    if (!restaurant) {
      throw AppError.notFound(`Restaurant "${restaurantId}" not found`);
    }

    const travel = calculateTravelEstimate(
      restaurant.lat,
      restaurant.lng,
      profile.lat,
      profile.lng,
    );

    const warnings: string[] = [];
    if (!restaurant.isOpen) {
      warnings.push(
        `Restaurant "${restaurant.name}" (${restaurant.id}) is currently closed and cannot accept orders.`,
      );
    }

    const rDishes = await this.db
      .select()
      .from(dishes)
      .where(eq(dishes.restaurantId, restaurant.id));

    const effectiveDiet = filters.jainOnly ? 'jain' : profile.diet;
    const effectiveAllergens = mergeEffectiveAllergens(
      profile.allergens,
      filters.excludeAllergens,
    );
    const maxPricePaise =
      filters.maxPrice !== undefined ? rupeesToPaise(filters.maxPrice) : null;

    const views: MenuDishView[] = [];
    for (const d of rDishes) {
      const eligibility = evaluateDishSafety(d, {
        diet: effectiveDiet,
        allergens: effectiveAllergens,
      });

      if (filters.eligibleOnly && !eligibility.eligible) continue;
      if (filters.vegType && d.vegType !== filters.vegType) continue;
      if (filters.jainOnly && (!d.jainFriendly || d.vegType !== 'veg')) continue;
      if (maxPricePaise !== null && d.pricePaise > maxPricePaise) continue;
      if (filters.minRating !== undefined && d.rating < filters.minRating) continue;
      if (filters.minSpiceLevel !== undefined && d.spiceLevel < filters.minSpiceLevel) {
        continue;
      }
      if (filters.maxSpiceLevel !== undefined && d.spiceLevel > filters.maxSpiceLevel) {
        continue;
      }
      if (filters.query && textMatchScore(d.name, filters.query) === 0) continue;

      const eta = calculateEta(
        restaurant.lat,
        restaurant.lng,
        profile.lat,
        profile.lng,
        d.prepMinutes,
      );
      if (
        filters.maxEtaMinutes !== undefined &&
        eta.totalEtaMinutes > filters.maxEtaMinutes
      ) {
        continue;
      }

      views.push({
        id: d.id,
        restaurantId: d.restaurantId,
        name: d.name,
        vegType: d.vegType,
        jainFriendly: d.jainFriendly,
        spiceLevel: d.spiceLevel,
        allergens: d.allergens,
        pricePaise: d.pricePaise,
        priceRupees: paiseToRupees(d.pricePaise),
        prepMinutes: d.prepMinutes,
        rating: d.rating,
        eta,
        eligibility,
      });
    }

    views.sort((a, b) => a.id.localeCompare(b.id));

    const limit = filters.limit ?? 25;
    const offset = filters.offset ?? 0;

    return {
      restaurant: {
        id: restaurant.id,
        name: restaurant.name,
        city: restaurant.city as SupportedCity,
        cuisine: restaurant.cuisine,
        description: restaurant.description, // Untrusted source data returned verbatim as data
        lat: restaurant.lat,
        lng: restaurant.lng,
        rating: restaurant.rating,
        openHours: restaurant.openHours,
        isOpen: restaurant.isOpen,
        priceBand: restaurant.priceBand,
        distanceKm: travel.distanceKm,
        travelMinutes: travel.travelMinutes,
      },
      warnings,
      totalDishes: views.length,
      limit,
      offset,
      dishes: views.slice(offset, offset + limit),
    };
  }
}
