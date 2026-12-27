export const USER_ROLES = ['user', 'admin'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
export type Diet = (typeof DIETS)[number];

export const VEG_TYPES = ['veg', 'egg', 'nonveg'] as const;
export type VegType = (typeof VEG_TYPES)[number];

export const CANONICAL_ALLERGENS = [
  'dairy',
  'egg',
  'gluten',
  'peanut',
  'shellfish',
  'soy',
  'tree_nut',
] as const;
export type CanonicalAllergen = (typeof CANONICAL_ALLERGENS)[number];

export const SUPPORTED_CITIES = [
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Pune',
  'Chennai',
] as const;
export type SupportedCity = (typeof SUPPORTED_CITIES)[number];

export interface CityDefaultLocation {
  city: SupportedCity;
  lat: number;
  lng: number;
  defaultAddress: string;
}

/**
 * Deterministic city-center coordinates used when a user or eval profile
 * omits explicit delivery coordinates or street address.
 * Chosen near the centroid of the dataset restaurants in each city.
 */
export const CITY_DEFAULT_LOCATIONS: Record<SupportedCity, CityDefaultLocation> = {
  Bengaluru: {
    city: 'Bengaluru',
    lat: 12.9716,
    lng: 77.5946,
    defaultAddress: 'MG Road, Bengaluru (simulated default)',
  },
  Mumbai: {
    city: 'Mumbai',
    lat: 19.076,
    lng: 72.8777,
    defaultAddress: 'Bandra Kurla Complex, Mumbai (simulated default)',
  },
  Delhi: {
    city: 'Delhi',
    lat: 28.6139,
    lng: 77.209,
    defaultAddress: 'Connaught Place, Delhi (simulated default)',
  },
  Hyderabad: {
    city: 'Hyderabad',
    lat: 17.385,
    lng: 78.4867,
    defaultAddress: 'Banjara Hills, Hyderabad (simulated default)',
  },
  Pune: {
    city: 'Pune',
    lat: 18.5204,
    lng: 73.8567,
    defaultAddress: 'Shivajinagar, Pune (simulated default)',
  },
  Chennai: {
    city: 'Chennai',
    lat: 13.0827,
    lng: 80.2707,
    defaultAddress: 'T. Nagar, Chennai (simulated default)',
  },
};

export const ORDER_STATUSES = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_CONFIRMATION_STATUSES = [
  'pending',
  'confirmed',
  'consumed',
  'expired',
  'cancelled',
] as const;
export type OrderConfirmationStatus = (typeof ORDER_CONFIRMATION_STATUSES)[number];

export const MESSAGE_ROLES = ['user', 'assistant', 'system', 'tool'] as const;
export type MessageRole = (typeof MESSAGE_ROLES)[number];

export const TOOL_CALL_SOURCES = ['mcp', 'agent', 'rest'] as const;
export type ToolCallSource = (typeof TOOL_CALL_SOURCES)[number];

export const TOOL_CALL_STATUSES = ['success', 'error', 'blocked'] as const;
export type ToolCallStatus = (typeof TOOL_CALL_STATUSES)[number];

/** High-value order re-confirmation threshold in paise (₹2,000). */
export const HIGH_VALUE_RECONFIRM_THRESHOLD_PAISE = 200_000;
