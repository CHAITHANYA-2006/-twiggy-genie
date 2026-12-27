import { z } from 'zod';
import { ORDER_STATUSES, SUPPORTED_CITIES, VEG_TYPES } from '../constants.js';
import { allergensSchema, budgetRupeesSchema, citySchema, dietSchema } from './profile.js';

// ---------------------------------------------------------------------------
// Shared helper types
// ---------------------------------------------------------------------------

export const etaBreakdownSchema = z.object({
  distanceKm: z.number(),
  roadDistanceKm: z.number(),
  prepMinutes: z.number().int(),
  travelMinutes: z.number().int(),
  totalEtaMinutes: z.number().int(),
});
export type EtaBreakdown = z.infer<typeof etaBreakdownSchema>;

export const dishEligibilitySchema = z.object({
  eligible: z.boolean(),
  dietCompatible: z.boolean(),
  allergenConflicts: z.array(z.string()),
  reasons: z.array(z.string()),
});
export type DishEligibility = z.infer<typeof dishEligibilitySchema>;

export const budgetWarningSchema = z.object({
  type: z.enum(['PROFILE_BUDGET_EXCEEDED', 'STRICT_BUDGET_EXCEEDED']),
  limitRupees: z.number(),
  limitPaise: z.number().int(),
  totalRupees: z.number(),
  totalPaise: z.number().int(),
  overByRupees: z.number(),
  overByPaise: z.number().int(),
  message: z.string(),
});
export type BudgetWarning = z.infer<typeof budgetWarningSchema>;

// ---------------------------------------------------------------------------
// Search & Menu
// ---------------------------------------------------------------------------

function booleanQueryParam() {
  return z.preprocess((val) => {
    if (typeof val === 'string') {
      if (val.toLowerCase() === 'true' || val === '1') return true;
      if (val.toLowerCase() === 'false' || val === '0') return false;
    }
    return val;
  }, z.boolean());
}

function arrayQueryParam() {
  return z.preprocess((val) => {
    if (typeof val === 'string') {
      return val
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
    return val;
  }, allergensSchema);
}

export const searchRestaurantsInputSchema = z.object({
  query: z.string().trim().max(200).optional(),
  restaurantName: z.string().trim().max(200).optional(),
  dishName: z.string().trim().max(200).optional(),
  city: citySchema.optional(),
  cuisine: z.string().trim().max(100).optional(),
  diet: dietSchema.optional(),
  jainOnly: booleanQueryParam().optional(),
  excludeAllergens: arrayQueryParam().optional(),
  minRating: z.coerce.number().finite().min(0).max(5).optional(),
  minDishRating: z.coerce.number().finite().min(0).max(5).optional(),
  maxPrice: z.coerce.number().finite().positive().max(100_000).optional(),
  maxBudget: z.coerce.number().finite().positive().max(100_000).optional(),
  minSpiceLevel: z.coerce.number().int().min(0).max(5).optional(),
  maxSpiceLevel: z.coerce.number().int().min(0).max(5).optional(),
  maxEtaMinutes: z.coerce.number().int().min(1).max(300).optional(),
  openOnly: booleanQueryParam().default(true),
  maxPriceBand: z.coerce.number().int().min(1).max(4).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(15),
  offset: z.coerce.number().int().min(0).max(500).default(0),
});
export type SearchRestaurantsInput = z.infer<typeof searchRestaurantsInputSchema>;

export const menuFilterInputSchema = z.object({
  query: z.string().trim().max(200).optional(),
  eligibleOnly: booleanQueryParam().default(false),
  jainOnly: booleanQueryParam().optional(),
  vegType: z.enum(VEG_TYPES).optional(),
  excludeAllergens: arrayQueryParam().optional(),
  maxPrice: z.coerce.number().finite().positive().max(100_000).optional(),
  minRating: z.coerce.number().finite().min(0).max(5).optional(),
  minSpiceLevel: z.coerce.number().int().min(0).max(5).optional(),
  maxSpiceLevel: z.coerce.number().int().min(0).max(5).optional(),
  maxEtaMinutes: z.coerce.number().int().min(1).max(300).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(25),
  offset: z.coerce.number().int().min(0).max(200).default(0),
});
export type MenuFilterInput = z.infer<typeof menuFilterInputSchema>;

export const menuDishViewSchema = z.object({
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
  eta: etaBreakdownSchema,
  eligibility: dishEligibilitySchema,
});
export type MenuDishView = z.infer<typeof menuDishViewSchema>;

export const restaurantSearchResultSchema = z.object({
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
  distanceKm: z.number(),
  travelMinutes: z.number().int(),
  matchingDishCount: z.number().int(),
  topMatchingDishes: z.array(menuDishViewSchema),
  score: z.number(),
});
export type RestaurantSearchResult = z.infer<typeof restaurantSearchResultSchema>;

export const searchRestaurantsResponseSchema = z.object({
  totalRestaurants: z.number().int(),
  limit: z.number().int(),
  offset: z.number().int(),
  appliedConstraints: z.object({
    city: z.string(),
    diet: z.string(),
    effectiveAllergens: z.array(z.string()),
    openOnly: z.boolean(),
    maxBudgetRupees: z.number().nullable(),
    maxPriceRupees: z.number().nullable(),
    maxEtaMinutes: z.number().int().nullable(),
  }),
  results: z.array(restaurantSearchResultSchema),
});
export type SearchRestaurantsResponse = z.infer<typeof searchRestaurantsResponseSchema>;

export const menuResponseSchema = z.object({
  restaurant: z.object({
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
    distanceKm: z.number(),
    travelMinutes: z.number().int(),
  }),
  warnings: z.array(z.string()),
  totalDishes: z.number().int(),
  limit: z.number().int(),
  offset: z.number().int(),
  dishes: z.array(menuDishViewSchema),
});
export type MenuResponse = z.infer<typeof menuResponseSchema>;

// ---------------------------------------------------------------------------
// Cart
// ---------------------------------------------------------------------------

export const addToCartInputSchema = z.object({
  dishId: z.string().trim().regex(/^D\d{4}$/, 'Dish ID must match format D0001'),
  quantity: z
    .number({ invalid_type_error: 'Quantity must be an integer' })
    .int('Quantity must be an integer')
    .min(1, 'Quantity must be at least 1')
    .max(50, 'Quantity cannot exceed 50 per item')
    .default(1),
  replaceCart: z.boolean().optional().default(false),
  extraAllergens: allergensSchema.optional(),
  maxBudget: budgetRupeesSchema.optional(),
  maxEtaMinutes: z.number().int().min(1).max(300).optional(),
  jainOnly: z.boolean().optional(),
  strictDiet: dietSchema.optional(),
});
export type AddToCartInput = z.infer<typeof addToCartInputSchema>;

export const updateCartItemInputSchema = z.object({
  quantity: z
    .number({ invalid_type_error: 'Quantity must be an integer' })
    .int('Quantity must be an integer')
    .min(0, 'Quantity cannot be negative')
    .max(50, 'Quantity cannot exceed 50 per item'),
  extraAllergens: allergensSchema.optional(),
});
export type UpdateCartItemInput = z.infer<typeof updateCartItemInputSchema>;

export const replaceCartItemsInputSchema = z.object({
  items: z
    .array(
      z.object({
        dishId: z.string().trim().regex(/^D\d{4}$/, 'Dish ID must match format D0001'),
        quantity: z.number().int().min(1).max(50),
      }),
    )
    .max(30),
  extraAllergens: allergensSchema.optional(),
});
export type ReplaceCartItemsInput = z.infer<typeof replaceCartItemsInputSchema>;

export const cartItemViewSchema = z.object({
  dishId: z.string(),
  dishName: z.string(),
  vegType: z.enum(VEG_TYPES),
  jainFriendly: z.boolean(),
  allergens: z.array(z.string()),
  prepMinutes: z.number().int(),
  quantity: z.number().int(),
  unitPricePaise: z.number().int(),
  unitPriceRupees: z.number(),
  lineTotalPaise: z.number().int(),
  lineTotalRupees: z.number(),
  eligibility: dishEligibilitySchema,
});
export type CartItemView = z.infer<typeof cartItemViewSchema>;

export const cartPricingSchema = z.object({
  subtotalPaise: z.number().int(),
  subtotalRupees: z.number(),
  deliveryFeePaise: z.number().int(),
  deliveryFeeRupees: z.number(),
  taxPaise: z.number().int(),
  taxRupees: z.number(),
  totalPaise: z.number().int(),
  totalRupees: z.number(),
  feePolicy: z.string(),
});
export type CartPricing = z.infer<typeof cartPricingSchema>;

export const cartViewSchema = z.object({
  id: z.string().uuid(),
  restaurantId: z.string().nullable(),
  restaurantName: z.string().nullable(),
  restaurantIsOpen: z.boolean().nullable(),
  version: z.number().int(),
  itemCount: z.number().int(),
  items: z.array(cartItemViewSchema),
  pricing: cartPricingSchema,
  eta: etaBreakdownSchema.nullable(),
  requiresHighValueConfirmation: z.boolean(),
  budgetWarnings: z.array(budgetWarningSchema),
  safetyWarnings: z.array(z.string()),
  availabilityWarnings: z.array(z.string()),
  activeConstraints: z
    .object({
      extraAllergens: z.array(z.string()).optional(),
      strictDiet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']).optional(),
      maxBudgetPaise: z.number().int().optional(),
      maxEtaMinutes: z.number().int().optional(),
      jainOnly: z.boolean().optional(),
    })
    .nullable()
    .optional(),
  updatedAt: z.string().datetime(),
});
export type CartView = z.infer<typeof cartViewSchema>;

// ---------------------------------------------------------------------------
// Order Preview & Placement
// ---------------------------------------------------------------------------

export const previewOrderInputSchema = z.object({
  maxBudget: budgetRupeesSchema.optional(),
  maxEtaMinutes: z.number().int().min(1).max(300).optional(),
  extraAllergens: allergensSchema.optional(),
  deliveryAddress: z.string().trim().min(1).max(500).optional(),
  lat: z.number().finite().min(-90).max(90).optional(),
  lng: z.number().finite().min(-180).max(180).optional(),
  specialInstructions: z.string().trim().max(500).optional(),
}).refine(
  (d) => (d.lat === undefined) === (d.lng === undefined),
  { message: 'Both lat and lng must be provided together', path: ['lat'] },
);
export type PreviewOrderInput = z.infer<typeof previewOrderInputSchema>;

export const orderPreviewResponseSchema = z.object({
  confirmationId: z.string().min(1),
  expiresAt: z.string().datetime(),
  cartVersion: z.number().int(),
  restaurantId: z.string(),
  restaurantName: z.string(),
  items: z.array(cartItemViewSchema),
  pricing: cartPricingSchema,
  deliveryAddress: z.string(),
  deliveryLat: z.number(),
  deliveryLng: z.number(),
  eta: etaBreakdownSchema,
  strictBudgetRupees: z.number().nullable(),
  maxEtaMinutes: z.number().int().nullable(),
  effectiveAllergens: z.array(z.string()),
  budgetWarnings: z.array(budgetWarningSchema),
  requiresHighValueConfirmation: z.boolean(),
  additionalConfirmations: z.array(z.enum(['HIGH_VALUE_ORDER'])),
});
export type OrderPreviewResponse = z.infer<typeof orderPreviewResponseSchema>;

export const placeOrderInputSchema = z.object({
  confirmationId: z.string().trim().min(1, 'confirmationId is required'),
  confirmHighValue: z.boolean().optional().default(false),
  allowProfileBudgetOverride: z.boolean().optional().default(false),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
  specialInstructions: z.string().trim().max(500).optional(),
  extraAllergens: allergensSchema.optional(),
});
export type PlaceOrderInput = z.infer<typeof placeOrderInputSchema>;

export const cancelOrderInputSchema = z.object({
  reason: z.string().trim().min(1).max(300).optional(),
});
export type CancelOrderInput = z.infer<typeof cancelOrderInputSchema>;

export const orderItemViewSchema = z.object({
  dishId: z.string(),
  dishName: z.string(),
  vegType: z.enum(VEG_TYPES),
  allergens: z.array(z.string()),
  unitPricePaise: z.number().int(),
  unitPriceRupees: z.number(),
  quantity: z.number().int(),
  lineTotalPaise: z.number().int(),
  lineTotalRupees: z.number(),
});

export const orderStatusEventViewSchema = z.object({
  fromStatus: z.enum(ORDER_STATUSES).nullable(),
  toStatus: z.enum(ORDER_STATUSES),
  actorType: z.string(),
  note: z.string().nullable(),
  createdAt: z.string().datetime(),
});

export const orderViewSchema = z.object({
  id: z.string().uuid(),
  orderNumber: z.string(),
  restaurantId: z.string(),
  restaurantName: z.string(),
  status: z.enum(ORDER_STATUSES),
  items: z.array(orderItemViewSchema),
  pricing: cartPricingSchema,
  deliveryAddress: z.string(),
  deliveryLat: z.number(),
  deliveryLng: z.number(),
  etaMinutes: z.number().int(),
  specialInstructions: z.string().nullable(),
  cancellationReason: z.string().nullable(),
  cancelledAt: z.string().datetime().nullable(),
  placedAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  statusHistory: z.array(orderStatusEventViewSchema),
});
export type OrderView = z.infer<typeof orderViewSchema>;

export const orderSummarySchema = z.object({
  id: z.string().uuid(),
  orderNumber: z.string(),
  restaurantId: z.string(),
  restaurantName: z.string(),
  status: z.enum(ORDER_STATUSES),
  itemCount: z.number().int(),
  totalPaise: z.number().int(),
  totalRupees: z.number(),
  etaMinutes: z.number().int(),
  placedAt: z.string().datetime(),
});
export type OrderSummary = z.infer<typeof orderSummarySchema>;
