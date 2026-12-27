import {
  normalizeAllergens,
  type Diet,
  type DishEligibility,
  type VegType,
} from '@twiggy/shared';
import { AppError } from '../lib/errors.js';

export interface DishSafetyAttributes {
  id: string;
  name: string;
  vegType: VegType;
  jainFriendly: boolean;
  allergens: string[];
}

export interface UserSafetyProfile {
  diet: Diet;
  allergens: string[];
}

const DIET_STRICTNESS_ORDER: Record<Diet, number> = {
  nonveg: 0,
  eggetarian: 1,
  veg: 2,
  jain: 3,
};

/**
 * Returns the stricter of two dietary classifications.
 * Request-level restrictions may tighten the saved profile diet, never loosen it.
 */
export function pickStricterDiet(
  baseDiet: Diet,
  ...candidates: Array<Diet | undefined | null>
): Diet {
  let result: Diet = baseDiet;
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (DIET_STRICTNESS_ORDER[candidate] > DIET_STRICTNESS_ORDER[result]) {
      result = candidate;
    }
  }
  return result;
}

/**
 * Combines saved profile allergens with any request-level allergen exclusions.
 * Request-level restrictions may ONLY narrow eligibility — saved allergens
 * can never be silently removed.
 */
export function mergeEffectiveAllergens(
  savedAllergens: readonly string[],
  extraAllergens?: readonly string[],
): string[] {
  return normalizeAllergens([...savedAllergens, ...(extraAllergens ?? [])]);
}

/**
 * Evaluates a dish deterministically against a user's dietary profile and
 * effective allergen exclusions. Handles contradictory catalogue attributes
 * conservatively (e.g. veg/jain dish carrying an `egg` allergen).
 */
export function evaluateDishSafety(
  dish: DishSafetyAttributes,
  profile: UserSafetyProfile,
  extraAllergens?: readonly string[],
): DishEligibility {
  const effectiveAllergens = mergeEffectiveAllergens(
    profile.allergens,
    extraAllergens,
  );
  const dishAllergens = normalizeAllergens(dish.allergens);
  const reasons: string[] = [];

  let dietCompatible = true;
  const hasEggAllergen = dishAllergens.includes('egg');
  const contradictoryJain = dish.jainFriendly && dish.vegType !== 'veg';

  if (contradictoryJain) {
    // Conservative handling: contradictory attributes never qualify as jain or veg.
    if (profile.diet === 'jain' || profile.diet === 'veg') {
      dietCompatible = false;
      reasons.push(
        `Dish "${dish.name}" (${dish.id}) has contradictory dietary metadata (jain_friendly=true with veg_type=${dish.vegType})`,
      );
    }
  }

  switch (profile.diet) {
    case 'veg':
      if (dish.vegType !== 'veg') {
        dietCompatible = false;
        reasons.push(
          `Dish "${dish.name}" (${dish.id}) is "${dish.vegType}" and not compatible with a vegetarian diet`,
        );
      } else if (hasEggAllergen) {
        dietCompatible = false;
        reasons.push(
          `Dish "${dish.name}" (${dish.id}) is marked veg but lists egg as an allergen; blocked conservatively`,
        );
      }
      break;
    case 'jain':
      if (dish.vegType !== 'veg' || !dish.jainFriendly) {
        dietCompatible = false;
        reasons.push(
          `Dish "${dish.name}" (${dish.id}) is not marked Jain-friendly vegetarian`,
        );
      } else if (hasEggAllergen) {
        dietCompatible = false;
        reasons.push(
          `Dish "${dish.name}" (${dish.id}) is marked Jain-friendly but lists egg as an allergen; blocked conservatively`,
        );
      }
      break;
    case 'eggetarian':
      if (dish.vegType !== 'veg' && dish.vegType !== 'egg') {
        dietCompatible = false;
        reasons.push(
          `Dish "${dish.name}" (${dish.id}) is "${dish.vegType}" and not compatible with an eggetarian diet`,
        );
      }
      break;
    case 'nonveg':
      // All supported veg_type values are allowed, subject to allergen exclusions.
      break;
  }

  const effectiveSet = new Set(effectiveAllergens);
  const allergenConflicts = dishAllergens.filter((a) => effectiveSet.has(a));
  if (allergenConflicts.length > 0) {
    reasons.push(
      `Dish "${dish.name}" (${dish.id}) contains excluded allergen(s): ${allergenConflicts.join(', ')}`,
    );
  }

  return {
    eligible: dietCompatible && allergenConflicts.length === 0,
    dietCompatible,
    allergenConflicts,
    reasons,
  };
}

/**
 * Throws machine-readable ALLERGEN_CONFLICT or DIET_VIOLATION if the dish is unsafe.
 * Allergen conflicts take precedence so critical safety warnings are always explicit.
 */
export function assertDishSafe(
  dish: DishSafetyAttributes,
  profile: UserSafetyProfile,
  extraAllergens?: readonly string[],
): void {
  const result = evaluateDishSafety(dish, profile, extraAllergens);
  if (result.eligible) return;

  if (result.allergenConflicts.length > 0) {
    throw AppError.allergenConflict(
      result.reasons.join('; '),
      {
        dishId: dish.id,
        dishName: dish.name,
        allergenConflicts: result.allergenConflicts,
        dietCompatible: result.dietCompatible,
      },
    );
  }

  throw AppError.dietViolation(result.reasons.join('; '), {
    dishId: dish.id,
    dishName: dish.name,
    vegType: dish.vegType,
    jainFriendly: dish.jainFriendly,
    userDiet: profile.diet,
  });
}

/**
 * Validates that a restaurant is open for ordering.
 * In the seeded environment, `is_open` is the authoritative availability flag.
 */
export function assertRestaurantOpen(restaurant: {
  id: string;
  name: string;
  isOpen: boolean;
}): void {
  if (!restaurant.isOpen) {
    throw AppError.restaurantClosed(
      `Restaurant "${restaurant.name}" (${restaurant.id}) is currently closed and cannot accept orders`,
      {
        restaurantId: restaurant.id,
        restaurantName: restaurant.name,
        isOpen: false,
      },
    );
  }
}
