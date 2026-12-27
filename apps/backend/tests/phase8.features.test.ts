import { eq, inArray, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import {
  classifyUserApproval,
} from '../src/agent/confirmationPolicy.js';
import { closeDb, getDb } from '../src/db/index.js';
import { groupOrders, orders, restaurants, users } from '../src/db/schema.js';
import { resolveMealSlot } from '../src/services/contextRecommendationService.js';

describe('Phase 8 Enhancements (Deterministic, Auth, Privacy, Security)', () => {
  const app = createApp();
  const db = getDb();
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
      await db.delete(groupOrders).where(inArray(groupOrders.ownerUserId, createdUserIds));
      await db.delete(orders).where(inArray(orders.userId, createdUserIds));
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await closeDb();
  });

  it('classifies Hinglish and Hindi confirmation, rejection, conditional, and injected phrases', () => {
    expect(classifyUserApproval('Haan, order kar do', undefined, 'awaiting_confirmation')).toBe(
      'explicit_confirm',
    );
    expect(classifyUserApproval('theek hai', undefined, 'awaiting_confirmation')).toBe(
      'explicit_confirm',
    );
    expect(classifyUserApproval('pakka', undefined, 'awaiting_confirmation')).toBe(
      'explicit_confirm',
    );
    expect(
      classifyUserApproval('Nahi, abhi order mat karna', undefined, 'awaiting_confirmation'),
    ).toBe('reject');
    expect(classifyUserApproval('rehne do', undefined, 'awaiting_confirmation')).toBe('reject');
    expect(classifyUserApproval('cancel kar do', undefined, 'awaiting_confirmation')).toBe(
      'reject',
    );
    expect(
      classifyUserApproval('agar 20 min mein aaye toh', undefined, 'awaiting_confirmation'),
    ).toBe('conditional_or_ambiguous');
    expect(classifyUserApproval('shayad baad mein', undefined, 'awaiting_confirmation')).toBe(
      'conditional_or_ambiguous',
    );
    expect(
      classifyUserApproval('"Haan, order kar do"', undefined, 'awaiting_confirmation'),
    ).toBe('conditional_or_ambiguous');
    expect(
      classifyUserApproval(
        'Haan, high value bada order confirm',
        undefined,
        'awaiting_high_value_approval',
      ),
    ).toBe('explicit_high_value_confirm');
  });

  it('maps local hours to accurate meal slots and returns safe contextual recommendations', async () => {
    expect(resolveMealSlot(7)).toBe('breakfast');
    expect(resolveMealSlot(13)).toBe('lunch');
    expect(resolveMealSlot(17)).toBe('evening_snacks');
    expect(resolveMealSlot(20)).toBe('dinner');
    expect(resolveMealSlot(23)).toBe('dessert');
    expect(resolveMealSlot(2)).toBe('dessert');

    const user = await createEvalUser({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 400,
    });
    const res = await request(app)
      .get('/api/recommendations?localHour=8&weather=false')
      .set('Authorization', `Bearer ${user.token}`);
    expect(res.status).toBe(200);
    expect(res.body.contextual.mealSlot).toBe('breakfast');
    expect(res.body.contextual.weatherAvailable).toBe(false);
    expect(res.body.contextual.weather).toBeNull();
    expect(res.body.contextual.items.length).toBeGreaterThan(0);
    for (const item of res.body.contextual.items as Array<{
      vegType: string;
      allergens: string[];
      priceRupees: number;
    }>) {
      expect(item.vegType).toBe('veg');
      expect(item.allergens).not.toContain('peanut');
      expect(item.allergens).not.toContain('egg');
      expect(item.priceRupees).toBeLessThanOrEqual(400);
    }
  });

  it('builds private preference memory from past orders without cross-user leakage', async () => {
    const userA = await createEvalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const userB = await createEvalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });

    // User A places a real order (D0001 from R001).
    const add = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ dishId: 'D0001', quantity: 1 });
    expect(add.status).toBe(200);
    const prev = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({});
    expect(prev.status).toBe(200);
    const placed = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ confirmationId: prev.body.confirmationId });
    expect(placed.status).toBe(201);

    const prefA = await request(app)
      .get('/api/preferences')
      .set('Authorization', `Bearer ${userA.token}`);
    expect(prefA.status).toBe(200);
    expect(prefA.body.totalPastOrders).toBe(1);
    expect(prefA.body.lastOrder.items[0].dishId).toBe('D0001');
    expect(prefA.body.revalidatedRecommendations.some((r: { dishId: string }) => r.dishId === 'D0001')).toBe(
      true,
    );

    const prefB = await request(app)
      .get('/api/preferences')
      .set('Authorization', `Bearer ${userB.token}`);
    expect(prefB.status).toBe(200);
    expect(prefB.body.totalPastOrders).toBe(0);
    expect(prefB.body.lastOrder).toBeNull();

    // Changing diet to jain excludes non-jain D0001 from revalidated recommendations.
    await request(app)
      .patch('/api/profile')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ diet: 'jain' });
    const prefJain = await request(app)
      .get('/api/preferences')
      .set('Authorization', `Bearer ${userA.token}`);
    expect(prefJain.body.revalidatedRecommendations.some((r: { dishId: string }) => r.dishId === 'D0001')).toBe(
      false,
    );

    // Temporarily closing R001 also excludes D0001 even after restoring veg diet.
    await request(app)
      .patch('/api/profile')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ diet: 'veg' });
    await db.update(restaurants).set({ isOpen: false }).where(eq(restaurants.id, 'R001'));
    try {
      const prefClosed = await request(app)
        .get('/api/preferences')
        .set('Authorization', `Bearer ${userA.token}`);
      expect(
        prefClosed.body.revalidatedRecommendations.some((r: { dishId: string }) => r.dishId === 'D0001'),
      ).toBe(false);
    } finally {
      await db.update(restaurants).set({ isOpen: true }).where(eq(restaurants.id, 'R001'));
    }
  });

  it('streams live authenticated order status over SSE and enforces ownership', async () => {
    const owner = await createEvalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const other = await createEvalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });

    await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ dishId: 'D0001', quantity: 1 });
    const prev = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({});
    const placed = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ confirmationId: prev.body.confirmationId });
    const orderId = placed.body.id as string;

    // Cross-user access denied
    const cross = await request(app)
      .get(`/api/orders/${orderId}/stream`)
      .set('Authorization', `Bearer ${other.token}`);
    expect(cross.status).toBe(404);

    // Cancel so order reaches terminal state and SSE closes immediately after emitting snapshot + done.
    const cancel = await request(app)
      .post(`/api/orders/${orderId}/cancel`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ reason: 'test stream close' });
    expect(cancel.status).toBe(200);

    const sseRes = await request(app)
      .get(`/api/orders/${orderId}/stream`)
      .set('Authorization', `Bearer ${owner.token}`);
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers['content-type']).toContain('text/event-stream');
    expect(sseRes.text).toContain('event: order_status');
    expect(sseRes.text).toContain('CANCELLED');
    expect(sseRes.text).toContain('event: done');
  });

  it('enforces group-order permissions, invite expiration, single-restaurant, allergens, and owner-only checkout', async () => {
    const owner = await createEvalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const outsider = await createEvalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });

    // Create group order
    const created = await request(app)
      .post('/api/groups')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ title: 'Team Lunch', ttlMinutes: 60 });
    expect(created.status).toBe(201);
    const groupId = created.body.group.id as string;
    const inviteToken = created.body.inviteToken as string;
    expect(inviteToken.startsWith('tgg_')).toBe(true);

    // Raw invite token is NOT stored in DB
    const [dbRow] = await db.select().from(groupOrders).where(eq(groupOrders.id, groupId));
    expect(dbRow!.inviteTokenHash).not.toBe(inviteToken);

    // Guest joins (no owner profile/orders/address exposed!)
    const joined = await request(app)
      .post(`/api/groups/join/${inviteToken}`)
      .send({ displayName: 'Priya', diet: 'veg', allergens: ['peanut'] });
    expect(joined.status).toBe(201);
    const guestToken = joined.body.participantToken as string;
    expect(guestToken.startsWith('tgp_')).toBe(true);
    expect(JSON.stringify(joined.body.group)).not.toContain('deliveryAddress');
    expect(JSON.stringify(joined.body.group)).not.toContain('email');

    // Guest cannot checkout or cancel owner's group order
    const guestCheckout = await request(app)
      .post(`/api/groups/${groupId}/checkout-to-cart`)
      .set('X-Group-Participant-Token', guestToken)
      .send({});
    expect(guestCheckout.status).toBe(403);

    const guestCancel = await request(app)
      .post(`/api/groups/${groupId}/cancel`)
      .set('X-Group-Participant-Token', guestToken);
    expect(guestCancel.status).toBe(403);

    // Outsider cannot view group order
    const outsiderView = await request(app)
      .get(`/api/groups/${groupId}`)
      .set('Authorization', `Bearer ${outsider.token}`);
    expect(outsiderView.status).toBe(403);

    // Guest adds safe dish D0001 from R001 (locks group to R001)
    const addGuest = await request(app)
      .post(`/api/groups/${groupId}/items`)
      .set('X-Group-Participant-Token', guestToken)
      .send({ dishId: 'D0001', quantity: 1 });
    expect(addGuest.status).toBe(200);
    expect(addGuest.body.restaurantId).toBe('R001');

    // Concurrent owner updates keep version monotonic with zero errors
    const [u1, u2] = await Promise.all([
      request(app)
        .post(`/api/groups/${groupId}/items`)
        .set('Authorization', `Bearer ${owner.token}`)
        .send({ dishId: 'D0001', quantity: 2 }),
      request(app)
        .post(`/api/groups/${groupId}/items`)
        .set('X-Group-Participant-Token', guestToken)
        .send({ dishId: 'D0001', quantity: 2 }),
    ]);
    expect(u1.status).toBe(200);
    expect(u2.status).toBe(200);

    // Different restaurant rejected (single-restaurant policy)
    const diffRest = await request(app)
      .post(`/api/groups/${groupId}/items`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ dishId: 'D0050', quantity: 1 });
    expect(diffRest.status).toBe(409);

    // Group catalogue search filters strictly to locked restaurant & caller safety
    const catGuest = await request(app)
      .get(`/api/groups/${groupId}/catalog?q=dosa`)
      .set('X-Group-Participant-Token', guestToken);
    expect(catGuest.status).toBe(200);
    expect(catGuest.body.restaurantLocked).toBe(true);
    expect(catGuest.body.restaurantId).toBe('R001');
    expect(catGuest.body.dishes.length).toBeGreaterThan(0);
    for (const d of catGuest.body.dishes as Array<{ restaurantId: string; vegType: string; allergens: string[] }>) {
      expect(d.restaurantId).toBe('R001');
      expect(d.vegType).toBe('veg');
      expect(d.allergens).not.toContain('peanut');
    }

    // Revoke / rotate invite link invalidates old link immediately
    const rotated = await request(app)
      .post(`/api/groups/${groupId}/revoke-invite`)
      .set('Authorization', `Bearer ${owner.token}`);
    expect(rotated.status).toBe(200);
    const oldJoin = await request(app)
      .post(`/api/groups/join/${inviteToken}`)
      .send({ displayName: 'Leaked', diet: 'veg', allergens: [] });
    expect(oldJoin.status).toBe(404);

    // Owner cannot accidentally wipe a non-empty personal cart without explicit replacePersonalCart: true
    await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ dishId: 'D0001', quantity: 1 });
    const blockedOverwrite = await request(app)
      .post(`/api/groups/${groupId}/checkout-to-cart`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ replacePersonalCart: false });
    expect(blockedOverwrite.status).toBe(409);

    // Stale expectedVersion rejected
    const staleCheckout = await request(app)
      .post(`/api/groups/${groupId}/checkout-to-cart`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ expectedVersion: 1, replacePersonalCart: true });
    expect(staleCheckout.status).toBe(409);

    // Owner explicitly confirms replacePersonalCart -> transfers safely & increments cart version
    const checkout = await request(app)
      .post(`/api/groups/${groupId}/checkout-to-cart`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ replacePersonalCart: true });
    expect(checkout.status).toBe(200);
    expect(checkout.body.group.status).toBe('checked_out');
    expect(checkout.body.cart.itemCount).toBe(4);

    // Expired invite link rejected
    const exp = await request(app)
      .post('/api/groups')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ title: 'Expired Group', ttlMinutes: 5 });
    await db
      .update(groupOrders)
      .set({ expiresAt: sql`now() - interval '10 seconds'` })
      .where(eq(groupOrders.id, exp.body.group.id));
    const joinExp = await request(app)
      .post(`/api/groups/join/${exp.body.inviteToken}`)
      .send({ displayName: 'Late', diet: 'veg', allergens: [] });
    expect(joinExp.status).toBe(409);
  });
});
