import { Clock, Flame, Leaf, Sparkles, UtensilsCrossed } from 'lucide-react';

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
}

export function WelcomeScreen({ onSelectPrompt, disabled }: WelcomeScreenProps) {
  return (
    <div className="mx-auto flex max-w-2xl flex-col items-center justify-center px-4 py-12 text-center sm:py-16">
      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-orange-600 text-white shadow-sm">
        <Sparkles className="h-6 w-6" />
      </div>
      <h2 className="text-2xl font-bold tracking-tight text-stone-900 sm:text-3xl">
        What are you craving today?
      </h2>
      <p className="mt-2 max-w-md text-sm text-stone-500">
        Tell Genie your mood, budget, spice level, or delivery window. Every recommendation
        respects your saved dietary and allergen profile over MCP.
      </p>

      <div className="mt-8 grid w-full grid-cols-1 gap-2.5 sm:grid-cols-2">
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
