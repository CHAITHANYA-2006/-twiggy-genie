export const ERROR_MESSAGE_MAP: Record<
  string,
  { title: string; description: string; recoverable: boolean }
> = {
  UNAUTHORIZED: {
    title: 'Session expired',
    description: 'Please sign in again to continue.',
    recoverable: false,
  },
  ALLERGEN_CONFLICT: {
    title: 'Allergen restriction',
    description: 'This dish contains an excluded allergen and cannot be added.',
    recoverable: true,
  },
  DIET_VIOLATION: {
    title: 'Dietary restriction',
    description: 'This dish does not match your active dietary preference.',
    recoverable: true,
  },
  BUDGET_EXCEEDED: {
    title: 'Budget exceeded',
    description: 'This order exceeds your active budget limit.',
    recoverable: true,
  },
  ETA_EXCEEDED: {
    title: 'Delivery time exceeded',
    description: 'Estimated delivery time is longer than your requested maximum.',
    recoverable: true,
  },
  RESTAURANT_CLOSED: {
    title: 'Restaurant closed',
    description: 'This restaurant is currently closed and cannot accept orders.',
    recoverable: true,
  },
  INVALID_QUANTITY: {
    title: 'Invalid quantity',
    description: 'Please choose a valid quantity between 1 and 50.',
    recoverable: true,
  },
  CART_RESTAURANT_CONFLICT: {
    title: 'Different restaurant',
    description: 'Your cart currently has items from another restaurant.',
    recoverable: true,
  },
  INVALID_CONFIRMATION: {
    title: 'Confirmation invalid',
    description: 'Please generate a fresh order preview before confirming.',
    recoverable: true,
  },
  CONFIRMATION_EXPIRED: {
    title: 'Preview expired',
    description: 'Your order preview expired. Request a new preview to proceed.',
    recoverable: true,
  },
  CART_CHANGED: {
    title: 'Cart updated',
    description: 'Your cart changed after preview. Please review a fresh preview.',
    recoverable: true,
  },
  HIGH_VALUE_CONFIRMATION_REQUIRED: {
    title: 'High-value confirmation needed',
    description: 'Orders above ₹2,000 require a separate explicit approval.',
    recoverable: true,
  },
  ORDER_NOT_FOUND: {
    title: 'Order not found',
    description: 'We could not find that order in your account.',
    recoverable: false,
  },
  CANCELLATION_NOT_ALLOWED: {
    title: 'Cancellation unavailable',
    description: 'Orders can only be cancelled before preparation begins.',
    recoverable: false,
  },
  PROVIDER_NOT_CONFIGURED: {
    title: 'AI model not configured',
    description: 'The backend Gemini API key is missing.',
    recoverable: false,
  },
  PROVIDER_ERROR: {
    title: 'AI service temporarily busy',
    description: 'Please wait a moment and try again.',
    recoverable: true,
  },
  PROVIDER_TIMEOUT: {
    title: 'AI request timed out',
    description: 'Genie took too long to respond. Please retry.',
    recoverable: true,
  },
  TOOL_TIMEOUT: {
    title: 'Tool timed out',
    description: 'A commerce step timed out. Check your cart before retrying.',
    recoverable: true,
  },
  RATE_LIMITED: {
    title: 'Too many requests',
    description: 'Please wait a few seconds before trying again.',
    recoverable: true,
  },
  NETWORK_ERROR: {
    title: 'Connection error',
    description: 'Unable to reach the Twiggy Genie backend. Make sure the server is running.',
    recoverable: true,
  },
};

export function formatFriendlyError(code: string | undefined, fallback?: string): {
  title: string;
  description: string;
  recoverable: boolean;
} {
  const mapped = code ? ERROR_MESSAGE_MAP[code] : undefined;
  if (mapped) {
    return {
      title: mapped.title,
      description: fallback && fallback.trim().length > 0 ? fallback : mapped.description,
      recoverable: mapped.recoverable,
    };
  }
  return {
    title: 'Something went wrong',
    description: fallback || 'An unexpected error occurred. Please try again.',
    recoverable: true,
  };
}
