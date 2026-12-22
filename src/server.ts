import type { Server } from 'node:http';

import { createApp } from './app';
import { connectDatabase, disconnectDatabase } from './config/database';
import { env } from './config/env';
import './models';

let server: Server | undefined;
let isShuttingDown = false;

async function startServer(): Promise<void> {
  if (env.MONGODB_URI) {
    await connectDatabase();
  } else if (env.NODE_ENV === 'production') {
    throw new Error('MONGODB_URI is required in production');
  } else {
    console.warn(
      'MONGODB_URI is not set; starting without a database connection.',
    );
  }

  const app = createApp();

  server = app.listen(env.PORT, () => {
    console.log(
      `Server listening on http://localhost:${env.PORT} (${env.NODE_ENV})`,
    );
  });
}

async function shutdown(signal: string): Promise<void> {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;

  console.log(`${signal} received; shutting down...`);

  if (server) {
    await new Promise<void>((resolve, reject) => {
      server!.close((error) => (error ? reject(error) : resolve()));
    });
  }

  await disconnectDatabase();
  process.exit(0);
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});

startServer().catch((error) => {
  console.error('Failed to start server:', error);
  process.exit(1);
});
