import { Motif } from './motifs.jsx';

// Breaks a title into up to three lines of similar length, then sizes and stretches
// each line to fill the label, the way a matchbox printer would.
function setLines(title) {
  const words = title.trim().split(/\s+/);
  const max = Math.min(words.length, title.length > 26 ? 3 : 2);
  let best;
  const tryBreaks = (from, left, lines) => {
    if (left === 1 || from === words.length - 1) {
      const all = [...lines, words.slice(from).join(' ')];
      const score = Math.max(...all.map((l) => l.length)) + all.length * 1.5;
      if (!best || score < best.score) best = { score, all };
      return;
    }
    for (let to = from + 1; to <= words.length; to++) {
      if (to === words.length) tryBreaks(from, 1, lines);
      else tryBreaks(to, left - 1, [...lines, words.slice(from, to).join(' ')]);
    }
  };
  tryBreaks(0, max, []);
  const cap = [18, 15, 10.5][best.all.length - 1];
  return best.all.map((text) => {
    const n = Math.max(text.length, 1);
    const size = Math.min(cap, 86 / (n * 0.47));
    const stretch = Math.max(75, Math.min(125, (86 / (n * size * 0.565)) * 100));
    return { text, size, stretch };
  });
}

const inks = {
  flagship: ['red', 'red', 'red', 'red'],
  technical: ['blue', 'yellow', 'teal', 'blue', 'white'],
  'non-technical': ['yellow', 'teal', 'red', 'white', 'yellow'],
  workshop: ['teal', 'white', 'blue', 'yellow', 'teal'],
};
const pick = (slug, list) => list[[...slug].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % list.length];

export function Label({ event, foot, as: Tag = 'div' }) {
  return (
    <Tag className={`label ${pick(event.slug, inks[event.kind])}`}>
      <span className="label-club">{event.club}</span>
      <span className="label-art"><Motif slug={event.slug} kind={event.kind} /></span>
      <span className="label-title" role="img" aria-label={event.title}>
        {setLines(event.title).map((l) => (
          <span key={l.text} aria-hidden="true" style={{ fontSize: `${l.size}cqi`, fontStretch: `${l.stretch}%` }}>{l.text} </span>
        ))}
      </span>
      {foot && <span className="label-foot">{foot}</span>}
    </Tag>
  );
}
