import { MCP_TOOL_NAMES } from '@twiggy/shared';
import type { DiscoveredMcpTool } from './mcpClient.js';

export interface LlmToolDeclaration {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

const ALLOWED_NAMES = new Set<string>(MCP_TOOL_NAMES);

/**
 * Fields strictly owned by the server/policy gate that the LLM must NEVER set directly.
 */
const SERVER_CONTROLLED_FIELDS = new Set([
  'confirmation_id',
  'confirmationId',
  'confirm_high_value',
  'confirmHighValue',
  'allow_profile_budget_override',
  'allowProfileBudgetOverride',
  'user_id',
  'userId',
]);

/**
 * Duplicate camelCase aliases omitted from LLM declarations to halve schema size
 * and prevent `$ref` reuse emitted by Zod-to-JSON-Schema.
 * (External MCP clients on `/mcp` retain full camelCase + snake_case compatibility.)
 */
const REDUNDANT_CAMEL_ALIASES = new Set([
  'restaurantName',
  'dishName',
  'jainOnly',
  'strictDiet',
  'excludeAllergens',
  'extraAllergens',
  'maxPrice',
  'maxBudget',
  'minRating',
  'minDishRating',
  'minSpiceLevel',
  'maxSpiceLevel',
  'maxEtaMinutes',
  'openOnly',
  'maxPriceBand',
  'restaurantId',
  'eligibleOnly',
  'dishId',
  'replaceCart',
  'deliveryAddress',
  'specialInstructions',
  'idempotencyKey',
  'orderId',
]);

const GEMINI_ALLOWED_SCHEMA_KEYS = new Set([
  'type',
  'description',
  'enum',
  'items',
  'properties',
  'required',
  'minimum',
  'maximum',
  'nullable',
]);

function resolveJsonPointer(root: Record<string, unknown>, ref: string): unknown {
  if (!ref.startsWith('#/')) return undefined;
  const parts = ref
    .slice(2)
    .split('/')
    .map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));
  let cur: unknown = root;
  for (const part of parts) {
    if (cur && typeof cur === 'object' && part in (cur as Record<string, unknown>)) {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return cur;
}

/**
 * Dereferences `$ref` pointers and recursively strips JSON Schema keywords not
 * accepted by Gemini's OpenAPI 3.0 `parameters` subset.
 */
function sanitizeSchemaForLlm(
  node: unknown,
  root: Record<string, unknown>,
  depth = 0,
  isRoot = false,
): Record<string, unknown> {
  if (!node || typeof node !== 'object' || depth > 8) {
    return { type: 'string' };
  }

  let obj = node as Record<string, unknown>;
  if (typeof obj.$ref === 'string') {
    const resolved = resolveJsonPointer(root, obj.$ref);
    if (resolved && typeof resolved === 'object') {
      obj = resolved as Record<string, unknown>;
    }
  }

  // Convert OpenAPI exclusiveMinimum/Maximum numbers cleanly when present.
  const out: Record<string, unknown> = {};

  for (const [k, v] of Object.entries(obj)) {
    if (!GEMINI_ALLOWED_SCHEMA_KEYS.has(k)) continue;
    if (k === 'properties' && v && typeof v === 'object') {
      const cleanProps: Record<string, unknown> = {};
      for (const [propName, propVal] of Object.entries(v as Record<string, unknown>)) {
        if (SERVER_CONTROLLED_FIELDS.has(propName)) continue;
        if (isRoot && REDUNDANT_CAMEL_ALIASES.has(propName)) continue;
        cleanProps[propName] = sanitizeSchemaForLlm(propVal, root, depth + 1, false);
      }
      out.properties = cleanProps;
    } else if (k === 'required' && Array.isArray(v)) {
      const filtered = v.filter(
        (name): name is string =>
          typeof name === 'string' &&
          !SERVER_CONTROLLED_FIELDS.has(name) &&
          !(isRoot && REDUNDANT_CAMEL_ALIASES.has(name)),
      );
      if (filtered.length > 0) out.required = filtered;
    } else if (k === 'items') {
      out.items = sanitizeSchemaForLlm(v, root, depth + 1, false);
    } else {
      out[k] = v;
    }
  }

  // Ensure Gemini always sees a valid `type` (handle string unions/types safely).
  if (Array.isArray(obj.type)) {
    const nonNull = obj.type.find((t) => t !== 'null');
    out.type = typeof nonNull === 'string' ? nonNull : 'string';
    if (obj.type.includes('null')) out.nullable = true;
  } else if (!out.type) {
    if (out.properties) out.type = 'object';
    else if (out.items) out.type = 'array';
    else if (out.enum) out.type = 'string';
    else out.type = 'string';
  }

  return out;
}

/**
 * Builds LLM tool declarations strictly from discovered MCP tools.
 * Dynamically omits `place_order` whenever deterministic authorization has not
 * yet been granted (defense in depth alongside runtime policyGate checks).
 */
export function buildLlmToolDeclarations(
  discoveredTools: DiscoveredMcpTool[],
  placeOrderAuthorized: boolean,
): LlmToolDeclaration[] {
  const declarations: LlmToolDeclaration[] = [];
  for (const tool of discoveredTools) {
    if (!ALLOWED_NAMES.has(tool.name)) continue;
    if (tool.name === 'place_order' && !placeOrderAuthorized) continue;
    const rawRoot = (tool.inputSchema ?? { type: 'object', properties: {} }) as Record<
      string,
      unknown
    >;
    const parameters = sanitizeSchemaForLlm(rawRoot, rawRoot, 0, true);
    parameters.type = 'object';
    if (!parameters.properties) parameters.properties = {};

    declarations.push({
      name: tool.name,
      description: tool.description ?? `Twiggy MCP tool: ${tool.name}`,
      parameters,
    });
  }
  return declarations;
}
