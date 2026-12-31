import { Event, Fault, Issue, Payment, PortalEntry, Receipt, Registration, User } from './db.js';
import { paymentIdReport } from './portalEntries.js';
import { receiptReader } from './payments.js';
import { getQueue } from './queue.js';
import { redis } from './redis.js';

const nameOf = (reg) => reg.teamName || reg.members[0].name;

// Looks for every kind of mismatch that needed a script last season. Changes nothing.
export async function runChecks() {
  const [events, regs, payments, receipts, staff, ids, reader, failed, sweep, entries, issues, faults] = await Promise.all([
    Event.find().sort({ order: 1 }).lean(),
    Registration.find({}, { event: 1, teamName: 1, 'members.name': 1, 'members.email': 1, 'members.phone': 1, size: 1, stage: 1, status: 1, active: 1 }).lean(),
    Payment.find({}, { registration: 1, event: 1, stage: 1, amount: 1, emsKey: 1, reference: 1, bought: 1 }).lean(),
    Receipt.find().lean(),
    User.find({ role: 'coordinator' }, { events: 1 }).lean(),
    paymentIdReport(),
    receiptReader(),
    getQueue().getFailed(0, 500),
    redis.get('payments:last-sweep'),
    PortalEntry.countDocuments(),
    Issue.countDocuments({ open: true }),
    Fault.find({ open: true }).sort({ lastAt: -1 }).limit(200).lean(),
  ]);
  const byId = new Map(events.map((e) => [String(e._id), e]));
  const regById = new Map(regs.map((r) => [String(r._id), r]));
  const paid = new Set(payments.map((p) => `${p.registration}:${p.stage}`));
  const table = new Map(events.map((e) => [e.slug, { slug: e.slug, title: e.title, confirmed: 0, unpaid: 0, payments: 0, amount: 0, byHand: 0, movedIn: 0, movedOut: 0, receipts: 0, receiptAmount: 0, seats: 0 }]));
  const found = { seats: [], size: [], unpaid: [], orphans: [], twice: [], misfiled: [] };
  const phones = new Map();

  for (const reg of regs) {
    const event = byId.get(String(reg.event));
    if (!event || !reg.active) continue;
    const row = table.get(event.slug);
    const at = { text: `${event.title}: ${nameOf(reg)}`, q: reg.members[0].phone };
    row.seats += reg.size;
    row[reg.status === 'confirmed' ? 'confirmed' : 'unpaid']++;
    if (reg.size < event.teamMin || reg.size > event.teamMax || reg.members.length > reg.size) {
      found.size.push({ ...at, text: `${at.text} has ${reg.size} ${reg.size === 1 ? 'place' : 'places'}. The event takes ${event.teamMin} to ${event.teamMax}.` });
    }
    for (let i = 0; i <= reg.stage; i++) {
      if ((i < reg.stage || reg.status === 'confirmed') && event.stages[i]?.fee && !paid.has(`${reg._id}:${i}`)) found.unpaid.push({ ...at, text: `${at.text}, ${event.stages[i].name}` });
    }
    for (const m of reg.members) {
      const key = `${event._id}:${m.phone}`;
      if (phones.has(key)) found.twice.push({ q: m.phone, text: `${event.title}: ${m.phone} is used by ${phones.get(key)} and ${m.name}` });
      else phones.set(key, m.name);
    }
  }
  const receiptNumbers = new Set(receipts.map((r) => r._id.toUpperCase().replace(/\s+/g, '')));
  for (const p of payments) {
    const reg = regById.get(String(p.registration));
    const event = byId.get(String(p.event));
    // Counted under what was paid for, as the portal's ledger has it, even if the team has moved to another event since.
    const bought = byId.get(String(p.bought?.event));
    const row = bought && table.get(bought.slug);
    if (row && (p.emsKey || receiptNumbers.has(p.reference))) {
      row.payments++;
      row.amount += p.amount;
    } else if (row) row.byHand++;
    if (row && event && bought !== event) {
      row.movedOut++;
      table.get(event.slug).movedIn++;
    }
    if (reg?.active && String(reg.event) !== String(p.event)) found.misfiled.push({ text: `${nameOf(reg)}, ₹${p.amount}`, q: reg.members[0].phone });
    if (!reg?.active) found.orphans.push({ text: `${event?.title ?? 'A removed event'}: ₹${p.amount} from ${reg ? nameOf(reg) : 'a deleted team'}`, q: reg?.members[0].phone });
  }
  for (const r of receipts) {
    const event = reader(r.entry)?.event;
    if (!event) continue;
    table.get(event.slug).receipts++;
    table.get(event.slug).receiptAmount += r.amount;
  }
  for (const e of events) {
    const actual = table.get(e.slug).seats;
    if (actual !== e.seatsTaken) found.seats.push({ text: `${e.title}: ${e.seatsTaken} counted, ${actual} in use` });
  }
  const looked = new Set(staff.flatMap((s) => s.events));
  const lastSweep = JSON.parse(sweep);
  const late = !lastSweep || Date.now() - new Date(lastSweep.at) > 40 * 60_000;
  const mail = failed.filter((j) => j?.name === 'mail');
  const check = (id, title, items, help) => ({ id, title, ok: items.length === 0, total: items.length, items: items.slice(0, 50), help });

  return {
    checks: [
      check('seats', 'Seat counts match the teams', found.seats, 'Corrected by itself every hour, or press Fix.'),
      check('size', 'Every team has an allowed size', found.size, 'The team limits changed after they registered, or their data is wrong.'),
      check('unpaid', 'Every paid team has a payment', found.unpaid, 'The fee may have been added after they entered. Otherwise, ask how they were confirmed.'),
      check('orphans', 'Every payment belongs to a current team', found.orphans, 'The team was removed after paying. Decide whether to refund them.'),
      check('misfiled', 'Every payment moved with its team', found.misfiled, 'An event change was interrupted. This is corrected by itself every hour.'),
      check('twice', 'Nobody is in the same event twice', found.twice, 'One phone number appears twice in the event, under different email addresses.'),
      check('ids', 'Portal IDs are right', ids.rows.filter((r) => r.problem).map((r) => ({ text: `${r.title}${r.stageName ? `, ${r.stageName}` : ''}: ${r.problem}` })), entries ? 'Fix these under Portal IDs.' : 'Import the portal’s event list under Portal IDs.'),
      check('coordinators', 'Every event has a coordinator', events.filter((e) => !looked.has(e.slug)).map((e) => ({ text: e.title })), 'Assign them under Events and staff.'),
      check('mail', 'Emails are going out', mail.map((j) => ({ text: `${j.data.template} to ${j.data.to}: ${j.failedReason}` })), 'These failed five times in the last week. Send a test email to check the mail account.'),
      check('faults', 'No open errors in the site', faults.map((f) => ({ text: `${f.where}: ${f.message}` })), 'Find the cause under Errors, then close each one with what was done.'),
      check('sweep', 'Payments are being checked', late ? [{ text: lastSweep ? 'The last check was more than 40 minutes ago.' : 'No check has run yet.' }] : lastSweep.unreachable ? [{ text: `The portal did not answer for ${lastSweep.unreachable} teams.` }] : [], 'The worker runs this every 15 minutes. If it is late, restart the worker.'),
    ],
    issues,
    receipts: receipts.length,
    events: [...table.values()],
  };
}
