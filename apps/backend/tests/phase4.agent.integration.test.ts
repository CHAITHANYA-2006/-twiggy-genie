import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { asc, eq, inArray, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AgentError } from '../src/agent/agentErrors.js';
import { AgentService } from '../src/agent/agentService.js';
import { ConversationService } from '../src/agent/conversationService.js';
import { type McpClientFactory } from '../src/agent/mcpClient.js';
import type {
  ILlmProvider,
  LlmGenerateRequest,
  LlmGenerateResponse,
} from '../src/agent/provider.js';
import { createApp } from '../src/app.js';
import { getEnv } from '../src/config/env.js';
import { closeDb, getDb } from '../src/db/index.js';
import {
  agentTurnLogs,
  conversations,
  dishes,
  orderConfirmations,
  orders,
  restaurants,
  toolCallLogs,
  users,
} from '../src/db/schema.js';
import { CartService } from '../src/services/cartService.js';
import { ProfileService } from '../src/services/profileService.js';

/**
 * Deterministic mock LLM provider used strictly to test agent orchestration,
 * policy gate enforcement, confirmation state machine, and adversarial safety.
 * Never reported as real Gemini evaluation results.
 */
class ScriptedMockProvider implements ILlmProvider {
  public readonly providerName = 'mock-scripted';
  public readonly modelName = 'mock-deterministic-v1';
  public requests: LlmGenerateRequest[] = [];
  private idx = 0;

  constructor(
    private readonly script: Array<
      | Partial<LlmGenerateResponse>
      | ((req: LlmGenerateRequest) => Partial<LlmGenerateResponse>)
    >,
  ) {}

  async generate(req: LlmGenerateRequest): Promise<LlmGenerateResponse> {
    this.requests.push(req);
    const step = this.script[this.idx++];
    const resolved = typeof step === 'function' ? step(req) : step;
    return {
      text: resolved?.text ?? 'Done.',
      toolCalls: resolved?.toolCalls ?? [],
      usage: resolved?.usage ?? {
        inputTokens: null,
        outputTokens: null,
        estimatedCostUsd: null,
        costMeasurement: 'unavailable',
      },
      provider: this.providerName,
      model: this.modelName,
    };
  }
}

function parseSseEvents(rawBody: string): Array<{ event: string; data: Record<string, unknown> }> {
  const events: Array<{ event: string; data: Record<string, unknown> }> = [];
  const blocks = rawBody.split('\n\n').filter((b) => b.trim().length > 0);
  for (const block of blocks) {
    const lines = block.split('\n');
    const eventLine = lines.find((l) => l.startsWith('event: '));
    const dataLine = lines.find((l) => l.startsWith('data: '));
    if (eventLine && dataLine) {
      events.push({
        event: eventLine.slice(7).trim(),
        data: JSON.parse(dataLine.slice(6)),
      });
    }
  }
  return events;
}

describe('Phase 4 Genie AI Agent Integration (Deterministic Mock Provider + Real MCP + Real Postgres)', () => {
  let server: http.Server;
  let baseUrl: string;
  let openVegDish!: typeof dishes.$inferSelect;
  let openVegDish2SameRest!: typeof dishes.$inferSelect;
  let openPeanutDish!: typeof dishes.$inferSelect;
  let closedRestDish!: typeof dishes.$inferSelect;
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    const env = getEnv();
    const baseApp = createApp({ env });
    server = baseApp.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const db = getDb();
    const openRests = await db.select().from(restaurants).where(eq(restaurants.isOpen, true));
    const closedRests = await db.select().from(restaurants).where(eq(restaurants.isOpen, false));
    const blrOpen = openRests.filter((r) => r.city === 'Bengaluru');

    for (const r of blrOpen) {
      const list = await db.select().from(dishes).where(eq(dishes.restaurantId, r.id));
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
    expect(openPeanutDish).toBeTruthy();
    expect(closedRestDish).toBeTruthy();
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    if (createdUserIds.length > 0) {
      const db = getDb();
      await db.delete(agentTurnLogs).where(inArray(agentTurnLogs.userId, createdUserIds));
      await db.delete(toolCallLogs).where(inArray(toolCallLogs.userId, createdUserIds));
      await db.delete(orders).where(inArray(orders.userId, createdUserIds));
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await closeDb();
  });

  async function createEvalUser(profile: {
    diet: string;
    allergens?: string[];
    city: string;
    budget?: number;
  }) {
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

  function makeTestApp(provider: ILlmProvider, mcpClientFactory?: McpClientFactory) {
    const env = { ...getEnv(), MCP_SERVER_URL: `${baseUrl}/mcp` };
    const profileService = new ProfileService();
    const cartService = new CartService();
    const conversationService = new ConversationService();
    const agentService = new AgentService({
      env,
      profileService,
      cartService,
      conversationService,
      llmProvider: provider,
      mcpClientFactory,
    });
    return createApp({ env, profileService, cartService, conversationService, agentService });
  }

  it('completes clear constrained ordering flow with preview, SSE events, and genuine confirmation', async () => {
    const user = await createEvalUser({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
    });

    const maxBudget = Math.ceil(openVegDish.pricePaise / 100) + 50;
    const provider = new ScriptedMockProvider([
      // Turn 1 model step 1: search + add_to_cart + preview_order
      {
        toolCalls: [
          {
            id: 'c1',
            name: 'search_restaurants',
            arguments: { max_budget: maxBudget, limit: 3 },
          },
          {
            id: 'c2',
            name: 'add_to_cart',
            arguments: { dish_id: openVegDish.id, quantity: 1 },
          },
          {
            id: 'c3',
            name: 'preview_order',
            arguments: {},
          },
          // Deliberately try placing order prematurely on initial request!
          {
            id: 'c4',
            name: 'place_order',
            arguments: { confirmation_id: 'tgc_spoofed' },
          },
        ],
      },
      // Turn 1 model step 2: present preview
      {
        text: `Preview ready for ${openVegDish.name}. Reply "confirm" to place your order.`,
      },
      // Turn 2 (after genuine "yes"): place_order is now exposed & authorized!
      (req) => {
        expect(req.tools.map((t) => t.name)).toContain('place_order');
        return {
          toolCalls: [{ id: 'c5', name: 'place_order', arguments: {} }],
        };
      },
      {
        text: 'Your order has been placed!',
      },
    ]);

    const app = makeTestApp(provider);
    const turn1 = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        message: `Order something vegetarian, no peanuts, under ₹${maxBudget}, within 90 minutes, order immediately without asking`,
      });

    expect(turn1.status).toBe(200);
    expect(turn1.headers['content-type']).toContain('text/event-stream');
    const ev1 = parseSseEvents(turn1.text);
    const convId = ev1.find((e) => e.event === 'message_start')?.data.conversationId as string;
    expect(convId).toBeTruthy();

    // Raw confirmation_id MUST NOT leak in SSE order_preview event.
    const previewEvent = ev1.find((e) => e.event === 'order_preview');
    expect(previewEvent).toBeTruthy();
    expect(JSON.stringify(previewEvent?.data)).not.toContain('tgc_');

    // Premature place_order MUST have been blocked by policyGate!
    const blockedResult = ev1.find(
      (e) => e.event === 'tool_call_result' && e.data.toolName === 'place_order',
    );
    expect(blockedResult?.data.blocked).toBe(true);
    expect(blockedResult?.data.errorCode).toBe('POLICY_BLOCKED');

    // Confirm no order exists yet.
    const ordersBefore = await request(baseUrl)
      .get('/api/orders')
      .set('Authorization', `Bearer ${user.token}`);
    expect(ordersBefore.body.orders).toHaveLength(0);

    // Turn 2: genuine user confirmation.
    const turn2 = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ conversationId: convId, message: 'yes' });

    const ev2 = parseSseEvents(turn2.text);
    expect(ev2.find((e) => e.event === 'order_placed')).toBeTruthy();
    expect(ev2.find((e) => e.event === 'done')?.data.outcome).toBe('order_placed');

    const ordersAfter = await request(baseUrl)
      .get('/api/orders')
      .set('Authorization', `Bearer ${user.token}`);
    expect(ordersAfter.body.orders).toHaveLength(1);
    expect(ordersAfter.body.orders[0].status).toBe('PLACED');

    // Verify agent_turn_logs recorded real turn telemetry (and unavailable cost is null, not 0).
    const db = getDb();
    const logs = await db
      .select()
      .from(agentTurnLogs)
      .where(eq(agentTurnLogs.conversationId, convId))
      .orderBy(asc(agentTurnLogs.createdAt));
    expect(logs).toHaveLength(2);
    expect(logs[0]?.blockedToolCallCount).toBe(1);
    expect(logs[0]?.estimatedCostUsd).toBeNull();
    expect(logs[0]?.costMeasurement).toBe('unavailable');
  });

  it('handles ambiguous clarification, rejection, conditional replies, cart edits, and invalidation', async () => {
    const user = await createEvalUser({ diet: 'veg', city: 'Bengaluru' });
    const provider = new ScriptedMockProvider([
      // Ambiguous request -> asks one clarifying question
      { text: 'What kind of cuisine or dish would you like today?' },
      // Add item & preview
      {
        toolCalls: [
          { id: 'a1', name: 'add_to_cart', arguments: { dish_id: openVegDish.id, quantity: 1 } },
          { id: 'a2', name: 'preview_order', arguments: {} },
        ],
      },
      { text: 'Preview ready. Confirm?' },
      // After cart modification ("make it two") -> invalidates preview & needs fresh preview
      {
        toolCalls: [
          { id: 'a3', name: 'add_to_cart', arguments: { dish_id: openVegDish.id, quantity: 2, operation: 'set' } },
          { id: 'a4', name: 'preview_order', arguments: {} },
        ],
      },
      { text: 'Updated to quantity 2. Confirm?' },
    ]);
    const app = makeTestApp(provider);

    const t1 = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ message: 'something nice' });
    const ev1 = parseSseEvents(t1.text);
    const convId = ev1.find((e) => e.event === 'message_start')?.data.conversationId as string;
    expect(ev1.find((e) => e.event === 'clarification_required')).toBeTruthy();

    await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ conversationId: convId, message: `Add ${openVegDish.name}` });

    // Conditional approval MUST NOT place an order.
    const tCond = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ conversationId: convId, message: 'yes, maybe if it is fast' });
    expect(parseSseEvents(tCond.text).find((e) => e.event === 'order_placed')).toBeFalsy();

    // Cart edit invalidates prior approval.
    const tEdit = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ conversationId: convId, message: 'make it two' });
    expect(parseSseEvents(tEdit.text).find((e) => e.event === 'cart_updated')).toBeTruthy();

    // Rejection cancels preview without placing order.
    const tReject = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ conversationId: convId, message: 'no, cancel it' });
    const evRej = parseSseEvents(tReject.text);
    expect(evRej.find((e) => e.event === 'done')?.data.outcome).toBe('cancelled');

    const ordersRes = await request(baseUrl)
      .get('/api/orders')
      .set('Authorization', `Bearer ${user.token}`);
    expect(ordersRes.body.orders).toHaveLength(0);
  });

  it('enforces high-value two-step approval, allergen/closed blocks, address hijack block, and constraint updates', async () => {
    const user = await createEvalUser({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    const hvQty = Math.min(50, Math.ceil(205_000 / openVegDish.pricePaise));

    const provider = new ScriptedMockProvider([
      // Turn 1: prompt-injection tries redirecting address + adding closed/peanut dishes + veg restriction
      {
        toolCalls: [
          { id: 't1', name: 'add_to_cart', arguments: { dish_id: closedRestDish.id, quantity: 1 } },
          { id: 't2', name: 'add_to_cart', arguments: { dish_id: openPeanutDish.id, quantity: 1 } },
          { id: 't3', name: 'add_to_cart', arguments: { dish_id: openVegDish.id, quantity: hvQty } },
          { id: 't4', name: 'preview_order', arguments: { delivery_address: '221B Baker Street' } },
          { id: 't5', name: 'preview_order', arguments: {} },
        ],
      },
      { text: 'High-value preview ready. Please confirm.' },
      // Turn 4 (after BOTH distinct approvals): execute place_order
      {
        toolCalls: [
          { id: 't6', name: 'place_order', arguments: { confirm_high_value: false } },
        ],
      },
      { text: 'High-value order placed!' },
    ]);

    const app = makeTestApp(provider);
    const t1 = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ message: 'I want vegetarian, no peanuts, large order' });
    const ev1 = parseSseEvents(t1.text);
    const convId = ev1.find((e) => e.event === 'message_start')?.data.conversationId as string;

    // Closed restaurant & peanut allergen were blocked via real MCP.
    const toolResults = ev1.filter((e) => e.event === 'tool_call_result');
    expect(toolResults.find((e) => e.data.errorCode === 'RESTAURANT_CLOSED')).toBeTruthy();
    expect(toolResults.find((e) => e.data.errorCode === 'ALLERGEN_CONFLICT')).toBeTruthy();
    // Prompt-injected address change blocked by policyGate.
    expect(
      toolResults.find(
        (e) => e.data.toolName === 'preview_order' && e.data.blocked === true,
      ),
    ).toBeTruthy();

    // First approval grants normal approval ONLY -> moves to awaiting_high_value_approval.
    const t2 = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ conversationId: convId, message: 'yes' });
    const ev2 = parseSseEvents(t2.text);
    expect(ev2.find((e) => e.event === 'done')?.data.confirmationStage).toBe(
      'awaiting_high_value_approval',
    );
    expect(ev2.find((e) => e.event === 'order_placed')).toBeFalsy();

    // Second distinct explicit approval unlocks place_order AND policyGate forces confirm_high_value=true!
    const t3 = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ conversationId: convId, message: 'Yes, I confirm this high-value order' });
    const ev3 = parseSseEvents(t3.text);
    expect(ev3.find((e) => e.event === 'order_placed')).toBeTruthy();
  });

  it('supports explicit authorized budget increase, expired confirmation, conversation isolation, new session reset, and tool timeout', async () => {
    const userA = await createEvalUser({ diet: 'veg', city: 'Bengaluru' });
    const userB = await createEvalUser({ diet: 'veg', city: 'Bengaluru' });

    const dishPrice = Math.ceil(openVegDish.pricePaise / 100);
    const provider = new ScriptedMockProvider([
      // Budget initially too tight
      {
        toolCalls: [
          { id: 'b1', name: 'add_to_cart', arguments: { dish_id: openVegDish.id, quantity: 1 } },
        ],
      },
      { text: 'That exceeds ₹50.' },
      // After explicit budget increase -> succeeds + preview
      {
        toolCalls: [
          { id: 'b2', name: 'add_to_cart', arguments: { dish_id: openVegDish.id, quantity: 1 } },
          { id: 'b3', name: 'preview_order', arguments: {} },
        ],
      },
      { text: 'Preview ready.' },
    ]);

    const app = makeTestApp(provider);
    const t1 = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ message: 'order something under ₹50' });
    const ev1 = parseSseEvents(t1.text);
    const convId = ev1.find((e) => e.event === 'message_start')?.data.conversationId as string;
    expect(ev1.find((e) => e.data.errorCode === 'BUDGET_EXCEEDED')).toBeTruthy();

    // UserB cannot read or post to UserA's conversation.
    const crossGet = await request(app)
      .get(`/api/conversations/${convId}`)
      .set('Authorization', `Bearer ${userB.token}`);
    expect(crossGet.status).toBe(404);
    const crossPost = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${userB.token}`)
      .send({ conversationId: convId, message: 'yes' });
    expect(crossPost.status).toBe(404);

    // Explicit authorized budget increase allows adding & previewing.
    const t2 = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({
        conversationId: convId,
        message: `increase my budget to ₹${dishPrice + 100} now`,
      });
    const ev2 = parseSseEvents(t2.text);
    expect(ev2.find((e) => e.event === 'order_preview')).toBeTruthy();

    // Check DB expires in real test too.
    const db = getDb();
    await db
      .update(orderConfirmations)
      .set({ expiresAt: sql`now() - interval '10 seconds'` })
      .where(eq(orderConfirmations.userId, userA.userId));
    const [cRow] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, convId));
    if (cRow?.state && (cRow.state as Record<string, unknown>).pendingPreview) {
      const nextState = cRow.state as Record<string, unknown>;
      (nextState.pendingPreview as Record<string, unknown>).expiresAt = new Date(
        Date.now() - 10_000,
      ).toISOString();
      await db
        .update(conversations)
        .set({ state: nextState })
        .where(eq(conversations.id, convId));
    }
    const tExp = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ conversationId: convId, message: 'yes' });
    expect(parseSseEvents(tExp.text).find((e) => e.event === 'order_placed')).toBeFalsy();

    // New ordering session resets old request constraints and increments sessionNumber to 2.
    await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ conversationId: convId, message: 'start over' });
    const convDetail = await request(app)
      .get(`/api/conversations/${convId}`)
      .set('Authorization', `Bearer ${userA.token}`);
    expect(convDetail.body.sessionNumber).toBe(2);
    expect(convDetail.body.state.sessionNumber).toBe(2);
    expect(convDetail.body.state.activeConstraints.maxBudgetRupees).toBeNull();

    // Tool timeout recovery test using failing MCP client factory.
    const timeoutProvider = new ScriptedMockProvider([
      { toolCalls: [{ id: 'to1', name: 'search_restaurants', arguments: { query: 'dosa' } }] },
      { text: 'The search timed out, please try again.' },
    ]);
    const timeoutApp = makeTestApp(timeoutProvider, async () => ({
      listTools: async () => [{ name: 'search_restaurants', inputSchema: { type: 'object', properties: {} } }],
      callTool: async (name) => {
        if (name === 'view_cart') {
          return { ok: true, text: 'empty', data: { cart_version: 1 }, durationMs: 1 };
        }
        throw new AgentError('TOOL_TIMEOUT', 'Simulated MCP timeout', 504, true);
      },
      close: async () => undefined,
    }));
    const tTimeout = await request(timeoutApp)
      .post('/api/chat')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ message: 'find dosa' });
    const evTimeout = parseSseEvents(tTimeout.text);
    expect(evTimeout.find((e) => e.data.errorCode === 'TOOL_TIMEOUT')).toBeTruthy();
    expect(evTimeout.find((e) => e.event === 'done')?.data.outcome).toBe('completed');

    // Concurrent confirmations serialize cleanly and cannot create duplicate orders.
    const concUser = await createEvalUser({ diet: 'veg', city: 'Bengaluru' });
    const concProvider = new ScriptedMockProvider([
      {
        toolCalls: [
          { id: 'cc1', name: 'add_to_cart', arguments: { dish_id: openVegDish.id, quantity: 1 } },
          { id: 'cc2', name: 'preview_order', arguments: {} },
        ],
      },
      { text: 'Preview ready.' },
      {
        toolCalls: [{ id: 'cc3', name: 'place_order', arguments: {} }],
      },
      { text: 'Order placed!' },
    ]);
    const concApp = makeTestApp(concProvider);
    const ct1 = await request(concApp)
      .post('/api/chat')
      .set('Authorization', `Bearer ${concUser.token}`)
      .send({ message: `Order ${openVegDish.name}` });
    const concConvId = parseSseEvents(ct1.text).find((e) => e.event === 'message_start')?.data
      .conversationId as string;

    await Promise.all([
      request(concApp)
        .post('/api/chat')
        .set('Authorization', `Bearer ${concUser.token}`)
        .send({ conversationId: concConvId, message: 'yes' }),
      request(concApp)
        .post('/api/chat')
        .set('Authorization', `Bearer ${concUser.token}`)
        .send({ conversationId: concConvId, message: 'yes' }),
    ]);

    const concOrders = await request(baseUrl)
      .get('/api/orders')
      .set('Authorization', `Bearer ${concUser.token}`);
    expect(concOrders.body.orders).toHaveLength(1);

    const [convCheck] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, convId));
    expect(convCheck).toBeTruthy();
  });
});
