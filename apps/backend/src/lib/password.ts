import { hash, verify, type Options } from '@node-rs/argon2';

/**
 * Argon2id parameters aligned with OWASP baseline recommendations:
 * memoryCost = 19 MiB (19456 KiB), timeCost = 2, parallelism = 1.
 * Note: algorithm 2 corresponds to Algorithm.Argon2id (avoiding const enum
 * access under TypeScript isolatedModules).
 */
const ARGON2_OPTIONS: Options = {
  algorithm: 2 as Options['algorithm'],
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
};

export async function hashPassword(plainPassword: string): Promise<string> {
  return hash(plainPassword, ARGON2_OPTIONS);
}

export async function verifyPassword(
  passwordHash: string,
  plainPassword: string,
): Promise<boolean> {
  try {
    return await verify(passwordHash, plainPassword);
  } catch {
    return false;
  }
}
