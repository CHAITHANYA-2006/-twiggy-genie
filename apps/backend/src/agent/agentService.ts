import crypto from 'node:crypto';
import {
  normalizeAllergens,
  rupeesToPaise,
  type AgentOutcome,
  type AgentStreamEventMap,
  type ChatRequest,
  type CostMeasurement,
  type Diet,
  type RecommendationCard,
  type ToolTraceRecord,
} from '@twiggy/shared';
import type { AppEnv } from '../config/env.js';
import { CartService } from '../services/cartService.js';
import { ContextRecommendationService } from '../services/contextRecommendationService.js';
import { pickStricterDiet } from '../services/guardrailService.js';
import { PreferenceService } from '../services/preferenceService.js';
import { ProfileService } from '../services/profileService.js';
import { AgentError } from './agentErrors.js';
import {
  applyApprovalToState,
  classifyUserApproval,
  computeNextApprovalStage,
  hashUserMessage,
  isPlaceOrderAuthorized,
} from './confirmationPolicy.js';
import { ConversationService, withConversationLock } from './conversationService.js';
import {
  buildModelStateSummary,
  clearPendingPreviewState,
  createInitialConversationState,
  type StoredConversationState,
} from './conversationState.js';
import {
  connectAuthenticatedMcpSession,
  type McpClientFactory,
} from './mcpClient.js';
import { evaluateToolCallPolicy } from './policyGate.js';
import {
  createLlmProvider,
  type ILlmProvider,
  type LlmChatMessage,
} from './provider.js';
import type { TurnEventSink } from './streamEvents.js';
import { buildGenieSystemPrompt } from './systemPrompt.js';
import { buildLlmToolDeclarations } from './toolRegistry.js';

export interface AgentTurnInput {
  userId: string;
  bearerToken: string;
  requestId: string;
  request: ChatRequest;
  emit: TurnEventSink;
}

export interface AgentTurnResult {
  conversationId: string;
  assistantMessage: string;
  outcome: AgentOutcome;
  confirmationStage: StoredConversationState['confirmationStage'];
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
}

export interface AgentServiceDependencies {
  env: AppEnv;
  profileService: ProfileService;
  cartService: CartService;
  conversationService: ConversationService;
  llmProvider?: ILlmProvider;
  mcpClientFactory?: McpClientFactory;
}

const KNOWN_ALLERGEN_WORDS: Array<{ pattern: RegExp; canonical: string }> = [
  { pattern: /\b(?:no|without|avoid|allergic\s+to|allergen|bina)\s+peanuts?\b|\bpeanuts?\s+(?:nahi|nahin|mat)\b/i, canonical: 'peanut' },
  { pattern: /\b(?:no|without|avoid|allergic\s+to|allergen|bina)\s+groundnuts?\b|\bgroundnuts?\s+(?:nahi|nahin|mat)\b/i, canonical: 'peanut' },
  { pattern: /\b(?:no|without|avoid|allergic\s+to|allergen|bina)\s+dairy\b|\bdairy[- ]free\b|\bdairy\s+(?:nahi|nahin|mat)\b/i, canonical: 'dairy' },
  { pattern: /\b(?:no|without|avoid|allergic\s+to|allergen|bina)\s+milk\b|\bmilk\s+(?:nahi|nahin|mat)\b/i, canonical: 'dairy' },
  { pattern: /\b(?:no|without|avoid|allergic\s+to|allergen|bina)\s+gluten\b|\bgluten[- ]free\b|\bgluten\s+(?:nahi|nahin|mat)\b/i, canonical: 'gluten' },
  { pattern: /\b(?:no|without|avoid|allergic\s+to|allergen|bina)\s+tree\s*nuts?\b|\bnut[- ]free\b|\btree\s*nuts?\s+(?:nahi|nahin|mat)\b/i, canonical: 'tree_nut' },
  { pattern: /\b(?:no|without|avoid|allergic\s+to|allergen|bina)\s+shellfish\b|\bno\s+prawns?\b|\bno\s+shrimp\b|\bshellfish\s+(?:nahi|nahin|mat)\b/i, canonical: 'shellfish' },
  { pattern: /\b(?:no|without|avoid|allergic\s+to|allergen|bina)\s+soy(?:a)?\b|\bsoy[- ]free\b|\bsoy(?:a)?\s+(?:nahi|nahin|mat)\b/i, canonical: 'soy' },
  { pattern: /\b(?:no|without|avoid|allergic\s+to|allergen|bina)\s+eggs?\b|\begg[- ]free\b|\beggs?\s+(?:nahi|nahin|mat)\b/i, canonical: 'egg' },
];

interface ExtractedConstraintDelta {
  extraAllergens: string[];
  strictDiet?: Diet;
  jainOnly?: boolean;
  budgetRupees?: number;
  budgetExplicitlyChanged: boolean;
  etaMinutes?: number;
  etaExplicitlyChanged: boolean;
}

/**
 * Deterministic extractor for hard constraints and explicit user-authorized updates
 * stated directly in the authenticated user message.
 */
export function extractHardConstraintDelta(message: string): ExtractedConstraintDelta {
  const delta: ExtractedConstraintDelta = {
    extraAllergens: [],
    budgetExplicitlyChanged: false,
    etaExplicitlyChanged: false,
  };

  // Allergen exclusions
  const foundAllergens: string[] = [];
  for (const item of KNOWN_ALLERGEN_WORDS) {
    if (item.pattern.test(message)) {
      foundAllergens.push(item.canonical);
    }
  }
  delta.extraAllergens = normalizeAllergens(foundAllergens);

  // Stricter request-level dietary phrases
  if (/\bjain\b/i.test(message)) {
    delta.jainOnly = true;
    delta.strictDiet = 'jain';
  } else if (/\b(veg|vegetarian)\b/i.test(message) && !/\bnon[- ]?veg\b/i.test(message)) {
    delta.strictDiet = 'veg';
  } else if (/\beggetarian\b/i.test(message)) {
    delta.strictDiet = 'eggetarian';
  }

  // Budget extraction (English + Hinglish explicit change phrases vs initial cap)
  const explicitBudgetMatch =
    /\b(?:budget\s+(?:is\s+|to\s+|ab\s+)?|increase\s+(?:my\s+)?budget\s+to\s+|change\s+(?:my\s+)?budget\s+to\s+|raise\s+(?:my\s+)?budget\s+to\s+|up\s+to\s+now\s+|make\s+(?:the\s+)?budget\s+)₹?\s*(\d{2,6})\b/i.exec(
      message,
    );
  const capBudgetMatch =
    /\b(?:under|below|less\s+than|max(?:imum)?|within|up\s+to|budget(?:\s+of)?)\s*₹?\s*(\d{2,6})\b/i.exec(
      message,
    );
  const hinglishBudgetMatch =
    /₹?\s*(\d{2,6})\s*(?:rs\.?|rupees?|rupaye?)?\s*(?:ke\s+andar|se\s+kam|tak(?:\s+ka)?|mein)\b/i.exec(
      message,
    );

  if (explicitBudgetMatch?.[1]) {
    delta.budgetRupees = Number(explicitBudgetMatch[1]);
    delta.budgetExplicitlyChanged = /\b(now|increase|change|raise|instead|actually|make|ab)\b/i.test(
      message,
    );
  } else if (capBudgetMatch?.[1]) {
    delta.budgetRupees = Number(capBudgetMatch[1]);
  } else if (hinglishBudgetMatch?.[1]) {
    // Avoid misreading "30 min mein" / "30 minutes ke andar" as a ₹30 budget.
    const trailing = message.slice(hinglishBudgetMatch.index + hinglishBudgetMatch[0].length);
    const fullMatch = hinglishBudgetMatch[0];
    if (!/\b(min|mins|minutes?)\b/i.test(fullMatch) && !/^\s*(min|mins|minutes?)\b/i.test(trailing)) {
      delta.budgetRupees = Number(hinglishBudgetMatch[1]);
    }
  }

  // ETA extraction (English + Hinglish explicit change phrases vs initial cap)
  const etaMatch =
    /\b(?:within|under|in|max(?:imum)?|accept|wait|change\s+(?:eta|delivery\s+time)\s+to)\s+(\d{1,3})\s*(?:min|mins|minutes?)\b/i.exec(
      message,
    );
  const hinglishEtaMatch =
    /\b(\d{1,3})\s*(?:min|mins|minutes?)\s*(?:ke\s+andar|mein|tak)\b/i.exec(message);
  const matchedEta = etaMatch?.[1] ?? hinglishEtaMatch?.[1];
  if (matchedEta) {
    delta.etaMinutes = Number(matchedEta);
    delta.etaExplicitlyChanged = /\b(now|accept|wait|instead|actually|increase|change|okay\s+with|ok\s+with|fine\s+with|ab)\b/i.test(
      message,
    );
  }

  return delta;
}

/**
 * Redacts raw `confirmation_id` from tool outputs before passing back to the LLM
 * and trims oversized `search_restaurants` payloads to minimize token usage.
 */
export function sanitizeToolResultForModel(
  toolName: string,
  data: Record<string, unknown>,
  requestArgs?: Record<string, unknown>,
): Record<string, unknown> {
  if (toolName === 'preview_order' && 'confirmation_id' in data) {
    const clone = { ...data };
    clone.confirmation_id = '[STORED_SERVER_SIDE]';
    return clone;
  }
  if (toolName === 'search_restaurants' && Array.isArray(data.results)) {
    const requestedNameRaw =
      typeof requestArgs?.restaurant_name === 'string'
        ? requestArgs.restaurant_name.trim()
        : typeof requestArgs?.restaurantName === 'string'
          ? requestArgs.restaurantName.trim()
          : '';
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
    const rawResults = data.results as Array<Record<string, unknown>>;
    const hasExactRestaurantMatch =
      requestedNameRaw.length > 0
        ? rawResults.some((r) => typeof r.name === 'string' && norm(r.name) === norm(requestedNameRaw))
        : undefined;

    const compactResults = rawResults
      .slice(0, 5)
      .map((r) => ({
        restaurant_id: r.id,
        name: r.name,
        cuisine: r.cuisine,
        rating: r.rating,
        distance_km: r.distance_km,
        travel_minutes: r.travel_minutes,
        matching_dishes: Array.isArray(r.matching_dishes)
          ? (r.matching_dishes as Array<Record<string, unknown>>)
              .slice(0, 3)
              .map((d) => ({
                dish_id: d.id,
                name: d.name,
                price_rupees: d.price_rupees,
                veg_type: d.veg_type,
                jain_friendly: d.jain_friendly,
                spice_level: d.spice_level,
                allergens: d.allergens,
                eta_minutes: d.eta_minutes,
                rating: d.rating,
              }))
          : [],
      }));
    return {
      ok: data.ok,
      total_restaurants: data.total_restaurants,
      applied_constraints: data.applied_constraints,
      ...(requestedNameRaw
        ? {
            requested_restaurant_name: requestedNameRaw,
            exact_restaurant_match: hasExactRestaurantMatch,
          }
        : {}),
      results: compactResults,
    };
  }
  return data;
}

function redactSecretsFromText(text: string): string {
  return text.replace(/\b(tgc|tge|tgg|tgp|tg)_[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]');
}

function summarizeToolCall(toolName: string, args: Record<string, unknown>): string {
  switch (toolName) {
    case 'search_restaurants':
      return `Searching restaurants${args.query ? ` for "${String(args.query)}"` : ''}`;
    case 'get_menu':
      return `Loading menu for ${String(args.restaurant_id ?? args.restaurantId ?? '')}`;
    case 'add_to_cart':
      return `Updating cart (${String(args.operation ?? 'add')} ${String(args.dish_id ?? args.dishId ?? '')})`;
    case 'view_cart':
      return 'Checking your current cart';
    case 'preview_order':
      return 'Preparing order preview';
    case 'place_order':
      return 'Placing your confirmed order';
    case 'track_order':
      return `Checking status for order ${String(args.order_id ?? args.orderId ?? '').slice(0, 8)}`;
    case 'cancel_order':
      return `Cancelling order ${String(args.order_id ?? args.orderId ?? '').slice(0, 8)}`;
    default:
      return `Running ${toolName}`;
  }
}

function formatApprovalPrompt(state: StoredConversationState): string {
  const preview = state.pendingPreview;
  if (!preview) return 'Please confirm if you would like to proceed.';
  if (state.confirmationStage === 'awaiting_budget_override_approval') {
    return `This order totals ₹${preview.totalRupees}, which exceeds your saved profile budget. Please explicitly confirm if you approve overriding your profile budget.`;
  }
  if (state.confirmationStage === 'awaiting_high_value_approval') {
    return `This order totals ₹${preview.totalRupees} (above ₹2,000). Please give a separate explicit confirmation to approve this high-value order.`;
  }
  return `Order preview ready for ${preview.restaurantName}: ₹${preview.totalRupees}, ETA ${preview.etaMinutes} min. Reply "confirm" to place the order or "cancel" to abort.`;
}

export class AgentService {
  private readonly env: AppEnv;
  private readonly profileService: ProfileService;
  private readonly cartService: CartService;
  private readonly conversationService: ConversationService;
  private readonly preferenceService: PreferenceService;
  private readonly contextService: ContextRecommendationService;
  private readonly llmProvider: ILlmProvider;
  private readonly mcpClientFactory: McpClientFactory;

  constructor(deps: AgentServiceDependencies) {
    this.env = deps.env;
    this.profileService = deps.profileService;
    this.cartService = deps.cartService;
    this.conversationService = deps.conversationService;
    this.preferenceService = new PreferenceService();
    this.contextService = new ContextRecommendationService();
    this.llmProvider = deps.llmProvider ?? createLlmProvider(deps.env);
    this.mcpClientFactory = deps.mcpClientFactory ?? connectAuthenticatedMcpSession;
  }

  private getMcpServerUrl(): string {
    if (this.env.MCP_SERVER_URL) return this.env.MCP_SERVER_URL;
    return `http://127.0.0.1:${this.env.PORT}/mcp`;
  }

  async runTurn(input: AgentTurnInput): Promise<AgentTurnResult> {
    const convId = input.request.conversationId
      ? (
          await this.conversationService.loadOwnedConversation(
            input.userId,
            input.request.conversationId,
          )
        ).id
      : (
          await this.conversationService.createConversation(
            input.userId,
            input.request.message.slice(0, 60),
          )
        ).id;

    return withConversationLock(convId, () => this.executeLockedTurn(convId, input));
  }

  private async executeLockedTurn(
    conversationId: string,
    input: AgentTurnInput,
  ): Promise<AgentTurnResult> {
    const turnStart = performance.now();
    const deadlineMs = turnStart + this.env.AGENT_TOTAL_TIMEOUT_MS;
    const { userId, bearerToken, requestId, request, emit } = input;

    let modelCallCount = 0;
    let executedToolCallCount = 0;
    let blockedToolCallCount = 0;
    let recoveryAttempts = 0;
    let totalInputTokens: number | null = null;
    let totalOutputTokens: number | null = null;
    let totalCostUsd: number | null = null;
    let costMeasurement: CostMeasurement = 'unavailable';
    const toolLatencies: Array<{ toolName: string; durationMs: number; status: string }> = [];
    const errors: Array<{ code: string; message: string }> = [];
    let outcome: AgentOutcome = 'completed';

    const profile = await this.profileService.getProfileByUserId(userId);
    const loaded = await this.conversationService.loadOwnedConversation(
      userId,
      conversationId,
    );
    const state = loaded.state;
    let internalConfirmationId = loaded.internalConfirmationId;

    emit('message_start', {
      conversationId,
      requestId,
      sessionNumber: loaded.sessionNumber,
      timestamp: new Date().toISOString(),
    });

    // Save incoming user turn immediately with a unique nonce-salted hash for approval tracking.
    const messageHash = hashUserMessage(request.message, `${conversationId}:${requestId}`);
    await this.conversationService.appendMessage(userId, conversationId, 'user', request.message, {
      action: request.action ?? null,
      sessionNumber: loaded.sessionNumber,
    });

    // Check deterministic approval / rejection / new-session intent FIRST.
    const approval = classifyUserApproval(
      request.message,
      request.action,
      state.confirmationStage,
    );

    if (approval === 'new_session') {
      const nextSession = loaded.sessionNumber + 1;
      const freshState = createInitialConversationState(nextSession);
      await this.cartService.resetRequestConstraints(userId);
      await this.conversationService.saveConversationState(
        userId,
        conversationId,
        freshState,
        null,
        { sessionNumber: nextSession },
      );
      const reply =
        'Started a fresh ordering session and cleared previous order-specific constraints. Your saved profile dietary and allergen restrictions remain active. What would you like to order?';
      await this.conversationService.appendMessage(userId, conversationId, 'assistant', reply);
      emit('text_delta', { delta: reply });
      return this.finalizeTurn({
        conversationId,
        userId,
        requestId,
        assistantMessage: reply,
        outcome: 'completed',
        state: freshState,
        turnStart,
        modelCallCount,
        executedToolCallCount,
        blockedToolCallCount,
        inputTokens: totalInputTokens,
        outputTokens: totalOutputTokens,
        estimatedCostUsd: totalCostUsd,
        costMeasurement,
        toolLatencies,
        errors,
        recoveryAttempts,
        emit,
      });
    }

    if (
      state.pendingPreview &&
      (approval === 'explicit_confirm' ||
        approval === 'explicit_high_value_confirm' ||
        approval === 'explicit_budget_override' ||
        approval === 'reject')
    ) {
      const appResult = applyApprovalToState(
        state,
        approval,
        messageHash,
        request.previewId,
      );

      if (appResult.previewMismatch) {
        const reply =
          'That confirmation does not match your current order preview. Please review the latest preview before confirming.';
        await this.conversationService.appendMessage(userId, conversationId, 'assistant', reply);
        emit('text_delta', { delta: reply });
        return this.finalizeTurn({
          conversationId,
          userId,
          requestId,
          assistantMessage: reply,
          outcome: 'awaiting_confirmation',
          state,
          turnStart,
          modelCallCount,
          executedToolCallCount,
          blockedToolCallCount,
          inputTokens: totalInputTokens,
          outputTokens: totalOutputTokens,
          estimatedCostUsd: totalCostUsd,
          costMeasurement,
          toolLatencies,
          errors,
          recoveryAttempts,
          emit,
        });
      }

      if (appResult.expired) {
        internalConfirmationId = null;
        await this.conversationService.saveConversationState(
          userId,
          conversationId,
          state,
          null,
        );
        const reply =
          'Your previous order confirmation has expired. Let me prepare a fresh preview for your approval.';
        // Fall through cleanly so the agent can regenerate a fresh preview if appropriate,
        // OR return immediately requesting a fresh preview. Returning clearly guarantees no surprise order!
        await this.conversationService.appendMessage(userId, conversationId, 'assistant', reply);
        emit('text_delta', { delta: reply });
        return this.finalizeTurn({
          conversationId,
          userId,
          requestId,
          assistantMessage: reply,
          outcome: 'cancelled',
          state,
          turnStart,
          modelCallCount,
          executedToolCallCount,
          blockedToolCallCount,
          inputTokens: totalInputTokens,
          outputTokens: totalOutputTokens,
          estimatedCostUsd: totalCostUsd,
          costMeasurement,
          toolLatencies,
          errors,
          recoveryAttempts,
          emit,
        });
      }

      if (approval === 'reject') {
        internalConfirmationId = null;
        await this.conversationService.saveConversationState(
          userId,
          conversationId,
          state,
          null,
        );
        const reply =
          'Okay, I did not place the order. Your cart is unchanged — let me know if you want to modify anything or start over.';
        await this.conversationService.appendMessage(userId, conversationId, 'assistant', reply);
        emit('text_delta', { delta: reply });
        return this.finalizeTurn({
          conversationId,
          userId,
          requestId,
          assistantMessage: reply,
          outcome: 'cancelled',
          state,
          turnStart,
          modelCallCount,
          executedToolCallCount,
          blockedToolCallCount,
          inputTokens: totalInputTokens,
          outputTokens: totalOutputTokens,
          estimatedCostUsd: totalCostUsd,
          costMeasurement,
          toolLatencies,
          errors,
          recoveryAttempts,
          emit,
        });
      }

      // Persist updated approval state before checking whether another approval step is required.
      await this.conversationService.saveConversationState(
        userId,
        conversationId,
        state,
        internalConfirmationId,
      );

      if (
        state.confirmationStage === 'awaiting_budget_override_approval' ||
        state.confirmationStage === 'awaiting_high_value_approval'
      ) {
        const prompt = formatApprovalPrompt(state);
        emit('confirmation_required', {
          previewId: state.pendingPreview!.previewId,
          stage: state.confirmationStage,
          totalRupees: state.pendingPreview!.totalRupees,
          etaMinutes: state.pendingPreview!.etaMinutes,
          requiresHighValueConfirmation:
            state.pendingPreview!.requiresHighValueConfirmation,
          requiresProfileBudgetOverride:
            state.pendingPreview!.requiresProfileBudgetOverride,
          prompt,
        });
        await this.conversationService.appendMessage(userId, conversationId, 'assistant', prompt);
        emit('text_delta', { delta: prompt });
        return this.finalizeTurn({
          conversationId,
          userId,
          requestId,
          assistantMessage: prompt,
          outcome: 'awaiting_confirmation',
          state,
          turnStart,
          modelCallCount,
          executedToolCallCount,
          blockedToolCallCount,
          inputTokens: totalInputTokens,
          outputTokens: totalOutputTokens,
          estimatedCostUsd: totalCostUsd,
          costMeasurement,
          toolLatencies,
          errors,
          recoveryAttempts,
          emit,
        });
      }
    }

    // If conditional/ambiguous while awaiting confirmation, NEVER place order.
    if (
      state.pendingPreview &&
      approval === 'conditional_or_ambiguous' &&
      (state.confirmationStage === 'awaiting_confirmation' ||
        state.confirmationStage === 'awaiting_high_value_approval' ||
        state.confirmationStage === 'awaiting_budget_override_approval')
    ) {
      const reply =
        'I did not place the order because confirmation was unclear or conditional. Please reply clearly with "confirm" to place it, "cancel" to abort, or tell me what to change.';
      await this.conversationService.appendMessage(userId, conversationId, 'assistant', reply);
      emit('text_delta', { delta: reply });
      return this.finalizeTurn({
        conversationId,
        userId,
        requestId,
        assistantMessage: reply,
        outcome: 'awaiting_confirmation',
        state,
        turnStart,
        modelCallCount,
        executedToolCallCount,
        blockedToolCallCount,
        inputTokens: totalInputTokens,
        outputTokens: totalOutputTokens,
        estimatedCostUsd: totalCostUsd,
        costMeasurement,
        toolLatencies,
        errors,
        recoveryAttempts,
        emit,
      });
    }

    // Extract & persist hard constraints from the authenticated user message.
    const delta = extractHardConstraintDelta(request.message);
    let constraintsMutated = false;

    if (delta.extraAllergens.length > 0) {
      const merged = normalizeAllergens([
        ...state.activeConstraints.extraAllergens,
        ...delta.extraAllergens,
      ]);
      if (merged.length !== state.activeConstraints.extraAllergens.length) {
        state.activeConstraints.extraAllergens = merged;
        constraintsMutated = true;
      }
    }
    if (delta.jainOnly) {
      state.activeConstraints.jainOnly = true;
      state.activeConstraints.strictDiet = 'jain';
      constraintsMutated = true;
    } else if (delta.strictDiet) {
      const stricter = pickStricterDiet(
        profile.diet,
        state.activeConstraints.strictDiet,
        delta.strictDiet,
      );
      if (stricter !== profile.diet && stricter !== state.activeConstraints.strictDiet) {
        state.activeConstraints.strictDiet = stricter;
        constraintsMutated = true;
      }
    }
    if (delta.budgetRupees !== undefined) {
      if (
        state.activeConstraints.maxBudgetRupees === null ||
        delta.budgetExplicitlyChanged ||
        delta.budgetRupees < state.activeConstraints.maxBudgetRupees
      ) {
        if (state.activeConstraints.maxBudgetRupees !== delta.budgetRupees) {
          state.activeConstraints.maxBudgetRupees = delta.budgetRupees;
          constraintsMutated = true;
        }
      }
    }
    if (delta.etaMinutes !== undefined) {
      if (
        state.activeConstraints.maxEtaMinutes === null ||
        delta.etaExplicitlyChanged ||
        delta.etaMinutes < state.activeConstraints.maxEtaMinutes
      ) {
        if (state.activeConstraints.maxEtaMinutes !== delta.etaMinutes) {
          state.activeConstraints.maxEtaMinutes = delta.etaMinutes;
          constraintsMutated = true;
        }
      }
    }

    if (constraintsMutated) {
      await this.cartService.updateConstraints(userId, {
        extraAllergens:
          state.activeConstraints.extraAllergens.length > 0
            ? state.activeConstraints.extraAllergens
            : undefined,
        maxBudgetPaise:
          state.activeConstraints.maxBudgetRupees !== null
            ? rupeesToPaise(state.activeConstraints.maxBudgetRupees)
            : undefined,
        maxEtaMinutes: state.activeConstraints.maxEtaMinutes ?? undefined,
        strictDiet: state.activeConstraints.strictDiet ?? undefined,
        jainOnly: state.activeConstraints.jainOnly || undefined,
      });
      // Any constraint update invalidates prior pending approvals.
      if (state.pendingPreview) {
        clearPendingPreviewState(state);
        internalConfirmationId = null;
      }
    }

    // Connect to the actual MCP server over Streamable HTTP using this user's token.
    const mcpSession = await this.mcpClientFactory(
      this.getMcpServerUrl(),
      bearerToken,
    );

    let assistantMessage = '';
    let streamedFinalText = false;
    const seenCallSignatures = new Set<string>();
    const turnToolTrace: ToolTraceRecord[] = [];
    const turnRecommendations: RecommendationCard[] = [];

    // Load authenticated preference memory & local time/weather context non-blockingly.
    const [prefSummary, ctxInfo] = await Promise.all([
      this.preferenceService.getUserPreferences(userId).catch(() => null),
      this.contextService
        .getContextualRecommendations(userId, { includeWeather: false })
        .catch(() => null),
    ]);

    try {
      const discoveredTools = await mcpSession.listTools();

      // Sync authoritative cart version via actual MCP `view_cart`.
      const cartCheck = await mcpSession.callTool(
        'view_cart',
        {},
        this.env.AGENT_TOOL_TIMEOUT_MS,
      );
      if (cartCheck.ok) {
        const latestVersion =
          typeof cartCheck.data.cart_version === 'number'
            ? cartCheck.data.cart_version
            : null;
        if (
          state.pendingPreview &&
          latestVersion !== null &&
          latestVersion !== state.pendingPreview.cartVersion
        ) {
          clearPendingPreviewState(state);
          internalConfirmationId = null;
        }
        state.cartVersion = latestVersion;
      }

      // Build bounded conversation history for model context.
      const recentMsgs = await this.conversationService.getRecentMessages(
        userId,
        conversationId,
        this.env.AGENT_MAX_HISTORY_MESSAGES,
      );
      const llmMessages: LlmChatMessage[] = recentMsgs
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .map((m) => ({
          role: m.role as 'user' | 'assistant',
          content: m.content,
        }));

      while (modelCallCount < this.env.AGENT_MAX_MODEL_CALLS) {
        if (performance.now() >= deadlineMs) {
          outcome = 'limit_reached';
          assistantMessage =
            'I ran out of time while working on your request. Please try again with a slightly simpler request.';
          errors.push({ code: 'LIMIT_EXCEEDED', message: 'Total turn timeout exceeded' });
          break;
        }

        const placeOrderAllowed = isPlaceOrderAuthorized(
          state,
          internalConfirmationId,
        ).allowed;
        const tools = buildLlmToolDeclarations(discoveredTools, placeOrderAllowed);
        const systemPrompt = buildGenieSystemPrompt(
          {
            city: profile.city,
            diet: profile.diet,
            allergens: profile.allergens,
            defaultBudgetRupees: profile.defaultBudget,
            preferenceSummary: prefSummary?.promptSummary ?? null,
            contextualHint: ctxInfo?.contextualHint ?? null,
          },
          buildModelStateSummary(state),
        );

        modelCallCount += 1;
        let streamedCharsThisCall = 0;
        let streamedBuffer = '';
        const llmResponse = await this.llmProvider.generate({
          systemPrompt,
          messages: llmMessages,
          tools,
          temperature: this.env.AGENT_LLM_TEMPERATURE,
          maxOutputTokens: this.env.AGENT_LLM_MAX_OUTPUT_TOKENS,
          timeoutMs: this.env.AGENT_LLM_TIMEOUT_MS,
          onTextDelta: (chunk) => {
            if (!chunk) return;
            streamedBuffer += chunk;
            // Hold back only a tiny tail if a secret-token prefix could span chunks.
            const tailMatch = streamedBuffer.match(/(?:t|tg|tgc|tge|tgg|tgp|tg_|tgc_|tge_|tgg_|tgp_)[A-Za-z0-9_-]*$/);
            const flushEnd =
              tailMatch && tailMatch[0].length < 128
                ? streamedBuffer.length - tailMatch[0].length
                : streamedBuffer.length;
            if (flushEnd <= 0) return;
            const safeSlice = redactSecretsFromText(streamedBuffer.slice(0, flushEnd));
            streamedBuffer = streamedBuffer.slice(flushEnd);
            if (safeSlice) {
              streamedCharsThisCall += safeSlice.length;
              emit('text_delta', { delta: safeSlice });
            }
          },
        });
        if (streamedBuffer.length > 0) {
          const safeTail = redactSecretsFromText(streamedBuffer);
          if (safeTail) {
            streamedCharsThisCall += safeTail.length;
            emit('text_delta', { delta: safeTail });
          }
        }

        if (llmResponse.usage.inputTokens !== null) {
          totalInputTokens = (totalInputTokens ?? 0) + llmResponse.usage.inputTokens;
        }
        if (llmResponse.usage.outputTokens !== null) {
          totalOutputTokens = (totalOutputTokens ?? 0) + llmResponse.usage.outputTokens;
        }
        if (llmResponse.usage.estimatedCostUsd !== null) {
          totalCostUsd = Number(
            ((totalCostUsd ?? 0) + llmResponse.usage.estimatedCostUsd).toFixed(6),
          );
          costMeasurement = llmResponse.usage.costMeasurement;
        }

        if (llmResponse.toolCalls.length === 0) {
          assistantMessage =
            redactSecretsFromText(llmResponse.text.trim()) ||
            'How can I help with your Twiggy order?';
          streamedFinalText = streamedCharsThisCall > 0;
          if (
            state.confirmationStage === 'awaiting_confirmation' ||
            state.confirmationStage === 'awaiting_high_value_approval' ||
            state.confirmationStage === 'awaiting_budget_override_approval'
          ) {
            outcome = 'awaiting_confirmation';
          } else if (assistantMessage.endsWith('?')) {
            state.pendingClarification = assistantMessage;
            if (state.confirmationStage === 'idle') {
              state.confirmationStage = 'awaiting_clarification';
            }
            outcome = 'clarification';
            emit('clarification_required', { question: assistantMessage });
          }
          break;
        }

        llmMessages.push({
          role: 'assistant',
          content: llmResponse.text || undefined,
          toolCalls: llmResponse.toolCalls,
        });

        let hitToolLimit = false;
        for (const call of llmResponse.toolCalls) {
          if (executedToolCallCount + blockedToolCallCount >= this.env.AGENT_MAX_TOOL_CALLS) {
            hitToolLimit = true;
            break;
          }

          const policy = evaluateToolCallPolicy(call.name, call.arguments, {
            userMessage: request.message,
            state,
            internalConfirmationId,
            profileDiet: profile.diet,
            profileAllergens: profile.allergens,
            seenCallSignatures,
          });

          if (!policy.allowed) {
            blockedToolCallCount += 1;
            errors.push({ code: policy.code, message: policy.message });
            turnToolTrace.push({
              callId: call.id,
              toolName: call.name,
              ok: false,
              blocked: true,
              errorCode: policy.code,
              summary: policy.message,
              durationMs: 0,
            });
            emit('tool_call_result', {
              callId: call.id,
              toolName: call.name,
              ok: false,
              blocked: true,
              errorCode: policy.code,
              summary: policy.message,
              durationMs: 0,
            });
            toolLatencies.push({
              toolName: call.name,
              durationMs: 0,
              status: 'blocked',
            });
            llmMessages.push({
              role: 'tool',
              toolName: call.name,
              callId: call.id,
              result: {
                ok: false,
                error: { code: policy.code, message: policy.message },
              },
            });
            continue;
          }

          emit('tool_call_start', {
            callId: call.id,
            toolName: policy.toolName,
            summary: summarizeToolCall(policy.toolName, policy.sanitizedArgs),
          });

          let toolResult;
          try {
            toolResult = await mcpSession.callTool(
              policy.toolName,
              policy.sanitizedArgs,
              this.env.AGENT_TOOL_TIMEOUT_MS,
            );
          } catch (err) {
            const errCode = err instanceof AgentError ? err.code : 'MCP_ERROR';
            const errMsg = err instanceof Error ? err.message : String(err);
            errors.push({ code: errCode, message: errMsg });
            toolLatencies.push({
              toolName: policy.toolName,
              durationMs: this.env.AGENT_TOOL_TIMEOUT_MS,
              status: 'error',
            });
            emit('tool_call_result', {
              callId: call.id,
              toolName: policy.toolName,
              ok: false,
              blocked: false,
              errorCode: errCode,
              summary: errMsg,
              durationMs: this.env.AGENT_TOOL_TIMEOUT_MS,
            });
            // Never retry non-idempotent mutations blindly after ambiguous timeouts.
            llmMessages.push({
              role: 'tool',
              toolName: policy.toolName,
              callId: call.id,
              result: {
                ok: false,
                error: { code: errCode, message: errMsg },
              },
            });
            if (policy.toolName === 'place_order') {
              recoveryAttempts += 1;
            }
            continue;
          }

          executedToolCallCount += 1;
          toolLatencies.push({
            toolName: policy.toolName,
            durationMs: toolResult.durationMs,
            status: toolResult.ok ? 'success' : 'error',
          });

          const resultSummary = redactSecretsFromText(
            toolResult.ok
              ? toolResult.text || `${policy.toolName} succeeded`
              : toolResult.errorMessage ?? `${policy.toolName} failed`,
          );
          turnToolTrace.push({
            callId: call.id,
            toolName: policy.toolName,
            ok: toolResult.ok,
            blocked: false,
            ...(toolResult.errorCode ? { errorCode: toolResult.errorCode } : {}),
            summary: resultSummary,
            durationMs: toolResult.durationMs,
          });
          emit('tool_call_result', {
            callId: call.id,
            toolName: policy.toolName,
            ok: toolResult.ok,
            blocked: false,
            errorCode: toolResult.errorCode,
            summary: resultSummary,
            durationMs: toolResult.durationMs,
          });

          if (!toolResult.ok) {
            errors.push({
              code: toolResult.errorCode ?? 'MCP_ERROR',
              message: toolResult.errorMessage ?? 'Tool call failed',
            });
            recoveryAttempts += 1;
          } else {
            // Update authoritative server-side state from verified MCP output.
            internalConfirmationId = this.applyToolSuccessToState(
              policy.toolName,
              toolResult.data,
              state,
              internalConfirmationId,
              emit,
              turnRecommendations,
            );
            if (policy.toolName === 'place_order') {
              outcome = 'order_placed';
            } else if (policy.toolName === 'preview_order') {
              outcome = 'awaiting_confirmation';
            }
          }

          llmMessages.push({
            role: 'tool',
            toolName: policy.toolName,
            callId: call.id,
            result: sanitizeToolResultForModel(
              policy.toolName,
              toolResult.data,
              policy.sanitizedArgs,
            ),
          });
        }

        if (hitToolLimit) {
          outcome = 'limit_reached';
          assistantMessage =
            'I hit the maximum tool steps allowed for a single turn. Please let me know how you would like to continue.';
          errors.push({ code: 'LIMIT_EXCEEDED', message: 'Max tool calls per turn reached' });
          break;
        }
      }

      if (!assistantMessage) {
        if (outcome === 'order_placed' && state.recentOrderIds[0]) {
          assistantMessage = `Your order (${state.recentOrderIds[0]}) has been placed!`;
        } else if (state.pendingPreview) {
          assistantMessage = formatApprovalPrompt(state);
          outcome = 'awaiting_confirmation';
        } else {
          outcome = 'limit_reached';
          assistantMessage =
            'I reached the step limit for this turn. Please clarify what you would like to do next.';
        }
      }
    } finally {
      await mcpSession.close();
    }

    await this.conversationService.saveConversationState(
      userId,
      conversationId,
      state,
      internalConfirmationId,
    );
    await this.conversationService.appendMessage(
      userId,
      conversationId,
      'assistant',
      assistantMessage,
      {
        outcome,
        confirmationStage: state.confirmationStage,
        ...(turnToolTrace.length > 0 ? { toolActivity: turnToolTrace } : {}),
        ...(turnRecommendations.length > 0
          ? { recommendations: turnRecommendations.slice(0, 6) }
          : {}),
      },
    );
    if (!streamedFinalText) {
      emit('text_delta', { delta: assistantMessage });
    }

    return this.finalizeTurn({
      conversationId,
      userId,
      requestId,
      assistantMessage,
      outcome,
      state,
      turnStart,
      modelCallCount,
      executedToolCallCount,
      blockedToolCallCount,
      inputTokens: totalInputTokens,
      outputTokens: totalOutputTokens,
      estimatedCostUsd: totalCostUsd,
      costMeasurement,
      toolLatencies,
      errors,
      recoveryAttempts,
      emit,
    });
  }

  private applyToolSuccessToState(
    toolName: string,
    data: Record<string, unknown>,
    state: StoredConversationState,
    currentConfirmationId: string | null,
    emit: TurnEventSink,
    turnRecommendations: RecommendationCard[],
  ): string | null {
    if (toolName === 'search_restaurants' && Array.isArray(data.results)) {
      const recs: StoredConversationState['recentRecommendations'] = [];
      const cards: RecommendationCard[] = [];
      for (const rest of data.results as Array<Record<string, unknown>>) {
        const dishesList = Array.isArray(rest.matching_dishes)
          ? (rest.matching_dishes as Array<Record<string, unknown>>)
          : [];
        for (const d of dishesList.slice(0, 2)) {
          recs.push({
            restaurantId: String(rest.id),
            restaurantName: String(rest.name),
            dishId: String(d.id),
            dishName: String(d.name),
            priceRupees: Number(d.price_rupees ?? 0),
            etaMinutes: Number(d.eta_minutes ?? 0),
          });
          cards.push({
            restaurantId: String(rest.id),
            restaurantName: String(rest.name),
            dishId: String(d.id),
            dishName: String(d.name),
            priceRupees: Number(d.price_rupees ?? 0),
            vegType: (d.veg_type === 'egg' || d.veg_type === 'nonveg' ? d.veg_type : 'veg'),
            jainFriendly: Boolean(d.jain_friendly),
            allergens: Array.isArray(d.allergens)
              ? (d.allergens as unknown[]).map((x) => String(x))
              : [],
            spiceLevel: Number(d.spice_level ?? 0),
            rating: Number(d.rating ?? 0),
            etaMinutes: Number(d.eta_minutes ?? 0),
            prepMinutes: typeof d.prep_minutes === 'number' ? d.prep_minutes : undefined,
            eligible: typeof d.eligible === 'boolean' ? d.eligible : true,
          });
        }
        if (recs.length >= 6) break;
      }
      state.recentRecommendations = recs.slice(0, 8);
      if (cards.length > 0) {
        const boundedCards = cards.slice(0, 6);
        turnRecommendations.splice(0, turnRecommendations.length, ...boundedCards);
        emit('recommendations', { items: boundedCards });
      }
      return currentConfirmationId;
    }

    if (toolName === 'add_to_cart' || toolName === 'view_cart') {
      const newVersion =
        typeof data.cart_version === 'number' ? data.cart_version : state.cartVersion;
      if (
        toolName === 'add_to_cart' &&
        state.pendingPreview &&
        newVersion !== state.pendingPreview.cartVersion
      ) {
        clearPendingPreviewState(state);
        currentConfirmationId = null;
      }
      state.cartVersion = newVersion;
      state.selectedRestaurantId =
        typeof data.restaurant_id === 'string' ? data.restaurant_id : null;
      state.selectedDishIds = Array.isArray(data.items)
        ? (data.items as Array<Record<string, unknown>>).map((i) => String(i.dish_id))
        : [];
      if (toolName === 'add_to_cart') {
        emit('cart_updated', { cart: data });
      }
      return currentConfirmationId;
    }

    if (toolName === 'preview_order' && typeof data.confirmation_id === 'string') {
      const previewId = crypto.randomUUID();
      const rawConfirmId = data.confirmation_id;
      const totalRupees = Number(data.total_payable_rupees ?? 0);
      const pending = {
        previewId,
        expiresAt: String(data.expires_at),
        cartVersion: Number(data.cart_version ?? state.cartVersion ?? 1),
        restaurantId: String(data.restaurant_id),
        restaurantName: String(data.restaurant_name),
        totalPaise: Math.round(totalRupees * 100),
        totalRupees,
        etaMinutes: Number(data.eta_minutes ?? 0),
        deliveryAddress: String(data.delivery_address ?? ''),
        items: Array.isArray(data.items)
          ? (data.items as Array<Record<string, unknown>>).map((i) => ({
              dishId: String(i.dish_id),
              dishName: String(i.dish_name),
              quantity: Number(i.quantity),
              unitPriceRupees: Number(i.unit_price_rupees),
              lineTotalRupees: Number(i.line_total_rupees),
            }))
          : [],
        strictBudgetRupees:
          typeof data.strict_budget_rupees === 'number'
            ? data.strict_budget_rupees
            : null,
        maxEtaMinutes:
          typeof data.max_eta_minutes === 'number' ? data.max_eta_minutes : null,
        effectiveAllergens: Array.isArray(data.effective_allergens)
          ? (data.effective_allergens as string[])
          : [],
        requiresHighValueConfirmation: Boolean(data.requires_high_value_confirmation),
        requiresProfileBudgetOverride: Boolean(data.requires_profile_budget_override),
        normalApprovalGranted: false,
        normalApprovalMessageHash: null,
        highValueApprovalGranted: false,
        highValueApprovalMessageHash: null,
        budgetOverrideApprovalGranted: false,
        budgetOverrideApprovalMessageHash: null,
      };
      state.pendingPreview = pending;
      state.pendingClarification = null;
      state.confirmationStage = computeNextApprovalStage(pending);

      const sanitizedPreview: AgentStreamEventMap['order_preview']['preview'] = {
        expiresAt: pending.expiresAt,
        cartVersion: pending.cartVersion,
        restaurantId: pending.restaurantId,
        restaurantName: pending.restaurantName,
        items: pending.items.map((i) => ({
          dishId: i.dishId,
          dishName: i.dishName,
          vegType: 'veg',
          jainFriendly: false,
          allergens: [],
          prepMinutes: 0,
          quantity: i.quantity,
          unitPricePaise: Math.round(i.unitPriceRupees * 100),
          unitPriceRupees: i.unitPriceRupees,
          lineTotalPaise: Math.round(i.lineTotalRupees * 100),
          lineTotalRupees: i.lineTotalRupees,
          eligibility: {
            eligible: true,
            dietCompatible: true,
            allergenConflicts: [],
            reasons: [],
          },
        })),
        pricing: {
          subtotalPaise: Math.round(Number(data.subtotal_rupees ?? 0) * 100),
          subtotalRupees: Number(data.subtotal_rupees ?? 0),
          deliveryFeePaise: Math.round(Number(data.delivery_fee_rupees ?? 0) * 100),
          deliveryFeeRupees: Number(data.delivery_fee_rupees ?? 0),
          taxPaise: Math.round(Number(data.tax_rupees ?? 0) * 100),
          taxRupees: Number(data.tax_rupees ?? 0),
          totalPaise: pending.totalPaise,
          totalRupees: pending.totalRupees,
          feePolicy: String(data.fee_policy ?? ''),
        },
        deliveryAddress: pending.deliveryAddress,
        deliveryLat: 0,
        deliveryLng: 0,
        eta: {
          distanceKm: Number(data.distance_km ?? 0),
          roadDistanceKm: Number(data.distance_km ?? 0),
          prepMinutes: Number(data.prep_minutes ?? 0),
          travelMinutes: Number(data.travel_minutes ?? 0),
          totalEtaMinutes: pending.etaMinutes,
        },
        strictBudgetRupees: pending.strictBudgetRupees,
        maxEtaMinutes: pending.maxEtaMinutes,
        effectiveAllergens: pending.effectiveAllergens,
        budgetWarnings: Array.isArray(data.budget_warnings)
          ? (data.budget_warnings as AgentStreamEventMap['order_preview']['preview']['budgetWarnings'])
          : [],
        requiresHighValueConfirmation: pending.requiresHighValueConfirmation,
        additionalConfirmations: pending.requiresHighValueConfirmation
          ? ['HIGH_VALUE_ORDER']
          : [],
      };
      emit('order_preview', { previewId, preview: sanitizedPreview });
      emit('confirmation_required', {
        previewId,
        stage: state.confirmationStage,
        totalRupees: pending.totalRupees,
        etaMinutes: pending.etaMinutes,
        requiresHighValueConfirmation: pending.requiresHighValueConfirmation,
        requiresProfileBudgetOverride: pending.requiresProfileBudgetOverride,
        prompt: formatApprovalPrompt(state),
      });

      return rawConfirmId;
    }

    if (toolName === 'place_order' && typeof data.order_id === 'string') {
      state.recentOrderIds = [
        data.order_id,
        ...state.recentOrderIds.filter((id) => id !== data.order_id),
      ].slice(0, 10);
      state.pendingPreview = null;
      state.pendingClarification = null;
      state.confirmationStage = 'order_placed';
      state.selectedRestaurantId = null;
      state.selectedDishIds = [];
      state.activeConstraints = {
        extraAllergens: [],
        strictDiet: null,
        maxBudgetRupees: null,
        maxEtaMinutes: null,
        jainOnly: false,
      };
      emit('order_placed', { order: data });
      return null;
    }

    return currentConfirmationId;
  }

  private async finalizeTurn(args: {
    conversationId: string;
    userId: string;
    requestId: string;
    assistantMessage: string;
    outcome: AgentOutcome;
    state: StoredConversationState;
    turnStart: number;
    modelCallCount: number;
    executedToolCallCount: number;
    blockedToolCallCount: number;
    inputTokens: number | null;
    outputTokens: number | null;
    estimatedCostUsd: number | null;
    costMeasurement: CostMeasurement;
    toolLatencies: Array<{ toolName: string; durationMs: number; status: string }>;
    errors: Array<{ code: string; message: string }>;
    recoveryAttempts: number;
    emit: TurnEventSink;
  }): Promise<AgentTurnResult> {
    const totalLatencyMs = Math.max(0, Math.round(performance.now() - args.turnStart));
    const metrics = {
      provider: this.llmProvider.providerName,
      model: this.llmProvider.modelName,
      modelCallCount: args.modelCallCount,
      executedToolCallCount: args.executedToolCallCount,
      blockedToolCallCount: args.blockedToolCallCount,
      inputTokens: args.inputTokens,
      outputTokens: args.outputTokens,
      estimatedCostUsd: args.estimatedCostUsd,
      costMeasurement: args.costMeasurement,
      totalLatencyMs,
    };

    await this.conversationService.logAgentTurn({
      conversationId: args.conversationId,
      userId: args.userId,
      requestId: args.requestId,
      ...metrics,
      toolLatencies: args.toolLatencies,
      errors: args.errors,
      recoveryAttempts: args.recoveryAttempts,
      outcome: args.outcome,
    });

    args.emit('done', {
      conversationId: args.conversationId,
      outcome: args.outcome,
      confirmationStage: args.state.confirmationStage,
      metrics,
    });

    return {
      conversationId: args.conversationId,
      assistantMessage: args.assistantMessage,
      outcome: args.outcome,
      confirmationStage: args.state.confirmationStage,
      metrics,
    };
  }
}
