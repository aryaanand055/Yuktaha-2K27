import { config } from './config.js';
import { Event, Registration } from './db.js';
import { HttpError } from './http.js';
import { notify } from './queue.js';

export const DUPLICATE = 11000;
const holdUntil = () => new Date(Date.now() + config.holdHours * 3600_000);

export const amountDue = (event, reg) => {
  const stage = event.stages[reg.stage];
  return stage ? stage.fee * (stage.feeUnit === 'person' ? reg.size : 1) : 0;
};

export const changeSeats = (eventId, n, guard = {}) =>
  Event.updateOne({ _id: eventId, ...guard }, { $inc: { seatsTaken: n }, $set: { seatsChangedAt: new Date() } });

export async function alreadyRegistered(event, people, self) {
  const taken = await Registration.find({ event: event._id, active: true, 'members.email': { $in: people.map((m) => m.email) } });
  const emails = new Set(taken.flatMap((r) => r.members.map((m) => m.email)));
  const who = people.filter((m) => emails.has(m.email)).map((m) => (m.email === self ? 'You' : m.name));
  return new HttpError(409, 'already-registered', `Already on a team for this event: ${who.join(', ') || 'a team member'}. An invitation counts until it is declined.`);
}

export const invite = (event, reg, member) =>
  notify('invite', member.email, { leader: reg.members[0].name, team: reg.teamName, event: event.title });

export async function createRegistration(event, leader, { teamName, members }) {
  const team = [
    { name: leader.name, email: leader.email, phone: leader.phone, college: leader.college, approvedAt: new Date() },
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
      size: team.length,
      status: free ? 'confirmed' : 'pending',
      confirmedAt: free ? new Date() : undefined,
      holdUntil: free ? undefined : holdUntil(),
    });
  } catch (err) {
    await changeSeats(event._id, -team.length);
    if (err.code !== DUPLICATE) throw err;
    throw await alreadyRegistered(event, team, leader.email);
  }
  await notify(free ? 'confirmed' : 'pending', leader.email, { name: leader.name, event: event.title });
  await Promise.all(reg.members.slice(1).map((m) => invite(event, reg, m)));
  return reg;
}

export async function release(regId, status, guard = {}) {
  const reg = await Registration.findOneAndUpdate(
    { _id: regId, active: true, status: 'pending', ...guard },
    { $set: { status, active: false } },
  );
  if (reg) await changeSeats(reg.event, -reg.size);
  return reg;
}

// Repairs seat counts left wrong by a crash between taking seats and saving the team.
export async function repairSeats() {
  const counts = await Registration.aggregate([
    { $match: { active: true } },
    { $group: { _id: '$event', people: { $sum: '$size' } } },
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
