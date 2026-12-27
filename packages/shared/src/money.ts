/**
 * Monetary utilities.
 * All internal calculations use integer paise (1 INR = 100 paise)
 * to eliminate IEEE-754 floating-point rounding bugs.
 */

export function rupeesToPaise(rupees: number): number {
  if (!Number.isFinite(rupees) || rupees < 0) {
    throw new RangeError(`Invalid rupee amount: ${rupees}`);
  }
  return Math.round(rupees * 100);
}

export function paiseToRupees(paise: number): number {
  if (!Number.isInteger(paise)) {
    throw new RangeError(`Paise must be an integer, got: ${paise}`);
  }
  return Number((paise / 100).toFixed(2));
}

export function formatInr(paise: number): string {
  const rupees = paiseToRupees(paise);
  return Number.isInteger(rupees) ? `₹${rupees}` : `₹${rupees.toFixed(2)}`;
}
