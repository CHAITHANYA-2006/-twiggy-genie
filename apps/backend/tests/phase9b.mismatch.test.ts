import { describe, expect, it } from 'vitest';
import { sanitizeToolResultForModel } from '../src/agent/agentService.js';
import { buildGenieSystemPrompt } from '../src/agent/systemPrompt.js';

describe('Phase 9B general restaurant-name mismatch handling', () => {
  it('flags exact_restaurant_match=false when fuzzy search returns a differently named restaurant', () => {
    const output = sanitizeToolResultForModel(
      'search_restaurants',
      {
        ok: true,
        total_restaurants: 1,
        results: [
          {
            id: 'R079',
            name: 'Spice Kitchen 79',
            cuisine: 'North Indian',
            rating: 4.5,
            distance_km: 3.1,
            travel_minutes: 12,
            matching_dishes: [],
          },
        ],
      },
      { restaurant_name: 'Royal Spice Palace 42' },
    );

    expect(output.requested_restaurant_name).toBe('Royal Spice Palace 42');
    expect(output.exact_restaurant_match).toBe(false);
  });

  it('flags exact_restaurant_match=true on normalized exact match', () => {
    const output = sanitizeToolResultForModel(
      'search_restaurants',
      {
        ok: true,
        total_restaurants: 1,
        results: [
          {
            id: 'R001',
            name: 'Chaat Hub 1',
            cuisine: 'Street Food',
            rating: 4.4,
            distance_km: 1.5,
            travel_minutes: 8,
            matching_dishes: [],
          },
        ],
      },
      { restaurant_name: 'chaat hub 1' },
    );

    expect(output.exact_restaurant_match).toBe(true);
  });

  it('embeds explicit non-substitution rule in system prompt', () => {
    const prompt = buildGenieSystemPrompt(
      { city: 'Bengaluru', diet: 'veg', allergens: [], defaultBudgetRupees: 500 },
      '{}',
    );
    expect(prompt).toContain('exact_restaurant_match: false');
    expect(prompt).toContain('NEVER silently substitute');
  });
});
