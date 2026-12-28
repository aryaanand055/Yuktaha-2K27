import { redis } from './redis.js';

export class HttpError extends Error {
  constructor(status, code, message, extra) {
    super(message);
    Object.assign(this, { status, code, extra });
  }
}

export function body(schema, req) {
  const parsed = schema.safeParse(req.body ?? {});
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new HttpError(400, 'invalid', issue.message, { field: issue.path.join('.') });
}

// Counts live in Redis, so the limit holds across every API copy.
export async function limit(key, max, windowSeconds) {
  const name = `rl:${key}`;
  const [[, count], [, ttl]] = await redis.multi().incr(name).ttl(name).exec();
  if (ttl < 0) await redis.expire(name, windowSeconds);
  if (count > max) {
    const wait = Math.max(1, Math.ceil((ttl > 0 ? ttl : windowSeconds) / 60));
    throw new HttpError(429, 'slow-down', `Too many attempts. Try again in ${wait} minute${wait > 1 ? 's' : ''}.`);
  }
}

export function errorHandler(err, req, res, _next) {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.code, message: err.message, ...err.extra });
  }
  if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') {
    return res.status(err.status).json({ error: 'invalid', message: 'That request could not be read.' });
  }
  console.error(req.method, req.path, err);
  res.status(500).json({ error: 'server', message: 'Something went wrong on our side. Try again in a minute.' });
}
