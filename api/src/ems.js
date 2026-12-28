import { config } from './config.js';

export const emsReady = () => Boolean(config.ems.eventId);
export const payUrl = () => (emsReady() ? `${config.ems.baseUrl}/EMS/register/${config.ems.eventId}/` : null);

// Asks the PSG payment portal which entries a phone number has paid for.
// Throws when the portal cannot be reached, so callers never mistake an outage for "not paid".
export async function paidEntries(phone) {
  const url = `${config.ems.baseUrl}/EMSAPI/api/Event/GetRegDetail/${encodeURIComponent(phone)}?eventid=${config.ems.eventId}`;
  let last;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
      if (!res.ok) throw new Error(`payment portal answered ${res.status}`);
      const data = await res.json();
      const details = data?.isError ? [] : (data?.result ?? []).flatMap((r) => r.EventDetails ?? []);
      return new Set(details.filter((d) => Number(d.Paid_status) === 1).map((d) => Number(d.Participant_type)));
    } catch (err) {
      last = err;
    }
  }
  throw last;
}
