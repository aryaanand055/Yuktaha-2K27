import { Link, useSearchParams } from 'react-router';
import { feeText, teamSize } from '../api.js';
import { useLoad, useTitle } from '../hooks.jsx';
import { Label } from '../Label.jsx';
import { kinds, season } from '../season.js';
import { Loading, Problem } from '../ui.jsx';

export default function Events() {
  const [params, setParams] = useSearchParams();
  const kind = kinds[params.get('kind')] ? params.get('kind') : '';
  const title = kind ? kinds[kind].plural : 'Events';
  useTitle(title);
  const query = params.get('q') ?? '';
  const { data, error, reload } = useLoad('/events');
  const set = (key, value) =>
    setParams((p) => {
      if (value) p.set(key, value);
      else p.delete(key);
      return p;
    }, { replace: true });

  const needle = query.trim().toLowerCase();
  const shown = data?.events.filter(
    (e) => (!kind || e.kind === kind) && (!needle || [e.title, e.tagline, e.club, e.summary].join(' ').toLowerCase().includes(needle)),
  );

  return (
    <div className="wrap catalogue">
      <h1>{title}</h1>
      {season.lineupNote && <p className="note">{season.lineupNote}</p>}
      <div className="filters">
        <div className="tabs" role="group" aria-label="Type of event">
          {['', ...Object.keys(kinds)].map((k) => (
            <button key={k} aria-pressed={kind === k} onClick={() => set('kind', k)}>{k ? kinds[k].name : 'All'}</button>
          ))}
        </div>
        <input type="search" aria-label="Search events" placeholder="Search by name, department or club" value={query} onChange={(e) => set('q', e.target.value)} />
      </div>
      {error ? <Problem error={error} retry={reload} /> : !shown ? <Loading /> : shown.length === 0 ? (
        <p className="empty">No event matches “{query}”. Try a shorter word, or a department such as ECE.</p>
      ) : (
        <ul className="grid">
          {shown.map((e) => (
            <li key={e.slug}>
              <Link to={`/events/${e.slug}`}><Label event={e} foot={feeText(e)} /></Link>
              <p className="grid-info">
                {e.tagline && <span>{e.tagline}</span>}
                <span className="muted">{teamSize(e)}{e.status === 'open' && e.seatsLeft === 0 ? ', full' : e.status === 'open' && e.seatsLeft <= 20 ? `, ${e.seatsLeft} seats left` : ''}</span>
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
