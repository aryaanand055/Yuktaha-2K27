import nodemailer from 'nodemailer';
import { config } from './config.js';

const templates = {
  code: (d) => ({
    subject: `${d.code} is your Yuktaha code`,
    text: `Hi ${d.name},\n\nYour code to confirm this email address is ${d.code}. It works for 15 minutes.\n\nIf you did not sign up for Yuktaha, ignore this email.`,
  }),
  reset: (d) => ({
    subject: 'Reset your Yuktaha password',
    text: `Hi ${d.name},\n\nChoose a new password here:\n${config.siteUrl}/reset-password?token=${d.token}\n\nThe link works once, for 30 minutes. If you did not ask for this, ignore this email.`,
  }),
  pending: (d) => ({
    subject: `Pay to confirm your place in ${d.event}`,
    text: `Hi ${d.name},\n\nWe are holding seats for your team in ${d.event} for ${config.holdHours} hours. Pay with the phone number on your Yuktaha account, then check the payment from your pass:\n${config.siteUrl}/me`,
  }),
  confirmed: (d) => ({
    subject: `You are in: ${d.event}`,
    text: `Hi ${d.name},\n\nYour place in ${d.event} is confirmed. Bring your college ID, and show your Yuktaha pass at the venue:\n${config.siteUrl}/me`,
  }),
  qualified: (d) => ({
    subject: `Your team is through to ${d.stage} of ${d.event}`,
    text: `Hi ${d.name},\n\nYour team has qualified for ${d.stage} of ${d.event}. See what to do next:\n${config.siteUrl}/me`,
  }),
};

let transport;
export async function sendMail({ template, to, data }) {
  const message = templates[template](data);
  if (!config.smtpUrl) {
    if (config.production) throw new Error('SMTP_URL is not set, so mail cannot be sent');
    console.log(`[mail to ${to}] ${message.subject}\n${message.text}\n`);
    return;
  }
  transport ??= nodemailer.createTransport(config.smtpUrl, { pool: true, maxConnections: 3 });
  await transport.sendMail({ from: config.mailFrom, to, ...message });
}
