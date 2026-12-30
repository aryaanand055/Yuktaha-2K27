// Two events clash when their times overlap. Without an end time, an event counts as one hour.
const span = (e) => [new Date(e.startsAt).getTime(), new Date(e.endsAt ?? new Date(e.startsAt).getTime() + 3600_000).getTime()];
export function clashes(event, others) {
  if (!event.startsAt) return [];
  const [from, to] = span(event);
  return others.filter((o) => {
    if (!o.startsAt || o.slug === event.slug) return false;
    const [a, b] = span(o);
    return a < to && from < b;
  });
}
