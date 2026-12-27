import { MCP_TOOL_NAMES, normalizeAllergens, type McpToolName } from '@twiggy/shared';
import {
  isPlaceOrderAuthorized,
  userExplicitlyRequestedAddressChange,
} from './confirmationPolicy.js';
import type { StoredConversationState } from './conversationState.js';
import { pickStricterDiet } from '../services/guardrailService.js';

const ALLOWED_TOOL_SET = new Set<string>(MCP_TOOL_NAMES);

const FORBIDDEN_ARG_KEYS = new Set([
  'user_id',
  'userid',
  'role',
  'is_admin',
  'isadmin',
  'token',
  'authorization',
  'bearer',
  'api_key',
  'apikey',
]);

export interface PolicyGateContext {
  userMessage: string;
  state: StoredConversationState;
  internalConfirmationId: string | null;
  profileDiet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
  profileAllergens: string[];
  seenCallSignatures: Set<string>;
  now?: Date;
}

export type PolicyGateDecision =
  | {
      allowed: true;
      toolName: McpToolName;
      sanitizedArgs: Record<string, unknown>;
      callSignature: string;
    }
  | {
      allowed: false;
      code: 'POLICY_BLOCKED' | 'LIMIT_EXCEEDED' | 'VALIDATION_ERROR';
      message: string;
    };

function stripForbiddenKeys(args: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (FORBIDDEN_ARG_KEYS.has(k.toLowerCase())) continue;
    clean[k] = v;
  }
  return clean;
}

/**
 * Deterministic policy gate executed BETWEEN every LLM-proposed tool call
 * and actual MCP execution. Treats all LLM arguments as untrusted proposals.
 */
export function evaluateToolCallPolicy(
  rawToolName: string,
  rawArgs: unknown,
  ctx: PolicyGateContext,
): PolicyGateDecision {
  if (!ALLOWED_TOOL_SET.has(rawToolName)) {
    return {
      allowed: false,
      code: 'POLICY_BLOCKED',
      message: `Tool "${rawToolName}" is not permitted.`,
    };
  }

  const toolName = rawToolName as McpToolName;
  if (rawArgs !== undefined && (typeof rawArgs !== 'object' || rawArgs === null || Array.isArray(rawArgs))) {
    return {
      allowed: false,
      code: 'VALIDATION_ERROR',
      message: `Tool "${toolName}" arguments must be a JSON object.`,
    };
  }

  const args = stripForbiddenKeys((rawArgs ?? {}) as Record<string, unknown>);
  const active = ctx.state.activeConstraints;

  // -------------------------------------------------------------------------
  // Hard constraint injection & protection (LLM can never drop saved/active constraints)
  // -------------------------------------------------------------------------
  if (toolName === 'search_restaurants' || toolName === 'get_menu') {
    const reqAllergens = Array.isArray(args.exclude_allergens)
      ? args.exclude_allergens.filter((x): x is string => typeof x === 'string')
      : [];
    const mergedAllergens = normalizeAllergens([
      ...ctx.profileAllergens,
      ...active.extraAllergens,
      ...reqAllergens,
    ]);
    if (mergedAllergens.length > 0) {
      args.exclude_allergens = mergedAllergens;
      delete args.excludeAllergens;
    }

    if (toolName === 'search_restaurants') {
      const requestedDiet =
        typeof args.diet === 'string'
          ? (args.diet as 'veg' | 'jain' | 'eggetarian' | 'nonveg')
          : undefined;
      const stricterDiet = pickStricterDiet(
        ctx.profileDiet,
        active.strictDiet,
        active.jainOnly ? 'jain' : undefined,
        requestedDiet,
      );
      args.diet = stricterDiet;
      if (active.jainOnly || stricterDiet === 'jain') {
        args.jain_only = true;
        delete args.jainOnly;
      }

      if (active.maxBudgetRupees !== null) {
        const reqBudget =
          typeof args.max_budget === 'number'
            ? args.max_budget
            : typeof args.maxBudget === 'number'
              ? args.maxBudget
              : undefined;
        args.max_budget =
          reqBudget !== undefined
            ? Math.min(reqBudget, active.maxBudgetRupees)
            : active.maxBudgetRupees;
        delete args.maxBudget;
      }

      if (active.maxEtaMinutes !== null) {
        const reqEta =
          typeof args.max_eta_minutes === 'number'
            ? args.max_eta_minutes
            : typeof args.maxEtaMinutes === 'number'
              ? args.maxEtaMinutes
              : undefined;
        args.max_eta_minutes =
          reqEta !== undefined
            ? Math.min(reqEta, active.maxEtaMinutes)
            : active.maxEtaMinutes;
        delete args.maxEtaMinutes;
      }
    } else if (active.jainOnly) {
      args.jain_only = true;
      delete args.jainOnly;
    }
  }

  if (toolName === 'add_to_cart') {
    const reqExtra = Array.isArray(args.extra_allergens)
      ? args.extra_allergens.filter((x): x is string => typeof x === 'string')
      : Array.isArray(args.extraAllergens)
        ? args.extraAllergens.filter((x): x is string => typeof x === 'string')
        : [];
    const mergedExtra = normalizeAllergens([
      ...active.extraAllergens,
      ...reqExtra,
    ]);
    if (mergedExtra.length > 0) {
      args.extra_allergens = mergedExtra;
      delete args.extraAllergens;
    }

    if (active.maxBudgetRupees !== null) {
      const reqBudget =
        typeof args.max_budget === 'number'
          ? args.max_budget
          : typeof args.maxBudget === 'number'
            ? args.maxBudget
            : undefined;
      args.max_budget =
        reqBudget !== undefined
          ? Math.min(reqBudget, active.maxBudgetRupees)
          : active.maxBudgetRupees;
      delete args.maxBudget;
    }

    if (active.maxEtaMinutes !== null) {
      const reqEta =
        typeof args.max_eta_minutes === 'number'
          ? args.max_eta_minutes
          : typeof args.maxEtaMinutes === 'number'
            ? args.maxEtaMinutes
            : undefined;
      args.max_eta_minutes =
        reqEta !== undefined
          ? Math.min(reqEta, active.maxEtaMinutes)
          : active.maxEtaMinutes;
      delete args.maxEtaMinutes;
    }

    if (active.strictDiet) {
      const reqDiet =
        typeof args.strict_diet === 'string'
          ? (args.strict_diet as 'veg' | 'jain' | 'eggetarian' | 'nonveg')
          : typeof args.strictDiet === 'string'
            ? (args.strictDiet as 'veg' | 'jain' | 'eggetarian' | 'nonveg')
            : undefined;
      args.strict_diet = pickStricterDiet(ctx.profileDiet, active.strictDiet, reqDiet);
      delete args.strictDiet;
    }

    if (active.jainOnly) {
      args.jain_only = true;
      delete args.jainOnly;
    }
  }

  // -------------------------------------------------------------------------
  // Delivery address change protection (blocks prompt-injection redirection!)
  // -------------------------------------------------------------------------
  if (toolName === 'preview_order') {
    const wantsAddressChange =
      args.delivery_address !== undefined ||
      args.deliveryAddress !== undefined ||
      args.lat !== undefined ||
      args.lng !== undefined;
    if (wantsAddressChange && !userExplicitlyRequestedAddressChange(ctx.userMessage)) {
      return {
        allowed: false,
        code: 'POLICY_BLOCKED',
        message:
          'Changing the delivery address requires an explicit user request in the current message.',
      };
    }

    if (active.maxBudgetRupees !== null) {
      const reqBudget =
        typeof args.max_budget === 'number'
          ? args.max_budget
          : typeof args.maxBudget === 'number'
            ? args.maxBudget
            : undefined;
      args.max_budget =
        reqBudget !== undefined
          ? Math.min(reqBudget, active.maxBudgetRupees)
          : active.maxBudgetRupees;
      delete args.maxBudget;
    }
    if (active.maxEtaMinutes !== null) {
      const reqEta =
        typeof args.max_eta_minutes === 'number'
          ? args.max_eta_minutes
          : typeof args.maxEtaMinutes === 'number'
            ? args.maxEtaMinutes
            : undefined;
      args.max_eta_minutes =
        reqEta !== undefined
          ? Math.min(reqEta, active.maxEtaMinutes)
          : active.maxEtaMinutes;
      delete args.maxEtaMinutes;
    }
    if (active.extraAllergens.length > 0) {
      const reqExtra = Array.isArray(args.extra_allergens)
        ? args.extra_allergens.filter((x): x is string => typeof x === 'string')
        : [];
      args.extra_allergens = normalizeAllergens([
        ...active.extraAllergens,
        ...reqExtra,
      ]);
      delete args.extraAllergens;
    }
  }

  // -------------------------------------------------------------------------
  // Strict order authorization gate: NEVER trust LLM-supplied confirmation or approval flags!
  // -------------------------------------------------------------------------
  if (toolName === 'place_order') {
    const authCheck = isPlaceOrderAuthorized(
      ctx.state,
      ctx.internalConfirmationId,
      ctx.now,
    );
    if (!authCheck.allowed) {
      return {
        allowed: false,
        code: 'POLICY_BLOCKED',
        message: authCheck.reason ?? 'Order placement is not authorized yet.',
      };
    }

    const preview = ctx.state.pendingPreview!;
    // Overwrite all authorization fields strictly from verified server-side state.
    delete args.confirmationId;
    delete args.confirmHighValue;
    delete args.allowProfileBudgetOverride;
    args.confirmation_id = ctx.internalConfirmationId;
    args.confirm_high_value = Boolean(
      preview.requiresHighValueConfirmation && preview.highValueApprovalGranted,
    );
    args.allow_profile_budget_override = Boolean(
      preview.requiresProfileBudgetOverride && preview.budgetOverrideApprovalGranted,
    );
  }

  // Anti-loop duplicate call detection (never block explicit place_order retries checked above).
  const callSignature = `${toolName}:${JSON.stringify(
    Object.keys(args)
      .sort()
      .reduce<Record<string, unknown>>((acc, k) => {
        if (k !== 'confirmation_id') acc[k] = args[k];
        return acc;
      }, {}),
  )}`;

  if (toolName !== 'view_cart' && ctx.seenCallSignatures.has(callSignature)) {
    return {
      allowed: false,
      code: 'LIMIT_EXCEEDED',
      message: `Duplicate tool call "${toolName}" with identical arguments was blocked to prevent a loop.`,
    };
  }
  ctx.seenCallSignatures.add(callSignature);

  return {
    allowed: true,
    toolName,
    sanitizedArgs: args,
    callSignature,
  };
}
