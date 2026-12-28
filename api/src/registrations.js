import { config } from './config.js';
import { Event, Payment, Registration } from './db.js';
import { emsReady, paidEntries } from './ems.js';
import { HttpError } from './http.js';
import { notify } from './queue.js';

const DUPLICATE = 11000;
const holdUntil = () => new Date(Date.now() + config.holdHours * 3600_000);

export const amountDue = (event, reg) => {
  const stage = event.stages[reg.stage];
  return stage ? stage.fee * (stage.feeUnit === 'person' ? reg.members.length : 1) : 0;
};

const changeSeats = (eventId, n, guard = {}) =>
  Event.updateOne({ _id: eventId, ...guard }, { $inc: { seatsTaken: n }, $set: { seatsChangedAt: new Date() } });

export async function createRegistration(event, leader, { teamName, members }) {
  const team = [
    { name: leader.name, email: leader.email, phone: leader.phone, college: leader.college },
    ...members,
  ];
  if (team.length < event.teamMin || team.length > event.teamMax) {
    const size = event.teamMin === event.teamMax ? `exactly ${event.teamMin}` : `${event.teamMin} to ${event.teamMax}`;
    throw new HttpError(400, 'team-size', `A team for ${event.title} has ${size} ${event.teamMax === 1 ? 'person' : 'people'}.`);
  }
  if (new Set(team.map((m) => m.email)).size !== team.length) {
    throw new HttpError(400, 'repeated-member', 'Each team member needs their own email address.');
  }

  // Stops one account holding seats all over the fest without paying.
  if ((await Registration.countDocuments({ leader: leader._id, status: 'pending' })) >= 10) {
    throw new HttpError(409, 'too-many-unpaid', 'You have 10 unpaid registrations. Pay for one or cancel one first.');
  }

  // Take the seats and check the limit in one step, so the last seat can only go once.
  const seated = await changeSeats(event._id, team.length, {
    status: 'open',
    $expr: { $lte: [{ $add: ['$seatsTaken', team.length] }, '$capacity'] },
  });
  if (!seated.modifiedCount) {
    const now = await Event.findById(event._id);
    if (now?.status !== 'open') throw new HttpError(409, 'not-open', 'Registration is not open for this event.');
    const left = Math.max(0, now.capacity - now.seatsTaken);
    throw new HttpError(409, 'full', left ? `Only ${left} seat${left > 1 ? 's' : ''} left, which is not enough for your team.` : 'This event is full.');
  }

  const free = !event.stages[0]?.fee;
  let reg;
  try {
    reg = await Registration.create({
      event: event._id,
      leader: leader._id,
      teamName,
      members: team,
      status: free ? 'confirmed' : 'pending',
      confirmedAt: free ? new Date() : undefined,
      holdUntil: free ? undefined : holdUntil(),
    });
  } catch (err) {
    await changeSeats(event._id, -team.length);
    if (err.code !== DUPLICATE) throw err;
    const taken = await Registration.find({ event: event._id, active: true, 'members.email': { $in: team.map((m) => m.email) } });
    const emails = new Set(taken.flatMap((r) => r.members.map((m) => m.email)));
    const who = team.filter((m) => emails.has(m.email)).map((m) => (m.email === leader.email ? 'You' : m.name));
    throw new HttpError(409, 'already-registered', `Already registered for this event: ${who.join(', ') || 'a team member'}.`);
  }
  await notify(free ? 'confirmed' : 'pending', leader.email, { name: leader.name, event: event.title });
  return reg;
}

// Marks a registration's current stage as paid. Safe to call twice.
export async function confirmPayment(reg, event, payment) {
  try {
    await Payment.create({ registration: reg._id, event: event._id, stage: reg.stage, amount: amountDue(event, reg), ...payment });
  } catch (err) {
    if (err.code !== DUPLICATE) throw err;
    const existing = await Payment.findOne({ registration: reg._id, stage: reg.stage });
    if (!existing) throw new HttpError(409, 'payment-used', 'That payment already confirmed a different team. Contact the event coordinators.');
  }

  const paid = { $set: { status: 'confirmed', confirmedAt: new Date() }, $unset: { holdUntil: 1 } };
  const updated = await Registration.findOneAndUpdate({ _id: reg._id, status: 'pending', stage: reg.stage }, paid, { returnDocument: 'after' });
  let result = updated;
  if (!updated) {
    // The seats had lapsed, but the money arrived. A paid team always gets its place back.
    try {
      result = await Registration.findOneAndUpdate(
        { _id: reg._id, status: 'expired' },
        { ...paid, $set: { ...paid.$set, active: true } },
        { returnDocument: 'after' },
      );
    } catch (err) {
      // Let go of the payment, so the team's newer registration can use it.
      await Payment.deleteOne({ registration: reg._id, stage: reg.stage });
      if (err.code === DUPLICATE) throw new HttpError(409, 'already-registered', 'Someone on this team has since registered again. Contact the event coordinators.');
      throw err;
    }
    if (!result) return Registration.findById(reg._id);
    await changeSeats(event._id, result.members.length);
  }
  await notify('confirmed', result.members[0].email, { name: result.members[0].name, event: event.title });
  return result;
}

export async function checkPayment(reg, event) {
  if (reg.status === 'confirmed') return { reg, paid: true };
  const paymentId = event.stages[reg.stage]?.paymentId;
  if (!emsReady() || !paymentId) throw new HttpError(409, 'payment-not-set-up', 'Payment for this event is not set up yet.');
  const phone = reg.members[0].phone;
  let paid;
  try {
    paid = await paidEntries(phone);
  } catch (err) {
    console.error('payment portal:', err.message);
    throw new HttpError(503, 'portal-down', 'The payment portal is not answering. If you have paid, your place is safe. Check again later.');
  }
  if (!paid.has(paymentId)) return { reg, paid: false };
  return { reg: await confirmPayment(reg, event, { method: 'ems', emsKey: `${phone}:${paymentId}` }), paid: true };
}

export async function release(regId, status, guard = {}) {
  const reg = await Registration.findOneAndUpdate(
    { _id: regId, active: true, status: 'pending', ...guard },
    { $set: { status, active: false } },
  );
  if (reg) await changeSeats(reg.event, -reg.members.length);
  return reg;
}

// Lets someone out of an unpaid team they were added to, so nobody can block them from entering.
export async function leaveTeam(regId, email) {
  const reg = await Registration.findOneAndUpdate(
    { _id: regId, active: true, status: 'pending', stage: 0, 'members.email': email, 'members.0.email': { $ne: email } },
    { $pull: { members: { email } } },
    { returnDocument: 'after' },
  );
  if (!reg) return false;
  await changeSeats(reg.event, -1);
  const event = await Event.findById(reg.event);
  if (reg.members.length < event.teamMin) await release(reg._id, 'cancelled');
  return true;
}

// Confirms payments nobody came back to check, then frees seats whose hold ran out.
export async function sweepPending() {
  const stats = { confirmed: 0, expired: 0, unreachable: 0 };
  const events = new Map((await Event.find()).map((e) => [String(e._id), e]));
  let failuresInARow = 0;
  const cursor = Registration.find({ status: 'pending' }).sort({ holdUntil: 1 }).cursor();
  for await (const reg of cursor) {
    const event = events.get(String(reg.event));
    if (!event) continue;
    try {
      const { paid } = await checkPayment(reg, event);
      failuresInARow = 0;
      if (paid) stats.confirmed++;
      else if (reg.holdUntil && reg.holdUntil < new Date()) {
        if (await release(reg._id, 'expired', { holdUntil: { $lt: new Date() } })) stats.expired++;
      }
    } catch (err) {
      // Never drop a team while we cannot tell whether it has paid.
      if (!(err instanceof HttpError)) throw err;
      if (err.code !== 'portal-down') continue;
      stats.unreachable++;
      if (++failuresInARow === 5) break;
    }
  }
  return stats;
}

// Repairs seat counts left wrong by a crash between taking seats and saving the team.
export async function repairSeats() {
  const counts = await Registration.aggregate([
    { $match: { active: true } },
    { $group: { _id: '$event', people: { $sum: { $size: '$members' } } } },
  ]);
  const byEvent = new Map(counts.map((c) => [String(c._id), c.people]));
  let repaired = 0;
  for (const event of await Event.find()) {
    const actual = byEvent.get(String(event._id)) ?? 0;
    if (actual === event.seatsTaken) continue;
    const quiet = new Date(Date.now() - 120_000);
    const r = await Event.updateOne(
      { _id: event._id, seatsTaken: event.seatsTaken, seatsChangedAt: { $lt: quiet } },
      { $set: { seatsTaken: actual } },
    );
    repaired += r.modifiedCount;
  }
  return repaired;
}
