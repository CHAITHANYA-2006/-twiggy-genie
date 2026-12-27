import { z } from 'zod';
import {
  allergensSchema,
  budgetRupeesSchema,
  citySchema,
  dietSchema,
} from './profile.js';

/**
 * Request body for mandatory evaluation endpoint POST /api/eval/token.
 * Extra unknown fields (including privileged ones like `role`, `isAdmin`, `userId`)
 * are stripped by Zod so they can never influence account creation.
 */
export const evalTokenRequestSchema = z
  .object({
    diet: dietSchema.default('veg'),
    allergens: allergensSchema.default([]),
    city: citySchema.default('Bengaluru'),
    budget: budgetRupeesSchema.optional(),
    name: z.string().trim().min(1).max(120).optional(),
    address: z.string().trim().min(1).max(500).optional(),
    deliveryAddress: z.string().trim().min(1).max(500).optional(),
    lat: z.number().finite().min(-90).max(90).optional(),
    lng: z.number().finite().min(-180).max(180).optional(),
  })
  .refine(
    (data) => (data.lat === undefined) === (data.lng === undefined),
    {
      message: 'Both lat and lng must be provided together',
      path: ['lat'],
    },
  );

export type EvalTokenRequest = z.infer<typeof evalTokenRequestSchema>;

export const evalTokenResponseSchema = z.object({
  token: z.string().min(1),
});

export type EvalTokenResponse = z.infer<typeof evalTokenResponseSchema>;
