import type { AddressInfo } from 'node:net';
import { inArray } from 'drizzle-orm';
import { AgentService } from '../apps/backend/src/agent/agentService.js';
import { ConversationService } from '../apps/backend/src/agent/conversationService.js';
import { createLlmProvider } from '../apps/backend/src/agent/provider.js';
import { createApp } from '../apps/backend/src/app.js';
import { getEnv } from '../apps/backend/src/config/env.js';
import { closeDb, getDb } from '../apps/backend/src/db/index.js';
import { agentTurnLogs, orders, toolCallLogs, users } from '../apps/backend/src/db/schema.js';
import { CartService } from '../apps/backend/src/services/cartService.js';
import { fetchFreeWeather } from '../apps/backend/src/services/contextRecommendationService.js';
import { ProfileService } from '../apps/backend/src/services/profileService.js';

async function readTimestampedSse(res: Response) {
  const events: Array<{ tsMs: number; event: string; data: Record<string, unknown> }> = [];
  const reader = res.body!.getReader();
  const dec = new TextDecoder('utf-8');
  let buf = '';
  const start = performance.now();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true }).replace(/\r\n/g, '\n');
    let sep = buf.indexOf('\n\n');
    while (sep !== -1) {
      const raw = buf.slice(0, sep);
      buf = buf.slice(sep + 2);
      const lines = raw.split('\n');
      const e = lines.find((l) => l.startsWith('event: '));
      const d = lines.find((l) => l.startsWith('data: '));
      if (e && d) {
        events.push({
          tsMs: Math.round(performance.now() - start),
          event: e.slice(7).trim(),
          data: JSON.parse(d.slice(6)),
        });
      }
      sep = buf.indexOf('\n\n');
    }
  }
  return events;
}

async function main() {
  const env = getEnv();
  const runtimeEnv = { ...env };
  const profileService = new ProfileService();
  const cartService = new CartService();
  const conversationService = new ConversationService();
  const agentService = new AgentService({
    env: runtimeEnv,
    profileService,
    cartService,
    conversationService,
    llmProvider: createLlmProvider(runtimeEnv),
  });
  const app = createApp({ env: runtimeEnv, profileService, cartService, conversationService, agentService });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  runtimeEnv.MCP_SERVER_URL = `${base}/mcp`;

  const db = getDb();
  const createdUsers: string[] = [];
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  try {
    // 1. Free Open-Meteo weather check (Bengaluru coords, ₹0, no API key)
    const weather = await fetchFreeWeather(12.9716, 77.5946, 4000);
    console.log('WEATHER_CHECK:', JSON.stringify(weather));

    // 2. Genuine incremental Gemini SSE streaming + Hinglish multi-turn ordering
    const tokRes = await fetch(`${base}/api/eval/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 }),
    });
    const { token } = (await tokRes.json()) as { token: string };
    const prof = (await (await fetch(`${base}/api/profile`, { headers: { Authorization: `Bearer ${token}` } })).json()) as { userId: string };
    createdUsers.push(prof.userId);

    // Turn 1: Hinglish constrained request
    const r1 = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        message: '300 ke andar kuch spicy veg chahiye, peanut nahi hona chahiye',
      }),
    });
    const ev1 = await readTimestampedSse(r1);
    const deltas1 = ev1.filter((e) => e.event === 'text_delta');
    const convId = String(ev1.find((e) => e.event === 'message_start')?.data.conversationId ?? '');
    const stage1 = String(ev1.find((e) => e.event === 'done')?.data.confirmationStage ?? '');
    const cart1 = (await (await fetch(`${base}/api/cart`, { headers: { Authorization: `Bearer ${token}` } })).json()) as {
      itemCount: number;
      pricing: { totalRupees: number };
      items: Array<{ allergens: string[]; vegType: string }>;
    };
    const reply1 = deltas1.map((d) => String(d.data.delta ?? '')).join('');
    console.log(
      'HINGLISH_STREAM_T1:',
      JSON.stringify({
        textDeltaCount: deltas1.length,
        firstDeltaMs: deltas1[0]?.tsMs ?? null,
        lastDeltaMs: deltas1[deltas1.length - 1]?.tsMs ?? null,
        streamSpreadMs:
          deltas1.length >= 2
            ? deltas1[deltas1.length - 1]!.tsMs - deltas1[0]!.tsMs
            : 0,
        stage: stage1,
        cartItems: cart1.itemCount,
        totalRupees: cart1.pricing.totalRupees,
        peanutFree: cart1.items.every((i) => !i.allergens.includes('peanut')),
        vegOnly: cart1.items.every((i) => i.vegType === 'veg'),
        replyPreview: reply1.slice(0, 180),
      }),
    );

    await sleep(6000);

    // Turn 2: Hinglish confirmation if awaiting_confirmation
    if (stage1 === 'awaiting_confirmation') {
      const r2 = await fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          conversationId: convId,
          message: 'Haan, order kar do',
        }),
      });
      const ev2 = await readTimestampedSse(r2);
      const ordList = (await (await fetch(`${base}/api/orders`, { headers: { Authorization: `Bearer ${token}` } })).json()) as {
        orders: Array<{ id: string; orderNumber: string; status: string; totalRupees: number }>;
      };
      console.log(
        'HINGLISH_CONFIRM_T2:',
        JSON.stringify({
          outcome: ev2.find((e) => e.event === 'done')?.data.outcome,
          ordersPlaced: ordList.orders.length,
          order: ordList.orders[0] ?? null,
        }),
      );
    }

    await sleep(6000);

    // Turn 3: Preference memory ("What did I order last time?")
    const r3 = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        conversationId: convId,
        message: 'What did I order last time?',
      }),
    });
    const ev3 = await readTimestampedSse(r3);
    const d3 = ev3.filter((e) => e.event === 'text_delta');
    console.log(
      'PREF_MEMORY_T3:',
      JSON.stringify({
        textDeltaCount: d3.length,
        streamSpreadMs: d3.length >= 2 ? d3[d3.length - 1]!.tsMs - d3[0]!.tsMs : 0,
        reply: d3.map((d) => String(d.data.delta ?? '')).join('').slice(0, 220),
      }),
    );
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    if (createdUsers.length > 0) {
      await db.delete(agentTurnLogs).where(inArray(agentTurnLogs.userId, createdUsers));
      await db.delete(toolCallLogs).where(inArray(toolCallLogs.userId, createdUsers));
      await db.delete(orders).where(inArray(orders.userId, createdUsers));
      await db.delete(users).where(inArray(users.id, createdUsers));
    }
    await closeDb();
  }
}

main().catch((err) => {
  console.error('PHASE 8 LIVE VERIFY FAILED:', err);
  process.exit(1);
});
