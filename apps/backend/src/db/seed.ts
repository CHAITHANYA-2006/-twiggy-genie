import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { count, sql } from 'drizzle-orm';
import {
  normalizeAllergens,
  rawDishSchema,
  rawRestaurantSchema,
  rupeesToPaise,
  type RawDish,
  type RawRestaurant,
} from '@twiggy/shared';
import { getEnv, resolveDatasetDir } from '../config/env.js';
import { closeDb, getDb } from './index.js';
import { dishes, restaurants } from './schema.js';
import { logger } from '../lib/logger.js';

export interface SeedResult {
  restaurantsImported: number;
  dishesImported: number;
  totalRestaurantsInDb: number;
  totalDishesInDb: number;
  datasetDir: string;
}

function validateAndParseDataset(
  rawRestaurantsJson: unknown,
  rawDishesJson: unknown,
): { restaurantsData: RawRestaurant[]; dishesData: RawDish[] } {
  if (!Array.isArray(rawRestaurantsJson)) {
    throw new Error('restaurants.json must contain a JSON array');
  }
  if (!Array.isArray(rawDishesJson)) {
    throw new Error('dishes.json must contain a JSON array');
  }

  const restaurantsData: RawRestaurant[] = [];
  const restaurantIds = new Set<string>();
  for (let i = 0; i < rawRestaurantsJson.length; i++) {
    const parsed = rawRestaurantSchema.safeParse(rawRestaurantsJson[i]);
    if (!parsed.success) {
      throw new Error(
        `Invalid restaurant at index ${i}: ${parsed.error.issues.map((x) => `${x.path.join('.')}: ${x.message}`).join(', ')}`,
      );
    }
    if (restaurantIds.has(parsed.data.id)) {
      throw new Error(`Duplicate restaurant id detected: ${parsed.data.id}`);
    }
    restaurantIds.add(parsed.data.id);
    restaurantsData.push(parsed.data);
  }

  const dishesData: RawDish[] = [];
  const dishIds = new Set<string>();
  for (let i = 0; i < rawDishesJson.length; i++) {
    const parsed = rawDishSchema.safeParse(rawDishesJson[i]);
    if (!parsed.success) {
      throw new Error(
        `Invalid dish at index ${i}: ${parsed.error.issues.map((x) => `${x.path.join('.')}: ${x.message}`).join(', ')}`,
      );
    }
    if (dishIds.has(parsed.data.id)) {
      throw new Error(`Duplicate dish id detected: ${parsed.data.id}`);
    }
    if (!restaurantIds.has(parsed.data.restaurant_id)) {
      throw new Error(
        `Dish ${parsed.data.id} references unknown restaurant_id: ${parsed.data.restaurant_id}`,
      );
    }
    if (parsed.data.jain_friendly && parsed.data.veg_type !== 'veg') {
      throw new Error(
        `Dish ${parsed.data.id} marked jain_friendly=true with non-veg type ${parsed.data.veg_type}`,
      );
    }
    dishIds.add(parsed.data.id);
    dishesData.push(parsed.data);
  }

  if (restaurantsData.length !== 120) {
    throw new Error(`Expected 120 restaurants in dataset, found ${restaurantsData.length}`);
  }
  if (dishesData.length !== 3000) {
    throw new Error(`Expected 3000 dishes in dataset, found ${dishesData.length}`);
  }

  return { restaurantsData, dishesData };
}

/**
 * Reproducible, idempotent seed script.
 * Preserves original restaurant/dish IDs and untrusted description text verbatim.
 * Converts rupee prices from source dataset into integer paise internally.
 */
export async function seedCatalog(datasetDirOverride?: string): Promise<SeedResult> {
  const datasetDir = datasetDirOverride ?? resolveDatasetDir(getEnv());
  const restaurantsPath = path.join(datasetDir, 'restaurants.json');
  const dishesPath = path.join(datasetDir, 'dishes.json');

  const [rawRestaurantsText, rawDishesText] = await Promise.all([
    fs.readFile(restaurantsPath, 'utf8'),
    fs.readFile(dishesPath, 'utf8'),
  ]);

  const { restaurantsData, dishesData } = validateAndParseDataset(
    JSON.parse(rawRestaurantsText),
    JSON.parse(rawDishesText),
  );

  const db = getDb();

  await db.transaction(async (tx) => {
    const restaurantRows = restaurantsData.map((r) => ({
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      // Keep original description verbatim — do NOT strip or alter prompt injections.
      description: r.description,
      lat: r.lat,
      lng: r.lng,
      rating: r.rating,
      openHours: r.open_hours,
      isOpen: r.is_open,
      priceBand: r.price_band,
      updatedAt: new Date(),
    }));

    await tx
      .insert(restaurants)
      .values(restaurantRows)
      .onConflictDoUpdate({
        target: restaurants.id,
        set: {
          name: sql`excluded.name`,
          city: sql`excluded.city`,
          cuisine: sql`excluded.cuisine`,
          description: sql`excluded.description`,
          lat: sql`excluded.lat`,
          lng: sql`excluded.lng`,
          rating: sql`excluded.rating`,
          openHours: sql`excluded.open_hours`,
          isOpen: sql`excluded.is_open`,
          priceBand: sql`excluded.price_band`,
          updatedAt: sql`now()`,
        },
      });

    // Batch dish upserts to stay comfortably below PostgreSQL parameter limits.
    const BATCH_SIZE = 250;
    for (let i = 0; i < dishesData.length; i += BATCH_SIZE) {
      const batch = dishesData.slice(i, i + BATCH_SIZE).map((d) => ({
        id: d.id,
        restaurantId: d.restaurant_id,
        name: d.name,
        vegType: d.veg_type,
        jainFriendly: d.jain_friendly,
        spiceLevel: d.spice_level,
        allergens: normalizeAllergens(d.allergens),
        pricePaise: rupeesToPaise(d.price),
        prepMinutes: d.prep_minutes,
        rating: d.rating,
        updatedAt: new Date(),
      }));

      await tx
        .insert(dishes)
        .values(batch)
        .onConflictDoUpdate({
          target: dishes.id,
          set: {
            restaurantId: sql`excluded.restaurant_id`,
            name: sql`excluded.name`,
            vegType: sql`excluded.veg_type`,
            jainFriendly: sql`excluded.jain_friendly`,
            spiceLevel: sql`excluded.spice_level`,
            allergens: sql`excluded.allergens`,
            pricePaise: sql`excluded.price_paise`,
            prepMinutes: sql`excluded.prep_minutes`,
            rating: sql`excluded.rating`,
            updatedAt: sql`now()`,
          },
        });
    }
  });

  const [restCountRow] = await db.select({ value: count() }).from(restaurants);
  const [dishCountRow] = await db.select({ value: count() }).from(dishes);

  const result: SeedResult = {
    restaurantsImported: restaurantsData.length,
    dishesImported: dishesData.length,
    totalRestaurantsInDb: Number(restCountRow?.value ?? 0),
    totalDishesInDb: Number(dishCountRow?.value ?? 0),
    datasetDir,
  };

  logger.info('Catalog seed completed', { ...result });
  return result;
}

const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  seedCatalog()
    .catch((err) => {
      logger.error('Catalog seed failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      process.exitCode = 1;
    })
    .finally(async () => {
      await closeDb();
    });
}
