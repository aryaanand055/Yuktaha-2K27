import { Router } from 'express';
import { requireUser, requireVerified } from '../auth.js';
import { Event } from '../db.js';
import { body, HttpError, limit } from '../http.js';
import { checkIfPrepaid } from '../payments.js';
import { createRegistration } from '../registrations.js';
import * as schema from '../schemas.js';

export const events = Router();

const summary = (e) => ({
  slug: e.slug, kind: e.kind, title: e.title, tagline: e.tagline, club: e.club, summary: e.summary,
  status: e.status, startsAt: e.startsAt, endsAt: e.endsAt, date: e.date, time: e.time, venue: e.venue, teamMin: e.teamMin, teamMax: e.teamMax,
  fee: e.stages[0]?.fee ?? 0, feeUnit: e.stages[0]?.feeUnit ?? 'team', prizes: e.prizes,
  seatsLeft: Math.max(0, e.capacity - e.seatsTaken),
});

// Public and the same for everyone, so nginx can answer most of these from memory.
const shared = (res) => res.set('Cache-Control', 'public, max-age=5, stale-while-revalidate=30');

events.get('/', async (_req, res) => {
  const list = await Event.find({}, { description: 0, rules: 0, rounds: 0 }).sort({ order: 1 }).lean();
  shared(res).json({ events: list.map(summary) });
});

events.get('/:slug', async (req, res) => {
  const e = await Event.findOne({ slug: req.params.slug }).lean();
  if (!e) throw new HttpError(404, 'not-found', 'There is no event at this address.');
  shared(res).json({
    event: {
      ...summary(e), description: e.description, rules: e.rules, rounds: e.rounds, prerequisites: e.prerequisites,
      bring: e.bring, contacts: e.contacts, stages: e.stages.map(({ name, fee, feeUnit, date, time, venue }) => ({ name, fee, feeUnit, date, time, venue })),
    },
  });
});

events.post('/:slug/register', requireUser, requireVerified, async (req, res) => {
  await limit(`register:${req.user._id}`, 30, 600);
  const data = body(schema.register, req);
  const event = await Event.findOne({ slug: req.params.slug });
  if (!event) throw new HttpError(404, 'not-found', 'There is no event at this address.');
  if (event.teamMax > 1 && !data.teamName) throw new HttpError(400, 'invalid', 'Enter a team name.', { field: 'teamName' });
  // Each member gets an email, so cap how many one account can cause.
  if (data.members.length) await limit(`invites:${req.user._id}`, 80, 24 * 3600, data.members.length);
  const reg = await createRegistration(event, req.user, data);
  if (reg.status === 'pending') await checkIfPrepaid(reg);
  res.status(201).json({ registration: { id: String(reg._id), status: reg.status } });
});
