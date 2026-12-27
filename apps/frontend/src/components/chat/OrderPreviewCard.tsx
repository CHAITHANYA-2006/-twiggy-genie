import type { ConfirmationStage, SanitizedPendingPreview } from '@twiggy/shared';
import {
  AlertTriangle,
  Clock,
  MapPin,
  ReceiptText,
  ShieldCheck,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { formatInr } from '@/lib/format';

interface OrderPreviewCardProps {
  preview: SanitizedPendingPreview;
  stage: ConfirmationStage;
  currentCartVersion: number | null;
  busy: boolean;
  onAction: (
    action:
      | 'confirm_order'
      | 'confirm_high_value'
      | 'confirm_budget_override'
      | 'reject_preview',
    previewId: string,
  ) => void;
  onEditCart: () => void;
  onRequestFreshPreview: () => void;
}

export function OrderPreviewCard({
  preview,
  stage,
  currentCartVersion,
  busy,
  onAction,
  onEditCart,
  onRequestFreshPreview,
}: OrderPreviewCardProps) {
  const isExpired = new Date(preview.expiresAt).getTime() <= Date.now();
  const isStaleCart =
    currentCartVersion !== null && currentCartVersion !== preview.cartVersion;
  const isStale = isExpired || isStaleCart;

  const needsNormalApproval = !preview.normalApprovalGranted;
  const needsBudgetOverride =
    preview.normalApprovalGranted &&
    preview.requiresProfileBudgetOverride &&
    !preview.budgetOverrideApprovalGranted;
  const needsHighValueApproval =
    preview.normalApprovalGranted &&
    (!preview.requiresProfileBudgetOverride ||
      preview.budgetOverrideApprovalGranted) &&
    preview.requiresHighValueConfirmation &&
    !preview.highValueApprovalGranted;

  return (
    <div className="mt-3 rounded-xl border border-orange-200 bg-white p-4 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-stone-100 pb-3">
        <div>
          <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-orange-600">
            <ReceiptText className="h-3.5 w-3.5" />
            Order Preview
          </p>
          <p className="mt-0.5 text-sm font-bold text-stone-900">
            {preview.restaurantName}
          </p>
        </div>
        <div className="text-right">
          <p className="text-base font-bold text-stone-900">
            {formatInr(preview.totalRupees)}
          </p>
          <p className="flex items-center justify-end gap-1 text-[11px] text-stone-500">
            <Clock className="h-3 w-3" />
            Est. {preview.etaMinutes} min
          </p>
        </div>
      </div>

      {/* Items */}
      <div className="mt-3 space-y-1.5">
        {preview.items.map((item) => (
          <div
            key={item.dishId}
            className="flex items-center justify-between text-xs text-stone-700"
          >
            <span>
              <span className="font-semibold text-stone-900">{item.quantity}×</span>{' '}
              {item.dishName}
            </span>
            <span className="font-medium text-stone-900">
              {formatInr(item.lineTotalRupees)}
            </span>
          </div>
        ))}
      </div>

      {/* Delivery & safety summary */}
      <div className="mt-3 space-y-1.5 rounded-lg bg-stone-50 px-3 py-2 text-[11px] text-stone-600">
        <p className="flex items-start gap-1.5">
          <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-stone-400" />
          <span>{preview.deliveryAddress}</span>
        </p>
        <p className="flex items-start gap-1.5">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
          <span>
            Verified safe
            {preview.effectiveAllergens.length > 0
              ? ` · excludes ${preview.effectiveAllergens.join(', ')}`
              : ''}
            {preview.strictBudgetRupees !== null
              ? ` · budget ≤ ₹${preview.strictBudgetRupees}`
              : ''}
          </span>
        </p>
      </div>

      {/* Additional approval notices */}
      {preview.requiresProfileBudgetOverride && (
        <div className="mt-2.5 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Total ({formatInr(preview.totalRupees)}) exceeds your saved profile budget.
            {preview.budgetOverrideApprovalGranted
              ? ' Budget override approved.'
              : ' Separate explicit approval is required.'}
          </span>
        </div>
      )}

      {preview.requiresHighValueConfirmation && (
        <div className="mt-2.5 flex items-start gap-2 rounded-lg border border-orange-200 bg-orange-50 px-3 py-2 text-xs text-orange-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-orange-600" />
          <span>
            High-value order above ₹2,000 ({formatInr(preview.totalRupees)}).
            {preview.highValueApprovalGranted
              ? ' High-value approval granted.'
              : ' A separate second confirmation is required before placing.'}
          </span>
        </div>
      )}

      {isStale ? (
        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
          <p className="font-semibold">
            {isExpired
              ? 'This preview has expired.'
              : 'Your cart changed after this preview.'}
          </p>
          <p className="mt-0.5 text-amber-800">
            For your safety, please generate a fresh preview before confirming.
          </p>
          <Button
            size="sm"
            onClick={onRequestFreshPreview}
            disabled={busy}
            className="mt-2.5"
          >
            Generate fresh preview
          </Button>
        </div>
      ) : (
        <div className="mt-4 flex flex-wrap gap-2">
          {needsNormalApproval && (
            <Button
              onClick={() => onAction('confirm_order', preview.previewId)}
              disabled={busy}
              size="sm"
            >
              Confirm order · {formatInr(preview.totalRupees)}
            </Button>
          )}
          {needsBudgetOverride && (
            <Button
              onClick={() =>
                onAction('confirm_budget_override', preview.previewId)
              }
              disabled={busy}
              size="sm"
              className="bg-amber-600 hover:bg-amber-700"
            >
              Approve budget override
            </Button>
          )}
          {needsHighValueApproval && (
            <Button
              onClick={() =>
                onAction('confirm_high_value', preview.previewId)
              }
              disabled={busy}
              size="sm"
            >
              Confirm high-value order ({formatInr(preview.totalRupees)})
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={onEditCart}
          >
            Edit order
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => onAction('reject_preview', preview.previewId)}
            className="text-red-600 hover:bg-red-50 hover:text-red-700"
          >
            Reject
          </Button>
        </div>
      )}

      <p className="mt-2 text-[10px] text-stone-400">
        Stage: {stage.replace(/_/g, ' ')} · Simulated order, no real payment charged
      </p>
    </div>
  );
}
