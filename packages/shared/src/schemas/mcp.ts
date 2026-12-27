/**
 * Official MCP tool names registered at `/mcp` (exact 8 required commerce tools).
 */
export const MCP_TOOL_NAMES = [
  'search_restaurants',
  'get_menu',
  'add_to_cart',
  'view_cart',
  'preview_order',
  'place_order',
  'track_order',
  'cancel_order',
] as const;

export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

export interface AuthenticatedContext {
  userId: string;
  tokenId: string;
  role: 'user' | 'admin';
  isEvalUser: boolean;
}

import type { Diet } from '../constants.js';

/**
 * Request-level hard constraints persisted on the active cart so they survive
 * across multi-turn MCP tool calls even if a later call omits them.
 * Saved profile restrictions (diet, allergens, defaultBudget) always apply in addition.
 */
export interface ActiveCartConstraints {
  extraAllergens?: string[];
  strictDiet?: Diet;
  maxBudgetPaise?: number;
  maxEtaMinutes?: number;
  jainOnly?: boolean;
}
