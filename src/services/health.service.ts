import { getDatabaseStatus } from '../config/database';

export function getHealthStatus() {
  return {
    success: true,
    status: 'ok',
    database: getDatabaseStatus(),
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  };
}
