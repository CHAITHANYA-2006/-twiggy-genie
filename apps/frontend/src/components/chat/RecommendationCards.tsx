import type { RecommendationCard } from '@twiggy/shared';
import { Clock, Flame, Plus, Star } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { formatInr, spiceLabel } from '@/lib/format';
import { cn } from '@/lib/utils';

interface RecommendationCardsProps {
  items: RecommendationCard[];
  onAddDish: (item: RecommendationCard) => void;
  disabled?: boolean;
}

function DietIndicator({
  vegType,
  jainFriendly,
}: {
  vegType: RecommendationCard['vegType'];
  jainFriendly: boolean;
}) {
  const color =
    vegType === 'veg'
      ? 'border-emerald-600 text-emerald-600'
      : vegType === 'egg'
        ? 'border-amber-600 text-amber-600'
        : 'border-red-600 text-red-600';
  const dot =
    vegType === 'veg'
      ? 'bg-emerald-600'
      : vegType === 'egg'
        ? 'bg-amber-600'
        : 'bg-red-600';
  const label = jainFriendly
    ? 'Jain'
    : vegType === 'veg'
      ? 'Veg'
      : vegType === 'egg'
        ? 'Egg'
        : 'Non-veg';

  return (
    <span className="inline-flex items-center gap-1 text-[10px] font-medium text-stone-600">
      <span
        className={cn(
          'flex h-3 w-3 items-center justify-center rounded-[2px] border',
          color,
        )}
        aria-hidden="true"
      >
        <span className={cn('h-1.5 w-1.5 rounded-full', dot)} />
      </span>
      {label}
    </span>
  );
}

export function RecommendationCards({
  items,
  onAddDish,
  disabled,
}: RecommendationCardsProps) {
  if (items.length === 0) return null;

  return (
    <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
      {items.map((item) => (
        <div
          key={`${item.restaurantId}-${item.dishId}`}
          className="flex flex-col justify-between rounded-xl border border-stone-200 bg-white p-3.5 shadow-xs transition-colors hover:border-orange-200"
        >
          <div>
            <div className="flex items-start justify-between gap-2">
              <DietIndicator
                vegType={item.vegType}
                jainFriendly={item.jainFriendly}
              />
              <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-stone-700">
                <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
                {item.rating.toFixed(1)}
              </span>
            </div>

            <p className="mt-1.5 text-sm font-semibold leading-snug text-stone-900">
              {item.dishName}
            </p>
            <p className="mt-0.5 text-xs text-stone-500">{item.restaurantName}</p>

            <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-stone-600">
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3 w-3 text-stone-400" />
                {item.etaMinutes} min
              </span>
              {item.spiceLevel > 0 && (
                <span className="inline-flex items-center gap-0.5">
                  <Flame className="h-3 w-3 text-orange-500" />
                  {spiceLabel(item.spiceLevel)}
                </span>
              )}
            </div>

            {item.allergens.length > 0 && (
              <p className="mt-1.5 text-[10px] text-amber-700">
                Contains: {item.allergens.map((a) => a.replace('_', ' ')).join(', ')}
              </p>
            )}
          </div>

          <div className="mt-3 flex items-center justify-between border-t border-stone-100 pt-2.5">
            <span className="text-sm font-bold text-stone-900">
              {formatInr(item.priceRupees)}
            </span>
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => onAddDish(item)}
              className="h-7 border-orange-200 bg-orange-50/60 px-2.5 text-orange-700 hover:bg-orange-100"
            >
              <Plus className="h-3 w-3" />
              Add
            </Button>
          </div>
        </div>
      ))}
    </div>
  );
}
