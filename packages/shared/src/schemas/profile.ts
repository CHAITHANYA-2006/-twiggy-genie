import { z } from 'zod';
import {
  normalizeAllergen,
  normalizeCity,
  normalizeDiet,
} from '../normalizers.js';
import {
  SUPPORTED_CITIES,
  USER_ROLES,
} from '../constants.js';

export const citySchema = z
  .string()
  .trim()
  .min(1, 'City is required')
  .transform((value, ctx) => {
    const normalized = normalizeCity(value);
    if (!normalized) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Unsupported city "${value}". Supported cities: ${SUPPORTED_CITIES.join(', ')}`,
      });
      return z.NEVER;
    }
    return normalized;
  });

export const dietSchema = z
  .string()
  .trim()
  .min(1, 'Diet is required')
  .transform((value, ctx) => {
    const normalized = normalizeDiet(value);
    if (!normalized) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Invalid diet "${value}". Supported diets: veg, jain, eggetarian, nonveg`,
      });
      return z.NEVER;
    }
    return normalized;
  });

export const allergensSchema = z
  .array(z.string().trim().min(1))
  .max(20, 'At most 20 allergens allowed')
  .transform((items, ctx) => {
    const result = new Set<string>();
    for (const raw of items) {
      const normalized = normalizeAllergen(raw);
      if (!normalized) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Invalid allergen value "${raw}"`,
        });
        return z.NEVER;
      }
      result.add(normalized);
    }
    return [...result].sort();
  });

export const budgetRupeesSchema = z
  .number({ invalid_type_error: 'Budget must be a number in rupees' })
  .finite('Budget must be a finite number')
  .positive('Budget must be greater than 0')
  .max(100_000, 'Budget exceeds maximum allowed value');

export const profileResponseSchema = z.object({
  userId: z.string().uuid(),
  email: z.string().email().nullable(),
  role: z.enum(USER_ROLES),
  isEvalUser: z.boolean(),
  name: z.string(),
  deliveryAddress: z.string().nullable(),
  city: z.enum(SUPPORTED_CITIES),
  lat: z.number(),
  lng: z.number(),
  diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']),
  allergens: z.array(z.string()),
  defaultBudget: z.number().nullable(),
  defaultBudgetPaise: z.number().int().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export type ProfileResponse = z.infer<typeof profileResponseSchema>;

export const updateProfileSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    deliveryAddress: z.string().trim().min(1).max(500).nullable().optional(),
    city: citySchema.optional(),
    lat: z.number().finite().min(-90).max(90).optional(),
    lng: z.number().finite().min(-180).max(180).optional(),
    diet: dietSchema.optional(),
    allergens: allergensSchema.optional(),
    defaultBudget: budgetRupeesSchema.nullable().optional(),
  })
  .refine(
    (data) => (data.lat === undefined) === (data.lng === undefined),
    {
      message: 'Both lat and lng must be provided together',
      path: ['lat'],
    },
  )
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one profile field must be provided',
  });

export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;
