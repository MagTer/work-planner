import { buildApp, DEFAULT_REDACT_PATHS } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();

const app = buildApp({
  logger: {
    level: config.LOG_LEVEL,
    redact: DEFAULT_REDACT_PATHS,
  },
});

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  await app.close();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

await app.listen({ host: config.HOST, port: config.PORT });
