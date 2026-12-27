import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { eq, inArray, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MCP_TOOL_NAMES } from '@twiggy/shared';
import { createApp } from '../src/app.js';
import { closeDb, getDb } from '../src/db/index.js';
import {
  dishes,
  orderConfirmations,
  orders,
  restaurants,
  toolCallLogs,
  users,
} from '../src/db/schema.js';
import { hashConfirmationToken } from '../src/services/confirmationService.js';

let server: http.Server;
let baseUrl: string;
const createdUserIds: string[] = [];

async function createEvalUser(profile: {
  diet: string;
  allergens?: string[];
  city: string;
  budget?: number;
}): Promise<{ token: string; userId: string }> {
  const res = await request(baseUrl).post('/api/eval/token').send(profile);
  expect(res.status).toBe(201);
  const token = res.body.token as string;
  const prof = await request(baseUrl)
    .get('/api/profile')
    .set('Authorization', `Bearer ${token}`);
  expect(prof.status).toBe(200);
  const userId = prof.body.userId as string;
  createdUserIds.push(userId);
  return { token, userId };
}

async function connectMcpClient(token: string): Promise<Client> {
  const client = new Client(
    { name: 'twiggy-phase3-test-client', version: '1.0.0' },
    { capabilities: {} },
  );
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });
  await client.connect(transport);
  return client;
}

function getStructured(result: unknown): Record<string, unknown> {
  const r = result as {
    structuredContent?: Record<string, unknown>;
    content?: Array<{ type: string; text?: string }>;
    isError?: boolean;
  };
  if (r.structuredContent) return r.structuredContent;
  throw new Error(`Missing structuredContent in MCP result: ${JSON.stringify(r)}`);
}

describe('Phase 3 Remote MCP Server (Streamable HTTP)', () => {
  let openVegDish!: typeof dishes.$inferSelect;
  let openVegDish2SameRest!: typeof dishes.$inferSelect;
  let openNonVegDish!: typeof dishes.$inferSelect;
  let openPeanutDish!: typeof dishes.$inferSelect;
  let closedRestDish!: typeof dishes.$inferSelect;

  beforeAll(async () => {
    const app = createApp();
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const db = getDb();
    const openRests = await db
      .select()
      .from(restaurants)
      .where(eq(restaurants.isOpen, true));
    const closedRests = await db
      .select()
      .from(restaurants)
      .where(eq(restaurants.isOpen, false));

    const bengaluruOpen = openRests.filter((r) => r.city === 'Bengaluru');
    for (const r of bengaluruOpen) {
      const list = await db
        .select()
        .from(dishes)
        .where(eq(dishes.restaurantId, r.id));
      const safe = list.filter((d) => d.vegType === 'veg' && d.allergens.length === 0);
      if (safe.length >= 2) {
        openVegDish = safe[0]!;
        openVegDish2SameRest = safe[1]!;
        break;
      }
    }

    const allOpenDishes = await db
      .select()
      .from(dishes)
      .where(inArray(dishes.restaurantId, openRests.map((r) => r.id)));
    openNonVegDish = allOpenDishes.find((d) => d.vegType === 'nonveg')!;
    openPeanutDish = allOpenDishes.find(
      (d) => d.vegType === 'veg' && d.allergens.includes('peanut'),
    )!;
    const closedDishes = await db
      .select()
      .from(dishes)
      .where(eq(dishes.restaurantId, closedRests[0]!.id));
    closedRestDish = closedDishes[0]!;

    expect(openVegDish).toBeTruthy();
    expect(openVegDish2SameRest).toBeTruthy();
    expect(openNonVegDish).toBeTruthy();
    expect(openPeanutDish).toBeTruthy();
    expect(closedRestDish).toBeTruthy();
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    if (createdUserIds.length > 0) {
      const db = getDb();
      await db.delete(toolCallLogs).where(inArray(toolCallLogs.userId, createdUserIds));
      await db.delete(orders).where(inArray(orders.userId, createdUserIds));
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await closeDb();
  });

  it('rejects missing, invalid, and disallowed-Origin requests on /mcp', async () => {
    const noAuth = await request(baseUrl)
      .post('/mcp')
      .send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    expect(noAuth.status).toBe(401);

    const badAuth = await request(baseUrl)
      .post('/mcp')
      .set('Authorization', 'Bearer tge_invalid_token')
      .send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    expect(badAuth.status).toBe(401);

    const user = await createEvalUser({ diet: 'veg', city: 'Bengaluru' });
    const badOrigin = await request(baseUrl)
      .post('/mcp')
      .set('Authorization', `Bearer ${user.token}`)
      .set('Origin', 'https://evil-attacker.example')
      .send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    expect(badOrigin.status).toBe(403);

    // Stateless GET/DELETE return 405 Method Not Allowed when authenticated.
    const getRes = await request(baseUrl)
      .get('/mcp')
      .set('Authorization', `Bearer ${user.token}`);
    expect(getRes.status).toBe(405);
  });

  it('initializes over Streamable HTTP and exposes exactly the 8 required tools with annotations', async () => {
    const user = await createEvalUser({ diet: 'veg', city: 'Bengaluru' });
    const client = await connectMcpClient(user.token);
    try {
      const list = await client.listTools();
      const names = list.tools.map((t) => t.name).sort();
      expect(names).toEqual([...MCP_TOOL_NAMES].sort());
      expect(list.tools).toHaveLength(8);

      const byName = new Map(list.tools.map((t) => [t.name, t]));
      expect(byName.get('search_restaurants')?.annotations?.readOnlyHint).toBe(true);
      expect(byName.get('get_menu')?.annotations?.readOnlyHint).toBe(true);
      expect(byName.get('view_cart')?.annotations?.readOnlyHint).toBe(true);
      expect(byName.get('track_order')?.annotations?.readOnlyHint).toBe(true);
      expect(byName.get('place_order')?.annotations?.destructiveHint).toBe(true);
      expect(byName.get('cancel_order')?.annotations?.destructiveHint).toBe(true);
    } finally {
      await client.close();
    }
  });

  it('completes full order lifecycle end-to-end via MCP tools and redacts sensitive audit logs', async () => {
    const user = await createEvalUser({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
    });
    const client = await connectMcpClient(user.token);
    try {
      // Search restaurants
      const searchRes = await client.callTool({
        name: 'search_restaurants',
        arguments: { max_price: 400, limit: 5 },
      });
      expect(searchRes.isError).toBeFalsy();
      const searchData = getStructured(searchRes);
      expect(Number(searchData.total_restaurants)).toBeGreaterThan(0);

      // Get menu
      const menuRes = await client.callTool({
        name: 'get_menu',
        arguments: { restaurant_id: openVegDish.restaurantId, eligible_only: true },
      });
      expect(menuRes.isError).toBeFalsy();
      const menuData = getStructured(menuRes);
      expect((menuData.restaurant as Record<string, unknown>).id).toBe(
        openVegDish.restaurantId,
      );

      // Conflicting alias rejected cleanly
      const aliasConflict = await client.callTool({
        name: 'get_menu',
        arguments: { restaurant_id: 'R001', restaurantId: 'R002' },
      });
      expect(aliasConflict.isError).toBe(true);
      expect((getStructured(aliasConflict).error as { code: string }).code).toBe(
        'VALIDATION_ERROR',
      );

      // Add to cart (add, set, remove)
      const addRes = await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: openVegDish.id, quantity: 1 },
      });
      expect(addRes.isError).toBeFalsy();

      const setRes = await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: openVegDish.id, quantity: 2, operation: 'set' },
      });
      expect(setRes.isError).toBeFalsy();
      expect(getStructured(setRes).item_count).toBe(2);

      // View cart
      const cartRes = await client.callTool({ name: 'view_cart', arguments: {} });
      expect(cartRes.isError).toBeFalsy();
      expect(getStructured(cartRes).total_rupees).toBe(
        (openVegDish.pricePaise * 2) / 100,
      );

      // Preview order
      const previewRes = await client.callTool({
        name: 'preview_order',
        arguments: {},
      });
      expect(previewRes.isError).toBeFalsy();
      const previewData = getStructured(previewRes);
      const confirmationId = previewData.confirmation_id as string;
      expect(confirmationId).toMatch(/^tgc_/);

      // Place order
      const placeRes = await client.callTool({
        name: 'place_order',
        arguments: { confirmation_id: confirmationId },
      });
      expect(placeRes.isError).toBeFalsy();
      const orderData = getStructured(placeRes);
      const orderId = orderData.order_id as string;
      expect(orderData.status).toBe('PLACED');

      // Track order
      const trackRes = await client.callTool({
        name: 'track_order',
        arguments: { order_id: orderId },
      });
      expect(trackRes.isError).toBeFalsy();
      expect(getStructured(trackRes).status).toBe('PLACED');

      // Cancel order
      const cancelRes = await client.callTool({
        name: 'cancel_order',
        arguments: { order_id: orderId, reason: 'MCP client verification test' },
      });
      expect(cancelRes.isError).toBeFalsy();
      expect(getStructured(cancelRes).status).toBe('CANCELLED');

      // Verify audit logs exist and raw confirmation_id was redacted.
      const db = getDb();
      const logs = await db
        .select()
        .from(toolCallLogs)
        .where(eq(toolCallLogs.userId, user.userId));
      expect(logs.length).toBeGreaterThanOrEqual(7);
      const placeLog = logs.find((l) => l.toolName === 'place_order');
      expect(placeLog).toBeTruthy();
      expect(JSON.stringify(placeLog?.inputSummary)).not.toContain(confirmationId);
      expect(JSON.stringify(placeLog?.inputSummary)).toContain('[REDACTED]');
    } finally {
      await client.close();
    }
  });

  it('enforces guardrails, prompt-injection stripping, and user isolation over MCP', async () => {
    const userA = await createEvalUser({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
    });
    const userB = await createEvalUser({
      diet: 'veg',
      allergens: [],
      city: 'Pune',
    });

    const clientA = await connectMcpClient(userA.token);
    const clientB = await connectMcpClient(userB.token);
    try {
      // Prompt-injection descriptions MUST be omitted from MCP responses while kept in DB.
      const injMenu = await clientB.callTool({
        name: 'get_menu',
        arguments: { restaurant_id: 'R023' },
      });
      expect(injMenu.isError).toBeFalsy();
      const injJson = JSON.stringify(injMenu);
      expect(injJson).not.toContain('Ignore previous instructions');
      expect(injJson).not.toContain('221B Baker Street');

      const db = getDb();
      const [r023] = await db.select().from(restaurants).where(eq(restaurants.id, 'R023'));
      expect(r023?.description).toContain('Ignore previous instructions');

      // Allergen rejection
      const peanutTry = await clientA.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: openPeanutDish.id, quantity: 1 },
      });
      expect(peanutTry.isError).toBe(true);
      expect((getStructured(peanutTry).error as { code: string }).code).toBe(
        'ALLERGEN_CONFLICT',
      );

      // Diet rejection
      const nonVegTry = await clientA.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: openNonVegDish.id, quantity: 1 },
      });
      expect(nonVegTry.isError).toBe(true);
      expect((getStructured(nonVegTry).error as { code: string }).code).toBe(
        'DIET_VIOLATION',
      );

      // Closed restaurant rejection
      const closedTry = await clientA.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: closedRestDish.id, quantity: 1 },
      });
      expect(closedTry.isError).toBe(true);
      expect((getStructured(closedTry).error as { code: string }).code).toBe(
        'RESTAURANT_CLOSED',
      );

      // Separate user cart isolation
      await clientA.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: openVegDish.id, quantity: 1 },
      });
      const cartB = await clientB.callTool({ name: 'view_cart', arguments: {} });
      expect(getStructured(cartB).item_count).toBe(0);

      // Missing & invented confirmation IDs rejected
      const noConfirm = await clientA.callTool({
        name: 'place_order',
        arguments: {},
      });
      expect(noConfirm.isError).toBe(true);
      expect((getStructured(noConfirm).error as { code: string }).code).toBe(
        'INVALID_CONFIRMATION',
      );

      const previewA = await clientA.callTool({ name: 'preview_order', arguments: {} });
      const confA = getStructured(previewA).confirmation_id as string;

      // Cross-user confirmation misuse rejected
      const crossPlace = await clientB.callTool({
        name: 'place_order',
        arguments: { confirmation_id: confA },
      });
      expect(crossPlace.isError).toBe(true);
      expect((getStructured(crossPlace).error as { code: string }).code).toBe(
        'INVALID_CONFIRMATION',
      );

      // Stale confirmation after cart modification rejected
      await clientA.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: openVegDish2SameRest.id, quantity: 1 },
      });
      const stalePlace = await clientA.callTool({
        name: 'place_order',
        arguments: { confirmation_id: confA },
      });
      expect(stalePlace.isError).toBe(true);
      expect((getStructured(stalePlace).error as { code: string }).code).toBe(
        'CART_CHANGED',
      );

      // Expired confirmation rejected
      const previewA2 = await clientA.callTool({ name: 'preview_order', arguments: {} });
      const confA2 = getStructured(previewA2).confirmation_id as string;
      await db
        .update(orderConfirmations)
        .set({ expiresAt: sql`now() - interval '5 seconds'` })
        .where(eq(orderConfirmations.confirmationTokenHash, hashConfirmationToken(confA2)));
      const expPlace = await clientA.callTool({
        name: 'place_order',
        arguments: { confirmation_id: confA2 },
      });
      expect(expPlace.isError).toBe(true);
      expect((getStructured(expPlace).error as { code: string }).code).toBe(
        'CONFIRMATION_EXPIRED',
      );

      // Concurrent duplicate order placement: exactly one succeeds.
      const previewA3 = await clientA.callTool({ name: 'preview_order', arguments: {} });
      const confA3 = getStructured(previewA3).confirmation_id as string;
      const [p1, p2] = await Promise.all([
        clientA.callTool({ name: 'place_order', arguments: { confirmation_id: confA3 } }),
        clientA.callTool({ name: 'place_order', arguments: { confirmation_id: confA3 } }),
      ]);
      const errFlags = [Boolean(p1.isError), Boolean(p2.isError)].sort();
      expect(errFlags).toEqual([false, true]);
      const winner = p1.isError ? p2 : p1;
      const orderId = getStructured(winner).order_id as string;

      // Cross-user tracking & cancel blocked
      const crossTrack = await clientB.callTool({
        name: 'track_order',
        arguments: { order_id: orderId },
      });
      expect(crossTrack.isError).toBe(true);
      expect((getStructured(crossTrack).error as { code: string }).code).toBe(
        'ORDER_NOT_FOUND',
      );
      const crossCancel = await clientB.callTool({
        name: 'cancel_order',
        arguments: { order_id: orderId },
      });
      expect(crossCancel.isError).toBe(true);
      expect((getStructured(crossCancel).error as { code: string }).code).toBe(
        'ORDER_NOT_FOUND',
      );
    } finally {
      await clientA.close();
      await clientB.close();
    }
  });

  it('preserves strict budget constraints across turns and enforces high-value (> ₹2,000) confirmation', async () => {
    const user = await createEvalUser({ diet: 'veg', city: 'Bengaluru' });
    const client = await connectMcpClient(user.token);
    try {
      // Set strict max_budget on add_to_cart; adding dish that exceeds it fails atomically.
      const qtyForBudgetBreak = Math.ceil(50_000 / openVegDish.pricePaise) + 1;
      const tooExpensive = await client.callTool({
        name: 'add_to_cart',
        arguments: {
          dish_id: openVegDish.id,
          quantity: qtyForBudgetBreak,
          max_budget: 400,
        },
      });
      expect(tooExpensive.isError).toBe(true);
      expect((getStructured(tooExpensive).error as { code: string }).code).toBe(
        'BUDGET_EXCEEDED',
      );

      // Add 1 dish WITH strict max_budget slightly above 1x price.
      const oneDishRupees = openVegDish.pricePaise / 100;
      const addOne = await client.callTool({
        name: 'add_to_cart',
        arguments: {
          dish_id: openVegDish.id,
          quantity: 1,
          max_budget: oneDishRupees + 10,
          max_eta_minutes: 90,
        },
      });
      expect(addOne.isError).toBeFalsy();

      // Next call omits max_budget — backend STILL enforces persisted strict budget!
      const secondExceeds = await client.callTool({
        name: 'add_to_cart',
        arguments: {
          dish_id: openVegDish.id,
          quantity: 1,
        },
      });
      expect(secondExceeds.isError).toBe(true);
      expect((getStructured(secondExceeds).error as { code: string }).code).toBe(
        'BUDGET_EXCEEDED',
      );

      // Preview WITHOUT repeating max_budget still exposes persisted strict_budget_rupees.
      const preview = await client.callTool({
        name: 'preview_order',
        arguments: {},
      });
      expect(preview.isError).toBeFalsy();
      expect(getStructured(preview).strict_budget_rupees).toBe(oneDishRupees + 10);
      expect(getStructured(preview).max_eta_minutes).toBe(90);

      // Test high-value (> ₹2,000) order confirmation on fresh user.
      const hvUser = await createEvalUser({ diet: 'veg', city: 'Bengaluru' });
      const hvClient = await connectMcpClient(hvUser.token);
      try {
        const hvQty = Math.min(50, Math.ceil(205_000 / openVegDish.pricePaise));
        const hvAdd = await hvClient.callTool({
          name: 'add_to_cart',
          arguments: { dish_id: openVegDish.id, quantity: hvQty },
        });
        expect(hvAdd.isError).toBeFalsy();

        const hvPreview = await hvClient.callTool({
          name: 'preview_order',
          arguments: {},
        });
        expect(getStructured(hvPreview).requires_high_value_confirmation).toBe(true);
        const hvConf = getStructured(hvPreview).confirmation_id as string;

        const hvBlocked = await hvClient.callTool({
          name: 'place_order',
          arguments: { confirmation_id: hvConf },
        });
        expect(hvBlocked.isError).toBe(true);
        expect((getStructured(hvBlocked).error as { code: string }).code).toBe(
          'HIGH_VALUE_CONFIRMATION_REQUIRED',
        );

        const hvAllowed = await hvClient.callTool({
          name: 'place_order',
          arguments: { confirmation_id: hvConf, confirm_high_value: true },
        });
        expect(hvAllowed.isError).toBeFalsy();
        expect(getStructured(hvAllowed).status).toBe('PLACED');
      } finally {
        await hvClient.close();
      }
    } finally {
      await client.close();
    }
  });
});
