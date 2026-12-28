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

export const eventPatch = z
  .object({
    status: z.enum(['announced', 'open', 'closed']),
    date: z.string().trim().max(60),
    time: z.string().trim().max(60),
    venue: z.string().trim().max(120),
    capacity: z.number({ error: 'Enter the number of seats.' }).int().min(1, 'Seats must be 1 or more.').max(100000),
    stages: z
      .array(z.object({ name: text('a name for each round', 1, 40), fee: z.number({ error: 'Enter the fee.' }).min(0).max(100000), feeUnit: z.enum(['team', 'person']), paymentId: z.number().int().positive().nullable() }))
      .min(1)
      .max(5),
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
