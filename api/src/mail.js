import nodemailer from 'nodemailer';
import { config } from './config.js';

// Codes and reset links can go to people who never signed up, so those emails leave out the name:
// anyone could type an advert there and have the college send it.
const templates = {
  code: (d) => ({
    subject: `${d.code} is your Yuktaha code`,
    text: `Your code to confirm this email address is ${d.code}. It works for 15 minutes.\n\nIf you did not sign up for Yuktaha, ignore this email.`,
  }),
  login: (d) => ({
    subject: `${d.code} is your Yuktaha staff login code`,
    text: `Your code to finish logging in is ${d.code}. It works for 10 minutes.\n\nIf you are not logging in right now, someone else has your password. Change it here:\n${config.siteUrl}/forgot-password`,
  }),
  reset: (d) => ({
    subject: 'Reset your Yuktaha password',
    text: `Choose a new password here:\n${config.siteUrl}/reset-password?token=${d.token}\n\nThe link works once, for 30 minutes. If you did not ask for this, ignore this email.`,
  }),
  invite: (d) => ({
    subject: `Approve your place in ${d.event}`,
    text: `${d.leader} has added you to ${d.team ? `the team “${d.team}”` : 'their team'} for ${d.event} at Yuktaha 2K27.\n\nLog in with this email address, or sign up with it, then approve or decline your place:\n${config.siteUrl}/me\n\nYou can enter the event only after you approve. If you do not know this person, decline or ignore this email.`,
  }),
  declined: (d) => ({
    subject: `${d.member} declined your team for ${d.event}`,
    text: `Hi ${d.name},\n\n${d.member} has declined their place on your team for ${d.event}. Your team still holds the place, so you can add someone else:\n${config.siteUrl}/me`,
  }),
  teamReady: (d) => ({
    subject: `Your team for ${d.event} is complete`,
    text: `Hi ${d.name},\n\nEveryone on your team for ${d.event} has approved their place, so your team list is final.\n${config.siteUrl}/me`,
  }),
  pending: (d) => ({
    subject: `Pay to confirm your place in ${d.event}`,
    text: `Hi ${d.name},\n\nWe are holding seats for your team in ${d.event} for ${config.holdHours} hours. Pay with the phone number on your Yuktaha account, then check the payment from your pass:\n${config.siteUrl}/me`,
  }),
  confirmed: (d) => ({
    subject: `You are in: ${d.event}`,
    text: `Hi ${d.name},\n\nYour place in ${d.event} is confirmed. Bring your college ID, and show your Yuktaha pass at the venue:\n${config.siteUrl}/me`,
  }),
  // Goes to the address on the portal's receipt, for a payment that no team here has claimed.
  unplaced: (d) => ({
    subject: `Finish registering for ${d.event}`,
    text: `The PSG payment portal shows a payment for ${d.event} from the phone number ${d.phone}, but nobody has registered for it with that number on the Yuktaha site.\n\nSign up or log in, make sure your account uses that phone number, and register here:\n${config.siteUrl}/events/${d.slug}\n\nDo not pay again. We will find your payment within 15 minutes of your registration.`,
  }),
  qualified: (d) => ({
    subject: `Your team is through to ${d.stage} of ${d.event}`,
    text: `Hi ${d.name},\n\nYour team has qualified for ${d.stage} of ${d.event}. See what to do next:\n${config.siteUrl}/me`,
  }),
};

// One of each email, to check the wording and the mail account.
const sample = { name: 'Test Person', leader: 'Test Leader', member: 'Test Member', team: 'Test Team', event: 'Test Event', slug: '', stage: 'Final round', phone: '9000000000', code: '000000', token: 'this-is-only-a-test' };
export const templateNames = Object.keys(templates);

let transport;
export async function sendMail({ template, to, data }) {
  const message = templates[template](data.test ? sample : data);
  if (data.test) message.subject = `[Test] ${message.subject}`;
  if (config.printMail) {
    console.log(`[mail to ${to}] ${message.subject}\n${message.text}\n`);
    return;
  }
  if (!config.smtpUrl) throw new Error('SMTP_URL is not set, so mail cannot be sent');
  transport ??= nodemailer.createTransport(config.smtpUrl, { pool: true, maxConnections: 3 });
  await transport.sendMail({ from: config.mailFrom, to, ...message });
}
