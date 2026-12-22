import { Router } from 'express';

import { getDatabaseStatus } from '../config/database';

export const healthRouter = Router();

healthRouter.get('/', (_req, res) => {
  res.json({
    success: true,
    status: 'ok',
    database: getDatabaseStatus(),
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  });
});
