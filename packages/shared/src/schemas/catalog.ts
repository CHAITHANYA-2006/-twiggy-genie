import { z } from 'zod';
import { SUPPORTED_CITIES, VEG_TYPES } from '../constants.js';

/**
 * Raw dataset schemas matching `restaurants.json` and `dishes.json`.
 * Note: actual dataset `spice_level` spans 0..5 even though README notes 1..5.
 */
export const rawRestaurantSchema = z.object({
  id: z.string().regex(/^R\d{3}$/, 'Restaurant id must match R###'),
  name: z.string().min(1),
  city: z.enum(SUPPORTED_CITIES),
  cuisine: z.string().min(1),
  description: z.string(), // Preserved verbatim; treated as untrusted data
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
  rating: z.number().finite().min(0).max(5),
  open_hours: z.string().regex(/^\d{2}:\d{2}-\d{2}:\d{2}$/),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});

export type RawRestaurant = z.infer<typeof rawRestaurantSchema>;

export const rawDishSchema = z.object({
  id: z.string().regex(/^D\d{4}$/, 'Dish id must match D####'),
  restaurant_id: z.string().regex(/^R\d{3}$/, 'Restaurant id must match R###'),
  name: z.string().min(1),
  veg_type: z.enum(VEG_TYPES),
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.string().trim().min(1)),
  price: z.number().finite().positive(), // Rupees in source dataset
  prep_minutes: z.number().int().positive(),
  rating: z.number().finite().min(0).max(5),
});

export type RawDish = z.infer<typeof rawDishSchema>;

export const restaurantSchema = z.object({
  id: z.string(),
  name: z.string(),
  city: z.enum(SUPPORTED_CITIES),
  cuisine: z.string(),
  description: z.string(),
  lat: z.number(),
  lng: z.number(),
  rating: z.number(),
  openHours: z.string(),
  isOpen: z.boolean(),
  priceBand: z.number().int(),
});

export type Restaurant = z.infer<typeof restaurantSchema>;

export const dishSchema = z.object({
  id: z.string(),
  restaurantId: z.string(),
  name: z.string(),
  vegType: z.enum(VEG_TYPES),
  jainFriendly: z.boolean(),
  spiceLevel: z.number().int(),
  allergens: z.array(z.string()),
  pricePaise: z.number().int(),
  priceRupees: z.number(),
  prepMinutes: z.number().int(),
  rating: z.number(),
});

export type Dish = z.infer<typeof dishSchema>;
