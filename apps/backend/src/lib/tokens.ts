import crypto from 'node:crypto';

export interface GeneratedToken {
  rawToken: string;
  tokenHash: string;
  tokenPrefix: string;
}

/**
 * Generate a CSPRNG bearer token. Only the SHA-256 hash is persisted in PostgreSQL
 * so database leaks cannot directly yield usable bearer tokens.
 */
export function generateBearerToken(isEvalToken: boolean): GeneratedToken {
  const prefixTag = isEvalToken ? 'tge_' : 'tg_';
  const entropy = crypto.randomBytes(32).toString('base64url');
  const rawToken = `${prefixTag}${entropy}`;
  return {
    rawToken,
    tokenHash: hashBearerToken(rawToken),
    tokenPrefix: rawToken.slice(0, 12),
  };
}

export function hashBearerToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  if (!match?.[1]) return null;
  return match[1];
}
