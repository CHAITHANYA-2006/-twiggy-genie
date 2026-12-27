import type { CartView, OrderSummary } from '@twiggy/shared';
import {
  AlertTriangle,
  Clock,
  Minus,
  Plus,
  ShieldAlert,
  ShoppingBag,
  Trash2,
  Truck,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { formatInr, ORDER_STATUS_META } from '@/lib/format';

interface RightCartSidebarProps {
  cart: CartView | null;
  loading: boolean;
  mutating: boolean;
  activeOrder: OrderSummary | null;
  onUpdateQuantity: (dishId: string, quantity: number) => void;
  onRemoveItem: (dishId: string) => void;
  onClearCart: () => void;
  onRequestPreview: () => void;
  onTrackOrder: (orderId: string) => void;
  compactHeader?: boolean;
}

export function RightCartSidebar({
  cart,
  loading,
  mutating,
  activeOrder,
  onUpdateQuantity,
  onRemoveItem,
  onClearCart,
  onRequestPreview,
  onTrackOrder,
  compactHeader = false,
}: RightCartSidebarProps) {
  const hasItems = Boolean(cart && cart.items.length > 0);

  return (
    <div className="flex h-full flex-col bg-white">
      {!compactHeader && (
        <div className="flex items-center justify-between border-b border-stone-200 px-4 py-4">
          <div className="flex items-center gap-2">
            <ShoppingBag className="h-4 w-4 text-orange-600" />
            <h2 className="text-sm font-semibold text-stone-900">Your Cart</h2>
            {cart && cart.itemCount > 0 && (
              <span className="rounded-full bg-orange-100 px-2 py-0.5 text-xs font-semibold text-orange-700">
                {cart.itemCount}
              </span>
            )}
          </div>
          {hasItems && (
            <button
              type="button"
              onClick={onClearCart}
              disabled={mutating}
              className="text-xs font-medium text-stone-500 hover:text-red-600 disabled:opacity-50 cursor-pointer"
            >
              Clear
            </button>
          )}
        </div>
      )}

      {/* Active order quick tracker */}
      {activeOrder && (
        <div className="border-b border-stone-200 bg-orange-50/70 px-4 py-3">
          <button
            type="button"
            onClick={() => onTrackOrder(activeOrder.id)}
            className="flex w-full items-center justify-between gap-2 text-left cursor-pointer"
          >
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-xs font-semibold text-orange-900">
                <Truck className="h-3.5 w-3.5 text-orange-600" />
                {ORDER_STATUS_META[activeOrder.status].label}
              </p>
              <p className="mt-0.5 truncate text-[11px] text-orange-800/80">
                {activeOrder.orderNumber} · {activeOrder.restaurantName}
              </p>
            </div>
            <span className="shrink-0 text-[11px] font-semibold text-orange-700 underline-offset-2 hover:underline">
              Track
            </span>
          </button>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {loading ? (
          <p className="py-10 text-center text-xs text-stone-400">Loading cart…</p>
        ) : !hasItems ? (
          <div className="flex flex-col items-center justify-center py-14 text-center">
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-stone-100 text-stone-400">
              <ShoppingBag className="h-5 w-5" />
            </div>
            <p className="text-sm font-medium text-stone-700">Your cart is empty</p>
            <p className="mt-1 max-w-[200px] text-xs text-stone-400">
              Ask Genie for a recommendation or add dishes from search cards.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Restaurant info */}
            <div className="rounded-lg border border-stone-200 bg-stone-50 px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="truncate text-xs font-semibold text-stone-900">
                  {cart!.restaurantName}
                </p>
                <span className="text-[10px] font-medium text-stone-400">
                  {cart!.restaurantId}
                </span>
              </div>
              {cart!.eta && (
                <p className="mt-1 flex items-center gap-1 text-[11px] text-stone-600">
                  <Clock className="h-3 w-3 text-orange-600" />
                  Est. {cart!.eta.totalEtaMinutes} min ({cart!.eta.prepMinutes}m prep +{' '}
                  {cart!.eta.travelMinutes}m travel)
                </p>
              )}
            </div>

            {/* Warnings */}
            {cart!.safetyWarnings.length > 0 && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[11px] text-red-800">
                <p className="flex items-center gap-1.5 font-semibold">
                  <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                  Safety issue
                </p>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {cart!.safetyWarnings.map((w, idx) => (
                    <li key={idx}>{w}</li>
                  ))}
                </ul>
              </div>
            )}

            {cart!.availabilityWarnings.length > 0 && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800">
                {cart!.availabilityWarnings.map((w, idx) => (
                  <p key={idx} className="flex items-start gap-1.5">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{w}</span>
                  </p>
                ))}
              </div>
            )}

            {cart!.budgetWarnings.length > 0 && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800">
                {cart!.budgetWarnings.map((w, idx) => (
                  <p key={idx} className="flex items-start gap-1.5">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{w.message}</span>
                  </p>
                ))}
              </div>
            )}

            {cart!.requiresHighValueConfirmation && (
              <div className="rounded-lg border border-orange-200 bg-orange-50 px-3 py-2 text-[11px] text-orange-800">
                Orders above ₹2,000 require an extra high-value confirmation step.
              </div>
            )}

            {/* Items list */}
            <div className="space-y-3">
              {cart!.items.map((item) => (
                <div
                  key={item.dishId}
                  className="rounded-lg border border-stone-200 bg-white p-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-stone-900">
                        {item.dishName}
                      </p>
                      <p className="mt-0.5 text-[11px] text-stone-500">
                        {formatInr(item.unitPriceRupees)} each
                        {item.jainFriendly ? ' · Jain' : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onRemoveItem(item.dishId)}
                      disabled={mutating}
                      aria-label={`Remove ${item.dishName}`}
                      className="rounded p-1 text-stone-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-50 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="mt-2.5 flex items-center justify-between">
                    <div className="inline-flex items-center rounded-md border border-stone-200 bg-stone-50">
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateQuantity(item.dishId, Math.max(0, item.quantity - 1))
                        }
                        disabled={mutating}
                        aria-label={`Decrease quantity of ${item.dishName}`}
                        className="flex h-7 w-7 items-center justify-center text-stone-600 hover:bg-stone-100 disabled:opacity-50 cursor-pointer"
                      >
                        <Minus className="h-3 w-3" />
                      </button>
                      <span className="w-7 text-center text-xs font-semibold text-stone-900">
                        {item.quantity}
                      </span>
                      <button
                        type="button"
                        onClick={() => onUpdateQuantity(item.dishId, item.quantity + 1)}
                        disabled={mutating || item.quantity >= 50}
                        aria-label={`Increase quantity of ${item.dishName}`}
                        className="flex h-7 w-7 items-center justify-center text-stone-600 hover:bg-stone-100 disabled:opacity-50 cursor-pointer"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                    </div>
                    <span className="text-xs font-semibold text-stone-900">
                      {formatInr(item.lineTotalRupees)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Pricing summary + preview CTA */}
      {hasItems && (
        <div className="border-t border-stone-200 bg-stone-50/70 p-4">
          <div className="space-y-1.5 text-xs">
            <div className="flex justify-between text-stone-600">
              <span>Subtotal</span>
              <span>{formatInr(cart!.pricing.subtotalRupees)}</span>
            </div>
            <div className="flex justify-between text-stone-600">
              <span>Delivery fee</span>
              <span>{formatInr(cart!.pricing.deliveryFeeRupees)}</span>
            </div>
            <div className="flex justify-between text-stone-600">
              <span>Tax</span>
              <span>{formatInr(cart!.pricing.taxRupees)}</span>
            </div>
            <div className="flex justify-between border-t border-stone-200 pt-2 text-sm font-bold text-stone-900">
              <span>Total payable</span>
              <span>{formatInr(cart!.pricing.totalRupees)}</span>
            </div>
          </div>

          <Button
            onClick={onRequestPreview}
            disabled={mutating}
            className="mt-3 w-full"
            size="default"
          >
            Preview &amp; Confirm with Genie
          </Button>
          <p className="mt-2 text-center text-[10px] text-stone-400">
            Simulated order · Cart v{cart!.version}
          </p>
        </div>
      )}
    </div>
  );
}
