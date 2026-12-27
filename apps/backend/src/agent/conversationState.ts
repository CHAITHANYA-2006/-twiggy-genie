import {
  type ConfirmationStage,
  type Diet,
  type SanitizedConversationState,
  type SanitizedPendingPreview,
} from '@twiggy/shared';

export interface StoredPendingPreview {
  previewId: string;
  expiresAt: string;
  cartVersion: number;
  restaurantId: string;
  restaurantName: string;
  totalPaise: number;
  totalRupees: number;
  etaMinutes: number;
  deliveryAddress: string;
  items: Array<{
    dishId: string;
    dishName: string;
    quantity: number;
    unitPriceRupees: number;
    lineTotalRupees: number;
  }>;
  strictBudgetRupees: number | null;
  maxEtaMinutes: number | null;
  effectiveAllergens: string[];
  requiresHighValueConfirmation: boolean;
  requiresProfileBudgetOverride: boolean;
  normalApprovalGranted: boolean;
  normalApprovalMessageHash: string | null;
  highValueApprovalGranted: boolean;
  highValueApprovalMessageHash: string | null;
  budgetOverrideApprovalGranted: boolean;
  budgetOverrideApprovalMessageHash: string | null;
}

export interface StoredConversationState {
  goal: string | null;
  sessionNumber: number;
  confirmationStage: ConfirmationStage;
  activeConstraints: {
    extraAllergens: string[];
    strictDiet: Diet | null;
    maxBudgetRupees: number | null;
    maxEtaMinutes: number | null;
    jainOnly: boolean;
  };
  flexiblePreferences: {
    cuisine: string | null;
    minRating: number | null;
    minSpiceLevel: number | null;
    maxSpiceLevel: number | null;
    requestedQuantity: number | null;
  };
  selectedRestaurantId: string | null;
  selectedDishIds: string[];
  recentRecommendations: Array<{
    restaurantId: string;
    restaurantName: string;
    dishId: string;
    dishName: string;
    priceRupees: number;
    etaMinutes: number;
  }>;
  cartVersion: number | null;
  pendingClarification: string | null;
  pendingPreview: StoredPendingPreview | null;
  recentOrderIds: string[];
  /** Tracks processed approval message hashes so one message can never count twice. */
  lastProcessedApprovalMessageHash: string | null;
}

export function createInitialConversationState(
  sessionNumber = 1,
): StoredConversationState {
  return {
    goal: null,
    sessionNumber,
    confirmationStage: 'idle',
    activeConstraints: {
      extraAllergens: [],
      strictDiet: null,
      maxBudgetRupees: null,
      maxEtaMinutes: null,
      jainOnly: false,
    },
    flexiblePreferences: {
      cuisine: null,
      minRating: null,
      minSpiceLevel: null,
      maxSpiceLevel: null,
      requestedQuantity: null,
    },
    selectedRestaurantId: null,
    selectedDishIds: [],
    recentRecommendations: [],
    cartVersion: null,
    pendingClarification: null,
    pendingPreview: null,
    recentOrderIds: [],
    lastProcessedApprovalMessageHash: null,
  };
}

export function normalizeStoredState(
  raw: Record<string, unknown> | null | undefined,
  sessionNumber = 1,
): StoredConversationState {
  if (!raw || typeof raw !== 'object') {
    return createInitialConversationState(sessionNumber);
  }
  const ac = (raw.activeConstraints as Partial<StoredConversationState['activeConstraints']>) ?? {};
  const fp = (raw.flexiblePreferences as Partial<StoredConversationState['flexiblePreferences']>) ?? {};

  return {
    goal: typeof raw.goal === 'string' ? raw.goal : null,
    sessionNumber:
      typeof raw.sessionNumber === 'number' ? raw.sessionNumber : sessionNumber,
    confirmationStage:
      typeof raw.confirmationStage === 'string'
        ? (raw.confirmationStage as ConfirmationStage)
        : 'idle',
    activeConstraints: {
      extraAllergens: Array.isArray(ac.extraAllergens) ? ac.extraAllergens : [],
      strictDiet: ac.strictDiet ?? null,
      maxBudgetRupees:
        typeof ac.maxBudgetRupees === 'number' ? ac.maxBudgetRupees : null,
      maxEtaMinutes:
        typeof ac.maxEtaMinutes === 'number' ? ac.maxEtaMinutes : null,
      jainOnly: Boolean(ac.jainOnly),
    },
    flexiblePreferences: {
      cuisine: typeof fp.cuisine === 'string' ? fp.cuisine : null,
      minRating: typeof fp.minRating === 'number' ? fp.minRating : null,
      minSpiceLevel: typeof fp.minSpiceLevel === 'number' ? fp.minSpiceLevel : null,
      maxSpiceLevel: typeof fp.maxSpiceLevel === 'number' ? fp.maxSpiceLevel : null,
      requestedQuantity:
        typeof fp.requestedQuantity === 'number' ? fp.requestedQuantity : null,
    },
    selectedRestaurantId:
      typeof raw.selectedRestaurantId === 'string' ? raw.selectedRestaurantId : null,
    selectedDishIds: Array.isArray(raw.selectedDishIds)
      ? raw.selectedDishIds.filter((x): x is string => typeof x === 'string')
      : [],
    recentRecommendations: Array.isArray(raw.recentRecommendations)
      ? raw.recentRecommendations.slice(0, 10)
      : [],
    cartVersion: typeof raw.cartVersion === 'number' ? raw.cartVersion : null,
    pendingClarification:
      typeof raw.pendingClarification === 'string' ? raw.pendingClarification : null,
    pendingPreview:
      raw.pendingPreview && typeof raw.pendingPreview === 'object'
        ? (raw.pendingPreview as StoredPendingPreview)
        : null,
    recentOrderIds: Array.isArray(raw.recentOrderIds)
      ? raw.recentOrderIds.filter((x): x is string => typeof x === 'string').slice(0, 10)
      : [],
    lastProcessedApprovalMessageHash:
      typeof raw.lastProcessedApprovalMessageHash === 'string'
        ? raw.lastProcessedApprovalMessageHash
        : null,
  };
}

export function clearPendingPreviewState(state: StoredConversationState): void {
  state.pendingPreview = null;
  if (
    state.confirmationStage === 'awaiting_confirmation' ||
    state.confirmationStage === 'awaiting_high_value_approval' ||
    state.confirmationStage === 'awaiting_budget_override_approval' ||
    state.confirmationStage === 'ready_to_place'
  ) {
    state.confirmationStage = 'idle';
  }
}

export function sanitizeConversationState(
  state: StoredConversationState,
): SanitizedConversationState {
  let pendingPreview: SanitizedPendingPreview | null = null;
  if (state.pendingPreview) {
    pendingPreview = {
      previewId: state.pendingPreview.previewId,
      expiresAt: state.pendingPreview.expiresAt,
      cartVersion: state.pendingPreview.cartVersion,
      restaurantId: state.pendingPreview.restaurantId,
      restaurantName: state.pendingPreview.restaurantName,
      totalPaise: state.pendingPreview.totalPaise,
      totalRupees: state.pendingPreview.totalRupees,
      etaMinutes: state.pendingPreview.etaMinutes,
      deliveryAddress: state.pendingPreview.deliveryAddress,
      items: state.pendingPreview.items,
      strictBudgetRupees: state.pendingPreview.strictBudgetRupees,
      maxEtaMinutes: state.pendingPreview.maxEtaMinutes,
      effectiveAllergens: state.pendingPreview.effectiveAllergens,
      requiresHighValueConfirmation:
        state.pendingPreview.requiresHighValueConfirmation,
      requiresProfileBudgetOverride:
        state.pendingPreview.requiresProfileBudgetOverride,
      normalApprovalGranted: state.pendingPreview.normalApprovalGranted,
      highValueApprovalGranted: state.pendingPreview.highValueApprovalGranted,
      budgetOverrideApprovalGranted:
        state.pendingPreview.budgetOverrideApprovalGranted,
    };
  }

  return {
    goal: state.goal,
    sessionNumber: state.sessionNumber,
    confirmationStage: state.confirmationStage,
    activeConstraints: { ...state.activeConstraints },
    flexiblePreferences: { ...state.flexiblePreferences },
    selectedRestaurantId: state.selectedRestaurantId,
    selectedDishIds: [...state.selectedDishIds],
    recentRecommendations: [...state.recentRecommendations],
    cartVersion: state.cartVersion,
    pendingClarification: state.pendingClarification,
    pendingPreview,
    recentOrderIds: [...state.recentOrderIds],
  };
}

/**
 * Compact state summary embedded in model context.
 * Strictly omits confirmation tokens and internal message hashes.
 */
export function buildModelStateSummary(state: StoredConversationState): string {
  const safe = sanitizeConversationState(state);
  return JSON.stringify({
    session: safe.sessionNumber,
    confirmation_stage: safe.confirmationStage,
    active_constraints: safe.activeConstraints,
    flexible_preferences: safe.flexiblePreferences,
    selected_restaurant_id: safe.selectedRestaurantId,
    recent_recommendations: safe.recentRecommendations.slice(0, 6),
    cart_version: safe.cartVersion,
    pending_preview: safe.pendingPreview
      ? {
          preview_id: safe.pendingPreview.previewId,
          restaurant: `${safe.pendingPreview.restaurantName} (${safe.pendingPreview.restaurantId})`,
          total_rupees: safe.pendingPreview.totalRupees,
          eta_minutes: safe.pendingPreview.etaMinutes,
          expires_at: safe.pendingPreview.expiresAt,
          requires_high_value_confirmation:
            safe.pendingPreview.requiresHighValueConfirmation,
          requires_profile_budget_override:
            safe.pendingPreview.requiresProfileBudgetOverride,
          normal_approval_granted: safe.pendingPreview.normalApprovalGranted,
          high_value_approval_granted:
            safe.pendingPreview.highValueApprovalGranted,
          budget_override_approval_granted:
            safe.pendingPreview.budgetOverrideApprovalGranted,
        }
      : null,
    recent_order_ids: safe.recentOrderIds.slice(0, 5),
  });
}
