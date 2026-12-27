import { describe, expect, it } from 'vitest';
import {
  evalTokenRequestSchema,
  formatInr,
  normalizeAllergens,
  normalizeCity,
  normalizeDiet,
  paiseToRupees,
  rupeesToPaise,
  updateProfileSchema,
} from './index.js';

describe('@twiggy/shared helpers and schemas', () => {
  it('converts rupees and paise without floating-point errors', () => {
    expect(rupeesToPaise(343)).toBe(34300);
    expect(rupeesToPaise(19.99)).toBe(1999);
    expect(paiseToRupees(34300)).toBe(343);
    expect(paiseToRupees(1999)).toBe(19.99);
    expect(formatInr(50000)).toBe('₹500');
    expect(formatInr(19950)).toBe('₹199.50');
  });

  it('normalizes allergens consistently with dataset vocabulary', () => {
    expect(
      normalizeAllergens(['Peanuts', 'tree nuts', 'PEANUT', 'Prawns', 'soya', 'sesame']),
    ).toEqual(['peanut', 'sesame', 'shellfish', 'soy', 'tree_nut']);
  });

  it('normalizes city aliases and diets', () => {
    expect(normalizeCity('bangalore')).toBe('Bengaluru');
    expect(normalizeCity('New Delhi')).toBe('Delhi');
    expect(normalizeCity('bombay')).toBe('Mumbai');
    expect(normalizeCity('Atlantis')).toBeNull();

    expect(normalizeDiet('non-veg')).toBe('nonveg');
    expect(normalizeDiet('Vegetarian')).toBe('veg');
    expect(normalizeDiet('jain')).toBe('jain');
    expect(normalizeDiet('carnivore')).toBeNull();
  });

  it('validates eval token request and strips privileged fields', () => {
    const parsed = evalTokenRequestSchema.parse({
      diet: 'veg',
      allergens: ['peanuts', 'Tree Nuts'],
      city: 'bangalore',
      budget: 500,
      role: 'admin',
      isEvalUser: false,
      userId: '00000000-0000-0000-0000-000000000000',
    });

    expect(parsed).toEqual({
      diet: 'veg',
      allergens: ['peanut', 'tree_nut'],
      city: 'Bengaluru',
      budget: 500,
    });
    expect('role' in parsed).toBe(false);
    expect('isEvalUser' in parsed).toBe(false);
    expect('userId' in parsed).toBe(false);
  });

  it('requires lat and lng together on profile update', () => {
    const res = updateProfileSchema.safeParse({ lat: 12.97 });
    expect(res.success).toBe(false);
  });
});
