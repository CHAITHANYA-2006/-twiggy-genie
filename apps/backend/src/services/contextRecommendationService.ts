import { and, desc, eq, inArray } from 'drizzle-orm';
import { paiseToRupees, type RecommendationCard } from '@twiggy/shared';
import { getDb, type AppDatabase } from '../db/index.js';
import { dishes, profiles, restaurants } from '../db/schema.js';
import { calculateEta } from './etaService.js';
import { evaluateDishSafety } from './guardrailService.js';

export type MealSlot = 'breakfast' | 'lunch' | 'evening_snacks' | 'dinner' | 'dessert';

export interface WeatherSnapshot {
  temperatureC: number;
  precipitationMm: number;
  condition: string;
  isRainy: boolean;
  isHot: boolean;
  isCool: boolean;
  source: 'open-meteo';
  fetchedAt: string;
}

export interface ContextualRecommendationsResponse {
  mealSlot: MealSlot;
  mealLabel: string;
  localHour: number;
  weatherAvailable: boolean;
  weather: WeatherSnapshot | null;
  weatherNote: string;
  suggestedCuisines: string[];
  contextualHint: string;
  items: RecommendationCard[];
}

const SLOT_CONFIG: Record<
  MealSlot,
  { label: string; cuisines: string[]; hint: string }
> = {
  breakfast: {
    label: 'Breakfast',
    cuisines: ['South Indian', 'Healthy'],
    hint: 'Morning picks: light South Indian and Healthy options.',
  },
  lunch: {
    label: 'Lunch',
    cuisines: ['North Indian', 'Biryani', 'Healthy', 'South Indian'],
    hint: 'Midday picks: filling North Indian, Biryani, Healthy, or South Indian meals.',
  },
  evening_snacks: {
    label: 'Evening Snacks',
    cuisines: ['Street Food', 'Desserts', 'Chinese'],
    hint: 'Evening cravings: Street Food, Chinese, and sweet treats.',
  },
  dinner: {
    label: 'Dinner',
    cuisines: ['North Indian', 'Biryani', 'Seafood', 'Chinese'],
    hint: 'Dinner picks: comforting North Indian, Biryani, Seafood, or Chinese.',
  },
  dessert: {
    label: 'Late-Night Dessert',
    cuisines: ['Desserts', 'Street Food'],
    hint: 'Late-night picks: Desserts and light Street Food bites.',
  },
};

export function resolveMealSlot(localHour: number): MealSlot {
  const h = ((Math.floor(localHour) % 24) + 24) % 24;
  if (h >= 5 && h < 11) return 'breakfast';
  if (h >= 11 && h < 16) return 'lunch';
  if (h >= 16 && h < 19) return 'evening_snacks';
  if (h >= 19 && h < 22) return 'dinner';
  return 'dessert';
}

function wmoCodeToCondition(code: number): string {
  if (code === 0) return 'Clear sky';
  if (code >= 1 && code <= 3) return 'Partly cloudy';
  if (code === 45 || code === 48) return 'Foggy';
  if (code >= 51 && code <= 67) return 'Rain / Drizzle';
  if (code >= 71 && code <= 77) return 'Snow';
  if (code >= 80 && code <= 82) return 'Rain showers';
  if (code >= 95) return 'Thunderstorm';
  return 'Overcast';
}

const weatherCache = new Map<string, { data: WeatherSnapshot; expiresAt: number }>();

/**
 * Fetches live weather from Open-Meteo (free, no API key, no signup, ₹0 cost).
 * Coordinates are rounded to 1 decimal place (~11 km) for privacy.
 * NEVER fabricates weather when unreachable — returns null cleanly.
 */
export async function fetchFreeWeather(
  lat: number,
  lng: number,
  timeoutMs = 2500,
): Promise<WeatherSnapshot | null> {
  const rLat = Math.round(lat * 10) / 10;
  const rLng = Math.round(lng * 10) / 10;
  const key = `${rLat},${rLng}`;
  const cached = weatherCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const url = `https://api.open-meteo.com/v1/forecast?latitude=${rLat}&longitude=${rLng}&current=temperature_2m,precipitation,weather_code&timezone=auto`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      current?: {
        temperature_2m?: number;
        precipitation?: number;
        weather_code?: number;
      };
    };
    const temp = json.current?.temperature_2m;
    const precip = json.current?.precipitation ?? 0;
    const code = json.current?.weather_code ?? 0;
    if (typeof temp !== 'number' || !Number.isFinite(temp)) return null;

    const snapshot: WeatherSnapshot = {
      temperatureC: Math.round(temp * 10) / 10,
      precipitationMm: Math.round(precip * 10) / 10,
      condition: wmoCodeToCondition(code),
      isRainy: precip > 0 || (code >= 51 && code <= 67) || (code >= 80 && code <= 99),
      isHot: temp >= 32,
      isCool: temp <= 20,
      source: 'open-meteo',
      fetchedAt: new Date().toISOString(),
    };
    weatherCache.set(key, { data: snapshot, expiresAt: Date.now() + 10 * 60_000 });
    return snapshot;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export class ContextRecommendationService {
  constructor(private readonly db: AppDatabase = getDb()) {}

  async getContextualRecommendations(
    userId: string,
    options: { localHour?: number; includeWeather?: boolean } = {},
  ): Promise<ContextualRecommendationsResponse> {
    const [profile] = await this.db
      .select()
      .from(profiles)
      .where(eq(profiles.userId, userId))
      .limit(1);

    const localHour =
      typeof options.localHour === 'number' && Number.isFinite(options.localHour)
        ? Math.max(0, Math.min(23, Math.floor(options.localHour)))
        : new Date().getHours();
    const mealSlot = resolveMealSlot(localHour);
    const slotCfg = SLOT_CONFIG[mealSlot];

    const weather =
      profile && options.includeWeather !== false
        ? await fetchFreeWeather(profile.lat, profile.lng)
        : null;

    const suggestedCuisines = [...slotCfg.cuisines];
    let weatherHint = '';
    if (weather?.isRainy) {
      if (!suggestedCuisines.includes('Street Food')) suggestedCuisines.unshift('Street Food');
      weatherHint = ` Weather (${weather.temperatureC}°C, ${weather.condition}) favors warm snacks or comforting meals.`;
    } else if (weather?.isHot) {
      if (!suggestedCuisines.includes('Healthy')) suggestedCuisines.unshift('Healthy');
      if (!suggestedCuisines.includes('Desserts')) suggestedCuisines.push('Desserts');
      weatherHint = ` Weather (${weather.temperatureC}°C, ${weather.condition}) favors lighter meals or cool desserts.`;
    } else if (weather?.isCool) {
      if (!suggestedCuisines.includes('North Indian')) suggestedCuisines.unshift('North Indian');
      weatherHint = ` Weather (${weather.temperatureC}°C, ${weather.condition}) favors warm comforting dishes.`;
    } else if (weather) {
      weatherHint = ` Current weather: ${weather.temperatureC}°C, ${weather.condition} (via Open-Meteo).`;
    }

    const contextualHint = `Local meal slot: ${slotCfg.label} (hour ${localHour}:00). ${slotCfg.hint}${weatherHint}`;

    if (!profile) {
      return {
        mealSlot,
        mealLabel: slotCfg.label,
        localHour,
        weatherAvailable: Boolean(weather),
        weather,
        weatherNote: weather
          ? `Live weather from Open-Meteo (${weather.temperatureC}°C, ${weather.condition})`
          : 'Weather unavailable; showing time-of-day suggestions only.',
        suggestedCuisines,
        contextualHint,
        items: [],
      };
    }

    const openRests = await this.db
      .select()
      .from(restaurants)
      .where(and(eq(restaurants.city, profile.city), eq(restaurants.isOpen, true)))
      .orderBy(desc(restaurants.rating));

    const restById = new Map(openRests.map((r) => [r.id, r]));
    const matchingRestIds = openRests
      .filter((r) => suggestedCuisines.includes(r.cuisine))
      .map((r) => r.id);

    const candidateRestIds = matchingRestIds.length > 0 ? matchingRestIds : openRests.map((r) => r.id);
    const safetyProfile = { diet: profile.diet, allergens: profile.allergens };

    const allDishes =
      candidateRestIds.length > 0
        ? await this.db
            .select()
            .from(dishes)
            .where(inArray(dishes.restaurantId, candidateRestIds))
            .orderBy(desc(dishes.rating))
            .limit(200)
        : [];

    const items: RecommendationCard[] = [];
    const seenRestaurants = new Set<string>();
    for (const d of allDishes) {
      const rest = restById.get(d.restaurantId);
      if (!rest) continue;
      if (matchingRestIds.length > 0 && !suggestedCuisines.includes(rest.cuisine)) continue;
      if (!evaluateDishSafety(d, safetyProfile).eligible) continue;
      if (profile.defaultBudgetPaise !== null && d.pricePaise > profile.defaultBudgetPaise) continue;
      if (seenRestaurants.has(rest.id)) continue;

      const eta = calculateEta(rest.lat, rest.lng, profile.lat, profile.lng, d.prepMinutes);
      items.push({
        dishId: d.id,
        dishName: d.name,
        restaurantId: rest.id,
        restaurantName: rest.name,
        priceRupees: paiseToRupees(d.pricePaise),
        vegType: d.vegType,
        jainFriendly: d.jainFriendly,
        allergens: d.allergens,
        spiceLevel: d.spiceLevel,
        rating: d.rating,
        etaMinutes: eta.totalEtaMinutes,
      });
      seenRestaurants.add(rest.id);
      if (items.length >= 6) break;
    }

    return {
      mealSlot,
      mealLabel: slotCfg.label,
      localHour,
      weatherAvailable: Boolean(weather),
      weather,
      weatherNote: weather
        ? `Live weather from Open-Meteo (${weather.temperatureC}°C, ${weather.condition})`
        : 'Weather unavailable; showing time-of-day suggestions only.',
      suggestedCuisines,
      contextualHint,
      items,
    };
  }
}
