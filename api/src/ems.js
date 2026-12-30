import { config } from './config.js';

export const emsReady = () => Boolean(config.ems.eventId);
export const payUrl = () => (emsReady() ? `${config.ems.baseUrl}/EMS/register/${config.ems.eventId}/` : null);

// Asks the PSG payment portal what a phone number has paid for.
// Throws when the portal cannot be reached, so callers never mistake an outage for "not paid".
export async function askPortal(phone) {
  const url = `${config.ems.baseUrl}/EMSAPI/api/Event/GetRegDetail/${encodeURIComponent(phone)}?eventid=${config.ems.eventId}`;
  let last;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
      if (!res.ok) throw new Error(`payment portal answered ${res.status}`);
      const data = await res.json();
      const people = data?.isError ? [] : (data?.result ?? []);
      // The portal has listed entries both inside EventDetails and directly on each row.
      const entries = people.flatMap((r) => [r, ...(r.EventDetails ?? [])]);
      const inState = (state) => new Set(entries.filter((d) => d.Participant_type && Number(d.Paid_status) === state).map((d) => Number(d.Participant_type)));
      return {
        known: people.length > 0,
        email: people.find((r) => r.Email)?.Email.trim().toLowerCase(),
        name: people.find((r) => r.Name)?.Name.trim(),
        paid: inState(1),
        processing: inState(2),
      };
    } catch (err) {
      last = err;
    }
  }
  throw last;
}
