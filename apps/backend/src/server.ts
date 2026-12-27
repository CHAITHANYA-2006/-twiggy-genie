import { createApp } from './app.js';
import { getEnv } from './config/env.js';
import { closeDb } from './db/index.js';
import { logger } from './lib/logger.js';

const env = getEnv();
const app = createApp({ env });

const server = app.listen(env.PORT, env.HOST, () => {
  logger.info('Twiggy Genie backend listening', {
    host: env.HOST,
    port: env.PORT,
    nodeEnv: env.NODE_ENV,
  });
});

async function shutdown(signal: string): Promise<void> {
  logger.info('Shutdown signal received', { signal });
  server.close(async () => {
    await closeDb();
    logger.info('Server and database pool closed cleanly');
    process.exit(0);
  });
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
