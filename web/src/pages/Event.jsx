import { Link, useParams } from 'react-router';
import { feeText, rupees, teamSize } from '../api.js';
import { useLoad, useTitle } from '../hooks.jsx';
import { Label } from '../Label.jsx';
import { season } from '../season.js';
import { Loading, Problem } from '../ui.jsx';
import NotFound from './NotFound.jsx';

const List = ({ title, items }) =>
  items?.length > 0 && <section><h2>{title}</h2><ul className="plain-list">{items.map((t) => <li key={t}>{t}</li>)}</ul></section>;

export default function Event() {
  const { slug } = useParams();
  const { data, error, reload } = useLoad(`/events/${encodeURIComponent(slug)}`);
  const e = data?.event;
  useTitle(e?.title);
  if (error?.status === 404) return <NotFound />;
  if (error) return <div className="wrap"><Problem error={error} retry={reload} /></div>;
  if (!e) return <Loading />;

  const full = e.seatsLeft < e.teamMin;
  return (
    <div className="wrap event">
      <aside>
        <Label event={e} foot={teamSize(e)} />
        <dl className="spec">
          {e.stages.map((s) => <div key={s.name}><dt>{e.stages.length > 1 ? `${s.name} entry` : 'Entry'}</dt><dd>{feeText(s)}</dd></div>)}
          {e.prizes.map((p) => <div key={p.place}><dt>{p.place}</dt><dd>{rupees(p.amount)}</dd></div>)}
          <div><dt>When</dt><dd>{[e.date, e.time].filter(Boolean).join(', ') || 'To be announced'}</dd></div>
          <div><dt>Where</dt><dd>{e.venue || 'To be announced'}</dd></div>
          {e.stages.length > 1 && e.stages.filter((s) => s.date || s.venue).map((s) => <div key={s.name}><dt>{s.name}</dt><dd>{[s.date, s.time, s.venue].filter(Boolean).join(', ')}</dd></div>)}
        </dl>
        {e.status === 'open' && !full && <Link className="button wide" to={`/events/${e.slug}/register`}>{e.teamMax > 1 ? 'Register a team' : 'Register'}</Link>}
        {e.status === 'open' && <p className="muted">{full ? 'Every seat is taken. Seats free up when unpaid teams drop out, so check again later.' : `${e.seatsLeft} seats left`}</p>}
        {e.status === 'announced' && <p className="stamp">Registration has not opened yet</p>}
        {e.status === 'closed' && <p className="stamp">Registration is closed</p>}
      </aside>
      <article>
        <h1>{e.title}</h1>
        {e.tagline && <p className="tagline">{e.tagline}</p>}
        <p className="lead">{e.summary}</p>
        {season.lineupNote && e.status === 'announced' && <p className="note">These are last season’s details and may change for 2K27.</p>}
        <div className="description">{e.description}</div>
        {e.rounds?.length > 0 && (
          <section>
            <h2>Rounds</h2>
            {e.rounds.map((r, i) => (
              <div className="round" key={i}>
                {r.title && <h3>{r.title}</h3>}
                {r.points.length > 0 && <ul className="plain-list">{r.points.map((p, j) => <li key={j}>{p}</li>)}</ul>}
              </div>
            ))}
          </section>
        )}
        <List title="Before you come" items={e.prerequisites} />
        <List title="Bring" items={e.bring} />
        <List title="Rules" items={e.rules} />
        {e.contacts?.length > 0 && (
          <section><h2>Coordinators</h2><ul className="plain-list">{e.contacts.map((c) => <li key={c.phone}>{c.name}, <a href={`tel:+91${c.phone}`}>{c.phone}</a></li>)}</ul></section>
        )}
      </article>
    </div>
  );
}
