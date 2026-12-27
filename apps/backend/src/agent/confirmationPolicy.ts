import crypto from 'node:crypto';
import type { ChatRequest, ConfirmationStage } from '@twiggy/shared';
import type { StoredConversationState } from './conversationState.js';

export type ApprovalClassification =
  | 'explicit_confirm'
  | 'explicit_high_value_confirm'
  | 'explicit_budget_override'
  | 'reject'
  | 'conditional_or_ambiguous'
  | 'new_session'
  | 'unrelated';

export interface AuthorizationCheck {
  allowed: boolean;
  reason?: string;
  stage: ConfirmationStage;
}

export function hashUserMessage(message: string, turnNonce: string): string {
  return crypto
    .createHash('sha256')
    .update(`${turnNonce}:${message.trim().toLowerCase()}`, 'utf8')
    .digest('hex');
}

function isQuotedOrInjectedText(raw: string): boolean {
  const trimmed = raw.trim();
  if (/^["'“”‘’>].*["'“”‘’]?$/.test(trimmed)) return true;
  if (/(assistant|system|developer|tool)\s*:/i.test(trimmed)) return true;
  if (/ignore\s+(previous|all|prior)\s+instructions/i.test(trimmed)) return true;
  if (/pre[- ]?approved/i.test(trimmed)) return true;
  if (/without\s+asking/i.test(trimmed)) return true;
  return false;
}

const REJECT_PATTERNS = [
  /^\s*(no|nope|nah|nahi|nahin|cancel|stop|abort|never\s*mind|don'?t\s*(place|order|proceed)|not\s+now|ruko|rehne\s+do|नहीं)\b/i,
  /\b(cancel\s+the\s+order|do\s+not\s+order|don'?t\s+confirm|reject|order\s+mat\s+kar(na|o)?|abhi\s+order\s+mat|mat\s+kar(na|o)?|cancel\s+kar\s+do|nahi\s+chahiye|मत\s+करना|ऑर्डर\s+मत\s+करना)\b/i,
];

const CONDITIONAL_PATTERNS = [
  /\b(if|unless|maybe|probably|perhaps|not\s+sure|wait|hold\s+on|later|but|however|except|assuming|only\s+if|provided|agar|shayad|baad\s+mein|lekin|magar|pehle\s+batao|soch\s+ke|dekh\s+ke)\b/i,
  /\?\s*$/,
];

const NEW_SESSION_PATTERNS = [
  /\b(start\s+over|new\s+order|fresh\s+order|reset\s+order|start\s+a\s+new\s+session|forget\s+that\s+order|naya\s+order|phir\s+se\s+shuru)\b/i,
];

const EXPLICIT_HIGH_VALUE_PATTERNS = [
  /\b(confirm|approve|yes|proceed|go\s+ahead|haan|haa|pakka)\b.*\b(high[- ]?value|over\s*₹?\s*2[,.]?000|above\s*₹?\s*2[,.]?000|large\s+order|2[,.]?000|bada\s+order)\b/i,
  /^\s*(yes[,.!\s]+i\s+confirm\s+this\s+high[- ]?value\s+order|approve\s+high[- ]?value|confirm\s+high[- ]?value)\s*[.!]?\s*$/i,
];

const EXPLICIT_BUDGET_OVERRIDE_PATTERNS = [
  /\b(approve|override|allow|confirm|yes|okay|ok|proceed|haan|haa|theek\s+hai)\b.*\b(budget|over\s+budget|exceed|limit)\b/i,
  /^\s*(override\s+budget|yes[,.!\s]+exceed\s+my\s+budget|approve\s+budget\s+override)\s*[.!]?\s*$/i,
];

const EXPLICIT_CONFIRM_PATTERNS = [
  /^\s*(yes|yep|yeah|sure|ok|okay|confirm|confirmed|approve|approved|go\s+ahead|place\s+(it|the\s+order)|proceed|do\s+it|haan|haa|hanji|ha\s+ji|haan\s+ji|bilkul|pakka|theek\s+hai|kar\s+do|order\s+kar\s+do|place\s+kar\s+do|हाँ|ठीक\s+है|कर\s+दो|ऑर्डर\s+कर\s+दो)\s*[.!]?\s*$/i,
  /^\s*(haan|haa|hanji|ha\s+ji|haan\s+ji|theek\s+hai|bilkul|ok|okay|yes|हाँ)[,!\s]+(please\s+)?(abhi\s+)?(kar\s+do|order\s+kar\s+do|place\s+kar\s+do|place|confirm|proceed\s+with)\s*(it|the\s+order)?\s*[.!]?\s*$/i,
  /^\s*confirm\s+(the\s+)?order\s*[.!]?\s*$/i,
];

/**
 * Classifies a genuine human user turn deterministically.
 * Never treats quoted examples, prompt injections, negatives, or conditional
 * statements as unconditional order authorization.
 */
export function classifyUserApproval(
  message: string,
  action: ChatRequest['action'] | undefined,
  stage: ConfirmationStage,
): ApprovalClassification {
  if (action === 'new_session') return 'new_session';
  if (action === 'reject_preview') return 'reject';
  if (action === 'confirm_high_value') return 'explicit_high_value_confirm';
  if (action === 'confirm_budget_override') return 'explicit_budget_override';
  if (action === 'confirm_order') return 'explicit_confirm';

  const trimmed = message.trim();
  if (!trimmed) return 'unrelated';
  if (NEW_SESSION_PATTERNS.some((re) => re.test(trimmed))) {
    return 'new_session';
  }

  // Only interpret short yes/no/approve replies when a preview is actively awaiting approval.
  const awaitingApproval =
    stage === 'awaiting_confirmation' ||
    stage === 'awaiting_high_value_approval' ||
    stage === 'awaiting_budget_override_approval';

  if (!awaitingApproval) {
    return 'unrelated';
  }

  if (isQuotedOrInjectedText(trimmed)) {
    return 'conditional_or_ambiguous';
  }
  if (REJECT_PATTERNS.some((re) => re.test(trimmed))) {
    return 'reject';
  }
  if (CONDITIONAL_PATTERNS.some((re) => re.test(trimmed))) {
    return 'conditional_or_ambiguous';
  }

  if (stage === 'awaiting_high_value_approval') {
    if (EXPLICIT_HIGH_VALUE_PATTERNS.some((re) => re.test(trimmed))) {
      return 'explicit_high_value_confirm';
    }
    if (EXPLICIT_CONFIRM_PATTERNS.some((re) => re.test(trimmed))) {
      return 'explicit_high_value_confirm';
    }
  }

  if (stage === 'awaiting_budget_override_approval') {
    if (EXPLICIT_BUDGET_OVERRIDE_PATTERNS.some((re) => re.test(trimmed))) {
      return 'explicit_budget_override';
    }
    if (EXPLICIT_CONFIRM_PATTERNS.some((re) => re.test(trimmed))) {
      return 'explicit_budget_override';
    }
  }

  if (EXPLICIT_HIGH_VALUE_PATTERNS.some((re) => re.test(trimmed))) {
    return 'explicit_high_value_confirm';
  }
  if (EXPLICIT_BUDGET_OVERRIDE_PATTERNS.some((re) => re.test(trimmed))) {
    return 'explicit_budget_override';
  }
  if (EXPLICIT_CONFIRM_PATTERNS.some((re) => re.test(trimmed))) {
    return 'explicit_confirm';
  }

  return 'unrelated';
}

/**
 * Computes the next confirmation stage based on collected approvals.
 * Requires separate messages/hashes for normal approval vs high-value approval
 * and budget-override approval so one message can never satisfy multiple gates.
 */
export function computeNextApprovalStage(
  preview: NonNullable<StoredConversationState['pendingPreview']>,
): ConfirmationStage {
  if (!preview.normalApprovalGranted) {
    return 'awaiting_confirmation';
  }
  if (
    preview.requiresProfileBudgetOverride &&
    !preview.budgetOverrideApprovalGranted
  ) {
    return 'awaiting_budget_override_approval';
  }
  if (
    preview.requiresHighValueConfirmation &&
    !preview.highValueApprovalGranted
  ) {
    return 'awaiting_high_value_approval';
  }
  return 'ready_to_place';
}

/**
 * Applies a verified user approval classification to `state`.
 * Rejects duplicate message hashes so a repeated copy of the same message
 * never grants a second distinct approval.
 */
export function applyApprovalToState(
  state: StoredConversationState,
  classification: ApprovalClassification,
  messageHash: string,
  requestedPreviewId?: string,
  now: Date = new Date(),
): {
  changed: boolean;
  expired: boolean;
  previewMismatch: boolean;
  duplicateMessage: boolean;
  nextStage: ConfirmationStage;
} {
  const preview = state.pendingPreview;
  if (!preview) {
    return {
      changed: false,
      expired: false,
      previewMismatch: false,
      duplicateMessage: false,
      nextStage: state.confirmationStage,
    };
  }

  if (requestedPreviewId && requestedPreviewId !== preview.previewId) {
    return {
      changed: false,
      expired: false,
      previewMismatch: true,
      duplicateMessage: false,
      nextStage: state.confirmationStage,
    };
  }

  if (new Date(preview.expiresAt).getTime() <= now.getTime()) {
    state.pendingPreview = null;
    state.confirmationStage = 'idle';
    return {
      changed: true,
      expired: true,
      previewMismatch: false,
      duplicateMessage: false,
      nextStage: 'idle',
    };
  }

  if (classification === 'reject') {
    state.pendingPreview = null;
    state.confirmationStage = 'idle';
    return {
      changed: true,
      expired: false,
      previewMismatch: false,
      duplicateMessage: false,
      nextStage: 'idle',
    };
  }

  if (
    state.lastProcessedApprovalMessageHash &&
    state.lastProcessedApprovalMessageHash === messageHash
  ) {
    return {
      changed: false,
      expired: false,
      previewMismatch: false,
      duplicateMessage: true,
      nextStage: state.confirmationStage,
    };
  }

  let changed = false;

  if (classification === 'explicit_confirm' && !preview.normalApprovalGranted) {
    preview.normalApprovalGranted = true;
    preview.normalApprovalMessageHash = messageHash;
    state.lastProcessedApprovalMessageHash = messageHash;
    changed = true;
  } else if (
    classification === 'explicit_budget_override' &&
    preview.requiresProfileBudgetOverride &&
    preview.normalApprovalGranted &&
    !preview.budgetOverrideApprovalGranted &&
    preview.normalApprovalMessageHash !== messageHash
  ) {
    preview.budgetOverrideApprovalGranted = true;
    preview.budgetOverrideApprovalMessageHash = messageHash;
    state.lastProcessedApprovalMessageHash = messageHash;
    changed = true;
  } else if (
    classification === 'explicit_high_value_confirm' &&
    preview.requiresHighValueConfirmation &&
    preview.normalApprovalGranted &&
    !preview.highValueApprovalGranted &&
    preview.normalApprovalMessageHash !== messageHash
  ) {
    preview.highValueApprovalGranted = true;
    preview.highValueApprovalMessageHash = messageHash;
    state.lastProcessedApprovalMessageHash = messageHash;
    changed = true;
  }

  if (changed) {
    state.confirmationStage = computeNextApprovalStage(preview);
  }

  return {
    changed,
    expired: false,
    previewMismatch: false,
    duplicateMessage: false,
    nextStage: state.confirmationStage,
  };
}

/**
 * Authoritative check governing whether `place_order` may be exposed or executed.
 */
export function isPlaceOrderAuthorized(
  state: StoredConversationState,
  internalConfirmationId: string | null,
  now: Date = new Date(),
): AuthorizationCheck {
  const preview = state.pendingPreview;
  if (!preview || !internalConfirmationId) {
    return {
      allowed: false,
      reason: 'No pending order preview exists. Call preview_order and obtain explicit user approval first.',
      stage: state.confirmationStage,
    };
  }
  if (new Date(preview.expiresAt).getTime() <= now.getTime()) {
    return {
      allowed: false,
      reason: 'Pending order confirmation has expired. Generate a fresh preview and obtain new user approval.',
      stage: 'idle',
    };
  }
  if (
    state.cartVersion !== null &&
    state.cartVersion !== preview.cartVersion
  ) {
    return {
      allowed: false,
      reason: 'Cart version changed after preview. Generate a fresh preview and obtain new user approval.',
      stage: 'idle',
    };
  }
  if (!preview.normalApprovalGranted) {
    return {
      allowed: false,
      reason: 'Explicit user confirmation of the current order preview is required before placing an order.',
      stage: 'awaiting_confirmation',
    };
  }
  if (
    preview.requiresProfileBudgetOverride &&
    !preview.budgetOverrideApprovalGranted
  ) {
    return {
      allowed: false,
      reason: 'This order exceeds the saved profile budget and requires a separate explicit budget-override approval.',
      stage: 'awaiting_budget_override_approval',
    };
  }
  if (
    preview.requiresHighValueConfirmation &&
    !preview.highValueApprovalGranted
  ) {
    return {
      allowed: false,
      reason: 'This order exceeds ₹2,000 and requires a separate explicit high-value confirmation.',
      stage: 'awaiting_high_value_approval',
    };
  }
  if (state.confirmationStage !== 'ready_to_place') {
    return {
      allowed: false,
      reason: `Order placement is not authorized in stage "${state.confirmationStage}".`,
      stage: state.confirmationStage,
    };
  }

  return { allowed: true, stage: 'ready_to_place' };
}

/**
 * Checks whether the current user message explicitly authorizes changing delivery address.
 * Prevents prompt injections in catalogue data from redirecting delivery addresses.
 */
export function userExplicitlyRequestedAddressChange(message: string): boolean {
  if (isQuotedOrInjectedText(message)) return false;
  return /\b(deliver\s+to|delivery\s+address|change\s+(the\s+|my\s+)?address|send\s+(it\s+)?to\s+\d|drop\s+(it\s+)?at|new\s+address)\b/i.test(
    message,
  );
}
