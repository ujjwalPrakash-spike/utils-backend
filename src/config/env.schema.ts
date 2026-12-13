import { z } from 'zod';

export const envSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    POSTGRES_HOST: z.string().min(1).default('127.0.0.1'),
    POSTGRES_PORT: z.coerce.number().int().min(1).max(65535).default(5432),
    POSTGRES_USER: z.string().min(1),
    POSTGRES_PASSWORD: z.string().min(1),
    POSTGRES_DB: z.string().min(1),
    ALLOWED_ORIGINS: z
      .string()
      .min(1)
      .default('http://localhost:3000,http://127.0.0.1:3000'),
    SESSION_COOKIE_NAME: z.string().min(1).default('dockstation_session'),
    SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
    LOGIN_THROTTLE_LIMIT: z.coerce.number().int().min(1).default(5),
    LOGIN_THROTTLE_TTL_MS: z.coerce.number().int().min(1000).default(60000),
    GEMINI_API_KEY: z.string().optional(),
    GEMINI_MODEL: z.string().min(1).default('gemini-3.5-flash-lite'),
    GEMINI_TIMEOUT_MS: z.coerce.number().int().min(1000).default(15000),
    HAGEN_RETRY_BASE_MS: z.coerce.number().int().min(100).default(2000),
    HAGEN_LEASE_MS: z.coerce.number().int().min(500).default(10000),
    HAGEN_PYTHON_ENABLED: z.enum(['true', 'false']).default('false'),
    HAGEN_QUERY_USER: z.string().min(1).optional(),
    HAGEN_QUERY_PASSWORD: z.string().min(1).optional(),
  })
  .refine(
    (env) =>
      Boolean(env.HAGEN_QUERY_USER) === Boolean(env.HAGEN_QUERY_PASSWORD) &&
      (!env.HAGEN_QUERY_USER || env.HAGEN_QUERY_USER !== env.POSTGRES_USER),
    {
      message: 'Configure a dedicated Hagen query role and password together.',
      path: ['HAGEN_QUERY_USER'],
    },
  );

export type EnvConfig = z.infer<typeof envSchema>;

export function validateEnv(config: Record<string, unknown>): EnvConfig {
  const result = envSchema.safeParse(config);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  return result.data;
}
