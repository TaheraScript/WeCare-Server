import mongoose from 'mongoose';

import { env } from './env';

const READY_STATE: Record<number, string> = {
  0: 'disconnected',
  1: 'connected',
  2: 'connecting',
  3: 'disconnecting',
};

export async function connectDatabase(): Promise<void> {
  if (!env.MONGODB_URI) {
    return;
  }

  await mongoose.connect(env.MONGODB_URI);
  console.log('MongoDB connected');
}

export async function disconnectDatabase(): Promise<void> {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}

export function getDatabaseStatus(): string {
  return READY_STATE[mongoose.connection.readyState] ?? 'unknown';
}
