import { z } from 'zod';

const text = (label, min, max) =>
  z.string({ error: `Enter ${label}.` }).trim().min(min, `Enter ${label}.`).max(max, `Shorten ${label} to ${max} characters.`);

export const email = z.string({ error: 'Enter an email address.' }).trim().toLowerCase().max(200).pipe(z.email('Enter a valid email address.'));
const phone = z
  .string({ error: 'Enter a phone number.' })
  .transform((v) => v.replace(/\D/g, '').replace(/^(?:91|0)(?=\d{10}$)/, ''))
  .refine((v) => /^[6-9]\d{9}$/.test(v), 'Enter a 10-digit Indian mobile number.');
// The passwords attackers try first.
const common = /^(?:(?:password|passw0rd|p@ssw0rd|p@ssword|qwerty|qwertyui|qwertyuiop|asdfghjkl|iloveyou|welcome|admin|yuktaha|yukta|psgitech|abcdefgh|abc|india)[\W_]*\d*[\W_]*|\d{8,}|(.)\1+|1q2w3e4r(?:5t)?|a1b2c3d4)$/i;
const password = z
  .string({ error: 'Enter a password.' })
  .min(8, 'Use at least 8 characters.')
  .max(200, 'Use at most 200 characters.')
  .refine((v) => !common.test(v), 'That password is too easy to guess. Try a few unrelated words.');

// Names go into emails to people who did not ask for them, so they must not carry web addresses.
const LINK = /[/:@<>]|www\.|\.(?:com|net|org|in|co|io|xyz|info|site|online|shop|link|app|me)\b/i;
const plain = (field) => field.refine((v) => !LINK.test(v), 'Leave out web addresses and symbols such as / : @.');
const name = (label) => plain(text(label, 2, 80));

export const signup = z.object({
  name: name('your name'),
  email,
  phone,
  college: text('your college', 2, 160),
  department: z.string().trim().max(80).optional(),
  year: z.string().trim().max(20).optional(),
  password,
});
export const login = z.object({ email, password: z.string({ error: 'Enter your password.' }).min(1, 'Enter your password.').max(200) });
export const loginCode = z.object({ step: z.string().regex(/^[\w-]{20,100}$/, 'Log in again.'), code: z.string({ error: 'Enter the code.' }).trim().regex(/^\d{6}$/, 'The code has 6 digits.') });
export const code = z.object({ code: z.string({ error: 'Enter the code.' }).trim().regex(/^\d{6}$/, 'The code has 6 digits.') });
export const forgot = z.object({ email });
export const reset = z.object({ token: z.string().regex(/^[\w-]{20,100}$/, 'This link is not valid.'), password });

export const member = z.object({ name: name('the member’s name'), email, phone, college: text('the member’s college', 2, 160) });

export const register = z.object({
  teamName: plain(z.string().trim().max(60, 'Shorten the team name to 60 characters.')).optional(),
  members: z
    .array(member)
    .max(20)
    .default([]),
});

export const checkin = z
  .object({ event: z.string().max(100), code: z.string().trim().max(60).optional(), scanned: z.boolean().default(false), registration: z.string().regex(/^[a-f\d]{24}$/).optional(), email: email.optional() })
  .refine((v) => v.code || (v.registration && v.email), 'Scan a pass or choose a team member.');

const indianTime = z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/, 'Choose a date and time.').transform((v) => new Date(`${v}:00+05:30`)).refine((d) => !Number.isNaN(d.getTime()), 'Choose a date and time.').nullable();

export const eventPatch = z
  .object({
    status: z.enum(['announced', 'open', 'closed']),
    // Indian time, as a date-and-time box gives it. Null while it is still to be announced.
    startsAt: indianTime,
    endsAt: indianTime,
    contacts: z.array(z.object({ name: name('the contact’s name'), phone })).max(6),
    venue: z.string().trim().max(120),
    capacity: z.number({ error: 'Enter the number of seats.' }).int().min(1, 'Seats must be 1 or more.').max(100000),
    stages: z
      .array(z.object({ startsAt: indianTime.optional(), endsAt: indianTime.optional(), venue: z.string().trim().max(120).optional(), name: text('a name for each round', 1, 40), fee: z.number({ error: 'Enter the fee.' }).min(0).max(100000), feeUnit: z.enum(['team', 'person']), paymentId: z.number().int().positive().nullable() }))
      .min(1)
      .max(5, 'An event can have up to 5 rounds.')
      .refine((list) => new Set(list.map((s) => s.name.toLowerCase())).size === list.length, 'Give each round a different name.'),
  })
  .partial();

export const role = z.object({ email, role: z.enum(['user', 'coordinator', 'admin']), events: z.array(z.string().max(100)).max(100).default([]) });
export const cancel = z.object({ reason: text('a reason', 3, 200) });
export const offline = z.object({
  how: z.enum(['cash', 'upi', 'bank'], { error: 'Choose how it was paid.' }),
  // Written the same way each time, so the same receipt is recognised.
  reference: text('the receipt or transaction number', 3, 60).transform((v) => v.toUpperCase().replace(/\s+/g, '')),
  note: z.string().trim().max(200).optional(),
});
export const replace = z.object({ email, member });
export const whom = z.object({ email });
export const removeMember = z.object({ email, reason: text('a reason', 3, 200) });
export const removePlace = z.object({ email: email.optional() });
export const resolve = z.object({ note: text('what you did about it', 3, 300) });

const slug = z.string().min(1).max(100);
export const portalEntries = z.object({ entries: z.array(z.object({ id: z.number().int().positive(), name: z.string().trim().min(1).max(200) })).min(1).max(500) })
  .refine((v) => new Set(v.entries.map((e) => e.id)).size === v.entries.length, 'The same portal ID appears twice in that list.');
export const paymentIds = z.object({ set: z.array(z.object({ slug, stage: z.number().int().min(0).max(4), paymentId: z.number({ error: 'Enter a portal ID.' }).int().positive().nullable() })).min(1).max(300) });
export const place = z.object({ id: z.string().min(1).max(200), registration: z.string().regex(/^[a-f\d]{24}$/).optional() });
export const issueId = z.object({ id: z.string().min(1).max(200) });
export const closeFault = z.object({ id: z.string().max(40), cause: text('what caused it', 3, 1000), fix: text('how it was fixed', 3, 1000) });
// An error in someone's browser. Kept short, because anyone can send one.
export const browserError = z.object({ message: z.string().trim().min(1).max(300), stack: z.string().max(3000).default(''), page: z.string().max(200).regex(/^\/[\w/-]*$/) });
export const mergeColleges = z.object({ names: z.array(z.string().max(200)).min(1).max(100), name: text('the college’s name', 2, 160) });
export const changeEvent = z.object({ event: slug, reason: text('a reason', 3, 200) });
export const finishRound = z.object({ stage: z.number().int().min(0).max(4), preview: z.boolean().default(false) });
export const assign = z.object({ set: z.array(z.object({ slug, email })).min(1).max(300) });
export const qualify = z.object({
  preview: z.boolean().default(false),
  stage: z.number().int().min(0).max(4),
  rows: z.array(z.object({ who: z.string().trim().min(1).max(200), note: z.string().trim().max(120, 'Shorten the notes to 120 characters.').optional() })).min(1, 'Paste at least one team.').max(300, 'Paste up to 300 teams at a time.'),
});

const reportText = z.coerce.string().trim().max(200);
export const receipts = z.object({
  rows: z
    .array(
      z.object({
        receiptNo: reportText.min(1), name: reportText.default(''), email: reportText.toLowerCase().default(''), entry: reportText.min(1),
        phone: z.coerce.string().transform((v) => v.replace(/\D/g, '').slice(-10)).refine((v) => v.length === 10, 'A phone number in the report is not 10 digits.'),
        amount: z.coerce.number().min(0), paidAt: z.iso.datetime().nullish(),
      }),
    )
    .min(1)
    .max(150),
});

export const webhook = z.object({
  id: z.coerce.string().trim().min(1).max(100),
  phone,
  paymentId: z.coerce.number().int().positive().optional(),
  receiptNo: z.coerce.string().trim().max(100).optional(),
  amount: z.coerce.number().min(0).optional(),
});

const search = z.string().trim().max(100).default('');
const pageNo = z.coerce.number().int().min(1).max(10000).default(1);
export const listRegistrations = z.object({
  q: search, page: pageNo, event: z.string().max(100).default(''),
  status: z.enum(['', 'pending', 'confirmed', 'expired', 'cancelled']).default(''),
  team: z.enum(['', 'waiting', 'complete']).default(''),
});
export const listPayments = z.object({ q: search, page: pageNo, event: z.string().max(100).default(''), method: z.enum(['', 'ems', 'offline']).default('') });
export const listPeople = z.object({ q: search, page: pageNo });
export const listIssues = z.object({ page: pageNo, state: z.enum(['open', 'resolved']).default('open') });
