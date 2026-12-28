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

export const signup = z.object({
  name: text('your name', 2, 80),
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

export const register = z.object({
  teamName: z.string().trim().max(60, 'Shorten the team name to 60 characters.').optional(),
  members: z
    .array(z.object({ name: text('each member’s name', 2, 80), email, phone, college: text('each member’s college', 2, 160) }))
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
export const offline = z.object({ note: text('how the payment was made', 3, 200) });
