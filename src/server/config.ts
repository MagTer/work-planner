import { z } from 'zod';
import { MAX_PASSWORD_BYTES } from './auth.js';

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    HOST: z.string().min(1).default('0.0.0.0'),
    PORT: z.coerce.number().int().min(1).max(65535).default(8000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    DATABASE_URL: z.string().min(1).optional(),
    // No minimum length beyond non-empty: the operator decided on 2026-12-18 that a password
    // strength rule does not belong in a proof of concept. Reconsider a minimum if the product
    // stops being one. The upper bound stays because it bounds what the KDF hashes, and it
    // counts UTF-8 bytes, the unit verifyAdminPassword checks (MAX_PASSWORD_BYTES in auth.ts):
    // a bound in characters let 129 two-byte letters start the server and then fail every login.
    WORKPLANNER_ADMIN_PASSWORD: z
      .string()
      .min(1)
      .refine((value) => Buffer.byteLength(value, 'utf8') <= MAX_PASSWORD_BYTES, {
        message: `WORKPLANNER_ADMIN_PASSWORD must be at most ${MAX_PASSWORD_BYTES} bytes in UTF-8`,
      })
      .optional(),
    WORKPLANNER_SESSION_SECRET: z.string().min(16).max(256).optional(),
    TRUST_PROXY: z.string().default('loopback, uniquelocal'),
    SANDBOX_TTL_HOURS: z.coerce.number().positive().max(168).default(24),
    SANDBOX_MAX_ACTIVE: z.coerce.number().int().min(1).max(500).default(50),
  })
  .superRefine((val, ctx) => {
    if (
      val.NODE_ENV === 'production' &&
      val.WORKPLANNER_ADMIN_PASSWORD &&
      !val.WORKPLANNER_SESSION_SECRET
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['WORKPLANNER_SESSION_SECRET'],
        message:
          'WORKPLANNER_SESSION_SECRET is required in production when WORKPLANNER_ADMIN_PASSWORD is set',
      });
    }
  });

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return envSchema.parse(env);
}
