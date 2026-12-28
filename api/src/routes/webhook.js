import crypto from 'node:crypto';
import { Router } from 'express';
import { config } from '../config.js';
import { Hook } from '../db.js';
import { body, HttpError } from '../http.js';
import { getQueue } from '../queue.js';
import * as schema from '../schemas.js';

export const webhook = Router();

const WINDOW = 300; // seconds

function verify(req) {
  const { webhookSecret } = config.ems;
  if (!webhookSecret) throw new HttpError(404, 'not-found', 'There is nothing at this address.');
  const time = req.get('x-yuktaha-timestamp') ?? '';
  const given = Buffer.from(req.get('x-yuktaha-signature') ?? '', 'hex');
  const expected = crypto.createHmac('sha256', webhookSecret).update(`${time}.`).update(req.rawBody ?? '').digest();
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) throw new HttpError(401, 'bad-signature', 'The signature is wrong.');
  // The time is part of what was signed, so an old call cannot be replayed.
  if (!/^\d{1,12}$/.test(time) || Math.abs(Date.now() / 1000 - Number(time)) > WINDOW) throw new HttpError(401, 'too-old', 'The timestamp is more than 5 minutes off.');
}

webhook.post('/', async (req, res) => {
  verify(req);
  const { id, ...data } = body(schema.webhook, req);
  const before = await Hook.findOneAndUpdate({ _id: id }, { $setOnInsert: data }, { upsert: true });
  if (before && before.state !== 'received') return res.json({ ok: true, repeat: true });
  // Queue it again even on a repeat, in case the first attempt was saved but never queued. One job per call ID.
  await getQueue().add('hook', { id }, {
    jobId: `hook-${crypto.createHash('sha256').update(id).digest('hex')}`,
    attempts: 6, backoff: { type: 'exponential', delay: 30_000 }, removeOnComplete: true, removeOnFail: true,
  });
  res.status(202).json({ ok: true });
});
