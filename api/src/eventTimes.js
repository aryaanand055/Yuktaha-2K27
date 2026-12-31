import { HttpError } from './http.js';

const zone = { timeZone: 'Asia/Kolkata' };
const day = (d) => d.toLocaleDateString('en-IN', { ...zone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).replaceAll(',', '');
const clock = (d) => d.toLocaleTimeString('en-IN', { ...zone, hour: 'numeric', minute: '2-digit', hour12: true }).replace(':00', '').toLowerCase();

// Works out how an event's times read, so that nobody types them by hand and they are always written the same way.
export function eventTimes(patch, event) {
  if (patch.startsAt === undefined && patch.endsAt === undefined) return {};
  const starts = patch.startsAt === undefined ? event.startsAt : patch.startsAt;
  const ends = patch.endsAt === undefined ? event.endsAt : patch.endsAt;
  if (!starts && ends) throw new HttpError(400, 'invalid', 'Enter when the event starts.', { field: 'startsAt' });
  if (!starts) return { startsAt: null, endsAt: null, date: '', time: '' };
  if (ends && ends <= starts) throw new HttpError(400, 'invalid', 'The end must be after the start.', { field: 'endsAt' });
  const sameDay = !ends || day(starts) === day(ends);
  return {
    date: sameDay ? day(starts) : `${day(starts)} to ${day(ends)}`,
    time: !ends ? clock(starts) : sameDay ? `${clock(starts)} to ${clock(ends)}` : `starts ${clock(starts)}, ends ${clock(ends)}`,
  };
}

// A round without its own time or place uses the event's.
export function whenWhere(event, stage) {
  const round = event.stages[stage];
  const { startsAt, endsAt, date, time } = round?.startsAt ? round : event;
  return { startsAt, endsAt, date, time, venue: round?.venue || event.venue };
}
export const readWhenWhere = (event, stage) => {
  const w = whenWhere(event, stage);
  return [w.date, w.time, w.venue].filter(Boolean).join(', ');
};
