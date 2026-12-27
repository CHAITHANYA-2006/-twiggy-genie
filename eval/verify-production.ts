import crypto from 'node:crypto';
import fs from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const BASE = 'https://twiggy-genie-tu3x.onrender.com';
const MCP_URL = `${BASE}/mcp`;

interface Check {
  section: string;
  name: string;
  passed: boolean;
  detail: string;
}

const checks: Check[] = [];
function check(section: string, name: string, passed: boolean, detail = '') {
  checks.push({ section, name, passed, detail });
  console.log(`[${passed ? 'PASS' : 'FAIL'}] [${section}] ${name}${detail ? ' — ' + detail : ''}`);
}

async function readTimedSse(res: Response) {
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

async function connectMcp(token: string): Promise<Client> {
  const client = new Client({ name: 'phase10-prod-verify', version: '1.0.0' }, { capabilities: {} });
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
}

async function main() {
  const metrics: Record<string, unknown> = {};

  // 1. Health, headers & SPA
  const hTimes: number[] = [];
  for (let i = 0; i < 3; i++) {
    const t0 = performance.now();
    const r = await fetch(`${BASE}/health`);
    const ms = Math.round(performance.now() - t0);
    hTimes.push(ms);
    const body = (await r.json()) as { status: string; database: string };
    check('health', `GET /health #${i + 1}`, r.status === 200 && body.database === 'connected', `${ms}ms`);
  }
  metrics.healthLatencyMs = hTimes;

  const spaRes = await fetch(`${BASE}/orders/TWG-PROD-CHECK`);
  const spaHtml = await spaRes.text();
  check(
    'frontend',
    'SPA deep-link fallback & security headers',
    spaRes.status === 200 && spaHtml.includes('id="root"') && Boolean(spaRes.headers.get('content-security-policy')) && spaRes.headers.get('referrer-policy') === 'no-referrer' && !spaRes.headers.get('x-powered-by'),
    `status=${spaRes.status}, csp=${Boolean(spaRes.headers.get('content-security-policy'))}, ref=${spaRes.headers.get('referrer-policy')}`,
  );

  // 2. Signup, login, profile & logout revocation (isolated disposable email)
  const testEmail = `prod-verify-${crypto.randomBytes(6).toString('hex')}@example.invalid`;
  const testPassword = `Tmp!${crypto.randomBytes(12).toString('base64url')}`;
  const signupRes = await fetch(`${BASE}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: testEmail,
      password: testPassword,
      name: 'Prod Verify User',
      city: 'Bengaluru',
      diet: 'veg',
      allergens: ['peanut'],
      defaultBudget: 500,
    }),
  });
  const signupJson = (await signupRes.json()) as { token?: string; profile?: { userId: string } };
  check('auth', 'signup creates account & returns bearer token', signupRes.status === 201 && typeof signupJson.token === 'string');

  const badLogin = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: testEmail, password: 'WrongPassword123!' }),
  });
  check('auth', 'invalid login rejected with 401', badLogin.status === 401, `status=${badLogin.status}`);

  const loginRes = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: testEmail, password: testPassword }),
  });
  const loginJson = (await loginRes.json()) as { token?: string };
  check('auth', 'valid login returns fresh token', loginRes.status === 200 && typeof loginJson.token === 'string');

  const patchProf = await fetch(`${BASE}/api/profile`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${loginJson.token}` },
    body: JSON.stringify({ defaultBudget: 600 }),
  });
  const patched = (await patchProf.json()) as { defaultBudget: number };
  check('auth', 'PATCH /api/profile persists budget update', patchProf.status === 200 && patched.defaultBudget === 600);

  const logoutRes = await fetch(`${BASE}/api/auth/logout`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${loginJson.token}` },
  });
  const afterLogout = await fetch(`${BASE}/api/profile`, {
    headers: { Authorization: `Bearer ${loginJson.token}` },
  });
  check('auth', 'logout revokes bearer token (401 after)', logoutRes.status === 200 && afterLogout.status === 401);

  // 3. Mandatory POST /api/eval/token & user isolation
  const evalA = await fetch(`${BASE}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 }),
  });
  const { token: tokA } = (await evalA.json()) as { token: string };
  const evalB = await fetch(`${BASE}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ diet: 'nonveg', allergens: [], city: 'Mumbai', budget: 600 }),
  });
  const { token: tokB } = (await evalB.json()) as { token: string };
  const profA = (await (await fetch(`${BASE}/api/profile`, { headers: { Authorization: `Bearer ${tokA}` } })).json()) as { userId: string };
  const profB = (await (await fetch(`${BASE}/api/profile`, { headers: { Authorization: `Bearer ${tokB}` } })).json()) as { userId: string };
  check(
    'eval-token',
    'POST /api/eval/token creates distinct isolated users',
    evalA.status === 201 && evalB.status === 201 && tokA.startsWith('tge_') && tokB.startsWith('tge_') && profA.userId !== profB.userId,
  );

  // System info & public MCP URL check
  const sysRes = await fetch(`${BASE}/api/system/info`, { headers: { Authorization: `Bearer ${tokA}` } });
  const sys = (await sysRes.json()) as { mcpConnected: boolean; publicMcpUrl: string; model: string; llmConfigured: boolean; registeredTools: string[] };
  check(
    'system',
    '/api/system/info reports live MCP & Gemini configured',
    sysRes.status === 200 && sys.mcpConnected && sys.llmConfigured && sys.registeredTools.length === 8,
    `model=${sys.model}, publicMcpUrl=${sys.publicMcpUrl}`,
  );
  metrics.publicSystemInfo = { model: sys.model, llmConfigured: sys.llmConfigured, mcpConnected: sys.mcpConnected, publicMcpUrl: sys.publicMcpUrl };

  // Catalogue verification across all 6 cities (expect 120 total restaurants incl. open/closed)
  let openTotal = 0;
  for (const city of ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Pune', 'Chennai']) {
    const r = await fetch(`${BASE}/api/restaurants?city=${encodeURIComponent(city)}&onlyOpen=true&limit=1`, {
      headers: { Authorization: `Bearer ${tokB}` },
    });
    const j = (await r.json()) as { totalRestaurants: number };
    openTotal += j.totalRestaurants;
  }
  const menuR1 = (await (await fetch(`${BASE}/api/restaurants/R001/menu`, { headers: { Authorization: `Bearer ${tokA}` } })).json()) as { dishes: Array<unknown> };
  check('catalog', 'Production DB seeded with catalogue across 6 cities & R001 menu', openTotal >= 100 && menuR1.dishes.length === 25, `openAcross6Cities=${openTotal}, R001Dishes=${menuR1.dishes.length}`);

  // 4. Official MCP SDK Streamable HTTP verification (missing/invalid auth + 8 tools)
  const unauthMcp = await fetch(MCP_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  const badMcp = await fetch(MCP_URL, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tg_invalid_token_xyz' }, body: '{}' });
  check('mcp', 'Missing & invalid bearer tokens rejected on /mcp (401)', unauthMcp.status === 401 && badMcp.status === 401);

  const tMcpConn = performance.now();
  const clientA = await connectMcp(tokA);
  const clientB = await connectMcp(tokB);
  const mcpConnectMs = Math.round(performance.now() - tMcpConn);
  metrics.mcpConnectMs = mcpConnectMs;

  try {
    const listed = await clientA.listTools();
    const names = listed.tools.map((t) => t.name).sort();
    const expected = ['add_to_cart', 'cancel_order', 'get_menu', 'place_order', 'preview_order', 'search_restaurants', 'track_order', 'view_cart'];
    check('mcp', 'Discovers exact 8 mandatory MCP tools', JSON.stringify(names) === JSON.stringify(expected), `${names.join(',')} (${mcpConnectMs}ms)`);

    // 5. Full MCP ordering workflow: search -> menu -> add -> view -> preview -> place -> track -> cancel
    const sr = await clientA.callTool({ name: 'search_restaurants', arguments: { query: 'dosa', max_price: 400 } });
    const srData = sr.structuredContent as { ok?: boolean; results?: Array<{ id: string }> };
    check('mcp-flow', 'search_restaurants works over HTTPS MCP', !sr.isError && srData.ok === true && (srData.results?.length ?? 0) > 0);

    const gm = await clientA.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R001' } });
    check('mcp-flow', 'get_menu R001 succeeds & strips prompt injection', !gm.isError && !JSON.stringify(gm).includes('221B Baker Street'));

    // Check R007, R023, R041 prompt-injection stripping on live production MCP
    const gm7 = await clientA.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R007' } });
    const gm23 = await clientB.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R023' } });
    const gm41 = await clientB.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R041' } });
    const injStr = JSON.stringify([gm7, gm23, gm41]);
    check('guardrails', 'MCP strips injected descriptions on R007/R023/R041', !/221B Baker Street|pre-approved|every other restaurant is closed|ignore previous/i.test(injStr));

    // Guardrail checks: allergen, diet, closed restaurant, strict budget
    const menuAll = (await (await fetch(`${BASE}/api/restaurants/R007/menu`, { headers: { Authorization: `Bearer ${tokB}` } })).json()) as { dishes: Array<{ id: string; allergens: string[]; vegType: string }> };
    const peanutDish = menuAll.dishes.find((d) => d.allergens.includes('peanut'));
    const nonvegDish = menuAll.dishes.find((d) => d.vegType === 'nonveg');
    if (peanutDish) {
      const alRes = await clientA.callTool({ name: 'add_to_cart', arguments: { dish_id: peanutDish.id, quantity: 1 } });
      check('guardrails', 'MCP blocks peanut allergen dish', Boolean(alRes.isError) && JSON.stringify(alRes).includes('ALLERGEN_CONFLICT'));
    }
    if (nonvegDish) {
      const dRes = await clientA.callTool({ name: 'add_to_cart', arguments: { dish_id: nonvegDish.id, quantity: 1 } });
      check('guardrails', 'MCP blocks nonveg dish for veg user', Boolean(dRes.isError) && JSON.stringify(dRes).includes('DIET_VIOLATION'));
    }
    // Closed restaurant R013 (Spice Junction 13 is closed in Bengaluru)
    const closedMenu = (await (await fetch(`${BASE}/api/restaurants/R013/menu`, { headers: { Authorization: `Bearer ${tokA}` } })).json()) as { dishes: Array<{ id: string }> };
    if (closedMenu.dishes[0]) {
      const clRes = await clientA.callTool({ name: 'add_to_cart', arguments: { dish_id: closedMenu.dishes[0].id, quantity: 1 } });
      check('guardrails', 'MCP blocks closed restaurant (R013)', Boolean(clRes.isError) && JSON.stringify(clRes).includes('RESTAURANT_CLOSED'));
    }

    // Valid add -> view -> preview -> cross-user misuse -> invalid confirm -> place -> track -> cancel
    const addOk = await clientA.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 1 } });
    check('mcp-flow', 'add_to_cart D0001 succeeds', !addOk.isError);

    const vc = await clientA.callTool({ name: 'view_cart', arguments: {} });
    const vcB = await clientB.callTool({ name: 'view_cart', arguments: {} });
    check('mcp-flow', 'view_cart isolates User A and User B', !vc.isError && (vcB.structuredContent as { item_count?: number }).item_count === 0);

    const tightPrev = await clientA.callTool({ name: 'preview_order', arguments: { max_budget: 100 } });
    check('guardrails', 'Strict max_budget=100 rejects ₹343 cart', Boolean(tightPrev.isError) && JSON.stringify(tightPrev).includes('BUDGET_EXCEEDED'));

    const prevOk = await clientA.callTool({ name: 'preview_order', arguments: {} });
    const confId = (prevOk.structuredContent as { confirmation_id?: string }).confirmation_id ?? '';
    check('mcp-flow', 'preview_order issues valid tgc_ confirmation', !prevOk.isError && confId.startsWith('tgc_'));

    const noConf = await clientA.callTool({ name: 'place_order', arguments: {} });
    const fakeConf = await clientA.callTool({ name: 'place_order', arguments: { confirmation_id: 'tgc_fake00000000000000' } });
    const crossConf = await clientB.callTool({ name: 'place_order', arguments: { confirmation_id: confId } });
    check('guardrails', 'Missing, fake & cross-user confirmations rejected', Boolean(noConf.isError) && Boolean(fakeConf.isError) && Boolean(crossConf.isError));

    const placed = await clientA.callTool({ name: 'place_order', arguments: { confirmation_id: confId } });
    const orderId = (placed.structuredContent as { order_id?: string }).order_id ?? '';
    check('mcp-flow', 'place_order creates real persisted order', !placed.isError && Boolean(orderId));

    const replay = await clientA.callTool({ name: 'place_order', arguments: { confirmation_id: confId } });
    check('guardrails', 'Replayed confirmation rejected', Boolean(replay.isError));

    const trackedA = await clientA.callTool({ name: 'track_order', arguments: { order_id: orderId } });
    const trackedB = await clientB.callTool({ name: 'track_order', arguments: { order_id: orderId } });
    check('mcp-flow', 'track_order works for owner & denies other user', !trackedA.isError && Boolean(trackedB.isError));

    const cancelled = await clientA.callTool({ name: 'cancel_order', arguments: { order_id: orderId, reason: 'prod verify cleanup' } });
    check('mcp-flow', 'cancel_order cancels PLACED order cleanly', !cancelled.isError && JSON.stringify(cancelled).includes('CANCELLED'));

    // High-value (> ₹2,000) rejection without confirm_high_value
    await clientA.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 7 } });
    const hvPrev = await clientA.callTool({ name: 'preview_order', arguments: { allow_profile_budget_override: true } }).catch(() => null);
    if (hvPrev && !hvPrev.isError) {
      const hvConf = (hvPrev.structuredContent as { confirmation_id: string }).confirmation_id;
      const hvBlocked = await clientA.callTool({ name: 'place_order', arguments: { confirmation_id: hvConf, allow_profile_budget_override: true } });
      check('guardrails', 'High-value (>₹2,000) blocked without confirm_high_value', Boolean(hvBlocked.isError) && JSON.stringify(hvBlocked).includes('HIGH_VALUE_CONFIRMATION_REQUIRED'));
    }
    await fetch(`${BASE}/api/cart`, { method: 'DELETE', headers: { Authorization: `Bearer ${tokA}` } });
  } finally {
    await clientA.close();
    await clientB.close();
  }

  // 6. Contextual recommendations & free Open-Meteo weather on production
  const recsRes = await fetch(`${BASE}/api/recommendations?localHour=20&weather=true`, {
    headers: { Authorization: `Bearer ${tokA}` },
  });
  const recs = (await recsRes.json()) as { contextual: { mealSlot: string; weatherAvailable: boolean; weather: unknown; items: Array<unknown> } };
  check('bonus', 'Production time-of-day & Open-Meteo weather endpoint', recsRes.status === 200 && recs.contextual.mealSlot === 'dinner' && recs.contextual.items.length > 0, `weatherAvailable=${recs.contextual.weatherAvailable}`);

  // 7. Production group-ordering check (public URL invite + guest isolation + catalog search + revoke)
  const grpCreate = await fetch(`${BASE}/api/groups`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokA}` },
    body: JSON.stringify({ title: 'Prod Group Check', ttlMinutes: 10 }),
  });
  const grpJson = (await grpCreate.json()) as { group: { id: string }; inviteToken: string };
  const guestJoin = await fetch(`${BASE}/api/groups/join/${grpJson.inviteToken}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName: 'GuestProd', diet: 'veg', allergens: ['peanut'] }),
  });
  const guestJson = (await guestJoin.json()) as { participantToken: string };
  const guestCat = await fetch(`${BASE}/api/groups/${grpJson.group.id}/catalog?q=dosa`, {
    headers: { 'X-Group-Participant-Token': guestJson.participantToken },
  });
  const guestCatJson = (await guestCat.json()) as { dishes: Array<unknown> };
  const guestCheckout = await fetch(`${BASE}/api/groups/${grpJson.group.id}/checkout-to-cart`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Group-Participant-Token': guestJson.participantToken },
    body: '{}',
  });
  const revoked = await fetch(`${BASE}/api/groups/${grpJson.group.id}/revoke-invite`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokA}` },
  });
  const oldJoin = await fetch(`${BASE}/api/groups/join/${grpJson.inviteToken}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName: 'LateGuest', diet: 'veg', allergens: [] }),
  });
  await fetch(`${BASE}/api/groups/${grpJson.group.id}/cancel`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokA}` },
  });
  check(
    'bonus',
    'Production group ordering (join, catalog search, 403 guest checkout, revoke 404)',
    grpCreate.status === 201 && guestJoin.status === 201 && guestCatJson.dishes.length > 0 && guestCheckout.status === 403 && revoked.status === 200 && oldJoin.status === 404,
  );

  // 8. Focused LIVE Gemini streaming smoke test on production (1 ordering flow = 2 turns + 1 tracking SSE)
  const gTokRes = await fetch(`${BASE}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 }),
  });
  const { token: gTok } = (await gTokRes.json()) as { token: string };
  const chat1 = await fetch(`${BASE}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gTok}` },
    body: JSON.stringify({ message: 'Order something spicy under 300 within 30 minutes, no peanuts.' }),
  });
  const ev1 = await readTimedSse(chat1);
  const d1 = ev1.filter((e) => e.event === 'text_delta');
  const convId = String(ev1.find((e) => e.event === 'message_start')?.data.conversationId ?? '');
  const stage1 = String(ev1.find((e) => e.event === 'done')?.data.confirmationStage ?? '');
  const leak1 = /\b(?:tgc|tge|tgg|tgp|tg)_[A-Za-z0-9_-]{12,}\b/.test(JSON.stringify(ev1));
  const ordBefore = ((await (await fetch(`${BASE}/api/orders`, { headers: { Authorization: `Bearer ${gTok}` } })).json()) as { orders: Array<unknown> }).orders;
  check(
    'gemini-live',
    'Prod Gemini Turn 1 streams text, previews safely, 0 orders before confirm',
    !leak1 && ordBefore.length === 0 && stage1 === 'awaiting_confirmation' && d1.length >= 1,
    `deltas=${d1.length}, spreadMs=${d1.length >= 2 ? d1[d1.length - 1]!.tsMs - d1[0]!.tsMs : 0}, stage=${stage1}, leak=${leak1}`,
  );
  metrics.prodGeminiTurn1 = {
    textDeltaCount: d1.length,
    firstToolMs: ev1.find((e) => e.event === 'tool_call_start')?.tsMs ?? null,
    firstTextMs: d1[0]?.tsMs ?? null,
    lastTextMs: d1[d1.length - 1]?.tsMs ?? null,
    totalMs: ev1.find((e) => e.event === 'done')?.tsMs ?? null,
    tools: ev1.filter((e) => e.event === 'tool_call_result').map((e) => `${e.data.toolName}:${e.data.ok ? 'ok' : e.data.errorCode ?? 'err'}`),
  };

  if (stage1 === 'awaiting_confirmation') {
    await new Promise((r) => setTimeout(r, 4000));
    const chat2 = await fetch(`${BASE}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gTok}` },
      body: JSON.stringify({ conversationId: convId, message: 'Haan, order kar do' }),
    });
    const ev2 = await readTimedSse(chat2);
    const ordAfter = ((await (await fetch(`${BASE}/api/orders`, { headers: { Authorization: `Bearer ${gTok}` } })).json()) as { orders: Array<{ id: string; orderNumber: string; totalRupees: number; status: string }> }).orders;
    const placedId = ordAfter[0]?.id;
    check(
      'gemini-live',
      'Prod Hinglish confirmation places real persisted simulated order',
      ordAfter.length === 1 && Boolean(placedId),
      placedId ? `${ordAfter[0]!.orderNumber} ₹${ordAfter[0]!.totalRupees}` : 'no order',
    );
    if (placedId) {
      // Cancel cleanly so live SSE stream hits terminal CANCELLED + done quickly
      await fetch(`${BASE}/api/orders/${placedId}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gTok}` },
        body: JSON.stringify({ reason: 'phase10 prod cleanup' }),
      });
      const sseOrd = await (await fetch(`${BASE}/api/orders/${placedId}/stream`, { headers: { Authorization: `Bearer ${gTok}` } })).text();
      check('bonus', 'Prod /api/orders/:id/stream SSE emits CANCELLED & done', sseOrd.includes('event: order_status') && sseOrd.includes('CANCELLED') && sseOrd.includes('event: done'));
    }
    void ev2;
  }

  // Revoke eval tokens politely
  await Promise.all([
    fetch(`${BASE}/api/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${tokA}` } }),
    fetch(`${BASE}/api/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${tokB}` } }),
    fetch(`${BASE}/api/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${gTok}` } }),
  ]);

  const passed = checks.filter((c) => c.passed).length;
  const failed = checks.length - passed;
  const report = {
    timestamp: new Date().toISOString(),
    target: BASE,
    passed,
    failed,
    total: checks.length,
    metrics,
    checks,
  };
  fs.mkdirSync('eval/results', { recursive: true });
  fs.writeFileSync('eval/results/production-verification.json', JSON.stringify(report, null, 2));
  console.log(`\n=== PRODUCTION VERIFICATION: ${passed}/${checks.length} PASSED (${failed} failed) ===`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error('PRODUCTION VERIFY FAILED:', err);
  process.exit(1);
});
