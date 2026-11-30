import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8000),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  DATABASE_URL: z.string().min(1).optional(),
  WORKPLANNER_ADMIN_PASSWORD: z.string().min(1).optional(),
  WORKPLANNER_SESSION_SECRET: z.string().min(16).optional(),
  TRUST_PROXY: z.string().default('loopback, uniquelocal'),
  SANDBOX_TTL_HOURS: z.coerce.number().positive().max(168).default(24),
  SANDBOX_MAX_ACTIVE: z.coerce.number().int().min(1).max(500).default(50),
});

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return envSchema.parse(env);
}
