import { z } from 'zod';
import {
  allergensSchema,
  budgetRupeesSchema,
  citySchema,
  dietSchema,
  profileResponseSchema,
} from './profile.js';

export const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters long')
  .max(128, 'Password must be at most 128 characters long');

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email('Invalid email address')
  .max(255);

export const signupRequestSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(120),
  email: emailSchema,
  password: passwordSchema,
  city: citySchema.default('Bengaluru'),
  deliveryAddress: z.string().trim().min(1).max(500).optional(),
  lat: z.number().finite().min(-90).max(90).optional(),
  lng: z.number().finite().min(-180).max(180).optional(),
  diet: dietSchema.default('veg'),
  allergens: allergensSchema.default([]),
  defaultBudget: budgetRupeesSchema.optional(),
}).refine(
  (data) => (data.lat === undefined) === (data.lng === undefined),
  {
    message: 'Both lat and lng must be provided together',
    path: ['lat'],
  },
);

export type SignupRequest = z.infer<typeof signupRequestSchema>;

export const loginRequestSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Password is required').max(128),
});

export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const authResponseSchema = z.object({
  token: z.string().min(1),
  tokenType: z.literal('Bearer'),
  expiresAt: z.string().datetime(),
  profile: profileResponseSchema,
});

export type AuthResponse = z.infer<typeof authResponseSchema>;
