import { Router } from 'express';
import { sql } from 'drizzle-orm';
import { getDb } from '../db/index.js';

export function createHealthRouter(): Router {
  const router = Router();

  router.get('/health', async (_req, res) => {
    try {
      const db = getDb();
      await db.execute(sql`SELECT 1`);
      res.status(200).json({
        status: 'ok',
        service: 'twiggy-genie-backend',
        database: 'connected',
        timestamp: new Date().toISOString(),
      });
    } catch {
      res.status(503).json({
        status: 'degraded',
        service: 'twiggy-genie-backend',
        database: 'disconnected',
        timestamp: new Date().toISOString(),
      });
    }
  });

  return router;
}
