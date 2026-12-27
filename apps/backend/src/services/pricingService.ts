import {
  HIGH_VALUE_RECONFIRM_THRESHOLD_PAISE,
  formatInr,
  paiseToRupees,
  type BudgetWarning,
  type CartPricing,
} from '@twiggy/shared';
import { getEnv, type AppEnv } from '../config/env.js';

export interface PricingConfig {
  deliveryFeeBasePaise: number;
  deliveryFeePerKmPaise: number;
  taxRateBps: number;
}

export function getPricingConfig(env: AppEnv = getEnv()): PricingConfig {
  return {
    deliveryFeeBasePaise: env.DELIVERY_FEE_BASE_PAISE,
    deliveryFeePerKmPaise: env.DELIVERY_FEE_PER_KM_PAISE,
    taxRateBps: env.TAX_RATE_BPS,
  };
}

export function describeFeePolicy(config: PricingConfig = getPricingConfig()): string {
  const parts: string[] = [];
  if (config.deliveryFeeBasePaise === 0 && config.deliveryFeePerKmPaise === 0) {
    parts.push('₹0 simulated delivery fee');
  } else {
    parts.push(
      `${formatInr(config.deliveryFeeBasePaise)} base + ${formatInr(config.deliveryFeePerKmPaise)}/km delivery fee`,
    );
  }
  if (config.taxRateBps === 0) {
    parts.push('0% simulated tax (menu prices match checkout total)');
  } else {
    parts.push(`${(config.taxRateBps / 100).toFixed(2)}% tax`);
  }
  return parts.join('; ');
}

/**
 * Computes deterministic pricing strictly in integer paise from authoritative backend prices.
 */
export function calculatePricing(
  subtotalPaise: number,
  roadDistanceKm: number,
  config: PricingConfig = getPricingConfig(),
): CartPricing {
  if (subtotalPaise <= 0) {
    return {
      subtotalPaise: 0,
      subtotalRupees: 0,
      deliveryFeePaise: 0,
      deliveryFeeRupees: 0,
      taxPaise: 0,
      taxRupees: 0,
      totalPaise: 0,
      totalRupees: 0,
      feePolicy: describeFeePolicy(config),
    };
  }

  const deliveryFeePaise =
    config.deliveryFeeBasePaise +
    Math.round(Math.max(0, roadDistanceKm) * config.deliveryFeePerKmPaise);
  const taxPaise = Math.round((subtotalPaise * config.taxRateBps) / 10_000);
  const totalPaise = subtotalPaise + deliveryFeePaise + taxPaise;

  return {
    subtotalPaise,
    subtotalRupees: paiseToRupees(subtotalPaise),
    deliveryFeePaise,
    deliveryFeeRupees: paiseToRupees(deliveryFeePaise),
    taxPaise,
    taxRupees: paiseToRupees(taxPaise),
    totalPaise,
    totalRupees: paiseToRupees(totalPaise),
    feePolicy: describeFeePolicy(config),
  };
}

export function isHighValueOrder(totalPaise: number): boolean {
  return totalPaise > HIGH_VALUE_RECONFIRM_THRESHOLD_PAISE;
}

export function evaluateBudgetWarnings(
  totalPaise: number,
  profileBudgetPaise: number | null,
  strictBudgetPaise: number | null,
): BudgetWarning[] {
  const warnings: BudgetWarning[] = [];

  if (strictBudgetPaise !== null && totalPaise > strictBudgetPaise) {
    const overByPaise = totalPaise - strictBudgetPaise;
    warnings.push({
      type: 'STRICT_BUDGET_EXCEEDED',
      limitPaise: strictBudgetPaise,
      limitRupees: paiseToRupees(strictBudgetPaise),
      totalPaise,
      totalRupees: paiseToRupees(totalPaise),
      overByPaise,
      overByRupees: paiseToRupees(overByPaise),
      message: `Order total ${formatInr(totalPaise)} exceeds explicit budget ${formatInr(strictBudgetPaise)} by ${formatInr(overByPaise)}.`,
    });
  }

  if (profileBudgetPaise !== null && totalPaise > profileBudgetPaise) {
    const overByPaise = totalPaise - profileBudgetPaise;
    warnings.push({
      type: 'PROFILE_BUDGET_EXCEEDED',
      limitPaise: profileBudgetPaise,
      limitRupees: paiseToRupees(profileBudgetPaise),
      totalPaise,
      totalRupees: paiseToRupees(totalPaise),
      overByPaise,
      overByRupees: paiseToRupees(overByPaise),
      message: `Order total ${formatInr(totalPaise)} exceeds saved profile budget ${formatInr(profileBudgetPaise)} by ${formatInr(overByPaise)}. Explicit approval is required to proceed.`,
    });
  }

  return warnings;
}
