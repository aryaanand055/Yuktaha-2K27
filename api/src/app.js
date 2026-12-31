import cookieParser from 'cookie-parser';
import express from 'express';
import { config } from './config.js';
import { mongoose } from './db.js';
import { recordFault } from './faults.js';
import { body, errorHandler, HttpError, limit } from './http.js';
import { browserError } from './schemas.js';
import { redis } from './redis.js';
import { auth } from './routes/auth.js';
import { events } from './routes/events.js';
import { me } from './routes/me.js';
import { staff } from './routes/staff.js';
import { webhook } from './routes/webhook.js';

export const app = express();
app.set('trust proxy', 1); // nginx is the only hop in front of us
app.disable('x-powered-by'); // nginx adds the security headers
app.set('query parser', 'simple');
// The webhook signature covers the exact bytes that were sent.
app.use(express.json({ limit: '64kb', verify: (req, _res, buf) => { req.rawBody = buf; } }));
app.use(cookieParser());

app.get('/healthz', (_req, res) => res.json({ ok: true }));
app.get('/readyz', async (_req, res) => {
  const up = mongoose.connection.readyState === 1 && redis.status === 'ready';
  res.status(up ? 200 : 503).json({ ok: up });
});

const api = express.Router();
// Sessions are cookies, so refuse writes that another website's page sent.
api.use((req, _res, next) => {
  const { origin } = req.headers;
  if (!['GET', 'HEAD'].includes(req.method) && origin && origin !== config.siteUrl) {
    throw new HttpError(403, 'wrong-origin', 'This request came from another website.');
  }
  next();
});
api.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
// Errors in people's browsers would otherwise never reach us.
api.post('/errors', async (req, res) => {
  await limit(`errors:${req.ip}`, 10, 3600);
  await limit('errors:all', 300, 3600);
  const { page, ...err } = body(browserError, req);
  await recordFault(`browser: ${page.replace(/^\/events\/[^/]+/, '/events/:event').replace(/^\/staff\/(events|check-in)\/[^/]+/, '/staff/$1/:event')}`, err);
  res.status(204).end();
});
api.use('/auth', auth);
api.use('/events', events);
api.use('/me', me);
api.use('/staff', staff);
api.use('/payments/webhook', webhook);
api.use(() => {
  throw new HttpError(404, 'not-found', 'There is nothing at this address.');
});
app.use('/api', api);
app.use(errorHandler);
