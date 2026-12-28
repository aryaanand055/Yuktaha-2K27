import { Link } from 'react-router';
import { feeText, rupees, teamSize } from '../api.js';
import { Fan } from '../Fan.jsx';
import { useLoad, useTitle } from '../hooks.jsx';
import { Label } from '../Label.jsx';
import { kinds, season } from '../season.js';
import { Loading, Problem } from '../ui.jsx';

const faqs = [
  ['Who can take part?', 'Students from any college or university, unless an event says otherwise.'],
  ['Can I enter more than one event?', 'Yes, as long as their timings do not clash.'],
  ['What do I bring?', 'Your college ID, which is mandatory, and the pass from your Yuktaha account. Each event page lists anything else.'],
  ['Will I get a certificate?', 'Yes. Every participant gets a certificate, and winners also get prizes.'],
];

export default function Home() {
  useTitle();
  const { data, error, reload } = useLoad('/events');
  const of = (kind) => data?.events.filter((e) => e.kind === kind) ?? [];
  return (
    <>
      <section className="hero">
        <Fan />
        <div className="hero-text">
          <h1><span>Yuktaha</span>{' '}<span className="hero-year">2K27</span></h1>
          <p className="hero-about">The national-level technical symposium of PSG Institute of Technology and Applied Research, Coimbatore.</p>
          <p className="hero-date">{season.dates ?? 'Dates to be announced'}</p>
          <Link className="button yellow" to="/events">See all events</Link>
        </div>
      </section>

      {error ? <div className="wrap"><Problem error={error} retry={reload} /></div> : !data ? <Loading /> : (
        <>
          <section className="wrap flagships">
            <h2>Flagship events</h2>
            <ul>
              {of('flagship').map((e) => (
                <li key={e.slug}>
                  <Link to={`/events/${e.slug}`}><Label event={e} foot={teamSize(e)} /></Link>
                  <div>
                    <h3><Link to={`/events/${e.slug}`}>{e.title}</Link></h3>
                    <p>{e.summary}</p>
                    <p className="facts">{e.prizes[0] && <span>{e.prizes[0].place} {rupees(e.prizes[0].amount)}</span>}<span>Entry {feeText(e).toLowerCase()}</span></p>
                  </div>
                </li>
              ))}
            </ul>
          </section>

          {['technical', 'non-technical', 'workshop'].map((kind) => (
            <section className={`shelf ${kind}`} key={kind} aria-labelledby={`shelf-${kind}`}>
              <div className="wrap shelf-head">
                <h2 id={`shelf-${kind}`}>{kinds[kind].plural}</h2>
                <Link to={`/events?kind=${kind}`}>See all {of(kind).length}</Link>
              </div>
              <ul className="shelf-row" tabIndex="0" aria-label={kinds[kind].plural}>
                {of(kind).slice(0, 8).map((e) => (
                  <li key={e.slug}><Link to={`/events/${e.slug}`}><Label event={e} foot={feeText(e)} /></Link></li>
                ))}
              </ul>
            </section>
          ))}
        </>
      )}

      <section className="wrap how">
        <h2>How to enter</h2>
        <ol>
          <li><h3>Make an account</h3><p>Use your own phone number. Payments are matched to it.</p></li>
          <li><h3>Register your team</h3><p>The team leader registers everyone. Your seats are held while you pay.</p></li>
          <li><h3>Pay on the PSG portal</h3><p>Use the same phone number there, then come back and check your payment.</p></li>
          <li><h3>Show your pass</h3><p>Your account has a QR pass. Bring it with your college ID.</p></li>
        </ol>
      </section>

      <section className="wrap faq">
        <h2>Questions</h2>
        <div>
          {faqs.map(([q, a]) => <details key={q}><summary>{q}</summary><p>{a}</p></details>)}
        </div>
      </section>
    </>
  );
}
