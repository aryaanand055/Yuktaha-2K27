import { Router } from 'express';
import { passCode, requireUser, requireVerified } from '../auth.js';
import { Event, Registration } from '../db.js';
import { payUrl } from '../ems.js';
import { readWhenWhere, whenWhere } from '../eventTimes.js';
import { body, HttpError, limit } from '../http.js';
import { checkPayment, watchForPayment } from '../payments.js';
import { amountDue, invite } from '../registrations.js';
import * as schema from '../schemas.js';
import { addMember, approve, cancelTeam, canResize, decline, isComplete, removePlace, replaceMember } from '../teams.js';

export const me = Router();
me.use(requireUser, requireVerified);

const view = (reg, event, user) => {
  const isLeader = reg.leader.equals(user._id);
  const mine = reg.members.find((m) => m.email === user.email);
  return {
    id: String(reg._id),
    event: { slug: event.slug, title: event.title, kind: event.kind, ...whenWhere(event, reg.stage) },
    teamName: reg.teamName,
    note: reg.note,
    paidInsteadOf: reg.paidInsteadOf,
    out: Boolean(reg.outAt),
    rounds: event.stages.length > 1 ? event.stages.map((s, i) => ({ name: s.name, when: readWhenWhere(event, i), state: i < reg.stage ? 'done' : i > reg.stage ? 'next' : reg.outAt ? 'out' : 'now' })) : undefined,
    members: reg.members.map((m) => ({ name: m.name, approved: Boolean(m.approvedAt), checkedIn: Boolean(m.checkedInAt), email: isLeader ? m.email : undefined })),
    isLeader,
    invited: reg.active && !mine?.approvedAt,
    leaderName: reg.members[0].name,
    status: reg.status,
    active: reg.active,
    stage: event.stages.length > 1 ? event.stages[reg.stage]?.name : undefined,
    amountDue: reg.status === 'pending' || reg.status === 'expired' ? amountDue(event, reg) : 0,
    payReady: Boolean(payUrl() && event.stages[reg.stage]?.paymentId),
    holdUntil: reg.holdUntil,
    teamComplete: isComplete(reg),
    ...(isLeader && {
      emptyPlaces: reg.size - reg.members.length,
      declined: reg.declined.map((d) => d.name),
      canGrow: canResize(event, reg) && event.status === 'open' && reg.size < event.teamMax,
      canShrink: canResize(event, reg) && reg.size > event.teamMin,
    }),
  };
};

me.get('/', async (req, res) => {
  // Matching on email is safe because this router only admits confirmed addresses.
  const regs = await Registration.find({ 'members.email': req.user.email, status: { $ne: 'cancelled' } }).sort({ createdAt: -1 }).populate('event');
  res.json({
    pass: passCode(req.user.yuktahaId),
    payUrl: payUrl(),
    registrations: regs.filter((r) => r.event).map((r) => view(r, r.event, req.user)),
  });
});

async function ownRegistration(req) {
  const reg = /^[a-f\d]{24}$/.test(req.params.id) && (await Registration.findOne({ _id: req.params.id, leader: req.user._id }));
  if (!reg) throw new HttpError(404, 'not-found', 'Only the team leader can do this.');
  return reg;
}

me.post('/registrations/:id/check-payment', async (req, res) => {
  await limit(`check:${req.user._id}`, 20, 600);
  const reg = await ownRegistration(req);
  if (reg.status === 'cancelled') throw new HttpError(409, 'cancelled', 'This registration was cancelled.');
  const event = await Event.findById(reg.event);
  const result = await checkPayment(reg, event);
  res.json({ paid: result.paid, processing: result.processing, paidFor: result.paidFor, placedIn: result.placedIn, registration: view(result.reg, event, req.user) });
});

// The leader is about to pay, so watch the portal closely for the next few minutes.
me.post('/registrations/:id/paying', async (req, res) => {
  const reg = await ownRegistration(req);
  if (reg.status === 'pending') await watchForPayment(reg);
  res.status(204).end();
});

const idParam = (req) => {
  if (!/^[a-f\d]{24}$/.test(req.params.id)) throw new HttpError(404, 'not-found', 'There is no such registration.');
  return req.params.id;
};
me.post('/registrations/:id/approve', async (req, res) => {
  await approve(idParam(req), req.user);
  res.status(204).end();
});
me.post('/registrations/:id/decline', async (req, res) => {
  await decline(idParam(req), req.user);
  res.status(204).end();
});

// Changes to the team, by its leader.
const teamChange = (path, shape, change) =>
  me.post(`/registrations/:id/members/${path}`, async (req, res) => {
    const reg = await ownRegistration(req);
    const data = body(shape, req);
    await change(await Event.findById(reg.event), reg, data, req.user);
    res.status(204).end();
  });
const mayInvite = (user) => limit(`invites:${user._id}`, 80, 24 * 3600);

teamChange('add', schema.member, async (event, reg, member, user) => {
  await mayInvite(user);
  await addMember(event, reg, member);
});
teamChange('replace', schema.replace, async (event, reg, { email, member }, user) => {
  await mayInvite(user);
  await replaceMember(event, reg, email, member);
});
teamChange('remove', schema.removePlace, (event, reg, { email }) => removePlace(event, reg, email));
teamChange('remind', schema.whom, async (event, reg, { email }, user) => {
  const member = reg.active && reg.members.find((m) => m.email === email && !m.approvedAt);
  if (!member) throw new HttpError(409, 'no-invitation', 'This person is not waiting to approve.');
  await limit(`remind:${reg._id}:${email}`, 3, 24 * 3600);
  await mayInvite(user);
  await invite(event, reg, member);
});

me.delete('/registrations/:id', async (req, res) => {
  const reg = await ownRegistration(req);
  if (reg.stage > 0) throw new HttpError(409, 'qualified', 'Your team has qualified for the next round. Contact the event coordinators to withdraw.');
  await cancelTeam(await Event.findById(reg.event), reg);
  res.status(204).end();
});
