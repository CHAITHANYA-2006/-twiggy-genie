import { and, eq, gt, isNull } from 'drizzle-orm';
import {
  CITY_DEFAULT_LOCATIONS,
  rupeesToPaise,
  type AuthResponse,
  type AuthenticatedContext,
  type LoginRequest,
  type SignupRequest,
} from '@twiggy/shared';
import { getEnv } from '../config/env.js';
import { getDb, type AppDatabase } from '../db/index.js';
import { authTokens, carts, profiles, users } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { hashPassword, verifyPassword } from '../lib/password.js';
import { generateBearerToken, hashBearerToken } from '../lib/tokens.js';
import { formatProfileResponse } from './profileService.js';

function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const pgErr = err as { code?: string; cause?: { code?: string } };
  return pgErr.code === '23505' || pgErr.cause?.code === '23505';
}

export class AuthService {
  constructor(private readonly db: AppDatabase = getDb()) {}

  async signup(input: SignupRequest): Promise<AuthResponse> {
    const env = getEnv();
    const passwordHash = await hashPassword(input.password);
    const cityDefault = CITY_DEFAULT_LOCATIONS[input.city];
    const generated = generateBearerToken(false);
    const expiresAt = new Date(
      Date.now() + env.AUTH_TOKEN_TTL_HOURS * 60 * 60 * 1000,
    );

    try {
      const created = await this.db.transaction(async (tx) => {
        const [user] = await tx
          .insert(users)
          .values({
            email: input.email,
            passwordHash,
            role: 'user', // Never derived from client input
            isEvalUser: false,
          })
          .returning();

        if (!user) {
          throw new Error('Failed to create user');
        }

        const [profile] = await tx
          .insert(profiles)
          .values({
            userId: user.id,
            name: input.name,
            deliveryAddress: input.deliveryAddress ?? cityDefault.defaultAddress,
            city: input.city,
            lat: input.lat ?? cityDefault.lat,
            lng: input.lng ?? cityDefault.lng,
            diet: input.diet,
            allergens: input.allergens,
            defaultBudgetPaise:
              input.defaultBudget !== undefined
                ? rupeesToPaise(input.defaultBudget)
                : null,
          })
          .returning();

        if (!profile) {
          throw new Error('Failed to create profile');
        }

        await tx.insert(carts).values({
          userId: user.id,
          restaurantId: null,
          version: 1,
        });

        await tx.insert(authTokens).values({
          userId: user.id,
          tokenHash: generated.tokenHash,
          tokenPrefix: generated.tokenPrefix,
          isEvalToken: false,
          expiresAt,
        });

        return { user, profile };
      });

      return {
        token: generated.rawToken,
        tokenType: 'Bearer',
        expiresAt: expiresAt.toISOString(),
        profile: formatProfileResponse(created.user, created.profile),
      };
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw AppError.conflict('An account with this email already exists');
      }
      throw err;
    }
  }

  async login(input: LoginRequest): Promise<AuthResponse> {
    const env = getEnv();
    const [row] = await this.db
      .select({ user: users, profile: profiles })
      .from(users)
      .innerJoin(profiles, eq(profiles.userId, users.id))
      .where(and(eq(users.email, input.email), eq(users.isEvalUser, false)))
      .limit(1);

    if (!row || !row.user.passwordHash) {
      throw AppError.unauthorized('Invalid email or password');
    }

    const valid = await verifyPassword(row.user.passwordHash, input.password);
    if (!valid) {
      throw AppError.unauthorized('Invalid email or password');
    }

    const generated = generateBearerToken(false);
    const expiresAt = new Date(
      Date.now() + env.AUTH_TOKEN_TTL_HOURS * 60 * 60 * 1000,
    );

    await this.db.insert(authTokens).values({
      userId: row.user.id,
      tokenHash: generated.tokenHash,
      tokenPrefix: generated.tokenPrefix,
      isEvalToken: false,
      expiresAt,
    });

    return {
      token: generated.rawToken,
      tokenType: 'Bearer',
      expiresAt: expiresAt.toISOString(),
      profile: formatProfileResponse(row.user, row.profile),
    };
  }

  async verifyToken(rawToken: string): Promise<AuthenticatedContext> {
    const tokenHash = hashBearerToken(rawToken);
    const now = new Date();

    const [row] = await this.db
      .select({
        tokenId: authTokens.id,
        userId: users.id,
        role: users.role,
        isEvalUser: users.isEvalUser,
      })
      .from(authTokens)
      .innerJoin(users, eq(users.id, authTokens.userId))
      .where(
        and(
          eq(authTokens.tokenHash, tokenHash),
          isNull(authTokens.revokedAt),
          gt(authTokens.expiresAt, now),
        ),
      )
      .limit(1);

    if (!row) {
      throw AppError.unauthorized('Invalid, expired, or revoked bearer token');
    }

    // Best-effort lastUsedAt update; failure should not block authenticated request.
    this.db
      .update(authTokens)
      .set({ lastUsedAt: now })
      .where(eq(authTokens.id, row.tokenId))
      .catch(() => undefined);

    return {
      userId: row.userId,
      tokenId: row.tokenId,
      role: row.role,
      isEvalUser: row.isEvalUser,
    };
  }

  async revokeToken(tokenId: string, userId: string): Promise<void> {
    await this.db
      .update(authTokens)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(authTokens.id, tokenId),
          eq(authTokens.userId, userId),
          isNull(authTokens.revokedAt),
        ),
      );
  }
}
