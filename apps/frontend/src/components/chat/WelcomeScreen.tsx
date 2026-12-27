import { CloudSun, Clock, Flame, History, Leaf, Sparkles, UtensilsCrossed } from 'lucide-react';
import type { ContextualRecsData } from '@/lib/api';

const STARTER_PROMPTS = [
  {
    text: 'Something spicy under ₹300',
    icon: Flame,
    hint: 'Spicy filter + budget',
  },
  {
    text: 'Find me a light Jain lunch',
    icon: Leaf,
    hint: 'Strict Jain-friendly',
  },
  {
    text: 'Vegetarian dinner without dairy',
    icon: UtensilsCrossed,
    hint: 'Veg + dairy-free',
  },
  {
    text: 'Chicken biryani for two',
    icon: UtensilsCrossed,
    hint: 'Quantity + dish search',
  },
  {
    text: 'Something sweet under ₹150',
    icon: Sparkles,
    hint: 'Dessert under ₹150',
  },
  {
    text: 'Find food that arrives within 30 minutes',
    icon: Clock,
    hint: 'Distance-based ETA',
  },
];

interface WelcomeScreenProps {
  onSelectPrompt: (prompt: string) => void;
  disabled?: boolean;
  contextualRecs?: ContextualRecsData | null;
}

export function WelcomeScreen({
  onSelectPrompt,
  disabled,
  contextualRecs,
}: WelcomeScreenProps) {
  const ctx = contextualRecs?.contextual;
  const prefs = contextualRecs?.preferences;

  return (
    <div className="mx-auto flex max-w-2xl flex-col items-center justify-center px-4 py-10 text-center sm:py-14">
      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-orange-600 text-white shadow-sm">
        <Sparkles className="h-6 w-6" />
      </div>
      <h2 className="text-2xl font-bold tracking-tight text-stone-900 sm:text-3xl">
        What are you craving today?
      </h2>
      <p className="mt-2 max-w-md text-sm text-stone-500">
        Tell Genie your mood, budget, spice level, or delivery window — in English, Hinglish, or voice. Every recommendation respects your saved profile over MCP.
      </p>

      {/* Time-of-day, verified weather (when available), and preference-memory chips */}
      {(ctx || (prefs && prefs.totalPastOrders > 0)) && (
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
          {ctx && (
            <button
              type="button"
              disabled={disabled}
              onClick={() =>
                onSelectPrompt(`Suggest something good for ${ctx.mealLabel.toLowerCase()} right now`)
              }
              className="inline-flex items-center gap-1.5 rounded-full border border-orange-200 bg-orange-50 px-3 py-1 text-xs font-medium text-orange-800 hover:bg-orange-100 cursor-pointer"
            >
              <Clock className="h-3.5 w-3.5" />
              {ctx.mealLabel} picks
            </button>
          )}
          {ctx?.weatherAvailable && ctx.weather && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-200 bg-sky-50 px-3 py-1 text-xs font-medium text-sky-800">
              <CloudSun className="h-3.5 w-3.5" />
              {ctx.weather.temperatureC}°C · {ctx.weather.condition}
            </span>
          )}
          {prefs && prefs.totalPastOrders > 0 && prefs.lastOrder && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onSelectPrompt('Order my usual')}
              className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-800 hover:bg-emerald-100 cursor-pointer"
            >
              <History className="h-3.5 w-3.5" />
              Order my usual ({prefs.lastOrder.restaurantName})
            </button>
          )}
        </div>
      )}

      <div className="mt-7 grid w-full grid-cols-1 gap-2.5 sm:grid-cols-2">
        {STARTER_PROMPTS.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.text}
              type="button"
              disabled={disabled}
              onClick={() => onSelectPrompt(item.text)}
              className="group flex items-start gap-3 rounded-xl border border-stone-200 bg-white p-3.5 text-left transition-colors hover:border-orange-300 hover:bg-orange-50/40 disabled:opacity-50 cursor-pointer"
            >
              <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-stone-100 text-stone-600 group-hover:bg-orange-100 group-hover:text-orange-700">
                <Icon className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-medium text-stone-900">{item.text}</p>
                <p className="mt-0.5 text-[11px] text-stone-500">{item.hint}</p>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
