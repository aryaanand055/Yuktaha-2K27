import crypto from 'node:crypto';
import { Fault } from './db.js';

// Participants' details do not belong in an error log.
const clean = (s, max) => String(s ?? '')
  .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '<email>')
  .replace(/\b[6-9]\d{9}\b/g, '<phone>')
  .replace(/(mongodb|redis|smtps?)(\+srv)?:\/\/[^\s"']+/gi, '$1://<hidden>')
  .slice(0, max);

// Writes down an error so that it can be explained and fixed later. Never throws, because it runs while something else is failing.
export async function recordFault(where, err) {
  try {
    const message = clean(err?.message ?? err, 300) || 'Unknown error';
    // Numbers and IDs differ each time the same thing goes wrong.
    const place = where.replace(/\/[a-f\d]{24}\b/g, '/:id');
    const key = crypto.createHash('sha256').update(`${place}|${message.replace(/[a-f\d]{24}|\d+/g, '#')}`).digest('hex').slice(0, 24);
    const now = new Date();
    // One that was marked as fixed and is back is open again, and keeps what was written about it.
    await Fault.updateOne({ _id: key, open: false }, [
      { $set: { history: { $concatArrays: [{ $ifNull: ['$history', []] }, [{ cause: '$cause', fix: '$fix', closedBy: '$closedBy', closedAt: '$closedAt' }]] }, open: true } },
      { $unset: ['cause', 'fix', 'closedBy', 'closedAt'] },
    ], { updatePipeline: true });
    await Fault.updateOne({ _id: key }, { $set: { where: place, message, stack: clean(err?.stack, 3000), lastAt: now }, $setOnInsert: { firstAt: now, open: true }, $inc: { count: 1 } }, { upsert: true });
  } catch (e) {
    console.error('could not record an error:', e.message);
  }
}
