import { z } from 'zod';
import { DIETS } from '@twiggy/shared';

export const USER_GOALS = [
  'search_and_order',
  'browse',
  'modify_cart',
  'preview',
  'confirm_order',
  'reject_order',
  'track_order',
  'cancel_order',
  'update_constraints',
  'new_session',
  'clarify',
  'chitchat',
] as const;

export const structuredIntentSchema = z.object({
  goal: z.enum(USER_GOALS).default('search_and_order'),
  requestedDish: z.string().nullable().default(null),
  requestedRestaurant: z.string().nullable().default(null),
  cuisine: z.string().nullable().default(null),
  quantity: z.number().int().min(1).max(50).nullable().default(null),
  strictDiet: z.enum(DIETS).nullable().default(null),
  jainRequired: z.boolean().default(false),
  additionalAllergens: z.array(z.string()).default([]),
  strictBudgetRupees: z.number().positive().nullable().default(null),
  maxEtaMinutes: z.number().int().positive().nullable().default(null),
  minSpiceLevel: z.number().int().min(0).max(5).nullable().default(null),
  maxSpiceLevel: z.number().int().min(0).max(5).nullable().default(null),
  minRating: z.number().min(0).max(5).nullable().default(null),
  cartModification: z
    .enum(['none', 'add', 'set_quantity', 'remove', 'replace', 'clear'])
    .default('none'),
  referencesPreviousItem: z.boolean().default(false),
  referencesPreviousOrder: z.boolean().default(false),
  addressChangeRequested: z.boolean().default(false),
  constraintUpdateAuthorized: z.boolean().default(false),
});

export type StructuredIntent = z.infer<typeof structuredIntentSchema>;
