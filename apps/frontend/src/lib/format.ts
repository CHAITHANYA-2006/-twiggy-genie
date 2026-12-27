import type { Diet, OrderStatus } from '@twiggy/shared';

export function formatInr(rupees: number): string {
  if (!Number.isFinite(rupees)) return '₹0';
  return Number.isInteger(rupees) ? `₹${rupees.toLocaleString('en-IN')}` : `₹${rupees.toFixed(2)}`;
}

export function formatRelativeTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)}h ago`;
  return date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const DIET_LABELS: Record<Diet, string> = {
  veg: 'Vegetarian',
  jain: 'Jain',
  eggetarian: 'Eggetarian',
  nonveg: 'Non-vegetarian',
};

export const TOOL_LABELS: Record<string, string> = {
  search_restaurants: 'Finding suitable restaurants',
  get_menu: 'Exploring menu',
  add_to_cart: 'Updating your cart',
  view_cart: 'Reviewing your cart',
  preview_order: 'Preparing order summary',
  place_order: 'Placing your order',
  track_order: 'Tracking your delivery',
  cancel_order: 'Cancelling order',
};

export function spiceLabel(level: number): string {
  if (level <= 0) return 'No spice';
  if (level === 1) return 'Mild';
  if (level === 2) return 'Light spice';
  if (level === 3) return 'Medium';
  if (level === 4) return 'Spicy';
  return 'Extra spicy';
}

export const ORDER_STATUS_META: Record<
  OrderStatus,
  { label: string; badgeClass: string; stepIndex: number }
> = {
  PLACED: { label: 'Order Placed', badgeClass: 'bg-orange-50 text-orange-700 border-orange-200', stepIndex: 0 },
  ACCEPTED: { label: 'Accepted', badgeClass: 'bg-amber-50 text-amber-700 border-amber-200', stepIndex: 1 },
  PREPARING: { label: 'Preparing', badgeClass: 'bg-sky-50 text-sky-700 border-sky-200', stepIndex: 2 },
  OUT_FOR_DELIVERY: { label: 'Out for Delivery', badgeClass: 'bg-indigo-50 text-indigo-700 border-indigo-200', stepIndex: 3 },
  DELIVERED: { label: 'Delivered', badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200', stepIndex: 4 },
  CANCELLED: { label: 'Cancelled', badgeClass: 'bg-stone-100 text-stone-600 border-stone-200', stepIndex: -1 },
};

export function isTerminalOrderStatus(status: OrderStatus): boolean {
  return status === 'DELIVERED' || status === 'CANCELLED';
}
