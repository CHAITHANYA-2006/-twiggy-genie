import { z } from 'zod';
import { DIETS, MESSAGE_ROLES } from '../constants.js';
import { cartViewSchema, orderPreviewResponseSchema, orderViewSchema } from './commerce.js';

export const CONFIRMATION_STAGES = [
  'idle',
  'awaiting_clarification',
  'awaiting_confirmation',
  'awaiting_high_value_approval',
  'awaiting_budget_override_approval',
  'ready_to_place',
  'order_placed',
] as const;
export type ConfirmationStage = (typeof CONFIRMATION_STAGES)[number];

export const AGENT_OUTCOMES = [
  'completed',
  'clarification',
  'awaiting_confirmation',
  'order_placed',
  'cancelled',
  'error',
  'limit_reached',
] as const;
export type AgentOutcome = (typeof AGENT_OUTCOMES)[number];

export const COST_MEASUREMENTS = ['measured', 'estimated', 'unavailable'] as const;
export type CostMeasurement = (typeof COST_MEASUREMENTS)[number];

export const chatRequestSchema = z.object({
  conversationId: z.string().uuid().optional(),
  message: z.string().trim().min(1, 'Message cannot be empty').max(2000),
  /** Optional explicit UI confirmation button action (still validated server-side). */
  action: z
    .enum([
      'confirm_order',
      'confirm_high_value',
      'confirm_budget_override',
      'reject_preview',
      'new_session',
    ])
    .optional(),
  /** Client-supplied preview ID bound to explicit UI confirmation actions. */
  previewId: z.string().uuid().optional(),
});
export type ChatRequest = z.infer<typeof chatRequestSchema>;

export const sanitizedPendingPreviewSchema = z.object({
  previewId: z.string().uuid(),
  expiresAt: z.string().datetime(),
  cartVersion: z.number().int(),
  restaurantId: z.string(),
  restaurantName: z.string(),
  totalPaise: z.number().int(),
  totalRupees: z.number(),
  etaMinutes: z.number().int(),
  deliveryAddress: z.string(),
  items: z.array(
    z.object({
      dishId: z.string(),
      dishName: z.string(),
      quantity: z.number().int(),
      unitPriceRupees: z.number(),
      lineTotalRupees: z.number(),
    }),
  ),
  strictBudgetRupees: z.number().nullable(),
  maxEtaMinutes: z.number().int().nullable(),
  effectiveAllergens: z.array(z.string()),
  requiresHighValueConfirmation: z.boolean(),
  requiresProfileBudgetOverride: z.boolean(),
  normalApprovalGranted: z.boolean(),
  highValueApprovalGranted: z.boolean(),
  budgetOverrideApprovalGranted: z.boolean(),
});
export type SanitizedPendingPreview = z.infer<typeof sanitizedPendingPreviewSchema>;

export const sanitizedConversationStateSchema = z.object({
  goal: z.string().nullable(),
  sessionNumber: z.number().int(),
  confirmationStage: z.enum(CONFIRMATION_STAGES),
  activeConstraints: z.object({
    extraAllergens: z.array(z.string()),
    strictDiet: z.enum(DIETS).nullable(),
    maxBudgetRupees: z.number().nullable(),
    maxEtaMinutes: z.number().int().nullable(),
    jainOnly: z.boolean(),
  }),
  flexiblePreferences: z.object({
    cuisine: z.string().nullable(),
    minRating: z.number().nullable(),
    minSpiceLevel: z.number().int().nullable(),
    maxSpiceLevel: z.number().int().nullable(),
    requestedQuantity: z.number().int().nullable(),
  }),
  selectedRestaurantId: z.string().nullable(),
  selectedDishIds: z.array(z.string()),
  recentRecommendations: z.array(
    z.object({
      restaurantId: z.string(),
      restaurantName: z.string(),
      dishId: z.string(),
      dishName: z.string(),
      priceRupees: z.number(),
      etaMinutes: z.number().int(),
    }),
  ),
  cartVersion: z.number().int().nullable(),
  pendingClarification: z.string().nullable(),
  pendingPreview: sanitizedPendingPreviewSchema.nullable(),
  recentOrderIds: z.array(z.string()),
});
export type SanitizedConversationState = z.infer<
  typeof sanitizedConversationStateSchema
>;

export const conversationSummarySchema = z.object({
  id: z.string().uuid(),
  title: z.string().nullable(),
  confirmationStage: z.enum(CONFIRMATION_STAGES),
  sessionNumber: z.number().int(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type ConversationSummary = z.infer<typeof conversationSummarySchema>;

export const conversationMessageSchema = z.object({
  id: z.string().uuid(),
  conversationId: z.string().uuid(),
  role: z.enum(MESSAGE_ROLES),
  content: z.string(),
  metadata: z.record(z.unknown()).nullable(),
  createdAt: z.string().datetime(),
});
export type ConversationMessage = z.infer<typeof conversationMessageSchema>;

export const conversationDetailSchema = conversationSummarySchema.extend({
  state: sanitizedConversationStateSchema,
  messages: z.array(conversationMessageSchema),
});
export type ConversationDetail = z.infer<typeof conversationDetailSchema>;

// ---------------------------------------------------------------------------
// SSE Stream Event Contracts (consumed by Phase 5 Frontend)
// ---------------------------------------------------------------------------

export const recommendationCardSchema = z.object({
  restaurantId: z.string(),
  restaurantName: z.string(),
  dishId: z.string(),
  dishName: z.string(),
  priceRupees: z.number(),
  vegType: z.enum(['veg', 'egg', 'nonveg']),
  jainFriendly: z.boolean(),
  allergens: z.array(z.string()),
  spiceLevel: z.number().int(),
  rating: z.number(),
  etaMinutes: z.number().int(),
  prepMinutes: z.number().int().optional(),
  eligible: z.boolean().optional(),
});
export type RecommendationCard = z.infer<typeof recommendationCardSchema>;

export const toolTraceRecordSchema = z.object({
  callId: z.string(),
  toolName: z.string(),
  ok: z.boolean(),
  blocked: z.boolean(),
  errorCode: z.string().optional(),
  summary: z.string(),
  durationMs: z.number(),
});
export type ToolTraceRecord = z.infer<typeof toolTraceRecordSchema>;

export const SSE_EVENT_TYPES = [
  'message_start',
  'text_delta',
  'tool_call_start',
  'tool_call_result',
  'recommendations',
  'cart_updated',
  'clarification_required',
  'order_preview',
  'confirmation_required',
  'order_placed',
  'error',
  'done',
] as const;
export type SseEventType = (typeof SSE_EVENT_TYPES)[number];

export interface AgentStreamEventMap {
  message_start: {
    conversationId: string;
    requestId: string;
    sessionNumber: number;
    timestamp: string;
  };
  text_delta: {
    delta: string;
  };
  tool_call_start: {
    callId: string;
    toolName: string;
    summary: string;
  };
  tool_call_result: {
    callId: string;
    toolName: string;
    ok: boolean;
    blocked: boolean;
    errorCode?: string;
    summary: string;
    durationMs: number;
  };
  recommendations: {
    items: RecommendationCard[];
  };
  cart_updated: {
    cart: Partial<z.infer<typeof cartViewSchema>> & Record<string, unknown>;
  };
  clarification_required: {
    question: string;
  };
  order_preview: {
    previewId: string;
    /** Raw confirmation_id is intentionally omitted from frontend SSE events. */
    preview: Omit<z.infer<typeof orderPreviewResponseSchema>, 'confirmationId'>;
  };
  confirmation_required: {
    previewId: string;
    stage: ConfirmationStage;
    totalRupees: number;
    etaMinutes: number;
    requiresHighValueConfirmation: boolean;
    requiresProfileBudgetOverride: boolean;
    prompt: string;
  };
  order_placed: {
    order: Partial<z.infer<typeof orderViewSchema>> & Record<string, unknown>;
  };
  error: {
    code: string;
    message: string;
    recoverable: boolean;
  };
  done: {
    conversationId: string;
    outcome: AgentOutcome;
    confirmationStage: ConfirmationStage;
    metrics: {
      provider: string;
      model: string;
      modelCallCount: number;
      executedToolCallCount: number;
      blockedToolCallCount: number;
      inputTokens: number | null;
      outputTokens: number | null;
      estimatedCostUsd: number | null;
      costMeasurement: CostMeasurement;
      totalLatencyMs: number;
    };
  };
}

export type AgentStreamEvent<K extends SseEventType = SseEventType> = {
  type: K;
  data: AgentStreamEventMap[K];
};
