import { readSheet } from 'read-excel-file/browser';

const IST = 5.5 * 3600_000;

// The portal writes Indian time. Excel cells carry no time zone, so they arrive as if they were UTC.
function toIso(v) {
  if (v instanceof Date) return new Date(v.getTime() - IST).toISOString();
  if (typeof v === 'number') return new Date((v - 25569) * 86400_000 - IST).toISOString();
  const m = String(v ?? '').match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:\D+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]m)?)?/i);
  if (m) {
    const [, d, mo, y, h = 0, min = 0, s = 0, half] = m;
    const hour = (Number(h) % (half ? 12 : 24)) + (/pm/i.test(half ?? '') ? 12 : 0);
    return new Date(Date.UTC(y, mo - 1, d, hour, min, s) - IST).toISOString();
  }
  const parsed = new Date(v);
  return v && !Number.isNaN(parsed.getTime()) ? parsed.toISOString() : null;
}

const columns = { receiptNo: 'receiptno', name: 'name', phone: 'phone', email: 'email', entry: 'participant', amount: 'txnamount', paidAt: 'txndate' };

// Turns the payment report downloaded from the PSG portal into rows for the API.
export async function readReport(file) {
  let sheet;
  try {
    sheet = await readSheet(file);
  } catch {
    throw new Error('That file could not be read. Choose the Excel (.xlsx) payment report from the PSG portal.');
  }
  const key = (v) => String(v ?? '').toLowerCase().replace(/[^a-z]/g, '');
  const head = sheet.findIndex((row) => row.some((c) => key(c) === columns.receiptNo));
  const at = Object.fromEntries(Object.entries(columns).map(([k, name]) => [k, sheet[head]?.findIndex((c) => key(c) === name) ?? -1]));
  const missing = ['receiptNo', 'phone', 'entry', 'amount'].filter((k) => at[k] < 0);
  if (missing.length) throw new Error('This does not look like the portal’s payment report. It needs the columns Receipt_No, Phone, Participant and Txn_Amount.');
  const get = (row, k) => (at[k] < 0 ? null : row[at[k]]);
  const rows = sheet.slice(head + 1).filter((row) => get(row, 'receiptNo'));
  const good = [];
  const skipped = [];
  for (const row of rows) {
    const r = {
      receiptNo: String(get(row, 'receiptNo')), name: String(get(row, 'name') ?? ''), email: String(get(row, 'email') ?? ''), entry: String(get(row, 'entry') ?? ''),
      phone: String(get(row, 'phone') ?? ''), amount: Number(String(get(row, 'amount') ?? '').replace(/[^\d.]/g, '') || NaN), paidAt: toIso(get(row, 'paidAt')),
    };
    if (r.entry && Number.isFinite(r.amount) && r.phone.replace(/\D/g, '').length >= 10) good.push(r);
    else skipped.push(r.receiptNo);
  }
  return { rows: good, skipped };
}
