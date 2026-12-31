import { useState } from 'react';
import { Link } from 'react-router';
import { api, post } from './api.js';
import { useAction, useLoad } from './hooks.jsx';
import { Field, formData, Loading, Problem } from './ui.jsx';

const count = (n) => n.toLocaleString('en-IN');
const people = (n) => `${count(n)} ${n === 1 ? 'person' : 'people'}`;

const Scroll = ({ label, children }) => <div className="table-scroll" tabIndex="0" role="region" aria-label={label}><table>{children}</table></div>;

export function Checks() {
  const { data: d, error, reload } = useLoad('/staff/admin/checks');
  const { busy, error: failed, run } = useAction();
  const [said, setSaid] = useState(null);
  if (!d) return error ? <Problem error={error} retry={reload} /> : <Loading />;
  const bad = d.checks.filter((c) => !c.ok);
  const fixSeats = () => run(async () => {
    const { repaired } = await post('/staff/admin/checks/fix-seats');
    setSaid(repaired ? `Seat counts corrected for ${repaired} ${repaired === 1 ? 'event' : 'events'}.` : 'Someone registered in the last two minutes, so nothing was changed. Try again shortly.');
    await reload();
  });
  const testMail = () => run(async () => {
    const { to, count: n } = await post('/staff/admin/test-emails');
    setSaid(`${n} test emails are on their way to ${to}. If they do not arrive, look here again in a few minutes.`);
  });
  const uneven = d.events.filter((e) => e.confirmed || e.unpaid || e.payments || e.receipts || e.byHand);
  return (
    <>
      <p>{bad.length ? `${bad.length} of ${d.checks.length} checks found something.` : 'Every check passed.'} {d.issues > 0 && <Link to="/admin/problems">{d.issues === 1 ? '1 payment problem is' : `${count(d.issues)} payment problems are`} open</Link>}</p>
      <div className="actions">
        <button className="button quiet" disabled={busy} onClick={() => run(reload)}>Check again</button>
        <button className="button quiet" disabled={busy} onClick={testMail}>Send me every email as a test</button>
      </div>
      {said && <p className="note" role="status">{said}</p>}
      <Problem error={failed} />
      <ul className="checks">
        {[...bad, ...d.checks.filter((c) => c.ok)].map((c) => (
          <li key={c.id} className={c.ok ? 'ok' : 'bad'}>
            {c.ok ? <p><strong>{c.title}</strong> <span className="yes">Yes</span></p> : (
              <details open={c.total <= 5}>
                <summary><strong>{c.title}</strong> <span className="wait">No, {count(c.total)} to look at</span></summary>
                <p>{c.help}</p>
                {c.id === 'seats' && <button className="button quiet" disabled={busy} onClick={fixSeats}>Fix seat counts</button>}
                <ul>{c.items.map((i, n) => <li key={n}>{i.q ? <Link to={`/admin/registrations?q=${i.q}`}>{i.text}</Link> : i.text}</li>)}</ul>
                {c.total > c.items.length && <p>And {count(c.total - c.items.length)} more.</p>}
              </details>
            )}
          </li>
        ))}
      </ul>
      <section>
        <h2>Registered and paid, by event</h2>
        <p>Portal payments here should equal the receipts in the portal’s report. Each is counted under the event it was paid for, even if the team has changed event since. {d.receipts === 0 && <>No report has been imported yet. <Link to="/admin/payments">Import one</Link></>}</p>
        {uneven.length === 0 ? <p>No teams have registered yet.</p> : (
          <Scroll label="Registered and paid">
            <thead><tr><th>Event</th><th className="num">Paid or free teams</th><th className="num">Unpaid teams</th><th className="num">Portal payments here</th><th className="num">Receipts in the report</th><th className="num">Recorded by hand</th><th>Changed event after paying</th></tr></thead>
            <tbody>
              {uneven.toSorted((a, b) => Math.abs(b.amount - b.receiptAmount) - Math.abs(a.amount - a.receiptAmount)).map((e) => (
                <tr key={e.slug}>
                  <td><Link to={`/admin/registrations?event=${e.slug}`}>{e.title}</Link></td>
                  <td className="num">{count(e.confirmed)}</td><td className="num">{count(e.unpaid)}</td><td className="num">{count(e.payments)}<br /><small>₹{count(e.amount)}</small></td>
                  <td className="num">{count(e.receipts)}<br /><small>₹{count(e.receiptAmount)}</small>{d.receipts > 0 && (e.receipts !== e.payments ? <><br /><small className="wait">{count(Math.abs(e.receipts - e.payments))} {e.receipts > e.payments ? 'more' : 'fewer'}</small></> : e.receiptAmount !== e.amount && <><br /><small className="wait">₹{count(Math.abs(e.receiptAmount - e.amount))} {e.receiptAmount > e.amount ? 'more' : 'less'}</small></>)}</td>
                  <td className="num">{count(e.byHand)}</td><td>{[e.movedOut && `${count(e.movedOut)} left`, e.movedIn && `${count(e.movedIn)} joined`].filter(Boolean).join(', ')}</td>
                </tr>
              ))}
            </tbody>
          </Scroll>
        )}
      </section>
    </>
  );
}

export function Colleges() {
  const { data: d, error, reload } = useLoad('/staff/admin/colleges');
  const { busy, error: failed, run } = useAction();
  const [chosen, setChosen] = useState([]);
  const [find, setFind] = useState('');
  if (!d) return error ? <Problem error={error} retry={reload} /> : <Loading />;
  const toggle = (name) => setChosen((c) => (c.includes(name) ? c.filter((x) => x !== name) : [...c, name]));
  const merge = (e) => {
    const { name } = formData(e);
    run(async () => {
      await post('/staff/admin/colleges/merge', { names: chosen, name });
      setChosen([]);
      await reload();
    });
  };
  const rows = d.rows.filter((r) => chosen.includes(r.name) || [r.name, ...r.spellings].some((s) => s.toLowerCase().includes(find.trim().toLowerCase())));
  // Leave out columns that are empty for everyone.
  const shown = d.columns.map((name, i) => ({ name, i })).filter(({ i }) => d.total.counts[i]);
  return (
    <>
      <p>{people(d.total.people)} from {count(d.rows.length)} {d.rows.length === 1 ? 'college' : 'colleges'}, counting only teams that have paid or entered free events. Someone in two events counts in both columns, but once under People.</p>
      <div className="actions">
        <a className="button quiet" href="/api/staff/admin/colleges.csv" download>Download this table</a>
        <a className="button quiet" href="/api/staff/admin/colleges-by-event.csv" download>Download event by event</a>
      </div>
      {d.rows.length > 0 && (
        <>
          <p>If a college is listed under two names, tick both and merge them. Capital letters and dots are already ignored.</p>
          <div className="admin-filters"><input type="search" aria-label="Find a college" placeholder="Find a college" value={find} onChange={(e) => setFind(e.target.value)} /></div>
          {chosen.length > 0 && (
            <form className="merge" key={chosen[0]} onSubmit={merge}>
              <Field label={chosen.length === 1 ? 'Rename this college to' : `Merge these ${chosen.length} under the name`} name="name" required maxLength="160" defaultValue={chosen.toSorted((a, b) => b.length - a.length)[0]} error={failed} />
              <button className="button" disabled={busy}>{chosen.length === 1 ? 'Rename' : 'Merge'}</button>
              <button type="button" className="link" onClick={() => setChosen([])}>Clear the ticks</button>
            </form>
          )}
          {failed && !failed.field && <Problem error={failed} />}
          <Scroll label="People by college">
            <thead><tr><th>College</th><th className="num">People</th>{shown.map((c) => <th key={c.i} className="num">{c.name}</th>)}</tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.name}>
                  <td><label className="tick"><input type="checkbox" checked={chosen.includes(r.name)} onChange={() => toggle(r.name)} /> {r.name}</label>{r.spellings.length > 1 && <small>Also typed as {r.spellings.filter((s) => s !== r.name).slice(0, 4).join(', ')}</small>}</td>
                  <td className="num"><strong>{count(r.people)}</strong></td>{shown.map((c) => <td key={c.i} className="num">{r.counts[c.i] ? count(r.counts[c.i]) : ''}</td>)}
                </tr>
              ))}
              <tr><th scope="row">Total</th><td className="num"><strong>{count(d.total.people)}</strong></td>{shown.map((c) => <td key={c.i} className="num"><strong>{count(d.total.counts[c.i])}</strong></td>)}</tr>
            </tbody>
          </Scroll>
        </>
      )}
    </>
  );
}

// Accepts what the portal's API returns, or one "ID, name" on each line.
export function readEntries(text) {
  let list;
  try {
    const data = JSON.parse(text);
    list = (Array.isArray(data) ? data : data.data ?? data.result ?? []).map((e) => ({ id: Number(e.Participant_ID ?? e.id), name: String(e.Participant_Name ?? e.name ?? '').trim() }));
  } catch {
    list = text.split('\n').map((l) => l.trim().match(/^(\d+)\s*[,;:\t-]?\s*(.+)$/)).filter(Boolean).map(([, id, name]) => ({ id: Number(id), name: name.trim() }));
  }
  const good = list.filter((e) => Number.isInteger(e.id) && e.id > 0 && e.name);
  if (!good.length) throw new Error('No events were found in that text. Paste the portal’s list, or one “ID, name” on each line.');
  return good;
}

export function PortalIds() {
  const { data: d, error, reload } = useLoad('/staff/admin/payment-ids');
  const { busy, error: failed, run } = useAction();
  const [edits, setEdits] = useState({});
  const [saved, setSaved] = useState(null);
  if (!d) return error ? <Problem error={error} retry={reload} /> : <Loading />;
  const key = (r) => `${r.slug}:${r.stage}`;
  const value = (r) => edits[key(r)] ?? String(r.paymentId ?? '');
  const put = (r, v) => { setSaved(null); setEdits((e) => ({ ...e, [key(r)]: v })); };
  const changed = d.rows.filter((r) => value(r) !== String(r.paymentId ?? ''));
  const exact = d.rows.filter((r) => r.suggestion?.exact && value(r) !== String(r.suggestion.id));
  const load = (e) => {
    const form = e.currentTarget;
    const { list } = formData(e);
    run(async () => {
      const entries = readEntries(list);
      await post('/staff/admin/portal-entries', { entries });
      form.reset();
      setSaved(`${entries.length} portal events imported.`);
      await reload();
    });
  };
  const save = () => run(async () => {
    await post('/staff/admin/payment-ids', { set: changed.map((r) => ({ slug: r.slug, stage: r.stage, paymentId: value(r) ? Number(value(r)) : null })) });
    setEdits({});
    setSaved('Portal IDs saved.');
    await reload();
  });
  const nameFor = (id) => d.entries.find((e) => String(e.id) === id)?.name;
  return (
    <>
      <p>The portal gives each event and workshop its own ID. Payments are found by this ID, so a wrong one sends money to the wrong event.</p>
      <details className="settings" open={!d.imported}>
        <summary>{d.imported ? `Import a newer list from the portal (${d.imported} events now)` : 'Import the portal’s event list'}</summary>
        <form onSubmit={load}>
          <label className="field"><span>The portal’s list</span><textarea name="list" rows="6" required placeholder={'16, Workshop on - Python\n17, Robo Soccer'} /><small>Paste the list the portal gives, or one “ID, name” on each line.</small></label>
          <button className="button" disabled={busy}>Import list</button>
        </form>
      </details>
      <div className="actions">
        {exact.length > 0 && <button className="button quiet" onClick={() => { setSaved(null); setEdits((e) => ({ ...e, ...Object.fromEntries(exact.map((r) => [key(r), String(r.suggestion.id)])) })); }}>Fill in {exact.length} exact {exact.length === 1 ? 'match' : 'matches'}</button>}
        <button className="button" disabled={busy || !changed.length} onClick={save}>{changed.length ? `Save ${changed.length} ${changed.length === 1 ? 'change' : 'changes'}` : 'No changes to save'}</button>
        {saved && <span role="status">{saved}</span>}
      </div>
      <Problem error={failed} />
      <Scroll label="Portal IDs">
        <thead><tr><th>Event</th><th>Portal ID</th><th>Name on the portal</th><th>To check</th></tr></thead>
        <tbody>
          {d.rows.map((r) => (
            <tr key={key(r)}>
              <td>{r.title}{r.stageName && <><br /><small>{r.stageName}</small></>}</td>
              <td><input className="id-box" type="number" min="1" aria-label={`Portal ID for ${r.title}${r.stageName ? `, ${r.stageName}` : ''}`} value={value(r)} onChange={(e) => put(r, e.target.value)} /></td>
              <td>{nameFor(value(r)) ?? ''}</td>
              <td>{value(r) === String(r.paymentId ?? '') && r.problem}{r.suggestion && value(r) !== String(r.suggestion.id) && <> <button className="link" onClick={() => put(r, String(r.suggestion.id))}>Use {r.suggestion.id}, “{r.suggestion.name}”</button></>}</td>
            </tr>
          ))}
        </tbody>
      </Scroll>
      {d.unused.length > 0 && (
        <details className="settings"><summary>{d.unused.length} portal {d.unused.length === 1 ? 'entry is' : 'entries are'} not used by any event here</summary><ul>{d.unused.map((e) => <li key={e.id}>{e.id}, {e.name}</li>)}</ul></details>
      )}
    </>
  );
}

// For a payment that has no team: every way to settle it.
export function PlacePayment({ issue, reload }) {
  const { busy, error, run } = useAction();
  const [said, setSaid] = useState(null);
  const place = (question, registration) => window.confirm(question) && run(async () => {
    await post('/staff/admin/issues/place', { id: issue._id, registration });
    await reload();
  });
  const email = () => window.confirm(`Email ${issue.email} and ask them to finish registering?`) && run(async () => {
    const { to } = await post('/staff/admin/issues/email', { id: issue._id });
    setSaid(`Sent to ${to}`);
  });
  return (
    <>
      {issue.teams?.map((t) => (
        <button key={t.id} className="link" disabled={busy} onClick={() => place(`Use this payment for ${t.name} in ${t.event}, instead of the event it was made for?`, t.id)}>Use it for {t.event}</button>
      ))}
      {issue.person && issue.canRegister && <button className="link" disabled={busy} onClick={() => place(`Register ${issue.person.name} (${issue.person.email}) in the event they paid for? They get a place even if it is full.`)}>Register them where they paid</button>}
      {!issue.person && issue.email && issue.canRegister && <button className="link" disabled={busy} onClick={email}>Email them to register</button>}
      {said && <span role="status">{said}</span>}
      <Problem error={error} />
    </>
  );
}

const at = (iso) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
export function Errors() {
  const { data: d, error, reload } = useLoad('/staff/admin/faults');
  const { busy, error: failed, run } = useAction();
  if (!d) return error ? <Problem error={error} retry={reload} /> : <Loading />;
  const close = (id) => (e) => {
    const { cause, fix } = formData(e);
    run(async () => { await post('/staff/admin/faults/close', { id, cause, fix }); await reload(); });
  };
  return (
    <>
      <p>Errors in the site itself, on the server and in people’s browsers. Each is recorded by itself, without personal details. Close it with what caused it and how it was fixed. If it happens again, it opens again.</p>
      <div className="actions"><a className="button quiet" href="/api/staff/admin/problem-log.csv" download>Download the full problem log</a></div>
      <Problem error={failed} />
      {d.open.length === 0 && <p>No open errors.</p>}
      <ul className="checks">
        {d.open.map((f) => (
          <li key={f._id} className="bad">
            <details>
              <summary><strong>{f.message}</strong> <span className="wait">{f.count === 1 ? 'Once' : `${count(f.count)} times`}</span></summary>
              <p>{f.where}. First seen {at(f.firstAt)}, last {at(f.lastAt)}.</p>
              {f.history.map((h) => <p key={h.closedAt} className="note">It came back after being closed on {at(h.closedAt)}. Cause: {h.cause} Fix: {h.fix}</p>)}
              {f.stack && <pre>{f.stack}</pre>}
              <form className="role-form" onSubmit={close(f._id)}>
                <label className="field"><span>What caused it</span><textarea name="cause" rows="2" required minLength="3" maxLength="1000" /></label>
                <label className="field"><span>How it was fixed</span><textarea name="fix" rows="2" required minLength="3" maxLength="1000" /></label>
                <button className="button" disabled={busy}>Close this error</button>
              </form>
            </details>
          </li>
        ))}
      </ul>
      {d.closed.length > 0 && (
        <section>
          <h2>Closed</h2>
          <Scroll label="Closed errors">
            <thead><tr><th>Error</th><th>Cause</th><th>Fix</th><th>Closed</th></tr></thead>
            <tbody>{d.closed.map((f) => <tr key={f._id}><td>{f.message}<br /><small>{f.where}</small></td><td>{f.cause}</td><td>{f.fix}</td><td>{at(f.closedAt)}<br /><small>{f.closedBy}</small></td></tr>)}</tbody>
          </Scroll>
        </section>
      )}
    </>
  );
}

const heres = { confirmed: 'yes', 'not confirmed yet': 'wait', 'not registered': 'wait', 'no event uses this ID': 'wait' };
export function PortalLookup({ id }) {
  const { busy, error, run } = useAction();
  const [found, setFound] = useState(null);
  const look = () => run(async () => {
    setFound(await api(`/staff/admin/people/${id}/portal`));
  });
  return (
    <>
      {found ? (
        <ul className="plain-list">
          {found.entries.length === 0 && <li>The portal shows no payments from this phone number.</li>}
          {found.entries.map((e) => <li key={`${e.id}${e.state}`}>{e.name}: {e.state === 'paid' ? 'paid' : 'payment still processing'}, <span className={heres[e.here]}>{e.here}{e.usedFor && ` in ${e.usedFor}`}</span></li>)}
        </ul>
      ) : <button className="link" disabled={busy} onClick={look}>{busy ? 'Asking…' : 'Check payments'}</button>}
      <Problem error={error} />
    </>
  );
}

export function Coordinators({ onDone }) {
  const { data: d, error, reload } = useLoad('/staff/admin/coordinators');
  const { busy, error: failed, run } = useAction();
  const [ticks, setTicks] = useState([]);
  if (!d) return error ? <Problem error={error} retry={reload} /> : <Loading />;
  const waiting = d.events.flatMap((e) => e.contacts.filter((c) => c.account && !c.has).map((c) => ({ ...c, slug: e.slug, title: e.title, key: `${e.slug} ${c.account.email}` })));
  const without = d.events.filter((e) => !e.coordinators.length);
  const missing = d.events.flatMap((e) => e.contacts.filter((c) => !c.account).map((c) => `${c.name} (${e.title})`));
  const add = () => run(async () => {
    await post('/staff/admin/coordinators', { set: waiting.filter((w) => ticks.includes(w.key)).map((w) => ({ slug: w.slug, email: w.account.email })) });
    setTicks([]);
    await Promise.all([reload(), onDone()]);
  });
  return (
    <section>
      <h2>Make event contacts coordinators</h2>
      <p>{without.length ? `${without.length} of ${d.events.length} events have no coordinator.` : 'Every event has a coordinator.'} People listed as an event’s contact appear here once they have an account with the same phone number.</p>
      {waiting.length > 0 && (
        <>
          <p className="note">Phone numbers are not verified. Check that the name and email are the person you expect before you tick them, because coordinators can see participants’ details.</p>
          <ul className="plain-list">
            {waiting.map((w) => (
              <li key={w.key}><label className="tick"><input type="checkbox" checked={ticks.includes(w.key)} onChange={() => setTicks((t) => (t.includes(w.key) ? t.filter((k) => k !== w.key) : [...t, w.key]))} /> {w.title}: contact {w.name}, account {w.account.name} ({w.account.email})</label></li>
            ))}
          </ul>
          <button className="button" disabled={busy || !ticks.length} onClick={add}>{ticks.length ? `Give access to ${ticks.length}` : 'Tick the people to add'}</button>
        </>
      )}
      {missing.length > 0 && <p>Still to create an account: {missing.slice(0, 20).join(', ')}{missing.length > 20 && ` and ${missing.length - 20} more`}.</p>}
      <Problem error={failed} />
    </section>
  );
}
