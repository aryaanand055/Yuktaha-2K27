import { askPortal, emsReady } from './ems.js';
import { Event, Hook, Issue, Payment, PortalEntry, Receipt, Registration, User } from './db.js';
import { HttpError } from './http.js';
import { squash } from './portalEntries.js';
import { getQueue, notify } from './queue.js';
import { redis } from './redis.js';
import { alreadyRegistered, amountDue, changeSeats, DUPLICATE, invite, release } from './registrations.js';

// A payment counts only when the portal itself says so, or an admin records it by hand.
// Everything else (the webhook, a returning visitor, the timers) only decides WHEN to ask the portal.

const BY_REPORT = 'the latest report';
const DAY = 24 * 3600_000;
const portalKey = (phone, paymentId) => `${phone}:${paymentId}`;
const unplacedKey = (phone, paymentId) => `unplaced:${portalKey(phone, paymentId)}`;

// Lists a problem for the admins. The same key is listed once, and reappears only if someone deletes it.
export const raiseIssue = (key, { event, reg, ...data }) =>
  Issue.updateOne({ _id: key }, { $setOnInsert: { ...data, event: event?.slug, registration: reg?._id } }, { upsert: true });

// Marks a registration's current stage as paid. Safe to call twice.
export async function confirmPayment(reg, event, payment) {
  try {
    await Payment.create({ registration: reg._id, event: event._id, stage: reg.stage, amount: amountDue(event, reg), bought: { event: event._id, stage: reg.stage }, ...payment });
  } catch (err) {
    if (err.code !== DUPLICATE) throw err;
    const existing = await Payment.findOne({ registration: reg._id, stage: reg.stage });
    if (!existing) {
      if (payment.reference) throw new HttpError(409, 'payment-used', 'That receipt or transaction number has already been recorded for another team.', { field: 'reference' });
      throw new HttpError(409, 'payment-used', 'That payment already confirmed a different team. Contact the event coordinators.');
    }
  }

  const paid = { $set: { status: 'confirmed', confirmedAt: new Date() }, $unset: { holdUntil: 1 } };
  let result = await Registration.findOneAndUpdate({ _id: reg._id, status: 'pending', stage: reg.stage }, paid, { returnDocument: 'after' });
  if (!result) {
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
    await changeSeats(event._id, result.size);
  }
  if (payment.emsKey) {
    await Issue.updateOne({ _id: `unplaced:${payment.emsKey}`, open: true }, { $set: { open: false, resolvedAt: new Date(), resolvedBy: 'the site', note: `Confirmed ${reg.teamName || reg.members[0].name} in ${event.title}` } });
  }
  await notify(result.paidInsteadOf ? 'paidInstead' : 'confirmed', result.members[0].email, { name: result.members[0].name, event: event.title, chosen: result.paidInsteadOf });
  return result;
}

const shareAWord = (a = '', b = '') => {
  const words = (s) => s.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 2);
  const mine = new Set(words(a));
  return words(b).some((w) => mine.has(w));
};
const someoneElse = (portal, leader) => Boolean(portal.email && portal.email !== leader.email && !shareAWord(portal.name, leader.name));

// `ask` can be a shared lookup, so that a sweep asks about each phone number only once.
export async function checkPayment(reg, event, ask = askPortal) {
  if (reg.status === 'confirmed') return { reg, paid: true };
  const paymentId = event.stages[reg.stage]?.paymentId;
  if (!emsReady() || !paymentId) throw new HttpError(409, 'payment-not-set-up', 'Payment for this event is not set up yet.');
  const leader = reg.members[0];
  let portal;
  try {
    portal = await ask(leader.phone);
  } catch (err) {
    console.error('payment portal:', err.message);
    throw new HttpError(503, 'portal-down', 'The payment portal is not answering. If you have paid, your place is safe. Check again later.');
  }
  if (!portal.paid.has(paymentId)) {
    return { reg, paid: false, processing: portal.processing.has(paymentId), ...(await settleOthers(portal, reg, event)) };
  }
  const label = `${event.title}, ${reg.teamName || leader.name}`;
  let confirmed;
  try {
    confirmed = await confirmPayment(reg, event, { method: 'ems', emsKey: portalKey(leader.phone, paymentId) });
  } catch (err) {
    if (err instanceof HttpError) {
      await raiseIssue(`blocked:${reg._id}:${reg.stage}`, { kind: 'blocked', event, reg, phone: leader.phone, message: `${label}: the portal shows a payment, but it could not be used. ${err.message}` });
    }
    throw err;
  }
  if (someoneElse(portal, leader)) {
    await raiseIssue(`payer:${reg._id}:${reg.stage}`, { kind: 'payer', event, reg, phone: leader.phone, message: `${label}: paid on the portal by ${portal.name || 'someone'} (${portal.email}), but the team leader is ${leader.name} (${leader.email}). Check that nobody is using another person's payment.` });
  }
  return { reg: confirmed, paid: true };
}

// People sometimes choose one event here and pay for another on the portal. The portal decides what they bought, so they get
// their place in the event they paid for. Whatever cannot be settled safely becomes a problem for the admins.
// `placedIn` names the event they were entered in, and `paidFor` a payment that is still waiting for an admin.
async function settleOthers(portal, reg, event) {
  const leader = reg.members[0];
  const result = {};
  for (const paymentId of portal.paid) {
    if (await Payment.exists({ emsKey: portalKey(leader.phone, paymentId) })) continue;
    const other = await Event.findOne({ 'stages.paymentId': paymentId });
    const round = other?.stages.findIndex((s) => s.paymentId === paymentId);
    const sameEvent = other?._id.equals(event._id);
    // Their own entry in that event will claim it.
    const ownEntry = async () => other && !sameEvent && Registration.exists({ event: other._id, 'members.0.phone': leader.phone, status: { $in: ['pending', 'expired', 'confirmed'] } });
    if (await ownEntry()) continue;

    let why = '';
    if (!other) why = 'No event here uses that portal ID.';
    else if (sameEvent) why = `They still owe the fee for ${event.stages[reg.stage].name}.`;
    else if (round > 0) why = 'That is a later round, which they have not qualified for.';
    else if (someoneElse(portal, leader)) why = `The portal gives a different name, ${portal.name || portal.email}.`;
    else {
      try {
        if (await enterWherePaid(other, reg, event, portal)) {
          result.placedIn = other.title;
          continue;
        }
        why = 'That event has no seats left.';
      } catch (err) {
        if (!(err instanceof HttpError)) throw err;
        why = err.message;
      }
      // Another check, running at the same moment, may have entered them already.
      if (await ownEntry()) continue;
    }
    const name = other ? other.title + (other.stages.length > 1 ? `, ${other.stages[round].name}` : '') : (await PortalEntry.findById(paymentId))?.name ?? `entry ${paymentId}`;
    result.paidFor ??= name;
    const stage = other?.stages[round];
    await raiseIssue(unplacedKey(leader.phone, paymentId), {
      kind: 'wrong-event', event: other ?? undefined, reg, phone: leader.phone, paymentId, email: portal.email, amount: stage?.feeUnit === 'team' ? stage.fee : undefined,
      message: `${leader.name} (${leader.phone}) paid on the portal for ${name}, but registered for ${event.title}${sameEvent ? `, ${event.stages[reg.stage].name}` : ''}. ${why}`,
    });
  }
  return result;
}

const teamNameFor = (event, name, leader) => (event.teamMax > 1 ? name || `${leader.name}’s team` : undefined);

// Enters the leader, with the same team if it fits, in the event they paid for. Returns null when that event is full.
async function enterWherePaid(other, reg, event, portal) {
  const [leader, ...rest] = reg.members;
  const fits = reg.size >= other.teamMin && reg.size <= other.teamMax;
  const size = fits ? reg.size : other.teamMin;
  const busy = new Set((await Registration.find({ event: other._id, active: true, 'members.email': { $in: rest.map((m) => m.email) } }).lean()).flatMap((r) => r.members.map((m) => m.email)));
  // Their approval was for the other event, so members are asked again.
  const others = fits ? rest.filter((m) => !busy.has(m.email)).map(({ name, email, phone, college }) => ({ name, email, phone, college })) : [];
  const seated = await changeSeats(other._id, size, { $expr: { $lte: [{ $add: ['$seatsTaken', size] }, '$capacity'] } });
  if (!seated.modifiedCount) return null;
  const { name, email, phone, college } = leader;
  const placed = await createPaid(other, portal, {
    leader: reg.leader, size, teamName: teamNameFor(other, reg.teamName, leader), paidInsteadOf: event.title,
    members: [{ name, email, phone, college, approvedAt: new Date() }, ...others],
  });
  await Promise.all(placed.members.slice(1).map((m) => invite(other, placed, m)));
  return placed;
}

// The seats must already be taken. They are given back if anything goes wrong.
async function createPaid(event, portal, entry) {
  let reg;
  try {
    reg = await Registration.create({ ...entry, event: event._id, status: 'pending' });
  } catch (err) {
    await changeSeats(event._id, -entry.size);
    if (err.code === DUPLICATE) throw await alreadyRegistered(event, entry.members);
    throw err;
  }
  try {
    return (await checkPayment(reg, event, async () => portal)).reg;
  } catch (err) {
    await release(reg._id, 'cancelled');
    throw err;
  }
}

// Gives a payment without a team its place: either a team already waiting in another event, or a new entry in the event they paid for.
export async function placePayment(issue, registration) {
  const { phone, paymentId } = issue;
  const emsKey = portalKey(phone, paymentId);
  let portal;
  try {
    portal = await askPortal(phone);
  } catch {
    throw new HttpError(503, 'portal-down', 'The payment portal is not answering. Try again later.');
  }
  if (!portal.paid.has(paymentId)) throw new HttpError(409, 'not-paid', 'The portal does not show this payment as paid any more.');
  if (await Payment.exists({ emsKey })) throw new HttpError(409, 'payment-used', 'A team has already used this payment.');
  const source = await Event.findOne({ 'stages.paymentId': paymentId });

  if (registration) {
    const reg = await Registration.findOne({ _id: registration, 'members.0.phone': phone, status: { $in: ['pending', 'expired'] } }).populate('event');
    if (!reg) throw new HttpError(409, 'not-pending', 'That team is no longer waiting for a payment.');
    if (issue.amount == null) throw new HttpError(409, 'amount-unknown', 'Import the portal’s report under Payments first, so that we know how much they paid.');
    const due = amountDue(reg.event, reg);
    if (issue.amount < due) throw new HttpError(409, 'short', `They paid ₹${issue.amount}, but this team owes ₹${due}. Refund them and ask them to pay the right entry.`);
    const bought = source ? { event: source._id, stage: source.stages.findIndex((s) => s.paymentId === paymentId) } : undefined;
    return confirmPayment(reg, reg.event, { method: 'ems', emsKey, bought, amount: issue.amount, note: `Paid on the portal for ${source?.title ?? `entry ${paymentId}`}` });
  }

  if (!source) throw new HttpError(409, 'no-event', 'No event here uses that portal ID. Set it under Portal IDs first.');
  const stage = source.stages[0];
  if (stage.paymentId !== paymentId) throw new HttpError(409, 'later-round', 'This payment is for a later round, so the team has to qualify first.');
  const waiting = await Registration.findOne({ event: source._id, 'members.0.phone': phone, status: { $in: ['pending', 'expired'] } }).sort({ createdAt: -1 });
  if (waiting) return (await checkPayment(waiting, source, async () => portal)).reg;
  const person = await User.findOne({ phone, emailVerified: true });
  if (!person) throw new HttpError(409, 'no-account', 'Nobody has an account with this phone number yet. Email them to finish registering.');
  // Per-person fees show how many places were paid for. Otherwise start with the smallest team, and the leader can add people.
  const places = stage.feeUnit === 'person' && stage.fee && issue.amount ? Math.floor(issue.amount / stage.fee) : source.teamMin;
  const size = Math.min(source.teamMax, Math.max(source.teamMin, places));
  const member = { name: person.name, email: person.email, phone: person.phone, college: person.college, approvedAt: new Date() };
  // They have paid, so they get in even when the event is full or closed.
  await changeSeats(source._id, size);
  return createPaid(source, portal, { leader: person._id, teamName: teamNameFor(source, undefined, person), members: [member], size });
}

const askOnce = () => {
  const seen = new Map();
  return (phone) => {
    if (!seen.has(phone)) seen.set(phone, askPortal(phone));
    return seen.get(phone);
  };
};

const allEvents = async () => new Map((await Event.find()).map((e) => [String(e._id), e]));

// Confirms payments nobody came back to check, then frees seats whose hold ran out.
export async function sweepPending() {
  const stats = { confirmed: 0, expired: 0, unreachable: 0 };
  const events = await allEvents();
  const ask = askOnce();
  let failuresInARow = 0;
  const cursor = Registration.find({ status: 'pending' }).sort({ holdUntil: 1 }).cursor();
  for await (const reg of cursor) {
    const event = events.get(String(reg.event));
    if (!event) continue;
    try {
      const { paid } = await checkPayment(reg, event, ask);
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
  await redis.set('payments:last-sweep', JSON.stringify({ at: new Date(), ...stats }));
  return stats;
}

// Money can arrive after a team lost its seats or was cancelled. Looks back over 14 days.
export async function recheckReleased() {
  const stats = { restored: 0, flagged: 0 };
  const events = await allEvents();
  const ask = askOnce();
  const cursor = Registration.find({ status: { $in: ['expired', 'cancelled'] }, updatedAt: { $gt: new Date(Date.now() - 14 * DAY) } }).cursor();
  for await (const reg of cursor) {
    const event = events.get(String(reg.event));
    const paymentId = event?.stages[reg.stage]?.paymentId;
    if (!emsReady() || !paymentId) continue;
    const { phone, name } = reg.members[0];
    // Nothing to do if that payment already belongs to a team, or the leader has a newer entry that will claim it.
    if (await Payment.exists({ emsKey: portalKey(phone, paymentId) })) continue;
    if (await Registration.exists({ event: reg.event, leader: reg.leader, active: true })) continue;
    try {
      if (reg.status === 'expired') {
        if ((await checkPayment(reg, event, ask)).paid) stats.restored++;
      } else if ((await ask(phone)).paid.has(paymentId)) {
        stats.flagged++;
        await raiseIssue(`cancelled:${reg._id}`, { kind: 'cancelled', event, reg, phone, message: `${event.title}, ${reg.teamName || name}: paid on the portal, but the registration was cancelled. Refund them or register them again.` });
      }
    } catch (err) {
      if (err instanceof HttpError && err.code !== 'portal-down') continue; // listed as a problem by checkPayment
      break; // the portal is down, so try again next time
    }
  }
  return stats;
}

// Asks the portal again about payments already accepted, in case one was reversed.
export async function recheckConfirmed() {
  const ask = askOnce();
  let flagged = 0;
  for await (const p of Payment.find({ method: 'ems' }).populate(['event', 'bought.event']).cursor({ batchSize: 500 })) {
    const [phone, paymentId] = p.emsKey.split(':');
    let portal;
    try {
      portal = await ask(phone);
    } catch {
      break;
    }
    // An empty answer more likely means trouble on the portal than a reversed payment.
    if (!portal.known || portal.paid.has(Number(paymentId))) continue;
    flagged++;
    await raiseIssue(`reversed:${p._id}`, { kind: 'reversed', event: p.event, reg: { _id: p.registration }, phone, message: `${p.bought?.event?.title ?? p.event?.title}: the portal no longer shows this payment as paid. It may have been refunded or reversed.` });
  }
  return flagged;
}

export async function checkPhone(phone, paymentId) {
  const ask = askOnce();
  const regs = await Registration.find({ 'members.0.phone': phone, status: { $in: ['pending', 'expired'] } }).sort({ createdAt: -1 }).populate('event');
  for (const reg of regs) {
    if (!reg.event || (paymentId && reg.event.stages[reg.stage]?.paymentId !== paymentId)) continue;
    try {
      await checkPayment(reg, reg.event, ask);
    } catch (err) {
      if (!(err instanceof HttpError) || err.code === 'portal-down') throw err;
    }
  }
  return (await ask(phone)).paid;
}

// Acts on a webhook call. The call is only a hint: the portal is asked before anything is confirmed,
// so a forged or mistaken call cannot confirm a team. Throws to be tried again later.
export async function processHook(id, lastTry) {
  const hook = await Hook.findById(id);
  if (!hook || hook.state === 'confirmed') return;
  let problem;
  try {
    const paid = await checkPhone(hook.phone, hook.paymentId);
    const matched = await Payment.exists({
      emsKey: hook.paymentId ? portalKey(hook.phone, hook.paymentId) : { $in: [...paid].map((p) => portalKey(hook.phone, p)) },
    });
    if (matched) return void (await Hook.updateOne({ _id: id }, { state: 'confirmed' }));
    const seen = hook.paymentId ? paid.has(hook.paymentId) : paid.size > 0;
    problem = seen
      ? 'paid on the portal, but no team here is waiting for this payment. They may not have registered yet, or used a different phone number.'
      : 'the portal reported a payment, but does not show it as paid when asked.';
  } catch (err) {
    if (!lastTry) throw err;
    problem = 'the portal reported a payment, but could not be reached to check it.';
  }
  if (!lastTry) throw new Error(`webhook ${id}: ${problem}`);
  await Hook.updateOne({ _id: id }, { state: 'problem' });
  await raiseIssue(`hook:${id}`, { kind: 'webhook', phone: hook.phone, message: `${hook.phone}${hook.receiptNo ? `, receipt ${hook.receiptNo}` : ''}: ${problem}` });
}

// Someone has gone to pay, so look for their payment soon instead of waiting for the next sweep.
export const watchForPayment = (reg) =>
  getQueue().addBulk(
    [1, 3, 6, 10].map((min) => ({
      name: 'check-registration',
      data: { id: String(reg._id) },
      opts: { delay: min * 60_000, jobId: `watch-${reg._id}-${min}`, removeOnComplete: true, removeOnFail: true },
    })),
  );

// Someone who paid before registering should not have to wait for the next sweep.
export async function checkIfPrepaid(reg) {
  const { phone } = reg.members[0];
  if (!(await Issue.exists({ phone, open: true, paymentId: { $exists: true } })) && !(await Receipt.exists({ phone }))) return;
  await getQueue().add('check-registration', { id: String(reg._id) }, { removeOnComplete: true, removeOnFail: true }).catch((err) => console.error('could not queue a payment check:', err.message));
}

export async function checkRegistration(id) {
  const reg = await Registration.findOne({ _id: id, status: { $in: ['pending', 'expired'] } }).populate('event');
  if (reg) await checkPayment(reg, reg.event);
}

// Files each payment under its team's event again, after a crash in the middle of an event change. What was bought stays as it was.
export async function repairPaymentEvents() {
  let repaired = 0;
  for await (const p of Payment.find({}, { event: 1, registration: 1 }).populate('registration', 'event active').lean().cursor({ batchSize: 500 })) {
    if (!p.registration?.active || p.registration.event.equals(p.event)) continue;
    // Only if nobody has moved it since it was read.
    repaired += (await Payment.updateOne({ _id: p._id, event: p.event, registration: p.registration._id }, { $set: { event: p.registration.event } })).modifiedCount;
  }
  return repaired;
}

// Returns a function that finds the event and round a receipt is for: by the portal's own ID when its
// event list has been imported, otherwise by the event's name.
export async function receiptReader() {
  const [events, entries] = await Promise.all([Event.find().lean(), PortalEntry.find().lean()]);
  const ids = new Map(entries.map((e) => [squash(e.name), e._id]));
  const titles = events.map((e) => ({ event: e, key: squash(e.title) })).sort((a, b) => b.key.length - a.key.length);
  return (text) => {
    const entry = squash(text);
    const id = ids.get(entry);
    const owner = id && events.find((e) => e.stages.some((s) => s.paymentId === id));
    if (owner) return { event: owner, stages: owner.stages.filter((s) => s.paymentId === id), entry };
    const event = titles.find((t) => t.key && entry.includes(t.key))?.event;
    if (event) return { event, stages: event.stages.filter((s) => s.paymentId), entry };
    return id && { paymentId: id };
  };
}

// Compares every receipt in the portal's report with the payments recorded here.
export async function matchReceipts() {
  const [receipts, events, payments, people, read] = await Promise.all([
    Receipt.find().sort({ paidAt: 1, _id: 1 }).lean(),
    Event.find().lean(),
    Payment.find().sort({ stage: 1 }).lean(),
    User.find({ emailVerified: true }, { phone: 1 }).lean(),
    receiptReader(),
  ]);
  const byKey = new Map(payments.filter((p) => p.emsKey).map((p) => [p.emsKey, p]));
  // An admin may have recorded a portal payment by hand, with its receipt number.
  const byReference = new Map(payments.filter((p) => p.reference).map((p) => [p.reference, p]));
  const phones = new Set(people.map((p) => p.phone));
  const used = new Set();
  const found = new Set();
  const flag = async (key, kind, data) => {
    found.add(key);
    await raiseIssue(key, { kind, ...data });
    // It was cleared by an earlier report and is back.
    await Issue.updateOne({ _id: key, open: false, resolvedBy: BY_REPORT }, { $set: { open: true }, $unset: { resolvedAt: 1, resolvedBy: 1, note: 1 } });
  };
  const stats = { receipts: receipts.length, matched: 0, problems: 0 };
  const pairs = [];
  const match = async (r, p, who, event) => {
    used.add(String(p._id));
    pairs.push([r._id, p._id]);
    stats.matched++;
    if (r.amount < p.amount) {
      await flag(`receipt-short:${r._id}`, 'short', { phone: r.phone, event, reg: { _id: p.registration }, message: `${who}: the team should have paid ₹${p.amount}.` });
    }
  };

  for (const r of receipts) {
    const who = `Receipt ${r._id}, ${r.name || r.phone}, ₹${r.amount} for “${r.entry}”`;
    const base = { phone: r.phone };
    const { event, stages, entry, paymentId: portalId } = read(r.entry) ?? {};
    const known = byReference.get(r._id.toUpperCase().replace(/\s+/g, '')) ?? (event ? undefined : byKey.get(portalKey(r.phone, portalId)));
    if (known && !used.has(String(known._id))) {
      await match(r, known, who, event);
      continue;
    }
    if (!event) {
      await flag(`receipt-entry:${r._id}`, 'receipt', { ...base, message: `${who}: no event here has this name. If it is one of ours, link it under Portal IDs.` });
      continue;
    }
    // Rounds have their own payment IDs. Use the round the report names, or the first one still without a receipt.
    const mine = stages.map((s) => ({ s, p: byKey.get(portalKey(r.phone, s.paymentId)) })).filter((x) => x.p);
    const named = stages.length > 1 ? mine.filter((x) => entry.includes(squash(x.s.name))) : [];
    const free = (named.length ? named : mine).filter((x) => !used.has(String(x.p._id)));
    const pick = (free.find((x) => x.p.amount === r.amount) ?? free[0])?.p;
    if (pick) {
      await match(r, pick, who, event);
    } else if (mine.length) {
      await flag(`receipt-twice:${r._id}`, 'duplicate', { ...base, event, reg: { _id: mine[0].p.registration }, message: `${who}: this team's payment is already matched to another receipt. They may have paid twice and need a refund.` });
    } else {
      const reg = await Registration.findOne({ event: event._id, 'members.0.phone': r.phone }).sort({ createdAt: -1 });
      // Their place here was paid for with money moved from another event, and then they paid for this one as well.
      const moved = reg?.status === 'confirmed' && payments.find((p) => p.registration.equals(reg._id) && p.moves?.length && !p.bought?.event?.equals(event._id));
      if (moved) {
        await flag(`receipt-twice:${r._id}`, 'duplicate', { ...base, event, reg, message: `${who}: this team's place was already paid for with a payment moved from ${moved.moves[0].from}. They have paid twice and need a refund.` });
        continue;
      }
      const why = reg ? `their registration is ${reg.status}. Check the payment from the registration.`
        : phones.has(r.phone) ? 'they have an account but have not registered for this event.' : 'nobody here uses this phone number.';
      const paymentId = stages.length === 1 ? stages[0].paymentId : undefined;
      const key = paymentId ? unplacedKey(r.phone, paymentId) : `receipt-missing:${r._id}`;
      await flag(key, 'missing', { ...base, event, reg, paymentId, email: r.email || undefined, amount: r.amount, message: `${who}: ${why}` });
      // The live check may have listed it first, without knowing the amount.
      if (paymentId) await Issue.updateOne({ _id: key }, { $set: { amount: r.amount, ...(r.email && { email: r.email }) } });
    }
  }

  // A report covers everything up to its newest receipt, so an older payment without one is suspicious.
  const newest = receipts.reduce((max, r) => (r.paidAt > max ? r.paidAt : max), new Date(0));
  for (const p of payments) {
    if (!p.emsKey || used.has(String(p._id)) || p.createdAt >= newest) continue;
    const event = events.find((e) => String(e._id) === String(p.bought?.event ?? p.event));
    await flag(`no-receipt:${p._id}`, 'no-receipt', { phone: p.emsKey.split(':')[0], event, reg: { _id: p.registration }, message: `${event?.title}, ${p.emsKey.split(':')[0]}: marked as paid here, but not in the portal's report.` });
  }
  await Payment.updateMany({ _id: { $nin: pairs.map(([, id]) => id) }, receipt: { $exists: true } }, { $unset: { receipt: 1 } });
  if (pairs.length) await Payment.bulkWrite(pairs.map(([receipt, _id]) => ({ updateOne: { filter: { _id }, update: { $set: { receipt } } } })));
  // Close what the newest report has cleared up.
  await Issue.updateMany(
    { _id: { $nin: [...found] }, open: true, kind: { $in: ['receipt', 'short', 'duplicate', 'missing', 'no-receipt'] } },
    { $set: { open: false, resolvedAt: new Date(), resolvedBy: BY_REPORT, note: 'No longer a problem' } },
  );
  stats.problems = found.size;
  return stats;
}
