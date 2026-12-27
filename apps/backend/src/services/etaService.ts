import type { EtaBreakdown } from '@twiggy/shared';
import { getEnv, type AppEnv } from '../config/env.js';

const EARTH_RADIUS_KM = 6371;

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Haversine great-circle distance in kilometers.
 */
export function haversineDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
}

export interface EtaConfig {
  roadDistanceMultiplier: number;
  deliverySpeedKmh: number;
}

export function getEtaConfig(env: AppEnv = getEnv()): EtaConfig {
  return {
    roadDistanceMultiplier: env.ROAD_DISTANCE_MULTIPLIER,
    deliverySpeedKmh: env.DELIVERY_SPEED_KMH,
  };
}

/**
 * Multi-item preparation-time aggregation policy:
 * Parallel kitchen prep — max(prep_minutes across items) plus a 2-minute
 * coordination buffer for each additional distinct dish in the cart.
 * Single-dish carts use the dish's exact `prep_minutes`.
 */
export function aggregatePrepMinutes(itemPrepMinutes: readonly number[]): number {
  if (itemPrepMinutes.length === 0) return 0;
  const maxPrep = Math.max(...itemPrepMinutes);
  const coordinationBuffer = (itemPrepMinutes.length - 1) * 2;
  return maxPrep + coordinationBuffer;
}

export function calculateTravelEstimate(
  restaurantLat: number,
  restaurantLng: number,
  deliveryLat: number,
  deliveryLng: number,
  config: EtaConfig = getEtaConfig(),
): { distanceKm: number; roadDistanceKm: number; travelMinutes: number } {
  const rawDistance = haversineDistanceKm(
    restaurantLat,
    restaurantLng,
    deliveryLat,
    deliveryLng,
  );
  const roadDistance = rawDistance * config.roadDistanceMultiplier;
  // Minimum 1 minute travel time when coordinates match; strictly monotonic with road distance.
  const travelMinutes = Math.max(
    1,
    Math.ceil((roadDistance / config.deliverySpeedKmh) * 60),
  );

  return {
    distanceKm: Number(rawDistance.toFixed(2)),
    roadDistanceKm: Number(roadDistance.toFixed(2)),
    travelMinutes,
  };
}

export function calculateEta(
  restaurantLat: number,
  restaurantLng: number,
  deliveryLat: number,
  deliveryLng: number,
  prepMinutes: number,
  config: EtaConfig = getEtaConfig(),
): EtaBreakdown {
  const travel = calculateTravelEstimate(
    restaurantLat,
    restaurantLng,
    deliveryLat,
    deliveryLng,
    config,
  );
  return {
    distanceKm: travel.distanceKm,
    roadDistanceKm: travel.roadDistanceKm,
    prepMinutes,
    travelMinutes: travel.travelMinutes,
    totalEtaMinutes: prepMinutes + travel.travelMinutes,
  };
}
