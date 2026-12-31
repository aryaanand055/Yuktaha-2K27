import { recordFault } from './faults.js';
import { redis } from './redis.js';

export class HttpError extends Error {
  constructor(status, code, message, extra) {
    super(message);
    Object.assign(this, { status, code, extra });
  }
}

export const body = (schema, req) => parse(schema, req.body);
export const query = (schema, req) => parse(schema, req.query);

function parse(schema, input) {
  const parsed = schema.safeParse(input ?? {});
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new HttpError(400, 'invalid', issue.message, { field: issue.path.join('.') });
}

// Counts live in Redis, so the limit holds across every API copy.
export async function limit(key, max, windowSeconds, cost = 1) {
  const name = `rl:${key}`;
  const [[, count], [, ttl]] = await redis.multi().incrby(name, cost).ttl(name).exec();
  if (ttl < 0) await redis.expire(name, windowSeconds);
  if (count > max) {
    const wait = Math.max(1, Math.ceil((ttl > 0 ? ttl : windowSeconds) / 60));
    throw new HttpError(429, 'slow-down', `Too many attempts. Try again in ${wait} minute${wait > 1 ? 's' : ''}.`);
  }
}

// For limits that count only failures: check first, then call limit() when one happens.
export async function refuseIfOver(key, max) {
  if (Number(await redis.get(`rl:${key}`)) >= max) {
    throw new HttpError(429, 'slow-down', 'Too many failed attempts on this account. Reset your password, or try again in an hour.');
  }
}

export function errorHandler(err, req, res, _next) {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.code, message: err.message, ...err.extra });
  }
  if (err.status >= 400 && err.status < 500) {
    return res.status(err.status).json({ error: 'invalid', message: 'That request could not be read.' });
  }
  console.error(req.method, req.path, err);
  recordFault(`${req.method} ${req.originalUrl.split('?')[0]}`, err);
  res.status(500).json({ error: 'server', message: 'Something went wrong on our side. Try again in a minute.' });
}
