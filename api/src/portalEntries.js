import { Event, Payment, PortalEntry, Registration } from './db.js';
import { HttpError } from './http.js';

// The portal calls the same event "Workshop on - Python" where we say "Python".
export const squash = (s) => String(s ?? '').toLowerCase().replace(/×/g, 'x').replace(/&/g, 'and').replace(/^\s*workshop on\b/, '').replace(/[^a-z0-9]/g, '');
const words = (s) => new Set(String(s).toLowerCase().replace(/^\s*workshop on\b/, '').split(/[^a-z0-9]+/).filter((w) => w.length > 3));

function closeness(event, stage, entry) {
  const wanted = squash(event.title);
  const got = squash(entry.name);
  if (!wanted || !got) return 0;
  const round = event.stages.length > 1 && got.includes(squash(stage.name)) ? 0.05 : 0;
  if (wanted === got || (round && got === wanted + squash(stage.name))) return 1;
  if (Math.min(wanted.length, got.length) > 3 && (got.includes(wanted) || wanted.includes(got))) return 0.8 + round;
  const mine = words(event.title);
  const theirs = words(entry.name);
  const shared = [...mine].filter((w) => theirs.has(w)).length;
  return shared ? (shared / Math.max(mine.size, theirs.size)) * 0.7 + round : 0;
}

// Every paid round, the portal entry it uses, and the likeliest one if it has none.
export async function paymentIdReport() {
  const [events, entries] = await Promise.all([Event.find().sort({ order: 1 }).lean(), PortalEntry.find().sort({ _id: 1 }).lean()]);
  const byId = new Map(entries.map((e) => [e._id, e]));
  const uses = new Map();
  for (const e of events) for (const s of e.stages) if (s.paymentId) uses.set(s.paymentId, (uses.get(s.paymentId) ?? 0) + 1);
  const rows = [];
  for (const event of events) {
    for (const [stage, s] of event.stages.entries()) {
      if (!s.fee && !s.paymentId) continue;
      const best = entries.map((entry) => ({ entry, score: closeness(event, s, entry) })).sort((a, b) => b.score - a.score)[0];
      const now = byId.get(s.paymentId);
      let problem;
      if (!s.paymentId) problem = 'No portal ID yet.';
      else if (uses.get(s.paymentId) > 1) problem = 'Another event uses the same portal ID.';
      else if (entries.length && !now) problem = 'The portal has no entry with this ID.';
      else if (now && closeness(event, s, now) < 0.4) problem = `The portal calls this ID “${now.name}”. Check that it is the same event.`;
      rows.push({
        slug: event.slug, title: event.title, stage, stageName: event.stages.length > 1 ? s.name : undefined, paymentId: s.paymentId, portalName: now?.name, problem,
        suggestion: best?.score >= 0.4 && best.entry._id !== s.paymentId ? { id: best.entry._id, name: best.entry.name, exact: best.score === 1 } : undefined,
      });
    }
  }
  return { imported: entries.length, rows, entries: entries.map((e) => ({ id: e._id, name: e.name })), unused: entries.filter((e) => !uses.has(e._id)).map((e) => ({ id: e._id, name: e.name })) };
}

// Two events with one ID would each claim the other's payments.
export async function refuseSharedIds(changes) {
  const slugs = new Set(changes.map((c) => c.slug));
  const seen = new Map();
  const others = await Event.find({ slug: { $nin: [...slugs] } }, { title: 1, stages: 1 }).lean();
  for (const e of [...others, ...changes]) {
    for (const s of e.stages) {
      if (!s.paymentId) continue;
      if (seen.has(s.paymentId)) throw new HttpError(409, 'shared-payment-id', `Portal ID ${s.paymentId} is used for both ${seen.get(s.paymentId)} and ${e.title}. Each paid round needs its own.`);
      seen.set(s.paymentId, e.title);
    }
  }
}

// Payments are remembered by the ID they came in under, so changing it afterwards would strand them.
export async function refuseUsedIds(event, stages) {
  for (const [i, old] of event.stages.entries()) {
    if (!old.paymentId || stages[i]?.paymentId === old.paymentId) continue;
    const used = await Payment.countDocuments({ event: event._id, stage: i, emsKey: { $regex: `:${old.paymentId}$` } });
    if (used) throw new HttpError(409, 'payment-id-used', `${used} ${used === 1 ? 'payment has' : 'payments have'} already come in for ${event.title} under portal ID ${old.paymentId}, so it cannot be changed.`);
  }
}

// A round can only be taken away while no team has reached it.
export async function refuseLostRounds(event, stages) {
  if (stages.length >= event.stages.length) return;
  const beyond = { event: event._id, stage: { $gte: stages.length } };
  if ((await Registration.exists({ ...beyond, active: true })) || (await Payment.exists(beyond))) {
    throw new HttpError(409, 'round-in-use', 'Teams have already reached the round you are removing. Move them back first.');
  }
}

export async function setPaymentIds(changes) {
  const events = await Event.find({ slug: { $in: changes.map((c) => c.slug) } }).lean();
  const before = structuredClone(events.map(({ _id, title, stages }) => ({ _id: String(_id), title, stages })));
  for (const { slug, stage, paymentId } of changes) {
    const target = events.find((e) => e.slug === slug)?.stages[stage];
    if (!target) throw new HttpError(404, 'not-found', 'One of those events has changed. Reload the page and try again.');
    target.paymentId = paymentId;
  }
  await refuseSharedIds(events);
  for (const [i, e] of events.entries()) await refuseUsedIds(before[i], e.stages);
  await Event.bulkWrite(changes.map(({ slug, stage, paymentId }) => ({ updateOne: { filter: { slug }, update: { $set: { [`stages.${stage}.paymentId`]: paymentId } } } })));
}
