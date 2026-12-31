import { Router } from 'express';
import { audit } from '../audit.js';
import { config } from '../config.js';
import { collegeNames } from '../colleges.js';
import { csv } from '../csv.js';
import { Audit, Event, Hook, Issue, Payment, Receipt, Registration, User } from '../db.js';
import { emsReady } from '../ems.js';
import { body, HttpError, query } from '../http.js';
import { matchReceipts } from '../payments.js';
import { getQueue } from '../queue.js';
import { redis } from '../redis.js';
import { amountDue } from '../registrations.js';
import * as schema from '../schemas.js';

// Mounted by staff.js behind the admin check.
export const admin = Router();

const PAGE = 50;
const contains = (q) => ({ $regex: q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' });
const eventId = async (slug) => slug && ((await Event.findOne({ slug }, { _id: 1 }))?._id ?? null);

async function page(model, filter, number, sort, populate) {
  const [total, rows] = await Promise.all([
    model.countDocuments(filter),
    model.find(filter).sort(sort).skip((number - 1) * PAGE).limit(PAGE).populate(populate ?? []).lean(),
  ]);
  return { total, page: number, pages: Math.max(1, Math.ceil(total / PAGE)), rows };
}

const byDay = (model, match, add) =>
  model.aggregate([
    { $match: { ...match, createdAt: { $gt: new Date(Date.now() - 30 * 24 * 3600_000) } } },
    { $group: { _id: { $dateToString: { date: '$createdAt', format: '%Y-%m-%d', timezone: 'Asia/Kolkata' } }, n: { $sum: add } } },
  ]);

admin.get('/overview', async (_req, res) => {
  const [people, events, teams, approvals, money, waiting, regDays, moneyDays, spellings, nameOf, issues, sweep, hook, receipt] = await Promise.all([
    User.countDocuments({ emailVerified: true }),
    Event.find({}, { slug: 1, title: 1, stages: 1, capacity: 1, seatsTaken: 1, status: 1 }).sort({ order: 1 }).lean(),
    Registration.aggregate([{ $group: { _id: { event: '$event', status: '$status' }, n: { $sum: 1 } } }]),
    Registration.aggregate([
      { $match: { active: true } },
      { $unwind: '$members' },
      { $group: { _id: null, places: { $sum: 1 }, approved: { $sum: { $cond: [{ $ifNull: ['$members.approvedAt', false] }, 1, 0] } }, checkedIn: { $sum: { $cond: [{ $ifNull: ['$members.checkedInAt', false] }, 1, 0] } } } },
    ]),
    Payment.aggregate([{ $group: { _id: { bought: '$bought.event', event: '$event', method: '$method' }, amount: { $sum: '$amount' }, n: { $sum: 1 } } }]),
    Registration.find({ status: 'pending' }, { event: 1, stage: 1, size: 1 }).lean(),
    byDay(Registration, {}, 1),
    byDay(Payment, {}, '$amount'),
    Registration.aggregate([{ $match: { active: true } }, { $unwind: '$members' }, { $group: { _id: { college: '$members.college', email: '$members.email' } } }, { $group: { _id: '$_id.college', n: { $sum: 1 } } }]),
    collegeNames(),
    Issue.countDocuments({ open: true }),
    redis.get('payments:last-sweep'),
    Hook.findOne().sort({ at: -1 }).lean(),
    Receipt.findOne().sort({ importedAt: -1 }).lean(),
  ]);
  const count = (id, status) => teams.filter((t) => (!id || String(t._id.event) === String(id)) && t._id.status === status).reduce((n, t) => n + t.n, 0);
  const sum = (test) => money.filter((m) => test(m._id)).reduce((n, m) => n + m.amount, 0);
  const byId = new Map(events.map((e) => [String(e._id), e]));
  const same = (a, b) => String(a) === String(b);
  const colleges = new Map();
  for (const s of spellings) colleges.set(nameOf(s._id), (colleges.get(nameOf(s._id)) ?? 0) + s.n);
  res.json({
    people,
    teams: { confirmed: count(null, 'confirmed'), pending: count(null, 'pending'), expired: count(null, 'expired'), cancelled: count(null, 'cancelled') },
    members: { invited: 0, places: 0, approved: 0, checkedIn: 0, ...approvals[0], _id: undefined },
    money: {
      portal: sum((m) => m.method === 'ems'), offline: sum((m) => m.method === 'offline'),
      expected: waiting.reduce((n, r) => n + (byId.has(String(r.event)) ? amountDue(byId.get(String(r.event)), r) : 0), 0),
    },
    events: events.map((e) => ({
      slug: e.slug, title: e.title, status: e.status, capacity: e.capacity, seatsTaken: e.seatsTaken,
      confirmed: count(e._id, 'confirmed'), pending: count(e._id, 'pending'), 
      // Money stays with the event it was paid for, as in the portal's ledger.
      collected: sum((m) => same(m.bought, e._id)),
      movedOut: sum((m) => same(m.bought, e._id) && !same(m.event, e._id)), movedIn: sum((m) => m.bought && same(m.event, e._id) && !same(m.bought, e._id)),
    })),
    days: { registrations: regDays.map((d) => [d._id, d.n]), money: moneyDays.map((d) => [d._id, d.n]) },
    colleges: [...colleges].map(([name, n]) => ({ name, people: n })).sort((x, y) => y.people - x.people || x.name.localeCompare(y.name)).slice(0, 10),
    issues,
    portal: { ready: emsReady(), webhook: Boolean(config.ems.webhookSecret), lastSweep: JSON.parse(sweep), lastHook: hook?.at, lastReport: receipt?.importedAt },
  });
});

async function registrationFilter({ q, event, status, team }) {
  const whole = { $and: [{ $eq: [{ $size: '$members' }, '$size'] }, { $allElementsTrue: { $map: { input: '$members', in: { $ifNull: ['$$this.approvedAt', false] } } } }] };
  return {
    ...(event && { event: await eventId(event) }),
    ...(status && { status }),
    ...(team && { active: true, $expr: team === 'complete' ? whole : { $not: whole } }),
    ...(q && { $or: ['teamName', 'members.name', 'members.email', 'members.phone', 'members.college'].map((f) => ({ [f]: contains(q) })) }),
  };
}
const regView = (r) => ({
  id: String(r._id), event: r.event && { slug: r.event.slug, title: r.event.title }, teamName: r.teamName, status: r.status, stageName: r.event?.stages[r.stage]?.name,
  size: r.size, fee: r.event ? amountDue(r.event, r) : 0, holdUntil: r.holdUntil, createdAt: r.createdAt, note: r.note, out: Boolean(r.outAt), canChange: r.status === 'confirmed' && r.stage === 0 && !r.members.some((m) => m.checkedInAt), declined: r.declined?.map((d) => d.name) ?? [],
  members: r.members.map(({ name, email, phone, college, approvedAt, checkedInAt }) => ({ name, email, phone, college, approvedAt, checkedInAt })),
});
admin.get('/registrations', async (req, res) => {
  const f = query(schema.listRegistrations, req);
  const found = await page(Registration, await registrationFilter(f), f.page, { createdAt: -1 }, 'event');
  res.json({ ...found, rows: found.rows.map(regView) });
});
admin.get('/registrations.csv', async (req, res) => {
  const f = query(schema.listRegistrations, req);
  const lines = [['Event', 'Team', 'Status', 'Round', 'Team fee', 'Name', 'Email', 'Phone', 'College', 'Approved', 'Checked in', 'Registered', 'Note']];
  for await (const r of Registration.find(await registrationFilter(f)).sort({ createdAt: 1 }).populate('event').lean().cursor({ batchSize: 500 })) {
    const v = regView(r);
    for (const [i, m] of v.members.entries()) lines.push([v.event?.title, v.teamName, v.status, v.stageName, i ? '' : v.fee, m.name, m.email, m.phone, m.college, m.approvedAt ? 'Yes' : 'No', m.checkedInAt?.toISOString(), v.createdAt.toISOString(), i ? '' : v.note]);
  }
  await audit(req, 'export', 'all registrations', { people: lines.length - 1 });
  csv(res, 'yuktaha-registrations', lines);
});

async function paymentFilter({ q, event, method }) {
  const regs = q && (await Registration.find({ $or: ['teamName', 'members.name', 'members.email', 'members.phone'].map((f) => ({ [f]: contains(q) })) }, { _id: 1 }).limit(5000)).map((r) => r._id);
  return {
    ...(event && { 'bought.event': await eventId(event) }),
    ...(method && { method }),
    ...(q && { $or: [{ registration: { $in: regs } }, { emsKey: contains(q) }, { reference: contains(q) }, { receipt: contains(q) }] }),
  };
}
const payView = (p) => ({
  id: String(p._id), at: p.createdAt, event: p.bought?.event?.title ?? p.event?.title, nowIn: p.bought?.event && p.event && !p.bought.event._id.equals(p.event._id) ? p.event.title : undefined,
  portalId: p.emsKey?.split(':')[1], receipt: p.receipt, moves: (p.moves ?? []).map((m) => `${m.from} to ${m.to}, ${m.at.toISOString().slice(0, 10)}, by ${m.by}: ${m.reason}`), teamName: p.registration?.teamName, leader: p.registration?.members[0]?.name, phone: p.registration?.members[0]?.phone,
  status: p.registration?.status, stageName: (p.bought?.event ?? p.event)?.stages[p.bought?.stage ?? p.stage]?.name, amount: p.amount, method: p.method, how: p.how, reference: p.reference, note: p.note, recordedBy: p.recordedBy,
});
admin.get('/payments', async (req, res) => {
  const f = query(schema.listPayments, req);
  const filter = await paymentFilter(f);
  const [found, [sum]] = await Promise.all([
    page(Payment, filter, f.page, { createdAt: -1 }, ['event', 'bought.event', 'registration']),
    Payment.aggregate([{ $match: filter }, { $group: { _id: null, amount: { $sum: '$amount' } } }]),
  ]);
  res.json({ ...found, amount: sum?.amount ?? 0, rows: found.rows.map(payView) });
});
admin.get('/payments.csv', async (req, res) => {
  const lines = [['Date', 'Paid for', 'Round', 'Team now in', 'Team', 'Leader', 'Phone', 'Amount', 'Method', 'Paid by', 'Reference', 'Note', 'Recorded by', 'Registration', 'Portal ID', 'Portal receipt', 'Event changes']];
  for await (const p of Payment.find(await paymentFilter(query(schema.listPayments, req))).sort({ createdAt: 1 }).populate(['event', 'bought.event', 'registration']).lean().cursor({ batchSize: 500 })) {
    const v = payView(p);
    lines.push([v.at.toISOString(), v.event, v.stageName, v.nowIn ?? v.event, v.teamName, v.leader, v.phone, v.amount, v.method === 'ems' ? 'PSG portal' : 'Recorded by hand', v.how, v.reference, v.note, v.recordedBy, v.status, v.portalId, v.receipt, v.moves.join('; ')]);
  }
  await audit(req, 'export', 'all payments', { payments: lines.length - 1 });
  csv(res, 'yuktaha-payments', lines);
});

admin.get('/people', async (req, res) => {
  const f = query(schema.listPeople, req);
  const filter = f.q ? { $or: ['name', 'email', 'phone', 'college', 'yuktahaId'].map((k) => ({ [k]: contains(f.q) })) } : {};
  const found = await page(User, filter, f.page, { createdAt: -1 });
  const regs = await Registration.find({ active: true, 'members.email': { $in: found.rows.map((u) => u.email) } }, { event: 1, 'members.email': 1 }).populate('event', 'title').lean();
  res.json({
    ...found,
    rows: found.rows.map((u) => ({
      yuktahaId: u.yuktahaId, name: u.name, email: u.email, phone: u.phone, college: u.college, confirmed: u.emailVerified, role: u.role, joined: u.createdAt,
      events: regs.filter((r) => r.members.some((m) => m.email === u.email)).map((r) => r.event?.title),
    })),
  });
});

admin.get('/issues', async (req, res) => {
  const f = query(schema.listIssues, req);
  const found = await page(Issue, { open: f.state === 'open' }, f.page, { at: -1 });
  // For a payment without a team: who it could belong to.
  const phones = found.rows.filter((i) => i.open && i.paymentId).map((i) => i.phone);
  const [bought, people, waiting] = await Promise.all([
    Event.find({ 'stages.0.paymentId': { $in: found.rows.map((i) => i.paymentId).filter(Boolean) } }, { stages: 1 }).lean(),
    User.find({ phone: { $in: phones }, emailVerified: true }, { name: 1, email: 1, phone: 1 }).lean(),
    Registration.find({ 'members.0.phone': { $in: phones }, status: { $in: ['pending', 'expired'] } }).populate('event').lean(),
  ]);
  for (const i of found.rows) {
    if (!phones.includes(i.phone) || !i.paymentId) continue;
    const person = people.find((u) => u.phone === i.phone);
    // A later round is not something people can be registered for.
    i.canRegister = bought.some((e) => e.stages[0].paymentId === i.paymentId);
    i.person = person && { name: person.name, email: person.email };
    i.teams = waiting.filter((r) => r.event && r.event.stages[r.stage]?.paymentId !== i.paymentId && r.members[0].phone === i.phone)
      .map((r) => ({ id: String(r._id), name: r.teamName || r.members[0].name, event: r.event.title, due: amountDue(r.event, r) }));
  }
  res.json(found);
});
admin.post('/issues/resolve', async (req, res) => {
  const { note } = body(schema.resolve, req);
  const id = String(req.body.id ?? '');
  const issue = await Issue.findOneAndUpdate({ _id: id, open: true }, { $set: { open: false, note, resolvedAt: new Date(), resolvedBy: req.user.email } });
  if (!issue) throw new HttpError(404, 'not-found', 'This problem has already been closed.');
  await audit(req, 'close problem', issue.message, { note });
  res.status(204).end();
});

admin.post('/payments/check-all', async (_req, res) => {
  for (const name of ['sweep', 'recheck-released', 'recheck-confirmed']) {
    await getQueue().add(name, {}, { jobId: `manual-${name}`, removeOnComplete: true, removeOnFail: true });
  }
  res.status(202).json({ ok: true });
});

// The browser reads the spreadsheet and sends it here in pieces, then asks for the comparison.
admin.post('/receipts', async (req, res) => {
  const { rows } = body(schema.receipts, req);
  await Receipt.bulkWrite(rows.map(({ receiptNo, ...r }) => ({
    updateOne: { filter: { _id: receiptNo }, update: { $set: { ...r, paidAt: r.paidAt ? new Date(r.paidAt) : undefined, importedBy: req.user.email, importedAt: new Date() } }, upsert: true },
  })));
  res.status(204).end();
});
admin.post('/receipts/match', async (req, res) => {
  const stats = await matchReceipts();
  await audit(req, 'import portal report', undefined, stats);
  res.json(stats);
});

admin.get('/hooks', async (_req, res) => res.json({ rows: await Hook.find().sort({ at: -1 }).limit(50).lean() }));

admin.get('/audit', async (req, res) => {
  const f = query(schema.listPeople, req);
  const filter = f.q ? { $or: ['actor', 'action', 'target'].map((k) => ({ [k]: contains(f.q) })) } : {};
  res.json(await page(Audit, filter, f.page, { at: -1 }));
});
