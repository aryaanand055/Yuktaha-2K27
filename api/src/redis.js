import Redis from 'ioredis';
import { config } from './config.js';

export const redis = new Redis(config.redisUrl);
redis.on('error', (err) => console.error('redis:', err.message));

// BullMQ workers block on their connection, so they need one with retries unbounded.
export const queueConnection = () => new Redis(config.redisUrl, { maxRetriesPerRequest: null });
