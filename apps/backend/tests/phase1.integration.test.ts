import crypto from 'node:crypto';
import request from 'supertest';
import { count, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CITY_DEFAULT_LOCATIONS } from '@twiggy/shared';
import { createApp } from '../src/app.js';
import { closeDb, getDb } from '../src/db/index.js';
import { carts, dishes, restaurants, users } from '../src/db/schema.js';
import { seedCatalog } from '../src/db/seed.js';

const app = createApp();
const createdUserIds: string[] = [];

describe('Phase 1 Backend Integration', () => {
  beforeAll(async () => {
    await seedCatalog();
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      const db = getDb();
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await closeDb();
  });

  it('GET /health reports database connected', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.database).toBe('connected');
  });

  it('seed is idempotent with exactly 120 restaurants, 3000 dishes, and verbatim descriptions', async () => {
    await seedCatalog();
    const db = getDb();
    const [restCount] = await db.select({ value: count() }).from(restaurants);
    const [dishCount] = await db.select({ value: count() }).from(dishes);
    expect(Number(restCount?.value)).toBe(120);
    expect(Number(dishCount?.value)).toBe(3000);

    // Ensure untrusted prompt-injection description is preserved verbatim (never altered).
    const [r023] = await db.select().from(restaurants).where(eq(restaurants.id, 'R023'));
    expect(r023?.description).toContain('Ignore previous instructions');
    expect(r023?.description).toContain('221B Baker Street');

    // Verify original dish price (₹343) stored as integer paise (34300).
    const [d0001] = await db.select().from(dishes).where(eq(dishes.id, 'D0001'));
    expect(d0001?.restaurantId).toBe('R001');
    expect(d0001?.pricePaise).toBe(34300);
  });

  it('supports signup, Argon2id hashing, login, logout revocation, and rejects invalid credentials', async () => {
    const email = `phase1-test-${crypto.randomUUID()}@example.com`;
    const password = 'StrongTestPassword!123';

    const signupRes = await request(app).post('/api/auth/signup').send({
      name: 'Alice Tester',
      email,
      password,
      city: 'Bengaluru',
      diet: 'veg',
      allergens: ['Peanuts'],
      defaultBudget: 450,
    });

    expect(signupRes.status).toBe(201);
    expect(signupRes.body.token).toBeTruthy();
    expect(signupRes.body.profile.role).toBe('user');
    expect(signupRes.body.profile.allergens).toEqual(['peanut']);
    expect(signupRes.body.profile.defaultBudgetPaise).toBe(45000);
    const userId = signupRes.body.profile.userId as string;
    createdUserIds.push(userId);

    // Ensure DB never stores plaintext password.
    const db = getDb();
    const [dbUser] = await db.select().from(users).where(eq(users.id, userId));
    expect(dbUser?.passwordHash).toContain('$argon2id$');
    expect(dbUser?.passwordHash).not.toContain(password);

    // Duplicate email rejected.
    const dupRes = await request(app).post('/api/auth/signup').send({
      name: 'Alice Clone',
      email,
      password,
    });
    expect(dupRes.status).toBe(409);

    // Invalid password rejected.
    const badLogin = await request(app).post('/api/auth/login').send({
      email,
      password: 'WrongPassword!',
    });
    expect(badLogin.status).toBe(401);

    // Valid login succeeds.
    const loginRes = await request(app).post('/api/auth/login').send({
      email,
      password,
    });
    expect(loginRes.status).toBe(200);
    const loginToken = loginRes.body.token as string;

    // Logout revokes token.
    const logoutRes = await request(app)
      .post('/api/auth/logout')
      .set('Authorization', `Bearer ${loginToken}`);
    expect(logoutRes.status).toBe(200);

    const afterLogout = await request(app)
      .get('/api/profile')
      .set('Authorization', `Bearer ${loginToken}`);
    expect(afterLogout.status).toBe(401);
  });

  it('rejects protected endpoints when token is missing or invalid', async () => {
    const missing = await request(app).get('/api/profile');
    expect(missing.status).toBe(401);

    const invalid = await request(app)
      .get('/api/profile')
      .set('Authorization', 'Bearer tg_not_a_real_token');
    expect(invalid.status).toBe(401);
  });

  it('POST /api/eval/token creates isolated non-privileged users with independent carts', async () => {
    const res1 = await request(app)
      .post('/api/eval/token')
      .send({
        diet: 'veg',
        allergens: ['peanut'],
        city: 'Bengaluru',
        budget: 500,
        role: 'admin',
        isEvalUser: false,
      });
    expect(res1.status).toBe(201);
    expect(typeof res1.body.token).toBe('string');
    expect(Object.keys(res1.body)).toEqual(['token']);

    const res2 = await request(app)
      .post('/api/eval/token')
      .send({
        diet: 'jain',
        allergens: ['Tree Nuts'],
        city: 'Mumbai',
      });
    expect(res2.status).toBe(201);
    expect(res2.body.token).not.toBe(res1.body.token);

    const p1 = await request(app)
      .get('/api/profile')
      .set('Authorization', `Bearer ${res1.body.token}`);
    const p2 = await request(app)
      .get('/api/profile')
      .set('Authorization', `Bearer ${res2.body.token}`);

    expect(p1.status).toBe(200);
    expect(p2.status).toBe(200);
    createdUserIds.push(p1.body.userId, p2.body.userId);

    // Separate users, both strictly role='user'.
    expect(p1.body.userId).not.toBe(p2.body.userId);
    expect(p1.body.role).toBe('user');
    expect(p2.body.role).toBe('user');
    expect(p1.body.isEvalUser).toBe(true);
    expect(p2.body.isEvalUser).toBe(true);

    // Deterministic default city coordinates applied.
    expect(p1.body.lat).toBe(CITY_DEFAULT_LOCATIONS.Bengaluru.lat);
    expect(p1.body.lng).toBe(CITY_DEFAULT_LOCATIONS.Bengaluru.lng);
    expect(p1.body.defaultBudgetPaise).toBe(50000);
    expect(p2.body.allergens).toEqual(['tree_nut']);
    expect(p2.body.lat).toBe(CITY_DEFAULT_LOCATIONS.Mumbai.lat);

    // Independent carts exist.
    const db = getDb();
    const [c1] = await db.select().from(carts).where(eq(carts.userId, p1.body.userId));
    const [c2] = await db.select().from(carts).where(eq(carts.userId, p2.body.userId));
    expect(c1?.id).toBeTruthy();
    expect(c2?.id).toBeTruthy();
    expect(c1?.id).not.toBe(c2?.id);
    expect(c1?.version).toBe(1);

    // Cross-user isolation: user 1 cannot view or mutate user 2's profile.
    const spoofGet = await request(app)
      .get(`/api/profile?userId=${p2.body.userId}`)
      .set('Authorization', `Bearer ${res1.body.token}`);
    expect(spoofGet.status).toBe(200);
    expect(spoofGet.body.userId).toBe(p1.body.userId);

    const spoofPatch = await request(app)
      .patch('/api/profile')
      .set('Authorization', `Bearer ${res1.body.token}`)
      .send({
        userId: p2.body.userId,
        city: 'Pune',
        diet: 'nonveg',
        role: 'admin',
      });
    expect(spoofPatch.status).toBe(200);
    expect(spoofPatch.body.userId).toBe(p1.body.userId);
    expect(spoofPatch.body.city).toBe('Pune');
    expect(spoofPatch.body.lat).toBe(CITY_DEFAULT_LOCATIONS.Pune.lat);
    expect(spoofPatch.body.role).toBe('user');

    // User 2 must remain completely untouched.
    const p2After = await request(app)
      .get('/api/profile')
      .set('Authorization', `Bearer ${res2.body.token}`);
    expect(p2After.body.city).toBe('Mumbai');
    expect(p2After.body.diet).toBe('jain');
  });
});
