import { eq } from 'drizzle-orm';
import {
  CITY_DEFAULT_LOCATIONS,
  paiseToRupees,
  rupeesToPaise,
  type IProfileService,
  type ProfileResponse,
  type SupportedCity,
  type UpdateProfileInput,
} from '@twiggy/shared';
import { getDb, type AppDatabase } from '../db/index.js';
import { profiles, users } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { invalidateUserConfirmations } from './confirmationService.js';

export function formatProfileResponse(
  user: typeof users.$inferSelect,
  profile: typeof profiles.$inferSelect,
): ProfileResponse {
  return {
    userId: user.id,
    email: user.email,
    role: user.role,
    isEvalUser: user.isEvalUser,
    name: profile.name,
    deliveryAddress: profile.deliveryAddress,
    city: profile.city as SupportedCity,
    lat: profile.lat,
    lng: profile.lng,
    diet: profile.diet,
    allergens: profile.allergens,
    defaultBudget:
      profile.defaultBudgetPaise !== null
        ? paiseToRupees(profile.defaultBudgetPaise)
        : null,
    defaultBudgetPaise: profile.defaultBudgetPaise,
    createdAt: profile.createdAt.toISOString(),
    updatedAt: profile.updatedAt.toISOString(),
  };
}

export class ProfileService implements IProfileService {
  constructor(private readonly db: AppDatabase = getDb()) {}

  async getProfileByUserId(userId: string): Promise<ProfileResponse> {
    const [row] = await this.db
      .select({ user: users, profile: profiles })
      .from(users)
      .innerJoin(profiles, eq(profiles.userId, users.id))
      .where(eq(users.id, userId))
      .limit(1);

    if (!row) {
      throw AppError.notFound('User profile not found');
    }

    return formatProfileResponse(row.user, row.profile);
  }

  async updateProfileByUserId(
    userId: string,
    input: UpdateProfileInput,
  ): Promise<ProfileResponse> {
    const [existing] = await this.db
      .select({ user: users, profile: profiles })
      .from(users)
      .innerJoin(profiles, eq(profiles.userId, users.id))
      .where(eq(users.id, userId))
      .limit(1);

    if (!existing) {
      throw AppError.notFound('User profile not found');
    }

    const updateValues: Partial<typeof profiles.$inferInsert> = {
      updatedAt: new Date(),
    };

    if (input.name !== undefined) {
      updateValues.name = input.name;
    }
    if (input.deliveryAddress !== undefined) {
      updateValues.deliveryAddress = input.deliveryAddress;
    }
    if (input.city !== undefined) {
      updateValues.city = input.city;
      // When city changes without explicit coordinates, reset to the new city's deterministic default.
      if (input.lat === undefined && input.lng === undefined) {
        const cityDefault = CITY_DEFAULT_LOCATIONS[input.city];
        updateValues.lat = cityDefault.lat;
        updateValues.lng = cityDefault.lng;
        if (input.deliveryAddress === undefined && existing.profile.deliveryAddress?.includes('(simulated default)')) {
          updateValues.deliveryAddress = cityDefault.defaultAddress;
        }
      }
    }
    if (input.lat !== undefined && input.lng !== undefined) {
      updateValues.lat = input.lat;
      updateValues.lng = input.lng;
    }
    if (input.diet !== undefined) {
      updateValues.diet = input.diet;
    }
    if (input.allergens !== undefined) {
      updateValues.allergens = input.allergens;
    }
    if (input.defaultBudget !== undefined) {
      updateValues.defaultBudgetPaise =
        input.defaultBudget === null ? null : rupeesToPaise(input.defaultBudget);
    }

    const shouldInvalidateConfirmations =
      input.deliveryAddress !== undefined ||
      input.city !== undefined ||
      input.lat !== undefined ||
      input.lng !== undefined ||
      input.diet !== undefined ||
      input.allergens !== undefined ||
      input.defaultBudget !== undefined;

    const updated = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(profiles)
        .set(updateValues)
        .where(eq(profiles.userId, userId))
        .returning();

      if (!row) {
        throw AppError.notFound('User profile not found');
      }

      if (shouldInvalidateConfirmations) {
        await invalidateUserConfirmations(tx, userId);
      }

      return row;
    });

    return formatProfileResponse(existing.user, updated);
  }
}
