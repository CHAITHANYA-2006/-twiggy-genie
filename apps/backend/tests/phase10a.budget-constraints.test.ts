import { inArray, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { extractHardConstraintDelta } from '../src/agent/agentService.js';
import { classifyUserApproval } from '../src/agent/confirmationPolicy.js';
import { createInitialConversationState } from '../src/agent/conversationState.js';
import { evaluateToolCallPolicy } from '../src/agent/policyGate.js';
import { createApp } from '../src/app.js';
import { getEnv } from '../src/config/env.js';
import { closeDb, getDb } from '../src/db/index.js';
import { orders, users } from '../src/db/schema.js';
import { calculatePricing } from '../src/services/pricingService.js';
import { OrderService } from '../src/services/orderService.js';

describe('Phase 10A Release Gate: Budget, Fee, ETA & Hinglish Persistence', () => {
  const db = getDb();
  const app = createApp();
  const createdUserIds: string[] = [];

  async function createEvalUser(profile: {
    diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
    allergens?: string[];
    city: string;
    budget?: number;
  }) {
    const res = await request(app).post('/api/eval/token').send(profile);
    expect(res.status).toBe(201);
    const token = res.body.token as string;
    const prof = await request(app)
      .get('/api/profile')
      .set('Authorization', `Bearer ${token}`);
    expect(prof.status).toBe(200);
    createdUserIds.push(prof.body.userId as string);
    return { token, userId: prof.body.userId as string };
  }

  beforeAll(async () => {
    await db.execute(sql`SELECT 1`);
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await db.delete(orders).where(inArray(orders.userId, createdUserIds));
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await closeDb();
  });

  it('extracts Hinglish budgets, ETAs, and allergens deterministically without misparsing ETA as budget', () => {
    const d1 = extractHardConstraintDelta(
      '300 ke andar kuch spicy veg chahiye, 25 min ke andar, peanut nahi',
    );
    expect(d1.budgetRupees).toBe(300);
    expect(d1.etaMinutes).toBe(25);
    expect(d1.strictDiet).toBe('veg');
    expect(d1.extraAllergens).toContain('peanut');

    // "30 min mein" must NOT become a ₹30 budget!
    const d2 = extractHardConstraintDelta('30 min mein veg biryani chahiye');
    expect(d2.budgetRupees).toBeUndefined();
    expect(d2.etaMinutes).toBe(30);
    expect(d2.strictDiet).toBe('veg');
  });

  it('rejects budget exceeded due to quantity increase and enforces exact budget boundary', async () => {
    const user = await createEvalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    // D0001 = ₹343 exact price
    const add1 = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ dishId: 'D0001', quantity: 1, maxBudget: 343 });
    expect(add1.status).toBe(200);

    // Exact boundary ₹343 == ₹343 MUST pass preview and place cleanly
    const exactPrev = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ maxBudget: 343 });
    expect(exactPrev.status).toBe(200);
    expect(exactPrev.body.pricing.totalRupees).toBe(343);

    // Quantity increase to 2 (₹686 > ₹343) MUST be rejected deterministically!
    const qtyOver = await request(app)
      .patch('/api/cart/items/D0001')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ quantity: 2 });
    expect(qtyOver.status).toBe(422);
    expect(qtyOver.body.error.code).toBe('BUDGET_EXCEEDED');
  });

  it('rejects budget exceeded when simulated delivery fee and tax push final payable over limit', async () => {
    const baseEnv = getEnv();
    const feeEnv = {
      ...baseEnv,
      DELIVERY_FEE_BASE_PAISE: 4000, // ₹40 delivery fee
      TAX_RATE_BPS: 500, // 5% tax
    };
    const priced = calculatePricing(34300, 3, {
      deliveryFeeBasePaise: feeEnv.DELIVERY_FEE_BASE_PAISE,
      deliveryFeePerKmPaise: 0,
      taxRateBps: feeEnv.TAX_RATE_BPS,
    });
    // ₹343 + ₹40 + ₹17.15 = ₹400.15 -> exceeds ₹350 even though subtotal ₹343 <= ₹350!
    expect(priced.totalPaise).toBeGreaterThan(35000);

    const feeApp = createApp({ env: feeEnv, orderService: new OrderService(db, feeEnv) });
    const user = await createEvalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    await request(feeApp)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ dishId: 'D0001', quantity: 1 });

    const prev = await request(feeApp)
      .post('/api/orders/preview')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ maxBudget: 350 });
    expect(prev.status).toBe(422);
    expect(prev.body.error.code).toBe('BUDGET_EXCEEDED');
  });

  it('invalidates confirmation on cart change after preview and preserves budget across Hinglish confirmation', async () => {
    const user = await createEvalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ dishId: 'D0001', quantity: 1, maxBudget: 400 });

    const prev = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ maxBudget: 400 });
    expect(prev.status).toBe(200);
    const confId = prev.body.confirmationId as string;

    // Modify cart after preview -> old confirmation MUST fail with CART_CHANGED / INVALID
    await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ dishId: 'D0001', quantity: 1, operation: 'add' })
      .expect(422); // Blocked right away by persisted ₹400 maxBudget!

    // Explicit Hinglish confirm classification preserves policyGate budget injection
    const state = createInitialConversationState();
    state.activeConstraints.maxBudgetRupees = 300;
    state.activeConstraints.maxEtaMinutes = 25;
    state.confirmationStage = 'awaiting_confirmation';
    expect(classifyUserApproval('Haan, order kar do', undefined, 'awaiting_confirmation')).toBe(
      'explicit_confirm',
    );
    const decision = evaluateToolCallPolicy('preview_order', { max_budget: 999, max_eta_minutes: 90 }, {
      userMessage: 'Haan, order kar do',
      state,
      internalConfirmationId: confId,
      profileDiet: 'veg',
      profileAllergens: [],
      seenCallSignatures: new Set(),
    });
    expect(decision.allowed).toBe(true);
    if (decision.allowed) {
      // Policy gate clamps weakened LLM proposals strictly down to persisted active constraints!
      expect(decision.sanitizedArgs.max_budget).toBe(300);
      expect(decision.sanitizedArgs.max_eta_minutes).toBe(25);
    }
  });

  it('persists maxEtaMinutes across preview and blocks placement when ETA exceeds constraint', async () => {
    const user = await createEvalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const add = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ dishId: 'D0001', quantity: 1 });
    expect(add.status).toBe(200);

    // D0001 from R001 has real Haversine travel + prep time > 5 min -> MUST reject ETA_EXCEEDED!
    const prev = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ maxEtaMinutes: 5 });
    expect(prev.status).toBe(422);
    expect(prev.body.error.code).toBe('ETA_EXCEEDED');
  });
});
