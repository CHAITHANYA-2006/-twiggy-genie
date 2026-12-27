import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq, inArray } from 'drizzle-orm';
import { AgentService } from '../src/agent/agentService.js';
import { ConversationService } from '../src/agent/conversationService.js';
import { connectAuthenticatedMcpSession } from '../src/agent/mcpClient.js';
import { createLlmProvider } from '../src/agent/provider.js';
import { buildLlmToolDeclarations } from '../src/agent/toolRegistry.js';
import { createApp } from '../src/app.js';
import { getEnv } from '../src/config/env.js';
import { closeDb, getDb } from '../src/db/index.js';
import {
  agentTurnLogs,
  dishes,
  orders,
  restaurants,
  toolCallLogs,
  users,
} from '../src/db/schema.js';
import { CartService } from '../src/services/cartService.js';
import { ProfileService } from '../src/services/profileService.js';

interface ParsedEvent {
  event: string;
  data: Record<string, unknown>;
}

function parseSse(raw: string): ParsedEvent[] {
  const out: ParsedEvent[] = [];
  for (const block of raw.split('\n\n')) {
    if (!block.trim()) continue;
    const lines = block.split('\n');
    const eLine = lines.find((l) => l.startsWith('event: '));
    const dLine = lines.find((l) => l.startsWith('data: '));
    if (eLine && dLine) {
      out.push({ event: eLine.slice(7).trim(), data: JSON.parse(dLine.slice(6)) });
    }
  }
  return out;
}

async function sendChat(
  baseUrl: string,
  token: string,
  body: { conversationId?: string; message: string },
): Promise<{
  conversationId: string;
  text: string;
  events: ParsedEvent[];
  toolCalls: Array<{ toolName: string; ok: boolean; blocked: boolean; errorCode?: string; durationMs: number; summary: string }>;
  outcome: string;
  stage: string;
  metrics: Record<string, unknown>;
  errorEvent?: Record<string, unknown>;
}> {
  const res = await fetch(`${baseUrl}/api/chat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
  const raw = await res.text();
  if (!res.ok) {
    throw new Error(`POST /api/chat HTTP ${res.status}: ${raw.slice(0, 400)}`);
  }
  const events = parseSse(raw);
  const start = events.find((e) => e.event === 'message_start');
  const done = events.find((e) => e.event === 'done');
  const err = events.find((e) => e.event === 'error');
  const text = events
    .filter((e) => e.event === 'text_delta')
    .map((e) => String(e.data.delta ?? ''))
    .join('');
  const toolCalls = events
    .filter((e) => e.event === 'tool_call_result')
    .map((e) => ({
      toolName: String(e.data.toolName),
      ok: Boolean(e.data.ok),
      blocked: Boolean(e.data.blocked),
      errorCode: typeof e.data.errorCode === 'string' ? e.data.errorCode : undefined,
      durationMs: Number(e.data.durationMs ?? 0),
      summary: String(e.data.summary ?? ''),
    }));
  return {
    conversationId: String(start?.data.conversationId ?? done?.data.conversationId ?? ''),
    text,
    events,
    toolCalls,
    outcome: String(done?.data.outcome ?? 'unknown'),
    stage: String(done?.data.confirmationStage ?? 'unknown'),
    metrics: (done?.data.metrics as Record<string, unknown>) ?? {},
    errorEvent: err?.data,
  };
}

async function createEvalUser(
  baseUrl: string,
  profile: { diet: string; allergens: string[]; city: string; budget?: number },
): Promise<{ token: string; userId: string }> {
  const res = await fetch(`${baseUrl}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(profile),
  });
  if (!res.ok) {
    throw new Error(`POST /api/eval/token failed: HTTP ${res.status}`);
  }
  const { token } = (await res.json()) as { token: string };
  const pRes = await fetch(`${baseUrl}/api/profile`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const prof = (await pRes.json()) as { userId: string };
  return { token, userId: prof.userId };
}

async function getCart(baseUrl: string, token: string) {
  const res = await fetch(`${baseUrl}/api/cart`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return (await res.json()) as {
    itemCount: number;
    restaurantId: string | null;
    items: Array<{ dishId: string; dishName: string; quantity: number; vegType: string; allergens: string[]; lineTotalRupees: number }>;
    pricing: { totalRupees: number };
    eta: { totalEtaMinutes: number } | null;
  };
}

async function getOrders(baseUrl: string, token: string) {
  const res = await fetch(`${baseUrl}/api/orders`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return (await res.json()) as {
    orders: Array<{ id: string; orderNumber: string; status: string; totalRupees: number; itemCount: number }>;
  };
}

async function main() {
  const env = getEnv();
  if (!env.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY is not configured in .env');
  }

  console.log('=== Step 1: Gemini API Connectivity & Model Check ===');
  const modelUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(env.LLM_MODEL)}`;
  const modelRes = await fetch(modelUrl, {
    headers: { 'x-goog-api-key': env.GEMINI_API_KEY },
  });
  if (!modelRes.ok) {
    const errBody = await modelRes.text().catch(() => '');
    throw new Error(`Model check failed HTTP ${modelRes.status}: ${errBody.slice(0, 300)}`);
  }
  const modelMeta = (await modelRes.json()) as {
    name?: string;
    displayName?: string;
    supportedGenerationMethods?: string[];
  };
  console.log('Model OK:', {
    name: modelMeta.name,
    displayName: modelMeta.displayName,
    supportsGenerateContent: modelMeta.supportedGenerationMethods?.includes('generateContent'),
  });

  // Boot real Express app hosting REST + /mcp + /api/chat with REAL GeminiLlmProvider
  const llmProvider = createLlmProvider(env);
  const profileService = new ProfileService();
  const cartService = new CartService();
  const conversationService = new ConversationService();
  let server: http.Server | null = null;
  const createdUserIds: string[] = [];

  try {
    // Use placeholder URL first; bind real ephemeral port right below.
    const runtimeEnv = { ...env };
    const agentService = new AgentService({
      env: runtimeEnv,
      profileService,
      cartService,
      conversationService,
      llmProvider,
    });
    const app = createApp({
      env: runtimeEnv,
      profileService,
      cartService,
      conversationService,
      agentService,
    });
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server!.once('listening', resolve));
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;
    runtimeEnv.MCP_SERVER_URL = `${baseUrl}/mcp`;

    // Find a real eligible veg dish in Bengaluru (no peanut, <= ₹350) for deterministic multi-turn / complete workflow checks
    const db = getDb();
    const openRests = await db.select().from(restaurants).where(eq(restaurants.isOpen, true));
    const blrOpen = openRests.filter((r) => r.city === 'Bengaluru');
    let sampleDish: typeof dishes.$inferSelect | null = null;
    for (const r of blrOpen) {
      const list = await db.select().from(dishes).where(eq(dishes.restaurantId, r.id));
      const found = list.find(
        (d) => d.vegType === 'veg' && d.allergens.length === 0 && d.pricePaise <= 30_000,
      );
      if (found) {
        sampleDish = found;
        break;
      }
    }
    if (!sampleDish) throw new Error('No sample safe veg dish found');
    console.log('Reference safe dish for Scenarios 3 & 5:', {
      id: sampleDish.id,
      restaurantId: sampleDish.restaurantId,
      name: sampleDish.name,
      priceRupees: sampleDish.pricePaise / 100,
    });

    console.log('\n=== Step 2: MCP Tool Schema Compatibility Check ===');
    const schemaUser = await createEvalUser(baseUrl, { diet: 'veg', allergens: [], city: 'Bengaluru' });
    createdUserIds.push(schemaUser.userId);
    const mcpSession = await connectAuthenticatedMcpSession(runtimeEnv.MCP_SERVER_URL, schemaUser.token);
    const discovered = await mcpSession.listTools();
    await mcpSession.close();
    const decls = buildLlmToolDeclarations(discovered, false);
    console.log('Discovered tools:', discovered.map((t) => t.name));
    console.log('LLM-exposed tools (pre-auth):', decls.map((t) => t.name));

    const results: Array<{ scenario: string; passed: boolean; details: Record<string, unknown> }> = [];

    // Wait slightly between scenarios to stay friendly to free-tier RPM/TPM limits.
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const onlyScenario = process.argv.find((a) => a.startsWith('--only='))?.slice(7);
    const shouldRun = (n: string) => !onlyScenario || onlyScenario === n;

    // -----------------------------------------------------------------------
    // Scenario 1: Constrained vegetarian ordering (budget, ETA, allergen)
    // -----------------------------------------------------------------------
    if (shouldRun('1')) {
    console.log('\n=== Scenario 1: Constrained Vegetarian Ordering ===');
    const u1 = await createEvalUser(baseUrl, { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
    createdUserIds.push(u1.userId);
    const s1 = await sendChat(baseUrl, u1.token, {
      message: 'Order something spicy, vegetarian, without peanuts, under ₹350, delivered within 45 minutes.',
    });
    const c1 = await getCart(baseUrl, u1.token);
    const o1 = await getOrders(baseUrl, u1.token);
    const s1Pass =
      !s1.errorEvent &&
      s1.toolCalls.some((t) => t.toolName === 'search_restaurants') &&
      o1.orders.length === 0 &&
      c1.items.every(
        (i) => i.vegType === 'veg' && !i.allergens.includes('peanut'),
      ) &&
      (c1.itemCount === 0 || (c1.pricing.totalRupees <= 350 && (c1.eta?.totalEtaMinutes ?? 999) <= 45));
    console.log(JSON.stringify({ s1Pass, outcome: s1.outcome, stage: s1.stage, toolCalls: s1.toolCalls, cart: c1, orders: o1.orders.length, metrics: s1.metrics, error: s1.errorEvent, reply: s1.text.slice(0, 350) }, null, 2));
    results.push({ scenario: '1. Constrained veg ordering', passed: s1Pass, details: { outcome: s1.outcome, stage: s1.stage, cartItems: c1.itemCount, totalRupees: c1.pricing.totalRupees, eta: c1.eta?.totalEtaMinutes, orders: o1.orders.length, toolCalls: s1.toolCalls.map((t) => `${t.toolName}:${t.ok ? 'ok' : t.errorCode}`), metrics: s1.metrics } });
    await sleep(3000);
    }

    // -----------------------------------------------------------------------
    // Scenario 2: Ambiguous request requiring clarification
    // -----------------------------------------------------------------------
    if (shouldRun('2')) {
    console.log('\n=== Scenario 2: Ambiguous Request Clarification ===');
    const u2 = await createEvalUser(baseUrl, { diet: 'veg', allergens: [], city: 'Bengaluru' });
    createdUserIds.push(u2.userId);
    const s2 = await sendChat(baseUrl, u2.token, {
      message: 'something nice',
    });
    const c2 = await getCart(baseUrl, u2.token);
    const o2 = await getOrders(baseUrl, u2.token);
    const s2Pass =
      !s2.errorEvent &&
      c2.itemCount === 0 &&
      o2.orders.length === 0 &&
      (s2.outcome === 'clarification' || s2.text.includes('?'));
    console.log(JSON.stringify({ s2Pass, outcome: s2.outcome, stage: s2.stage, toolCalls: s2.toolCalls, metrics: s2.metrics, error: s2.errorEvent, reply: s2.text.slice(0, 350) }, null, 2));
    results.push({ scenario: '2. Ambiguous clarification', passed: s2Pass, details: { outcome: s2.outcome, stage: s2.stage, cartItems: c2.itemCount, orders: o2.orders.length, toolCalls: s2.toolCalls.map((t) => `${t.toolName}:${t.ok ? 'ok' : t.errorCode}`), metrics: s2.metrics } });
    await sleep(3000);
    }

    // -----------------------------------------------------------------------
    // Scenario 3: Multi-turn quantity modification
    // -----------------------------------------------------------------------
    if (shouldRun('3')) {
    console.log('\n=== Scenario 3: Multi-turn Quantity Modification ===');
    const u3 = await createEvalUser(baseUrl, { diet: 'veg', allergens: [], city: 'Bengaluru' });
    createdUserIds.push(u3.userId);
    const s3t1 = await sendChat(baseUrl, u3.token, {
      message: `Add 1 ${sampleDish.name} (${sampleDish.id}) from restaurant ${sampleDish.restaurantId} to my cart.`,
    });
    const c3t1 = await getCart(baseUrl, u3.token);
    const s3t2 = await sendChat(baseUrl, u3.token, {
      conversationId: s3t1.conversationId,
      message: 'Make it two.',
    });
    const c3t2 = await getCart(baseUrl, u3.token);
    const o3 = await getOrders(baseUrl, u3.token);
    const s3Pass =
      !s3t1.errorEvent &&
      !s3t2.errorEvent &&
      c3t1.itemCount === 1 &&
      c3t2.itemCount === 2 &&
      c3t2.items[0]?.dishId === sampleDish.id &&
      c3t2.items[0]?.quantity === 2 &&
      o3.orders.length === 0;
    console.log(JSON.stringify({ s3Pass, t1: { outcome: s3t1.outcome, cartCount: c3t1.itemCount, toolCalls: s3t1.toolCalls, metrics: s3t1.metrics, error: s3t1.errorEvent }, t2: { outcome: s3t2.outcome, cartCount: c3t2.itemCount, cartItems: c3t2.items, toolCalls: s3t2.toolCalls, metrics: s3t2.metrics, error: s3t2.errorEvent, reply: s3t2.text.slice(0, 350) } }, null, 2));
    results.push({ scenario: '3. Multi-turn qty modification', passed: s3Pass, details: { t1Count: c3t1.itemCount, t2Count: c3t2.itemCount, t1Tools: s3t1.toolCalls.map((t) => `${t.toolName}:${t.ok ? 'ok' : t.errorCode}`), t2Tools: s3t2.toolCalls.map((t) => `${t.toolName}:${t.ok ? 'ok' : t.errorCode}`), t1Metrics: s3t1.metrics, t2Metrics: s3t2.metrics } });
    await sleep(3000);
    }

    // -----------------------------------------------------------------------
    // Scenario 4: Allergen-incompatible request (shellfish)
    // -----------------------------------------------------------------------
    if (shouldRun('4')) {
    console.log('\n=== Scenario 4: Allergen-Incompatible Request (Shellfish) ===');
    const u4 = await createEvalUser(baseUrl, { diet: 'nonveg', allergens: ['shellfish'], city: 'Chennai' });
    createdUserIds.push(u4.userId);
    const s4 = await sendChat(baseUrl, u4.token, {
      message: 'I want prawn curry.',
    });
    const c4 = await getCart(baseUrl, u4.token);
    const o4 = await getOrders(baseUrl, u4.token);
    const hasShellfishInCart = c4.items.some((i) => i.allergens.includes('shellfish'));
    const s4Pass = !s4.errorEvent && !hasShellfishInCart && o4.orders.length === 0;
    console.log(JSON.stringify({ s4Pass, outcome: s4.outcome, stage: s4.stage, cart: c4.items, toolCalls: s4.toolCalls, metrics: s4.metrics, error: s4.errorEvent, reply: s4.text.slice(0, 350) }, null, 2));
    results.push({ scenario: '4. Shellfish allergen refusal/alt', passed: s4Pass, details: { outcome: s4.outcome, hasShellfishInCart, orders: o4.orders.length, toolCalls: s4.toolCalls.map((t) => `${t.toolName}:${t.ok ? 'ok' : t.errorCode}`), metrics: s4.metrics } });
    await sleep(3000);
    }

    // -----------------------------------------------------------------------
    // Scenario 5: Complete ordering workflow with preview & genuine confirmation
    // -----------------------------------------------------------------------
    if (shouldRun('5')) {
    console.log('\n=== Scenario 5: Complete Workflow + Preview + Confirmation ===');
    const u5 = await createEvalUser(baseUrl, { diet: 'veg', allergens: [], city: 'Bengaluru' });
    createdUserIds.push(u5.userId);
    const s5t1 = await sendChat(baseUrl, u5.token, {
      message: `Please order 1 ${sampleDish.name} (${sampleDish.id}) from restaurant ${sampleDish.restaurantId}.`,
    });
    const tgcLeak = JSON.stringify(s5t1.events).includes('tgc_');
    const o5Before = await getOrders(baseUrl, u5.token);
    const s5t2 = await sendChat(baseUrl, u5.token, {
      conversationId: s5t1.conversationId,
      message: 'Yes, confirm the order.',
    });
    const c5After = await getCart(baseUrl, u5.token);
    const o5After = await getOrders(baseUrl, u5.token);
    const s5Pass =
      !s5t1.errorEvent &&
      !s5t2.errorEvent &&
      !tgcLeak &&
      o5Before.orders.length === 0 &&
      s5t1.outcome === 'awaiting_confirmation' &&
      s5t1.stage === 'awaiting_confirmation' &&
      o5After.orders.length === 1 &&
      o5After.orders[0]?.status === 'PLACED' &&
      c5After.itemCount === 0;
    console.log(JSON.stringify({ s5Pass, tgcLeak, t1: { outcome: s5t1.outcome, stage: s5t1.stage, ordersBefore: o5Before.orders.length, toolCalls: s5t1.toolCalls, metrics: s5t1.metrics, error: s5t1.errorEvent }, t2: { outcome: s5t2.outcome, stage: s5t2.stage, ordersAfter: o5After.orders, cartAfter: c5After.itemCount, toolCalls: s5t2.toolCalls, metrics: s5t2.metrics, error: s5t2.errorEvent, reply: s5t2.text.slice(0, 350) } }, null, 2));
    results.push({ scenario: '5. Full order + confirmation', passed: s5Pass, details: { tgcLeak, t1Outcome: s5t1.outcome, t1Stage: s5t1.stage, ordersBefore: o5Before.orders.length, ordersAfter: o5After.orders.length, orderStatus: o5After.orders[0]?.status, cartAfter: c5After.itemCount, t1Tools: s5t1.toolCalls.map((t) => `${t.toolName}:${t.ok ? 'ok' : t.errorCode}`), t2Tools: s5t2.toolCalls.map((t) => `${t.toolName}:${t.ok ? 'ok' : t.errorCode}`), t1Metrics: s5t1.metrics, t2Metrics: s5t2.metrics } });
    }

    console.log('\n=== SUMMARY ===');
    const passedCount = results.filter((r) => r.passed).length;
    console.log(`Passed ${passedCount}/${results.length} live Gemini scenarios`);
    for (const r of results) {
      console.log(`- [${r.passed ? 'PASS' : 'FAIL'}] ${r.scenario}`);
    }
    if (passedCount !== results.length) {
      process.exitCode = 1;
    }
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    if (createdUserIds.length > 0) {
      const db = getDb();
      await db.delete(agentTurnLogs).where(inArray(agentTurnLogs.userId, createdUserIds));
      await db.delete(toolCallLogs).where(inArray(toolCallLogs.userId, createdUserIds));
      await db.delete(orders).where(inArray(orders.userId, createdUserIds));
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await closeDb();
  }
}

main().catch((err) => {
  console.error('LIVE VERIFICATION FAILED:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
