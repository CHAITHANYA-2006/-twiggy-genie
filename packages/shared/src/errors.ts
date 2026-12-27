import { z } from 'zod';

export const ERROR_CODES = [
  'VALIDATION_ERROR',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'RATE_LIMITED',
  'ALLERGEN_CONFLICT',
  'DIET_VIOLATION',
  'BUDGET_EXCEEDED',
  'ETA_EXCEEDED',
  'RESTAURANT_CLOSED',
  'INVALID_QUANTITY',
  'INVALID_CONFIRMATION',
  'CONFIRMATION_EXPIRED',
  'CART_CHANGED',
  'CART_RESTAURANT_CONFLICT',
  'HIGH_VALUE_CONFIRMATION_REQUIRED',
  'ORDER_NOT_FOUND',
  'CANCELLATION_NOT_ALLOWED',
  'INTERNAL_ERROR',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const apiErrorResponseSchema = z.object({
  error: z.object({
    code: z.enum(ERROR_CODES),
    message: z.string(),
    details: z.unknown().optional(),
    requestId: z.string().optional(),
  }),
});

export type ApiErrorResponse = z.infer<typeof apiErrorResponseSchema>;
