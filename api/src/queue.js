import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { config } from './config.js';

export const QUEUE = 'yuktaha';
let queue;
let connection;
export function getQueue() {
  connection ??= new Redis(config.redisUrl);
  return (queue ??= new Queue(QUEUE, { connection }));
}

// Mail goes through the queue so that a slow mail server never slows a request.
export const queueMail = (template, to, data) =>
  getQueue().add('mail', { template, to, data }, {
    attempts: 5,
    backoff: { type: 'exponential', delay: 10_000 },
    removeOnComplete: true,
    removeOnFail: { age: 7 * 24 * 3600 },
  });

// For mail that follows a saved change: the change stands even if the queue is down.
export const notify = (template, to, data) =>
  queueMail(template, to, data).catch((err) => console.error(`could not queue ${template} mail:`, err.message));

export const closeQueue = async () => {
  if (!queue) return;
  await queue.close();
  connection.disconnect();
  queue = connection = undefined;
};
