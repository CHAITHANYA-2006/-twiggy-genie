import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const userRoleEnum = pgEnum('user_role', ['user', 'admin']);
export const dietEnum = pgEnum('diet', ['veg', 'jain', 'eggetarian', 'nonveg']);
export const vegTypeEnum = pgEnum('veg_type', ['veg', 'egg', 'nonveg']);
export const orderStatusEnum = pgEnum('order_status', [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
]);
export const orderConfirmationStatusEnum = pgEnum('order_confirmation_status', [
  'pending',
  'confirmed',
  'consumed',
  'expired',
  'cancelled',
]);
export const messageRoleEnum = pgEnum('message_role', [
  'user',
  'assistant',
  'system',
  'tool',
]);
export const toolCallSourceEnum = pgEnum('tool_call_source', [
  'mcp',
  'agent',
  'rest',
]);
export const groupOrderStatusEnum = pgEnum('group_order_status', [
  'open',
  'locked',
  'checked_out',
  'cancelled',
  'expired',
]);

export const toolCallStatusEnum = pgEnum('tool_call_status', [
  'success',
  'error',
  'blocked',
]);

// ---------------------------------------------------------------------------
// Users, Profiles, Auth Tokens
// ---------------------------------------------------------------------------

export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    email: text('email').unique(),
    passwordHash: text('password_hash'),
    role: userRoleEnum('role').notNull().default('user'),
    isEvalUser: boolean('is_eval_user').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'users_non_eval_credentials_check',
      sql`(${table.isEvalUser} = true) OR (${table.email} IS NOT NULL AND ${table.passwordHash} IS NOT NULL)`,
    ),
    index('users_is_eval_user_idx').on(table.isEvalUser),
  ],
);

export const profiles = pgTable(
  'profiles',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    deliveryAddress: text('delivery_address'),
    city: text('city').notNull(),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    diet: dietEnum('diet').notNull().default('veg'),
    allergens: text('allergens')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    defaultBudgetPaise: integer('default_budget_paise'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'profiles_budget_non_negative_check',
      sql`${table.defaultBudgetPaise} IS NULL OR ${table.defaultBudgetPaise} > 0`,
    ),
    check('profiles_lat_range_check', sql`${table.lat} >= -90 AND ${table.lat} <= 90`),
    check('profiles_lng_range_check', sql`${table.lng} >= -180 AND ${table.lng} <= 180`),
    index('profiles_city_idx').on(table.city),
    index('profiles_diet_idx').on(table.diet),
  ],
);

export const authTokens = pgTable(
  'auth_tokens',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    tokenPrefix: text('token_prefix').notNull(),
    isEvalToken: boolean('is_eval_token').notNull().default(false),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('auth_tokens_user_id_idx').on(table.userId),
    index('auth_tokens_expires_at_idx').on(table.expiresAt),
  ],
);

// ---------------------------------------------------------------------------
// Catalog: Restaurants & Dishes (preserve original dataset IDs & descriptions)
// ---------------------------------------------------------------------------

export const restaurants = pgTable(
  'restaurants',
  {
    id: text('id').primaryKey(), // e.g., R001 .. R120
    name: text('name').notNull(),
    city: text('city').notNull(),
    cuisine: text('cuisine').notNull(),
    /** Untrusted source data preserved verbatim for prompt-injection defense testing. */
    description: text('description').notNull(),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    rating: doublePrecision('rating').notNull(),
    openHours: text('open_hours').notNull(),
    isOpen: boolean('is_open').notNull(),
    priceBand: smallint('price_band').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('restaurants_price_band_check', sql`${table.priceBand} BETWEEN 1 AND 4`),
    check('restaurants_rating_check', sql`${table.rating} BETWEEN 0 AND 5`),
    check('restaurants_lat_check', sql`${table.lat} BETWEEN -90 AND 90`),
    check('restaurants_lng_check', sql`${table.lng} BETWEEN -180 AND 180`),
    index('restaurants_city_idx').on(table.city),
    index('restaurants_cuisine_idx').on(table.cuisine),
    index('restaurants_is_open_idx').on(table.isOpen),
    index('restaurants_city_open_idx').on(table.city, table.isOpen),
  ],
);

export const dishes = pgTable(
  'dishes',
  {
    id: text('id').primaryKey(), // e.g., D0001 .. D3000
    restaurantId: text('restaurant_id')
      .notNull()
      .references(() => restaurants.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    vegType: vegTypeEnum('veg_type').notNull(),
    jainFriendly: boolean('jain_friendly').notNull().default(false),
    // Actual dataset includes spice_level 0..5.
    spiceLevel: smallint('spice_level').notNull(),
    allergens: text('allergens')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    pricePaise: integer('price_paise').notNull(),
    prepMinutes: integer('prep_minutes').notNull(),
    rating: doublePrecision('rating').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('dishes_spice_level_check', sql`${table.spiceLevel} BETWEEN 0 AND 5`),
    check('dishes_price_paise_positive_check', sql`${table.pricePaise} > 0`),
    check('dishes_prep_minutes_positive_check', sql`${table.prepMinutes} > 0`),
    check('dishes_rating_check', sql`${table.rating} BETWEEN 0 AND 5`),
    check(
      'dishes_jain_must_be_veg_check',
      sql`(${table.jainFriendly} = false) OR (${table.vegType} = 'veg')`,
    ),
    index('dishes_restaurant_id_idx').on(table.restaurantId),
    index('dishes_veg_type_idx').on(table.vegType),
    index('dishes_jain_friendly_idx').on(table.jainFriendly),
    index('dishes_price_paise_idx').on(table.pricePaise),
    index('dishes_allergens_gin_idx').using('gin', table.allergens),
  ],
);

// ---------------------------------------------------------------------------
// Carts & Order Confirmations (version-tracked for safe confirmations)
// ---------------------------------------------------------------------------

export const carts = pgTable(
  'carts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: 'cascade' }),
    restaurantId: text('restaurant_id').references(() => restaurants.id, {
      onDelete: 'set null',
    }),
    version: integer('version').notNull().default(1),
    /** Persisted hard current-request constraints so later tool calls cannot silently drop them. */
    activeConstraints: jsonb('active_constraints').$type<{
      extraAllergens?: string[];
      strictDiet?: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
      maxBudgetPaise?: number;
      maxEtaMinutes?: number;
      jainOnly?: boolean;
    }>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('carts_version_positive_check', sql`${table.version} >= 1`),
    index('carts_restaurant_id_idx').on(table.restaurantId),
  ],
);

export const cartItems = pgTable(
  'cart_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    cartId: uuid('cart_id')
      .notNull()
      .references(() => carts.id, { onDelete: 'cascade' }),
    dishId: text('dish_id')
      .notNull()
      .references(() => dishes.id, { onDelete: 'restrict' }),
    quantity: integer('quantity').notNull(),
    unitPricePaise: integer('unit_price_paise').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('cart_items_cart_dish_unique').on(table.cartId, table.dishId),
    check('cart_items_quantity_positive_check', sql`${table.quantity} > 0`),
    check('cart_items_unit_price_positive_check', sql`${table.unitPricePaise} > 0`),
    index('cart_items_cart_id_idx').on(table.cartId),
    index('cart_items_dish_id_idx').on(table.dishId),
  ],
);

export const orderConfirmations = pgTable(
  'order_confirmations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    cartId: uuid('cart_id')
      .notNull()
      .references(() => carts.id, { onDelete: 'cascade' }),
    cartVersion: integer('cart_version').notNull(),
    cartFingerprint: text('cart_fingerprint').notNull(),
    restaurantId: text('restaurant_id')
      .notNull()
      .references(() => restaurants.id, { onDelete: 'restrict' }),
    subtotalPaise: integer('subtotal_paise').notNull(),
    deliveryFeePaise: integer('delivery_fee_paise').notNull().default(0),
    taxPaise: integer('tax_paise').notNull().default(0),
    totalPaise: integer('total_paise').notNull(),
    deliveryAddress: text('delivery_address').notNull(),
    deliveryLat: doublePrecision('delivery_lat').notNull(),
    deliveryLng: doublePrecision('delivery_lng').notNull(),
    etaMinutes: integer('eta_minutes').notNull(),
    userDiet: dietEnum('user_diet').notNull(),
    effectiveAllergens: text('effective_allergens')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    strictBudgetPaise: integer('strict_budget_paise'),
    maxEtaMinutes: integer('max_eta_minutes'),
    specialInstructions: text('special_instructions'),
    requiresHighValueReconfirm: boolean('requires_high_value_reconfirm')
      .notNull()
      .default(false),
    reconfirmedAt: timestamp('reconfirmed_at', { withTimezone: true }),
    confirmationTokenHash: text('confirmation_token_hash').notNull().unique(),
    status: orderConfirmationStatusEnum('status').notNull().default('pending'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'order_confirmations_totals_non_negative_check',
      sql`${table.subtotalPaise} >= 0 AND ${table.deliveryFeePaise} >= 0 AND ${table.taxPaise} >= 0 AND ${table.totalPaise} >= 0`,
    ),
    check('order_confirmations_cart_version_check', sql`${table.cartVersion} >= 1`),
    index('order_confirmations_user_status_idx').on(table.userId, table.status),
    index('order_confirmations_cart_id_idx').on(table.cartId),
    index('order_confirmations_expires_at_idx').on(table.expiresAt),
  ],
);

// ---------------------------------------------------------------------------
// Orders, Order Items, Order Status Events
// ---------------------------------------------------------------------------

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderNumber: text('order_number').notNull().unique(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    restaurantId: text('restaurant_id')
      .notNull()
      .references(() => restaurants.id, { onDelete: 'restrict' }),
    confirmationId: uuid('confirmation_id')
      .unique()
      .references(() => orderConfirmations.id, { onDelete: 'set null' }),
    idempotencyKey: text('idempotency_key'),
    status: orderStatusEnum('status').notNull().default('PLACED'),
    subtotalPaise: integer('subtotal_paise').notNull(),
    deliveryFeePaise: integer('delivery_fee_paise').notNull().default(0),
    taxPaise: integer('tax_paise').notNull().default(0),
    totalPaise: integer('total_paise').notNull(),
    deliveryAddress: text('delivery_address').notNull(),
    deliveryLat: doublePrecision('delivery_lat').notNull(),
    deliveryLng: doublePrecision('delivery_lng').notNull(),
    etaMinutes: integer('eta_minutes').notNull(),
    specialInstructions: text('special_instructions'),
    cancellationReason: text('cancellation_reason'),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    placedAt: timestamp('placed_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('orders_user_idempotency_key_unique').on(
      table.userId,
      table.idempotencyKey,
    ),
    check(
      'orders_totals_non_negative_check',
      sql`${table.subtotalPaise} >= 0 AND ${table.deliveryFeePaise} >= 0 AND ${table.taxPaise} >= 0 AND ${table.totalPaise} >= 0`,
    ),
    check('orders_eta_positive_check', sql`${table.etaMinutes} > 0`),
    index('orders_user_created_idx').on(table.userId, table.createdAt),
    index('orders_restaurant_id_idx').on(table.restaurantId),
    index('orders_status_idx').on(table.status),
  ],
);

export const orderItems = pgTable(
  'order_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    dishId: text('dish_id')
      .notNull()
      .references(() => dishes.id, { onDelete: 'restrict' }),
    dishNameSnapshot: text('dish_name_snapshot').notNull(),
    vegTypeSnapshot: vegTypeEnum('veg_type_snapshot').notNull(),
    allergensSnapshot: text('allergens_snapshot')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    unitPricePaise: integer('unit_price_paise').notNull(),
    quantity: integer('quantity').notNull(),
    lineTotalPaise: integer('line_total_paise').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('order_items_quantity_positive_check', sql`${table.quantity} > 0`),
    check('order_items_unit_price_positive_check', sql`${table.unitPricePaise} > 0`),
    check('order_items_line_total_positive_check', sql`${table.lineTotalPaise} > 0`),
    index('order_items_order_id_idx').on(table.orderId),
    index('order_items_dish_id_idx').on(table.dishId),
  ],
);

export const orderStatusEvents = pgTable(
  'order_status_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    fromStatus: orderStatusEnum('from_status'),
    toStatus: orderStatusEnum('to_status').notNull(),
    actorType: text('actor_type').notNull(),
    actorId: text('actor_id'),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('order_status_events_order_created_idx').on(table.orderId, table.createdAt),
  ],
);

// ---------------------------------------------------------------------------
// Conversations, Messages, Tool-Call Logs
// ---------------------------------------------------------------------------

export const agentOutcomeEnum = pgEnum('agent_outcome', [
  'completed',
  'clarification',
  'awaiting_confirmation',
  'order_placed',
  'cancelled',
  'error',
  'limit_reached',
]);

export const costMeasurementEnum = pgEnum('cost_measurement', [
  'measured',
  'estimated',
  'unavailable',
]);

export const conversations = pgTable(
  'conversations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title'),
    sessionNumber: integer('session_number').notNull().default(1),
    /** Structured agent conversation state (never includes raw confirmation tokens). */
    state: jsonb('state').$type<Record<string, unknown>>(),
    /** Server-only raw confirmation_id binding; NEVER returned in API responses, SSE, or LLM context. */
    internalConfirmationId: text('internal_confirmation_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('conversations_user_updated_idx').on(table.userId, table.updatedAt),
  ],
);

export const agentTurnLogs = pgTable(
  'agent_turn_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    requestId: text('request_id'),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    modelCallCount: integer('model_call_count').notNull().default(0),
    executedToolCallCount: integer('executed_tool_call_count').notNull().default(0),
    blockedToolCallCount: integer('blocked_tool_call_count').notNull().default(0),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    estimatedCostUsd: doublePrecision('estimated_cost_usd'),
    costMeasurement: costMeasurementEnum('cost_measurement').notNull().default('unavailable'),
    totalLatencyMs: integer('total_latency_ms').notNull(),
    toolLatencies: jsonb('tool_latencies').$type<Array<{ toolName: string; durationMs: number; status: string }>>(),
    errors: jsonb('errors').$type<Array<{ code: string; message: string }>>(),
    recoveryAttempts: integer('recovery_attempts').notNull().default(0),
    outcome: agentOutcomeEnum('outcome').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('agent_turn_logs_conv_created_idx').on(table.conversationId, table.createdAt),
    index('agent_turn_logs_user_created_idx').on(table.userId, table.createdAt),
    index('agent_turn_logs_outcome_idx').on(table.outcome),
  ],
);

export const messages = pgTable(
  'messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: messageRoleEnum('role').notNull(),
    content: text('content').notNull(),
    metadata: jsonb('metadata'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('messages_conversation_created_idx').on(table.conversationId, table.createdAt),
    index('messages_user_id_idx').on(table.userId),
  ],
);

export const toolCallLogs = pgTable(
  'tool_call_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    conversationId: uuid('conversation_id').references(() => conversations.id, {
      onDelete: 'set null',
    }),
    source: toolCallSourceEnum('source').notNull(),
    toolName: text('tool_name').notNull(),
    inputSummary: jsonb('input_summary'),
    outputSummary: jsonb('output_summary'),
    status: toolCallStatusEnum('status').notNull(),
    errorCode: text('error_code'),
    durationMs: integer('duration_ms'),
    requestId: text('request_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('tool_call_logs_user_created_idx').on(table.userId, table.createdAt),
    index('tool_call_logs_tool_name_idx').on(table.toolName),
    index('tool_call_logs_status_idx').on(table.status),
    index('tool_call_logs_created_at_idx').on(table.createdAt),
  ],
);

// ---------------------------------------------------------------------------
// Group Ordering (unguessable hashed invite tokens, isolated participant scope)
// ---------------------------------------------------------------------------

export const groupOrders = pgTable(
  'group_orders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    ownerUserId: uuid('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    restaurantId: text('restaurant_id').references(() => restaurants.id, {
      onDelete: 'set null',
    }),
    inviteTokenHash: text('invite_token_hash').notNull().unique(),
    status: groupOrderStatusEnum('status').notNull().default('open'),
    version: integer('version').notNull().default(1),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('group_orders_version_positive_check', sql`${table.version} >= 1`),
    index('group_orders_owner_idx').on(table.ownerUserId),
    index('group_orders_expires_idx').on(table.expiresAt),
  ],
);

export const groupOrderParticipants = pgTable(
  'group_order_participants',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    groupOrderId: uuid('group_order_id')
      .notNull()
      .references(() => groupOrders.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    displayName: text('display_name').notNull(),
    diet: dietEnum('diet').notNull().default('veg'),
    allergens: text('allergens')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    participantTokenHash: text('participant_token_hash').notNull().unique(),
    isOwner: boolean('is_owner').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('group_participants_group_idx').on(table.groupOrderId),
  ],
);

export const groupOrderItems = pgTable(
  'group_order_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    groupOrderId: uuid('group_order_id')
      .notNull()
      .references(() => groupOrders.id, { onDelete: 'cascade' }),
    participantId: uuid('participant_id')
      .notNull()
      .references(() => groupOrderParticipants.id, { onDelete: 'cascade' }),
    dishId: text('dish_id')
      .notNull()
      .references(() => dishes.id, { onDelete: 'restrict' }),
    quantity: integer('quantity').notNull(),
    unitPricePaise: integer('unit_price_paise').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('group_items_unique_idx').on(
      table.groupOrderId,
      table.participantId,
      table.dishId,
    ),
    check('group_items_qty_positive_check', sql`${table.quantity} > 0`),
    check('group_items_price_positive_check', sql`${table.unitPricePaise} > 0`),
    index('group_items_group_idx').on(table.groupOrderId),
  ],
);
