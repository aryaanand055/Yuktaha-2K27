import { feeText, teamSize } from './api.js';
import { kinds, season } from './season.js';

export const pageTitle = (title) => (title ? `${title} | ${season.name}` : `${season.name}: technical symposium at PSG iTech, Coimbatore`);

const escape = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
// JSON inside a script element. Escaping "<" keeps event text from closing the element.
export const embed = (data) => JSON.stringify(data).replace(/</g, '\\u003c');

const shorten = (s, max = 155) => {
  const text = s.replace(/\s+/g, ' ').trim();
  return text.length <= max ? text : `${text.slice(0, max).replace(/[\s,.;:]+\S*$/, '')}…`;
};

function structured(url, site, event) {
  const college = { '@type': 'CollegeOrUniversity', name: season.college, address: { '@type': 'PostalAddress', addressLocality: 'Coimbatore', addressRegion: 'Tamil Nadu', addressCountry: 'IN' } };
  const items = [];
  if (url === `${site}/`) items.push({ '@type': 'WebSite', name: season.name, alternateName: 'Yuktaha', url, publisher: college });
  if (event) {
    items.push({ '@type': 'BreadcrumbList', itemListElement: [['Events', `${site}/events`], [event.title, url]].map(([name, item], i) => ({ '@type': 'ListItem', position: i + 1, name, item })) });
  }
  // Search engines refuse an event without a date, so this waits for the season's dates.
  const starts = event?.startsAt ?? season.starts;
  if (starts && (event || url === `${site}/`)) {
    items.push({
      '@type': 'Event', name: event ? `${event.title}, ${season.name}` : season.name, description: event?.summary ?? season.about, url,
      startDate: starts, endDate: (event?.startsAt ? event.endsAt : season.ends) ?? starts, image: `${site}/share.png`,
      eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode', eventStatus: 'https://schema.org/EventScheduled',
      location: { '@type': 'Place', name: event?.venue ? `${event.venue}, ${season.college}` : season.college, address: college.address }, organizer: college,
      ...(event && { offers: { '@type': 'Offer', price: event.fee, priceCurrency: 'INR', url, availability: `https://schema.org/${event.status === 'open' && event.seatsLeft > 0 ? 'InStock' : event.status === 'announced' ? 'PreOrder' : 'SoldOut'}` } }),
    });
  }
  return items.length ? `<script type="application/ld+json">${embed({ '@context': 'https://schema.org', '@graph': items })}</script>` : '';
}

// What search engines and link previews read.
export function head({ site, path, kind, event }) {
  const url = site + path + (kind ? `?kind=${kind}` : '');
  const title = pageTitle(event?.title ?? (kind ? kinds[kind].plural : path === '/events' ? 'Events' : null));
  const description = shorten(
    event ? `${event.summary || event.tagline || event.title} ${teamSize(event)}. Entry ${feeText(event).toLowerCase()}.`
      : path === '/events' ? `${kind ? kinds[kind].plural : 'Every event and workshop'} at ${season.name}, PSG iTech, Coimbatore. See team sizes, entry fees and prizes, and register online.`
        : season.about,
  );
  const meta = (key, name, content) => `<meta ${key}="${name}" content="${escape(content)}" />`;
  return [
    `<title>${escape(title)}</title>`,
    meta('name', 'description', description),
    `<link rel="canonical" href="${escape(url)}" />`,
    meta('property', 'og:type', 'website'), meta('property', 'og:site_name', season.name), meta('property', 'og:locale', 'en_IN'),
    meta('property', 'og:title', event?.title ?? title), meta('property', 'og:description', description), meta('property', 'og:url', url),
    meta('property', 'og:image', `${site}/share.png`), meta('property', 'og:image:width', '1200'), meta('property', 'og:image:height', '630'), meta('property', 'og:image:alt', season.name),
    meta('name', 'twitter:card', 'summary_large_image'),
    structured(url, site, event),
  ].join('\n    ');
}
