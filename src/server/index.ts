import { buildApp, DEFAULT_REDACT_PATHS } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();

const app = buildApp({
  logger: {
    level: config.LOG_LEVEL,
    redact: DEFAULT_REDACT_PATHS,
  },
});

let shuttingDown = false;
const shutdown = async (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, 'shutting down');
  try {
    await app.close();
    process.exit(0);
  } catch (err) {
    app.log.error({ err, signal }, 'error during shutdown');
    process.exit(1);
  }
};

process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));

await app.listen({ host: config.HOST, port: config.PORT });
