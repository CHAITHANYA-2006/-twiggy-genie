import {
  CITY_DEFAULT_LOCATIONS,
  rupeesToPaise,
  type EvalTokenRequest,
  type EvalTokenResponse,
} from '@twiggy/shared';
import { getEnv } from '../config/env.js';
import { getDb, type AppDatabase } from '../db/index.js';
import { authTokens, carts, profiles, users } from '../db/schema.js';
import { generateBearerToken } from '../lib/tokens.js';

export class EvalService {
  constructor(private readonly db: AppDatabase = getDb()) {}

  /**
   * Creates a completely fresh, isolated evaluation user with role='user',
   * stores their validated profile (with deterministic city coordinates when omitted),
   * initializes an empty versioned cart, and issues a bearer token.
   */
  async createEvalToken(input: EvalTokenRequest): Promise<EvalTokenResponse> {
    const env = getEnv();
    const cityDefault = CITY_DEFAULT_LOCATIONS[input.city];
    const generated = generateBearerToken(true);
    const expiresAt = new Date(
      Date.now() + env.EVAL_TOKEN_TTL_HOURS * 60 * 60 * 1000,
    );

    const deliveryAddress =
      input.deliveryAddress ?? input.address ?? cityDefault.defaultAddress;

    await this.db.transaction(async (tx) => {
      const [user] = await tx
        .insert(users)
        .values({
          email: null,
          passwordHash: null,
          role: 'user', // Strictly non-privileged
          isEvalUser: true,
        })
        .returning({ id: users.id });

      if (!user) {
        throw new Error('Failed to create evaluation user');
      }

      const shortId = user.id.slice(0, 8);

      await tx.insert(profiles).values({
        userId: user.id,
        name: input.name ?? `Eval User ${shortId}`,
        deliveryAddress,
        city: input.city,
        lat: input.lat ?? cityDefault.lat,
        lng: input.lng ?? cityDefault.lng,
        diet: input.diet,
        allergens: input.allergens,
        defaultBudgetPaise:
          input.budget !== undefined ? rupeesToPaise(input.budget) : null,
      });

      await tx.insert(carts).values({
        userId: user.id,
        restaurantId: null,
        version: 1,
      });

      await tx.insert(authTokens).values({
        userId: user.id,
        tokenHash: generated.tokenHash,
        tokenPrefix: generated.tokenPrefix,
        isEvalToken: true,
        expiresAt,
      });
    });

    return { token: generated.rawToken };
  }
}
