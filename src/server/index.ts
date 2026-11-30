import { buildApp, DEFAULT_REDACT_PATHS } from './app.js';
import { loadConfig } from './config.js';
import { createDatabase, type DatabaseHandle } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { ensureCanonicalWorkspace } from './db/seed.js';

const config = loadConfig();

let dbHandle: DatabaseHandle | undefined;
if (config.DATABASE_URL) {
  dbHandle = createDatabase(config.DATABASE_URL);
  const applied = await runMigrations(dbHandle.sql);
  await ensureCanonicalWorkspace(dbHandle.db);
  if (applied.length > 0 && config.LOG_LEVEL !== 'silent') {
    process.stdout.write(
      JSON.stringify({
        level: 'info',
        msg: 'applied database migrations',
        migrations: applied,
      }) + '\n',
    );
  }
}

const trustProxyOption =
  config.TRUST_PROXY === 'false' || config.TRUST_PROXY === ''
    ? false
    : config.TRUST_PROXY === 'true'
      ? true
      : config.TRUST_PROXY;

const app = buildApp({
  logger: {
    level: config.LOG_LEVEL,
    redact: DEFAULT_REDACT_PATHS,
  },
  db: dbHandle?.db,
  checkDb: dbHandle?.checkHealth,
  nodeEnv: config.NODE_ENV,
  adminPassword: config.WORKPLANNER_ADMIN_PASSWORD,
  sessionSecret: config.WORKPLANNER_SESSION_SECRET,
  trustProxy: trustProxyOption,
  sandboxTtlMs: config.SANDBOX_TTL_HOURS * 60 * 60 * 1000,
  sandboxMaxActive: config.SANDBOX_MAX_ACTIVE,
});

let shuttingDown = false;
const shutdown = async (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, 'shutting down');
  try {
    await app.close();
    if (dbHandle) await dbHandle.close();
    process.exit(0);
  } catch (err) {
    app.log.error({ err, signal }, 'error during shutdown');
    process.exit(1);
  }
};

process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));

await app.listen({ host: config.HOST, port: config.PORT });
