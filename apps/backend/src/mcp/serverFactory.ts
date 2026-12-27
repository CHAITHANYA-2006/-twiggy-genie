import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  allergensSchema,
  citySchema,
  dietSchema,
  searchRestaurantsInputSchema,
  menuFilterInputSchema,
  type AuthenticatedContext,
  type ErrorCode,
} from '@twiggy/shared';
import { AppError } from '../lib/errors.js';
import { CartService } from '../services/cartService.js';
import { CatalogService } from '../services/catalogService.js';
import { OrderService } from '../services/orderService.js';
import { resolveAlias } from './aliases.js';
import { logToolCall } from './auditLogger.js';
import {
  projectCartForMcp,
  projectMenuResponseForMcp,
  projectOrderForMcp,
  projectPreviewForMcp,
  projectSearchResponseForMcp,
} from './sanitizers.js';

export interface McpServerDependencies {
  catalogService: CatalogService;
  cartService: CartService;
  orderService: OrderService;
}

const GUARDRAIL_ERROR_CODES = new Set<ErrorCode>([
  'ALLERGEN_CONFLICT',
  'DIET_VIOLATION',
  'BUDGET_EXCEEDED',
  'ETA_EXCEEDED',
  'RESTAURANT_CLOSED',
  'HIGH_VALUE_CONFIRMATION_REQUIRED',
  'CANCELLATION_NOT_ALLOWED',
]);

function formatErrorResult(err: unknown): {
  result: {
    content: Array<{ type: 'text'; text: string }>;
    structuredContent: Record<string, unknown>;
    isError: true;
  };
  errorCode: string;
  auditStatus: 'error' | 'blocked';
} {
  if (err instanceof AppError) {
    const payload: Record<string, unknown> = {
      ok: false,
      error: {
        code: err.code,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
      },
    };
    return {
      result: {
        content: [
          {
            type: 'text',
            text: `${err.code}: ${err.message}`,
          },
        ],
        structuredContent: payload,
        isError: true,
      },
      errorCode: err.code,
      auditStatus: GUARDRAIL_ERROR_CODES.has(err.code) ? 'blocked' : 'error',
    };
  }

  const payload: Record<string, unknown> = {
    ok: false,
    error: {
      code: 'INTERNAL_ERROR',
      message: 'An unexpected server error occurred while executing the tool.',
    },
  };
  return {
    result: {
      content: [
        {
          type: 'text',
          text: 'INTERNAL_ERROR: An unexpected server error occurred while executing the tool.',
        },
      ],
      structuredContent: payload,
      isError: true,
    },
    errorCode: 'INTERNAL_ERROR',
    auditStatus: 'error',
  };
}

function okResult(text: string, data: Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text }],
    structuredContent: { ok: true, ...data },
  };
}

const errorShape = z.object({
  code: z.string(),
  message: z.string(),
  details: z.unknown().optional(),
});

const baseOutputSchema = z
  .object({
    ok: z.boolean(),
    error: errorShape.optional(),
  })
  .passthrough();

export function createTwiggyMcpServer(
  auth: AuthenticatedContext,
  requestId: string | undefined,
  deps: McpServerDependencies,
): McpServer {
  const server = new McpServer(
    {
      name: 'twiggy-genie',
      version: '1.0.0',
    },
    {
      capabilities: {
        tools: {},
      },
    },
  );

  async function executeTool<TInput>(
    toolName: string,
    rawArgs: TInput,
    handler: () => Promise<{
      text: string;
      data: Record<string, unknown>;
    }>,
  ) {
    const start = performance.now();
    try {
      const outcome = await handler();
      await logToolCall({
        userId: auth.userId,
        source: 'mcp',
        toolName,
        input: rawArgs,
        output: { ok: true },
        status: 'success',
        durationMs: performance.now() - start,
        requestId,
      });
      return okResult(outcome.text, outcome.data);
    } catch (err) {
      const formatted = formatErrorResult(err);
      await logToolCall({
        userId: auth.userId,
        source: 'mcp',
        toolName,
        input: rawArgs,
        output: { errorCode: formatted.errorCode },
        status: formatted.auditStatus,
        errorCode: formatted.errorCode,
        durationMs: performance.now() - start,
        requestId,
      });
      return formatted.result;
    }
  }

  // -------------------------------------------------------------------------
  // 1. search_restaurants
  // -------------------------------------------------------------------------
  server.registerTool(
    'search_restaurants',
    {
      title: 'Search Restaurants & Dishes',
      description:
        'Search open restaurants and matching dishes in the user city (defaults to saved profile city). Automatically enforces the authenticated user saved diet and allergen exclusions. Never fabricates results or relaxes hard constraints.',
      inputSchema: {
        query: z.string().trim().max(200).optional(),
        restaurant_name: z.string().trim().max(200).optional(),
        restaurantName: z.string().trim().max(200).optional(),
        dish_name: z.string().trim().max(200).optional(),
        dishName: z.string().trim().max(200).optional(),
        cuisine: z.string().trim().max(100).optional(),
        city: citySchema.optional(),
        diet: dietSchema.optional(),
        jain_only: z.boolean().optional(),
        jainOnly: z.boolean().optional(),
        exclude_allergens: allergensSchema.optional(),
        excludeAllergens: allergensSchema.optional(),
        max_price: z.number().finite().positive().max(100_000).optional(),
        maxPrice: z.number().finite().positive().max(100_000).optional(),
        max_budget: z.number().finite().positive().max(100_000).optional(),
        maxBudget: z.number().finite().positive().max(100_000).optional(),
        min_rating: z.number().finite().min(0).max(5).optional(),
        minRating: z.number().finite().min(0).max(5).optional(),
        min_dish_rating: z.number().finite().min(0).max(5).optional(),
        minDishRating: z.number().finite().min(0).max(5).optional(),
        min_spice_level: z.number().int().min(0).max(5).optional(),
        minSpiceLevel: z.number().int().min(0).max(5).optional(),
        max_spice_level: z.number().int().min(0).max(5).optional(),
        maxSpiceLevel: z.number().int().min(0).max(5).optional(),
        max_eta_minutes: z.number().int().min(1).max(300).optional(),
        maxEtaMinutes: z.number().int().min(1).max(300).optional(),
        open_only: z.boolean().optional(),
        openOnly: z.boolean().optional(),
        max_price_band: z.number().int().min(1).max(4).optional(),
        maxPriceBand: z.number().int().min(1).max(4).optional(),
        limit: z.number().int().min(1).max(25).optional(),
        offset: z.number().int().min(0).max(500).optional(),
      },
      outputSchema: baseOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) =>
      executeTool('search_restaurants', args, async () => {
        const parsed = searchRestaurantsInputSchema.parse({
          query: args.query,
          restaurantName: resolveAlias(
            'restaurant_name',
            args.restaurant_name,
            'restaurantName',
            args.restaurantName,
          ),
          dishName: resolveAlias('dish_name', args.dish_name, 'dishName', args.dishName),
          cuisine: args.cuisine,
          city: args.city,
          diet: args.diet,
          jainOnly: resolveAlias('jain_only', args.jain_only, 'jainOnly', args.jainOnly),
          excludeAllergens: resolveAlias(
            'exclude_allergens',
            args.exclude_allergens,
            'excludeAllergens',
            args.excludeAllergens,
          ),
          maxPrice: resolveAlias('max_price', args.max_price, 'maxPrice', args.maxPrice),
          maxBudget: resolveAlias('max_budget', args.max_budget, 'maxBudget', args.maxBudget),
          minRating: resolveAlias('min_rating', args.min_rating, 'minRating', args.minRating),
          minDishRating: resolveAlias(
            'min_dish_rating',
            args.min_dish_rating,
            'minDishRating',
            args.minDishRating,
          ),
          minSpiceLevel: resolveAlias(
            'min_spice_level',
            args.min_spice_level,
            'minSpiceLevel',
            args.minSpiceLevel,
          ),
          maxSpiceLevel: resolveAlias(
            'max_spice_level',
            args.max_spice_level,
            'maxSpiceLevel',
            args.maxSpiceLevel,
          ),
          maxEtaMinutes: resolveAlias(
            'max_eta_minutes',
            args.max_eta_minutes,
            'maxEtaMinutes',
            args.maxEtaMinutes,
          ),
          openOnly:
            resolveAlias('open_only', args.open_only, 'openOnly', args.openOnly) ?? true,
          maxPriceBand: resolveAlias(
            'max_price_band',
            args.max_price_band,
            'maxPriceBand',
            args.maxPriceBand,
          ),
          limit: args.limit ?? 10,
          offset: args.offset ?? 0,
        });

        const response = await deps.catalogService.searchRestaurants(auth.userId, parsed);
        const projected = projectSearchResponseForMcp(response);
        const summary =
          projected.total_restaurants === 0
            ? 'No eligible open restaurants matched all constraints.'
            : `Found ${projected.total_restaurants} eligible restaurant(s) (showing ${projected.results.length}). Top match: ${projected.results[0]?.name} (${projected.results[0]?.id}).`;
        return { text: summary, data: projected };
      }),
  );

  // -------------------------------------------------------------------------
  // 2. get_menu
  // -------------------------------------------------------------------------
  server.registerTool(
    'get_menu',
    {
      title: 'Get Restaurant Menu',
      description:
        'Retrieve a restaurant menu by its original restaurant ID (e.g. R001) with per-dish prices, dietary metadata, allergens, prep times, estimated delivery ETA, and eligibility under the authenticated user profile.',
      inputSchema: {
        restaurant_id: z.string().trim().min(1).max(32).optional(),
        restaurantId: z.string().trim().min(1).max(32).optional(),
        query: z.string().trim().max(200).optional(),
        eligible_only: z.boolean().optional(),
        eligibleOnly: z.boolean().optional(),
        jain_only: z.boolean().optional(),
        jainOnly: z.boolean().optional(),
        exclude_allergens: allergensSchema.optional(),
        excludeAllergens: allergensSchema.optional(),
        max_price: z.number().finite().positive().max(100_000).optional(),
        maxPrice: z.number().finite().positive().max(100_000).optional(),
        min_rating: z.number().finite().min(0).max(5).optional(),
        minRating: z.number().finite().min(0).max(5).optional(),
        min_spice_level: z.number().int().min(0).max(5).optional(),
        minSpiceLevel: z.number().int().min(0).max(5).optional(),
        max_spice_level: z.number().int().min(0).max(5).optional(),
        maxSpiceLevel: z.number().int().min(0).max(5).optional(),
        max_eta_minutes: z.number().int().min(1).max(300).optional(),
        maxEtaMinutes: z.number().int().min(1).max(300).optional(),
        limit: z.number().int().min(1).max(50).optional(),
        offset: z.number().int().min(0).max(200).optional(),
      },
      outputSchema: baseOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) =>
      executeTool('get_menu', args, async () => {
        const restaurantId = resolveAlias(
          'restaurant_id',
          args.restaurant_id,
          'restaurantId',
          args.restaurantId,
        );
        if (!restaurantId) {
          throw AppError.badRequest('restaurant_id is required');
        }

        const filters = menuFilterInputSchema.parse({
          query: args.query,
          eligibleOnly:
            resolveAlias('eligible_only', args.eligible_only, 'eligibleOnly', args.eligibleOnly) ??
            false,
          jainOnly: resolveAlias('jain_only', args.jain_only, 'jainOnly', args.jainOnly),
          excludeAllergens: resolveAlias(
            'exclude_allergens',
            args.exclude_allergens,
            'excludeAllergens',
            args.excludeAllergens,
          ),
          maxPrice: resolveAlias('max_price', args.max_price, 'maxPrice', args.maxPrice),
          minRating: resolveAlias('min_rating', args.min_rating, 'minRating', args.minRating),
          minSpiceLevel: resolveAlias(
            'min_spice_level',
            args.min_spice_level,
            'minSpiceLevel',
            args.minSpiceLevel,
          ),
          maxSpiceLevel: resolveAlias(
            'max_spice_level',
            args.max_spice_level,
            'maxSpiceLevel',
            args.maxSpiceLevel,
          ),
          maxEtaMinutes: resolveAlias(
            'max_eta_minutes',
            args.max_eta_minutes,
            'maxEtaMinutes',
            args.maxEtaMinutes,
          ),
          limit: args.limit ?? 25,
          offset: args.offset ?? 0,
        });

        const menu = await deps.catalogService.getRestaurantMenu(
          auth.userId,
          restaurantId,
          filters,
        );
        const projected = projectMenuResponseForMcp(menu);
        const closedNote = projected.restaurant.is_open ? '' : ' [CLOSED - cannot take orders]';
        return {
          text: `${projected.restaurant.name} (${projected.restaurant.id})${closedNote}: returned ${projected.dishes.length} of ${projected.total_dishes} dishes.`,
          data: projected,
        };
      }),
  );

  // -------------------------------------------------------------------------
  // 3. add_to_cart
  // -------------------------------------------------------------------------
  server.registerTool(
    'add_to_cart',
    {
      title: 'Modify Cart Items',
      description:
        'Add, set quantity, or remove a dish in the authenticated user cart by original dish ID (e.g. D0001). Enforces saved diet, allergens, closed-restaurant checks, and optional request-level hard constraints (persisted on the cart so later calls cannot drop them).',
      inputSchema: {
        dish_id: z.string().trim().min(1).max(32).optional(),
        dishId: z.string().trim().min(1).max(32).optional(),
        quantity: z.number().int().min(0).max(50).optional(),
        operation: z.enum(['add', 'set', 'remove']).optional(),
        replace_cart: z.boolean().optional(),
        replaceCart: z.boolean().optional(),
        extra_allergens: allergensSchema.optional(),
        extraAllergens: allergensSchema.optional(),
        max_budget: z.number().finite().positive().max(100_000).optional(),
        maxBudget: z.number().finite().positive().max(100_000).optional(),
        max_eta_minutes: z.number().int().min(1).max(300).optional(),
        maxEtaMinutes: z.number().int().min(1).max(300).optional(),
        jain_only: z.boolean().optional(),
        jainOnly: z.boolean().optional(),
        strict_diet: dietSchema.optional(),
        strictDiet: dietSchema.optional(),
      },
      outputSchema: baseOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) =>
      executeTool('add_to_cart', args, async () => {
        const dishId = resolveAlias('dish_id', args.dish_id, 'dishId', args.dishId);
        if (!dishId || !/^D\d{4}$/.test(dishId)) {
          throw AppError.badRequest('A valid dish_id matching format D0001 is required');
        }
        const operation = args.operation ?? 'add';
        const replaceCart =
          resolveAlias('replace_cart', args.replace_cart, 'replaceCart', args.replaceCart) ??
          false;
        const extraAllergens = resolveAlias(
          'extra_allergens',
          args.extra_allergens,
          'extraAllergens',
          args.extraAllergens,
        );
        const maxBudget = resolveAlias('max_budget', args.max_budget, 'maxBudget', args.maxBudget);
        const maxEtaMinutes = resolveAlias(
          'max_eta_minutes',
          args.max_eta_minutes,
          'maxEtaMinutes',
          args.maxEtaMinutes,
        );
        const jainOnly = resolveAlias('jain_only', args.jain_only, 'jainOnly', args.jainOnly);
        const strictDiet = resolveAlias(
          'strict_diet',
          args.strict_diet,
          'strictDiet',
          args.strictDiet,
        );

        let cart;
        if (operation === 'remove') {
          cart = await deps.cartService.removeItem(auth.userId, dishId);
        } else if (operation === 'set') {
          const quantity = args.quantity ?? 1;
          cart = await deps.cartService.setItemQuantity(auth.userId, dishId, {
            quantity,
            extraAllergens,
          });
        } else {
          const quantity = args.quantity ?? 1;
          if (quantity < 1) {
            throw AppError.invalidQuantity(
              'Quantity must be at least 1 for add operation (use operation="remove" or "set" with 0 to remove)',
            );
          }
          cart = await deps.cartService.addItem(auth.userId, {
            dishId,
            quantity,
            replaceCart,
            extraAllergens,
            maxBudget,
            maxEtaMinutes,
            jainOnly,
            strictDiet,
          });
        }

        const projected = projectCartForMcp(cart);
        return {
          text: `Cart updated (v${projected.cart_version}): ${projected.item_count} item(s), total ₹${projected.total_rupees}${projected.eta_minutes ? `, ETA ${projected.eta_minutes} min` : ''}.`,
          data: projected,
        };
      }),
  );

  // -------------------------------------------------------------------------
  // 4. view_cart
  // -------------------------------------------------------------------------
  server.registerTool(
    'view_cart',
    {
      title: 'View Cart',
      description:
        'View the authenticated user current cart with items, authoritative prices, total, ETA, cart version, active constraints, and any dietary or budget warnings.',
      inputSchema: {},
      outputSchema: baseOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () =>
      executeTool('view_cart', {}, async () => {
        const cart = await deps.cartService.getCart(auth.userId);
        const projected = projectCartForMcp(cart);
        const text =
          projected.item_count === 0
            ? `Cart is empty (v${projected.cart_version}).`
            : `Cart (v${projected.cart_version}) from ${projected.restaurant_name ?? projected.restaurant_id}: ${projected.item_count} item(s), total ₹${projected.total_rupees}${projected.eta_minutes ? `, ETA ${projected.eta_minutes} min` : ''}.`;
        return { text, data: projected };
      }),
  );

  // -------------------------------------------------------------------------
  // 5. preview_order
  // -------------------------------------------------------------------------
  server.registerTool(
    'preview_order',
    {
      title: 'Preview Order & Create Confirmation',
      description:
        'Validate the cart and generate a time-limited single-use confirmation_id required for place_order. NEVER places an order. Present the preview (items, total payable, ETA, address, and any budget/high-value warnings) to the user and obtain explicit approval before calling place_order.',
      inputSchema: {
        max_budget: z.number().finite().positive().max(100_000).optional(),
        maxBudget: z.number().finite().positive().max(100_000).optional(),
        max_eta_minutes: z.number().int().min(1).max(300).optional(),
        maxEtaMinutes: z.number().int().min(1).max(300).optional(),
        extra_allergens: allergensSchema.optional(),
        extraAllergens: allergensSchema.optional(),
        delivery_address: z.string().trim().min(1).max(500).optional(),
        deliveryAddress: z.string().trim().min(1).max(500).optional(),
        lat: z.number().finite().min(-90).max(90).optional(),
        lng: z.number().finite().min(-180).max(180).optional(),
        special_instructions: z.string().trim().max(500).optional(),
        specialInstructions: z.string().trim().max(500).optional(),
      },
      outputSchema: baseOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) =>
      executeTool('preview_order', args, async () => {
        const preview = await deps.orderService.previewOrder(auth.userId, {
          maxBudget: resolveAlias('max_budget', args.max_budget, 'maxBudget', args.maxBudget),
          maxEtaMinutes: resolveAlias(
            'max_eta_minutes',
            args.max_eta_minutes,
            'maxEtaMinutes',
            args.maxEtaMinutes,
          ),
          extraAllergens: resolveAlias(
            'extra_allergens',
            args.extra_allergens,
            'extraAllergens',
            args.extraAllergens,
          ),
          deliveryAddress: resolveAlias(
            'delivery_address',
            args.delivery_address,
            'deliveryAddress',
            args.deliveryAddress,
          ),
          lat: args.lat,
          lng: args.lng,
          specialInstructions: resolveAlias(
            'special_instructions',
            args.special_instructions,
            'specialInstructions',
            args.specialInstructions,
          ),
        });

        const projected = projectPreviewForMcp(preview);
        const notes: string[] = [];
        if (projected.requires_high_value_confirmation) {
          notes.push('Order exceeds ₹2,000: ask user to explicitly confirm high-value order.');
        }
        if (projected.requires_profile_budget_override) {
          notes.push('Order exceeds saved profile budget: ask user for explicit budget override.');
        }
        return {
          text: `Order preview ready for ${projected.restaurant_name}. Total payable: ₹${projected.total_payable_rupees}, ETA: ${projected.eta_minutes} min. confirmation_id: ${projected.confirmation_id} (expires ${projected.expires_at}).${notes.length ? ` ${notes.join(' ')}` : ''} Ask the user to confirm before calling place_order.`,
          data: projected,
        };
      }),
  );

  // -------------------------------------------------------------------------
  // 6. place_order
  // -------------------------------------------------------------------------
  server.registerTool(
    'place_order',
    {
      title: 'Place Order',
      description:
        'Place a simulated food order atomically using a valid, unexpired, single-use confirmation_id returned by preview_order. Only call after explicit user approval. Orders above ₹2,000 require confirm_high_value=true. Saved profile budget overrides require allow_profile_budget_override=true.',
      inputSchema: {
        confirmation_id: z.string().trim().min(1).max(200).optional(),
        confirmationId: z.string().trim().min(1).max(200).optional(),
        confirm_high_value: z.boolean().optional(),
        confirmHighValue: z.boolean().optional(),
        allow_profile_budget_override: z.boolean().optional(),
        allowProfileBudgetOverride: z.boolean().optional(),
        idempotency_key: z.string().trim().min(1).max(128).optional(),
        idempotencyKey: z.string().trim().min(1).max(128).optional(),
        special_instructions: z.string().trim().max(500).optional(),
        specialInstructions: z.string().trim().max(500).optional(),
        extra_allergens: allergensSchema.optional(),
        extraAllergens: allergensSchema.optional(),
      },
      outputSchema: baseOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) =>
      executeTool('place_order', args, async () => {
        const confirmationId = resolveAlias(
          'confirmation_id',
          args.confirmation_id,
          'confirmationId',
          args.confirmationId,
        );
        if (!confirmationId) {
          throw AppError.invalidConfirmation(
            'confirmation_id from preview_order is required before placing an order',
          );
        }

        const order = await deps.orderService.placeOrder(auth.userId, {
          confirmationId,
          confirmHighValue:
            resolveAlias(
              'confirm_high_value',
              args.confirm_high_value,
              'confirmHighValue',
              args.confirmHighValue,
            ) ?? false,
          allowProfileBudgetOverride:
            resolveAlias(
              'allow_profile_budget_override',
              args.allow_profile_budget_override,
              'allowProfileBudgetOverride',
              args.allowProfileBudgetOverride,
            ) ?? false,
          idempotencyKey: resolveAlias(
            'idempotency_key',
            args.idempotency_key,
            'idempotencyKey',
            args.idempotencyKey,
          ),
          specialInstructions: resolveAlias(
            'special_instructions',
            args.special_instructions,
            'specialInstructions',
            args.specialInstructions,
          ),
          extraAllergens: resolveAlias(
            'extra_allergens',
            args.extra_allergens,
            'extraAllergens',
            args.extraAllergens,
          ),
        });

        const projected = projectOrderForMcp(order);
        return {
          text: `Order placed! order_id: ${projected.order_id} (${projected.order_number}), status: ${projected.status}, total: ₹${projected.total_rupees}, ETA: ${projected.eta_minutes} min.`,
          data: projected,
        };
      }),
  );

  // -------------------------------------------------------------------------
  // 7. track_order
  // -------------------------------------------------------------------------
  server.registerTool(
    'track_order',
    {
      title: 'Track Order',
      description:
        'Track the status, ETA, timestamps, and lifecycle history of an order owned by the authenticated user.',
      inputSchema: {
        order_id: z.string().trim().min(1).max(64).optional(),
        orderId: z.string().trim().min(1).max(64).optional(),
      },
      outputSchema: baseOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) =>
      executeTool('track_order', args, async () => {
        const orderId = resolveAlias('order_id', args.order_id, 'orderId', args.orderId);
        if (!orderId || !/^[0-9a-f-]{36}$/i.test(orderId)) {
          throw AppError.orderNotFound();
        }
        const order = await deps.orderService.getOrder(auth.userId, orderId);
        const projected = projectOrderForMcp(order);
        return {
          text: `Order ${projected.order_number} (${projected.order_id}): status=${projected.status}, total=₹${projected.total_rupees}, ETA=${projected.eta_minutes} min.`,
          data: projected,
        };
      }),
  );

  // -------------------------------------------------------------------------
  // 8. cancel_order
  // -------------------------------------------------------------------------
  server.registerTool(
    'cancel_order',
    {
      title: 'Cancel Order',
      description:
        'Cancel an order owned by the authenticated user if cancellation is still permitted (PLACED or ACCEPTED, before preparation begins).',
      inputSchema: {
        order_id: z.string().trim().min(1).max(64).optional(),
        orderId: z.string().trim().min(1).max(64).optional(),
        reason: z.string().trim().min(1).max(300).optional(),
      },
      outputSchema: baseOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) =>
      executeTool('cancel_order', args, async () => {
        const orderId = resolveAlias('order_id', args.order_id, 'orderId', args.orderId);
        if (!orderId || !/^[0-9a-f-]{36}$/i.test(orderId)) {
          throw AppError.orderNotFound();
        }
        const order = await deps.orderService.cancelOrder(auth.userId, orderId, {
          reason: args.reason,
        });
        const projected = projectOrderForMcp(order);
        return {
          text: `Order ${projected.order_number} (${projected.order_id}) has been cancelled.`,
          data: projected,
        };
      }),
  );

  return server;
}
