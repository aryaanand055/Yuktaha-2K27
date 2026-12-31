import { Router } from 'express';
import { canManage, publicUser, readPass, requireRole, requireUser, requireVerified } from '../auth.js';
import { Event, Payment, Registration, User } from '../db.js';
import { body, HttpError } from '../http.js';
import { notify } from '../queue.js';
import { audit } from '../audit.js';
import { csv } from '../csv.js';
import { checkPayment, confirmPayment, raiseIssue } from '../payments.js';
import { amountDue, release } from '../registrations.js';
import { changeEvent, changeOptions } from '../changeEvent.js';
import { eventTimes, readWhenWhere } from '../eventTimes.js';
import { refuseLostRounds, refuseSharedIds, refuseUsedIds } from '../portalEntries.js';
import { removeMember } from '../teams.js';
import { admin as adminRoutes } from './admin.js';
import { tools } from './tools.js';
import * as schema from '../schemas.js';

export const staff = Router();
staff.use(requireUser, requireVerified, requireRole('coordinator', 'admin'));
const admin = requireRole('admin');

const teamName = (reg) => `${reg.event.slug}: ${reg.teamName || reg.members[0].name} (${reg._id})`;

async function managedEvent(req, slug) {
  if (!canManage(req.user, slug)) throw new HttpError(403, 'forbidden', 'You are not a coordinator for this event.');
  const event = await Event.findOne({ slug });
  if (!event) throw new HttpError(404, 'not-found', 'There is no such event.');
  return event;
}

async function managedRegistration(req) {
  const reg = /^[a-f\d]{24}$/.test(req.params.id) && (await Registration.findById(req.params.id).populate('event'));
  if (!reg || !canManage(req.user, reg.event.slug)) throw new HttpError(404, 'not-found', 'There is no such registration.');
  return reg;
}

staff.get('/events', async (req, res) => {
  const filter = req.user.role === 'admin' ? {} : { slug: { $in: req.user.events } };
  const [list, counts] = await Promise.all([
    Event.find(filter).sort({ order: 1 }).lean(),
    Registration.aggregate([
      { $match: { status: { $in: ['pending', 'confirmed'] } } },
      { $group: { _id: { event: '$event', status: '$status' }, teams: { $sum: 1 } } },
    ]),
  ]);
  const teams = (id, status) => counts.find((c) => String(c._id.event) === String(id) && c._id.status === status)?.teams ?? 0;
  res.json({
    events: list.map((e) => ({
      slug: e.slug, title: e.title, kind: e.kind, status: e.status, capacity: e.capacity, seatsTaken: e.seatsTaken,
      startsAt: e.startsAt, endsAt: e.endsAt, venue: e.venue ?? '', contacts: e.contacts, stages: e.stages,
      confirmed: teams(e._id, 'confirmed'), pending: teams(e._id, 'pending'),
    })),
  });
});

const rows = (event) => Registration.find({ event: event._id, status: { $in: ['pending', 'confirmed'] } }).sort({ createdAt: 1 }).lean();

staff.get('/events/:slug/registrations', async (req, res) => {
  const event = await managedEvent(req, req.params.slug);
  res.json({
    registrations: (await rows(event)).map((r) => ({
      id: String(r._id), teamName: r.teamName, status: r.status, stage: r.stage, stageName: event.stages[r.stage]?.name,
      canAdvance: r.status === 'confirmed' && r.stage < event.stages.length - 1, note: r.note, out: Boolean(r.outAt), canGoBack: r.stage > 0 && !r.members.some((m) => m.checkedInAt), attendance: r.attendance, canChange: r.status === 'confirmed' && r.stage === 0 && !r.members.some((m) => m.checkedInAt), members: r.members, size: r.size, createdAt: r.createdAt,
    })),
  });
});

staff.get('/events/:slug/registrations.csv', async (req, res) => {
  const event = await managedEvent(req, req.params.slug);
  const lines = [['Team', 'Status', 'Round', 'Team fee', 'Name', 'Email', 'Phone', 'College', 'Approved', 'Checked in', 'Came to earlier rounds', 'Note', 'Paid under another event']];
  // Someone comparing this list with the portal's needs to know where the money of a moved team is.
  const elsewhere = new Map((await Payment.find({ event: event._id, 'bought.event': { $ne: event._id } }).populate('bought.event', 'title').lean()).map((p) => [String(p.registration), p.bought?.event?.title]));
  for (const r of await rows(event)) {
    // The fee goes on the leader's row only, so that adding up the column gives the right total.
    for (const [i, m] of r.members.entries()) lines.push([r.teamName, r.status, event.stages[r.stage]?.name, i ? '' : amountDue(event, r), m.name, m.email, m.phone, m.college, m.approvedAt ? 'Yes' : 'No', m.checkedInAt?.toISOString(), (r.attendance ?? []).filter((a) => a.members.some((x) => x.email === m.email)).map((a) => event.stages[a.stage]?.name).join(', '), i ? '' : r.note, i ? '' : elsewhere.get(String(r._id))]);
  }
  await audit(req, 'export', event.slug, { people: lines.length - 1 });
  csv(res, event.slug, lines);
});

staff.post('/checkin', async (req, res) => {
  const data = body(schema.checkin, req);
  const event = await managedEvent(req, data.event);
  let { email } = data;
  if (data.code) {
    const id = readPass(data.code, data.scanned);
    const person = id && (await User.findOne({ yuktahaId: id, emailVerified: true }));
    if (!person) throw new HttpError(404, 'unknown-pass', 'This pass is not valid. Check the college ID and type the Yuktaha ID instead.');
    email = person.email;
  }
  const match = { event: event._id, active: true, 'members.email': email, ...(data.registration && { _id: data.registration }) };
  const reg = await Registration.findOne(match);
  if (!reg) throw new HttpError(404, 'not-registered', `Not registered for ${event.title}.`);
  const member = reg.members.find((m) => m.email === email);
  const round = event.stages.length > 1 ? event.stages[reg.stage]?.name : undefined;
  if (reg.outAt) throw new HttpError(409, 'out', `${member.name}’s team did not go on from ${round}.`);
  if (reg.status !== 'confirmed') throw new HttpError(409, 'unpaid', `${member.name}’s team has not paid yet.`);
  if (!member.approvedAt) throw new HttpError(409, 'not-approved', `${member.name} has not approved their place in this team. Ask them to log in, open My pass and approve it.`);
  const done = await Registration.updateOne(
    { _id: reg._id, status: 'confirmed', members: { $elemMatch: { email, checkedInAt: { $exists: false } } } },
    { $set: { 'members.$.checkedInAt': new Date(), 'members.$.checkedInBy': req.user.email } },
  );
  if (!data.scanned && done.modifiedCount) await audit(req, 'check-in without scan', `${event.slug}: ${email}`);
  res.json({ name: member.name, college: member.college, teamName: reg.teamName, round, already: done.modifiedCount === 0 });
});

async function advance(req, reg, note) {
  const next = reg.event.stages[reg.stage + 1];
  if (!next) throw new HttpError(409, 'last-round', 'This team is already in the last round.');
  // Attendance starts afresh each round. There is no holdUntil: a qualified team keeps its place until staff decide otherwise.
  const r = await Registration.updateOne(
    { _id: reg._id, stage: reg.stage, status: 'confirmed' },
    {
      $set: { stage: reg.stage + 1, status: next.fee ? 'pending' : 'confirmed', ...(note && { note }) },
      $push: { attendance: { stage: reg.stage, members: reg.members.filter((m) => m.checkedInAt).map((m) => ({ email: m.email, at: m.checkedInAt, by: m.checkedInBy })) } },
      $unset: { outAt: 1, 'members.$[].checkedInAt': 1, 'members.$[].checkedInBy': 1 },
    },
  );
  if (!r.modifiedCount) throw new HttpError(409, 'not-confirmed', 'Only a confirmed team can move to the next round.');
  await audit(req, 'qualify', teamName(reg), { round: next.name, ...(note && { note }) });
  await notify('qualified', reg.members[0].email, { name: reg.members[0].name, event: reg.event.title, stage: next.name, when: readWhenWhere(reg.event, reg.stage + 1), fee: amountDue(reg.event, { stage: reg.stage + 1, size: reg.size }) });
}
staff.post('/registrations/:id/advance', async (req, res) => {
  await advance(req, await managedRegistration(req));
  res.status(204).end();
});

// Undoes a mistaken "qualify", as long as nothing has happened in the new round.
staff.post('/registrations/:id/back', async (req, res) => {
  const reg = await managedRegistration(req);
  if (!reg.stage || !reg.active) throw new HttpError(409, 'first-round', 'This team is in its first round.');
  if (reg.members.some((m) => m.checkedInAt)) throw new HttpError(409, 'checked-in', 'Someone on this team has already checked in for this round.');
  if (await Payment.exists({ registration: reg._id, stage: reg.stage })) throw new HttpError(409, 'already-paid', 'This team has paid for this round, so it cannot be moved back.');
  const came = reg.attendance.find((a) => a.stage === reg.stage - 1)?.members ?? [];
  const members = reg.members.map((m) => {
    const c = came.find((x) => x.email === m.email);
    return { ...m.toObject(), ...(c && { checkedInAt: c.at, checkedInBy: c.by }) };
  });
  const r = await Registration.updateOne(
    { _id: reg._id, updatedAt: reg.updatedAt, stage: reg.stage },
    { $set: { stage: reg.stage - 1, status: 'confirmed', members }, $pull: { attendance: { stage: reg.stage - 1 } }, $unset: { outAt: 1 } },
  );
  if (!r.modifiedCount) throw new HttpError(409, 'changed', 'This team has just changed. Reload the page and try again.');
  const stage = reg.event.stages[reg.stage - 1].name;
  await audit(req, 'move back a round', teamName(reg), { round: stage });
  await notify('movedBack', reg.members[0].email, { name: reg.members[0].name, event: reg.event.title, stage });
  res.status(204).end();
});

// Tells every team still in a round that it did not go on. Only once someone has, so that it cannot be done too early by accident.
staff.post('/events/:slug/finish-round', async (req, res) => {
  const { stage, preview } = body(schema.finishRound, req);
  const event = await managedEvent(req, req.params.slug);
  if (!event.stages[stage + 1]) throw new HttpError(409, 'last-round', 'There is no round after this one.');
  if (!(await Registration.exists({ event: event._id, active: true, stage: { $gt: stage } }))) throw new HttpError(409, 'nobody-qualified', 'Qualify the teams that are going on first.');
  const left = { event: event._id, active: true, status: 'confirmed', stage, outAt: { $exists: false } };
  const teams = await Registration.find(left);
  if (preview) return res.json({ teams: teams.length });
  let told = 0;
  for (const reg of teams) {
    // One at a time, so that a team qualified at this very moment is left alone.
    const r = await Registration.updateOne({ ...left, _id: reg._id }, { $set: { outAt: new Date() } });
    if (!r.modifiedCount) continue;
    told++;
    await notify('notSelected', reg.members[0].email, { name: reg.members[0].name, event: event.title, stage: event.stages[stage].name });
  }
  await audit(req, 'finish round', event.slug, { round: event.stages[stage].name, teams: told });
  res.json({ teams: told });
});

// Moves a paid team to another event with the same price, for people who paid for the wrong one on the portal.
staff.get('/registrations/:id/change-event', admin, async (req, res) => {
  const reg = await managedRegistration(req);
  res.json({ events: await changeOptions(reg) });
});
staff.post('/registrations/:id/change-event', admin, async (req, res) => {
  const { event: slug, reason } = body(schema.changeEvent, req);
  const reg = await managedRegistration(req);
  const { target, team } = await changeEvent(reg, slug, { reason, by: req.user.email });
  await audit(req, 'change event', teamName(reg), { from: reg.event.slug, to: target.slug, team: String(team._id), reason });
  res.json({ event: target.title });
});

// Moves a whole results list on at once. Each line names a team by a member's phone, email or Yuktaha ID.
// The round is part of the request, so that sending the same list twice cannot move anyone two rounds.
staff.post('/events/:slug/qualify', async (req, res) => {
  const { rows: wanted, stage, preview } = body(schema.qualify, req);
  const event = await managedEvent(req, req.params.slug);
  if (!event.stages[stage + 1]) throw new HttpError(409, 'last-round', 'There is no round after this one.');
  const regs = await Registration.find({ event: event._id, active: true });
  const find = async (who) => {
    const email = who.toLowerCase();
    const digits = who.replace(/\D/g, '');
    if (/^yuk/i.test(who)) {
      const person = await User.findOne({ yuktahaId: who.toUpperCase() });
      return regs.filter((r) => person && r.members.some((m) => m.email === person.email));
    }
    if (who.includes('@')) return regs.filter((r) => r.members.some((m) => m.email === email));
    return digits.length >= 10 ? regs.filter((r) => r.members.some((m) => m.phone === digits.slice(-10))) : [];
  };
  const seen = new Set();
  const results = [];
  for (const { who, note } of wanted) {
    const [reg, another] = await find(who);
    const result = { who, note, team: reg && (reg.teamName || reg.members[0].name) };
    results.push(result);
    if (!reg) result.state = 'not-found';
    else if (another) result.state = 'unclear';
    else if (seen.has(String(reg._id))) result.state = 'repeated';
    else if (reg.stage > stage) result.state = 'already';
    else if (reg.stage < stage) result.state = 'earlier';
    else if (reg.status !== 'confirmed') result.state = 'unpaid';
    else {
      result.state = 'ready';
      if (!preview) {
        try {
          reg.event = event;
          await advance(req, reg, note);
          result.state = 'moved';
        } catch (err) {
          if (!(err instanceof HttpError)) throw err;
          result.state = 'changed';
        }
      }
    }
    if (reg) seen.add(String(reg._id));
  }
  res.json({ round: event.stages[stage + 1].name, results });
});

staff.post('/registrations/:id/check-payment', async (req, res) => {
  const reg = await managedRegistration(req);
  if (reg.status === 'cancelled') throw new HttpError(409, 'cancelled', 'This registration was cancelled.');
  const { paid, processing, paidFor, placedIn } = await checkPayment(reg, reg.event);
  res.json({ paid, processing, paidFor, placedIn });
});

staff.post('/registrations/:id/confirm-offline', admin, async (req, res) => {
  const payment = body(schema.offline, req);
  const reg = await managedRegistration(req);
  if (reg.status !== 'pending') throw new HttpError(409, 'not-pending', 'This team is not waiting for a payment.');
  await confirmPayment(reg, reg.event, { method: 'offline', ...payment, recordedBy: req.user.email });
  await audit(req, 'record payment', teamName(reg), { ...payment, amount: amountDue(reg.event, reg) });
  res.status(204).end();
});

// Opens up a place after someone approved by mistake. The leader can then add someone else.
staff.post('/registrations/:id/members/remove', async (req, res) => {
  const { email, reason } = body(schema.removeMember, req);
  const reg = await managedRegistration(req);
  await removeMember(reg, email);
  await audit(req, 'remove member', teamName(reg), { email, reason });
  res.status(204).end();
});

// Coordinators can remove an unpaid team. Only an admin can remove one that has paid.
staff.post('/registrations/:id/cancel', async (req, res) => {
  const { reason } = body(schema.cancel, req);
  const reg = await managedRegistration(req);
  const allowed = req.user.role === 'admin' ? ['pending', 'confirmed'] : ['pending'];
  if (!(await release(reg._id, 'cancelled', { status: { $in: allowed } }))) {
    throw new HttpError(409, 'cannot-cancel', 'Only an admin can remove a team that has paid.');
  }
  if (reg.status === 'confirmed' && amountDue(reg.event, reg)) {
    await raiseIssue(`refund:${reg._id}`, { kind: 'refund', event: reg.event, reg, phone: reg.members[0].phone, message: `${reg.event.title}, ${reg.teamName || reg.members[0].name}: removed after paying ₹${amountDue(reg.event, reg)}. Decide whether to refund them.` });
  }
  await audit(req, 'remove team', teamName(reg), { reason, was: reg.status });
  res.status(204).end();
});

staff.patch('/events/:slug', admin, async (req, res) => {
  const data = body(schema.eventPatch, req);
  const event = await managedEvent(req, req.params.slug);
  Object.assign(data, eventTimes(data, event));
  if (data.stages) {
    await refuseLostRounds(event, data.stages);
    data.stages = data.stages.map((s, i) => {
      const old = event.stages[i]?.toObject() ?? {};
      return { ...old, ...s, ...eventTimes(s, old) };
    });
    await refuseSharedIds([{ slug: event.slug, title: event.title, stages: data.stages }]);
    await refuseUsedIds(event, data.stages);
  }
  if ((data.status ?? event.status) === 'open') {
    const unpayable = (data.stages ?? event.stages).find((s) => s.fee > 0 && !s.paymentId);
    if (unpayable) throw new HttpError(409, 'no-payment-id', `Add the payment portal ID for “${unpayable.name}” before opening registration.`);
  }
  await Event.updateOne({ _id: event._id }, { $set: data });
  await audit(req, 'edit event', event.slug, data);
  res.status(204).end();
});

staff.put('/roles', admin, async (req, res) => {
  const { email, role, events } = body(schema.role, req);
  if (email === req.user.email) throw new HttpError(400, 'own-role', 'You cannot change your own role.');
  if (role === 'coordinator' && (await Event.countDocuments({ slug: { $in: events } })) !== new Set(events).size) {
    throw new HttpError(400, 'invalid', 'One of those events does not exist.');
  }
  // Signs them out, so they log in again under the rules for their new role.
  const user = await User.findOneAndUpdate(
    { email, emailVerified: true },
    { $set: { role, events: role === 'coordinator' ? events : [] }, $inc: { tokenVersion: 1 } },
    { returnDocument: 'after' },
  );
  if (!user) throw new HttpError(404, 'not-found', 'No confirmed account uses that email.');
  await audit(req, 'set role', email, { role, events: user.events });
  res.json({ user: publicUser(user) });
});

staff.get('/team', admin, async (_req, res) => {
  const users = await User.find({ role: { $ne: 'user' } }).sort({ role: 1, name: 1 });
  res.json({ users: users.map(publicUser) });
});

staff.use('/admin', admin, tools, adminRoutes);
