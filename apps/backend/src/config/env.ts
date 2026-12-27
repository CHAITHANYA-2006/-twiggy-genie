import { config as loadDotenv } from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Load repo-root .env first, then allow apps/backend/.env overrides if present.
loadDotenv({ path: path.resolve(__dirname, '../../../../.env') });
loadDotenv({ path: path.resolve(__dirname, '../../.env') });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().trim().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  PUBLIC_APP_URL: z.string().trim().optional().default(''),
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).optional(),
  SERVE_FRONTEND: z
    .enum(['true', 'false', 'auto'])
    .optional()
    .default('auto'),
  FRONTEND_DIST_DIR: z
    .string()
    .optional()
    .default(path.resolve(__dirname, '../../../frontend/dist')),
  DATABASE_URL: z
    .string()
    .min(1, 'DATABASE_URL is required')
    .refine(
      (val) => val.startsWith('postgres://') || val.startsWith('postgresql://'),
      'DATABASE_URL must be a PostgreSQL connection string',
    ),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  DB_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30_000).default(10_000),
  AUTH_TOKEN_TTL_HOURS: z.coerce.number().int().min(1).max(24 * 365).default(168),
  EVAL_TOKEN_TTL_HOURS: z.coerce.number().int().min(1).max(24 * 30).default(24),
  DATASET_DIR: z.string().default(path.resolve(__dirname, '../../../../data')),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(60),
  AUTH_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
  EVAL_TOKEN_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(300),
  EVAL_TOKEN_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
  // Commerce: ETA calculation
  ROAD_DISTANCE_MULTIPLIER: z.coerce.number().finite().min(1).max(3).default(1.3),
  DELIVERY_SPEED_KMH: z.coerce.number().finite().min(5).max(80).default(25),
  // Commerce: deterministic simulated fees (0 by default = transparent menu pricing, no hidden charges)
  DELIVERY_FEE_BASE_PAISE: z.coerce.number().int().min(0).max(50_000).default(0),
  DELIVERY_FEE_PER_KM_PAISE: z.coerce.number().int().min(0).max(10_000).default(0),
  TAX_RATE_BPS: z.coerce.number().int().min(0).max(3000).default(0),
  // Commerce: confirmation expiration (seconds)
  CONFIRMATION_TTL_SECONDS: z.coerce.number().int().min(1).max(3600).default(300),
  // Commerce: simulated order lifecycle elapsed thresholds from placedAt (seconds)
  ORDER_STAGE_ACCEPTED_SEC: z.coerce.number().int().min(1).default(20),
  ORDER_STAGE_PREPARING_SEC: z.coerce.number().int().min(2).default(45),
  ORDER_STAGE_OUT_FOR_DELIVERY_SEC: z.coerce.number().int().min(3).default(90),
  ORDER_STAGE_DELIVERED_SEC: z.coerce.number().int().min(4).default(150),
  // Agent & LLM configuration
  LLM_PROVIDER: z.enum(['gemini']).default('gemini'),
  LLM_MODEL: z.string().trim().min(1).default('gemini-3.5-flash-lite'),
  GEMINI_API_KEY: z.string().optional().default(''),
  MCP_SERVER_URL: z.string().optional().default(''),
  AGENT_MAX_MODEL_CALLS: z.coerce.number().int().min(1).max(20).default(8),
  AGENT_MAX_TOOL_CALLS: z.coerce.number().int().min(1).max(30).default(12),
  AGENT_TOTAL_TIMEOUT_MS: z.coerce.number().int().min(1000).max(180_000).default(45_000),
  AGENT_TOOL_TIMEOUT_MS: z.coerce.number().int().min(500).max(60_000).default(10_000),
  AGENT_LLM_TIMEOUT_MS: z.coerce.number().int().min(500).max(60_000).default(20_000),
  AGENT_LLM_TEMPERATURE: z.coerce.number().finite().min(0).max(2).default(0.1),
  AGENT_LLM_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(64).max(8192).default(1024),
  AGENT_MAX_RETRIES: z.coerce.number().int().min(0).max(3).default(1),
  AGENT_MAX_HISTORY_MESSAGES: z.coerce.number().int().min(2).max(50).default(16),
});

export type AppEnv = z.infer<typeof envSchema>;

let cachedEnv: AppEnv | null = null;

export function getEnv(): AppEnv {
  if (!cachedEnv) {
    const parsed = envSchema.safeParse(process.env);
    if (!parsed.success) {
      const formatted = parsed.error.issues
        .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
        .join('; ');
      throw new Error(`Invalid environment configuration: ${formatted}`);
    }
    cachedEnv = parsed.data;
  }
  return cachedEnv;
}

export function resolveDatasetDir(env: AppEnv = getEnv()): string {
  if (path.isAbsolute(env.DATASET_DIR)) {
    return env.DATASET_DIR;
  }
  return path.resolve(process.cwd(), env.DATASET_DIR);
}
