import {
  SUPPORTED_CITIES,
  DIETS,
  type Diet,
  type SupportedCity,
} from './constants.js';

const ALLERGEN_ALIASES: Record<string, string> = {
  dairy: 'dairy',
  milk: 'dairy',
  lactose: 'dairy',
  cheese: 'dairy',
  butter: 'dairy',
  egg: 'egg',
  eggs: 'egg',
  gluten: 'gluten',
  wheat: 'gluten',
  peanut: 'peanut',
  peanuts: 'peanut',
  groundnut: 'peanut',
  groundnuts: 'peanut',
  shellfish: 'shellfish',
  prawn: 'shellfish',
  prawns: 'shellfish',
  shrimp: 'shellfish',
  crab: 'shellfish',
  lobster: 'shellfish',
  soy: 'soy',
  soya: 'soy',
  soybean: 'soy',
  soybeans: 'soy',
  tree_nut: 'tree_nut',
  treenut: 'tree_nut',
  tree_nuts: 'tree_nut',
  treenuts: 'tree_nut',
  nuts: 'tree_nut',
  nut: 'tree_nut',
  almond: 'tree_nut',
  almonds: 'tree_nut',
  cashew: 'tree_nut',
  cashews: 'tree_nut',
  walnut: 'tree_nut',
  walnuts: 'tree_nut',
  pistachio: 'tree_nut',
  pistachios: 'tree_nut',
};

const CITY_ALIASES: Record<string, SupportedCity> = {
  bengaluru: 'Bengaluru',
  bangalore: 'Bengaluru',
  blr: 'Bengaluru',
  mumbai: 'Mumbai',
  bombay: 'Mumbai',
  bom: 'Mumbai',
  delhi: 'Delhi',
  'new delhi': 'Delhi',
  new_delhi: 'Delhi',
  del: 'Delhi',
  hyderabad: 'Hyderabad',
  hyd: 'Hyderabad',
  pune: 'Pune',
  poona: 'Pune',
  pnq: 'Pune',
  chennai: 'Chennai',
  madras: 'Chennai',
  maa: 'Chennai',
};

const DIET_ALIASES: Record<string, Diet> = {
  veg: 'veg',
  vegetarian: 'veg',
  jain: 'jain',
  eggetarian: 'eggetarian',
  egg: 'eggetarian',
  nonveg: 'nonveg',
  'non-veg': 'nonveg',
  non_veg: 'nonveg',
  'non veg': 'nonveg',
  'non-vegetarian': 'nonveg',
};

/**
 * Normalize a single allergen string to snake_case and map common aliases
 * to the dataset's canonical allergen identifiers (`dairy`, `egg`, `gluten`,
 * `peanut`, `shellfish`, `soy`, `tree_nut`). Unknown valid lowercase terms are
 * preserved rather than silently dropped.
 */
export function normalizeAllergen(raw: string): string | null {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!cleaned) return null;
  const alias = ALLERGEN_ALIASES[cleaned] ?? ALLERGEN_ALIASES[cleaned.replace(/_/g, ' ')];
  if (alias) return alias;
  return /^[a-z][a-z0-9_]{0,31}$/.test(cleaned) ? cleaned : null;
}

export function normalizeAllergens(values: readonly string[]): string[] {
  const normalized = new Set<string>();
  for (const val of values) {
    const item = normalizeAllergen(val);
    if (item) {
      normalized.add(item);
    }
  }
  return [...normalized].sort();
}

export function normalizeCity(raw: string): SupportedCity | null {
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  const exact = SUPPORTED_CITIES.find((c) => c.toLowerCase() === cleaned);
  if (exact) return exact;
  return CITY_ALIASES[cleaned] ?? null;
}

export function normalizeDiet(raw: string): Diet | null {
  const cleaned = raw.trim().toLowerCase();
  if ((DIETS as readonly string[]).includes(cleaned)) {
    return cleaned as Diet;
  }
  return DIET_ALIASES[cleaned] ?? null;
}
