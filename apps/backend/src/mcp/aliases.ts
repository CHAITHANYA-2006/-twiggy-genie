import { AppError } from '../lib/errors.js';

/**
 * Resolves a snake_case / camelCase argument pair cleanly.
 * Rejects conflicting values when both aliases are supplied.
 */
export function resolveAlias<T>(
  snakeName: string,
  snakeValue: T | undefined,
  camelName: string,
  camelValue: T | undefined,
): T | undefined {
  if (snakeValue !== undefined && camelValue !== undefined) {
    const same =
      Array.isArray(snakeValue) && Array.isArray(camelValue)
        ? JSON.stringify(snakeValue) === JSON.stringify(camelValue)
        : snakeValue === camelValue;
    if (!same) {
      throw AppError.badRequest(
        `Conflicting values supplied for "${snakeName}" and "${camelName}"`,
        { [snakeName]: snakeValue, [camelName]: camelValue },
      );
    }
  }
  return snakeValue ?? camelValue;
}
