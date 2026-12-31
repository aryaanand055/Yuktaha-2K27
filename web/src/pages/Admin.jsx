import { useState } from 'react';
import { Link, NavLink, useParams, useSearchParams } from 'react-router';
import { post, rupees } from '../api.js';
import { useAction, useLoad, useTitle } from '../hooks.jsx';
import { Checks, Colleges, Errors, PlacePayment, PortalIds, PortalLookup } from '../AdminTools.jsx';
import { formData, Loading, Problem } from '../ui.jsx';
import NotFound from './NotFound.jsx';
import { Members, TeamActions, teamStatus } from './StaffEvent.jsx';

const money = (n) => (n ? rupees(n) : '₹0');
const count = (n) => n.toLocaleString('en-IN');
const when = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : 'Never');

const Table = ({ label, head, children }) => (
  <div className="table-scroll" tabIndex="0" role="region" aria-label={label}>
    <table><thead><tr>{head.map((h) => <th key={h} className={/^(Paid|Unpaid|Seats|Collected|Amount|People)$/.test(h) ? 'num' : undefined}>{h}</th>)}</tr></thead><tbody>{children}</tbody></table>
  </div>
);

// Filters live in the address, so a view can be bookmarked or sent to another admin.
function useList(path) {
  const [params, setParams] = useSearchParams();
  const list = useLoad(`/staff/admin/${path}?${params}`);
  const set = (changes) => setParams((old) => {
    const next = new URLSearchParams(old);
    if (!('page' in changes)) next.delete('page');
    for (const [k, v] of Object.entries(changes)) v ? next.set(k, v) : next.delete(k);
    return next;
  }, { replace: true });
  return { ...list, params, set };
}

function Search({ list, placeholder, children }) {
  return (
    <form className="admin-filters" key={list.params.get('q')} onSubmit={(e) => list.set({ q: formData(e).q.trim() })}>
      <input name="q" type="search" aria-label="Search" placeholder={placeholder} defaultValue={list.params.get('q') ?? ''} />
      <button className="button quiet">Search</button>
      {children}
    </form>
  );
}
const Pick = ({ list, name, label, options }) => (
  <select aria-label={label} value={list.params.get(name) ?? ''} onChange={(e) => list.set({ [name]: e.target.value })}>
    {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
  </select>
);
function EventPick({ list }) {
  const { data } = useLoad('/events');
  return <Pick list={list} name="event" label="Event" options={[['', 'All events'], ...(data?.events ?? []).map((e) => [e.slug, e.title])]} />;
}
const Pages = ({ list }) => list.data.pages > 1 && (
  <nav className="pages" aria-label="Pages">
    <button className="button quiet" disabled={list.data.page <= 1} onClick={() => list.set({ page: list.data.page - 1 })}>Previous</button>
    <span>Page {list.data.page} of {list.data.pages}</span>
    <button className="button quiet" disabled={list.data.page >= list.data.pages} onClick={() => list.set({ page: list.data.page + 1 })}>Next</button>
  </nav>
);
const Waiting = ({ list }) => (list.error ? <Problem error={list.error} retry={list.reload} /> : <Loading />);

const lastDays = Array.from({ length: 30 }, (_, i) => new Date(Date.now() - (29 - i) * 86400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }));
const dayName = (d) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

// One bar per day. The heading shows the total, or the day under the pointer or focus.
function Days({ title, data, format }) {
  const [at, setAt] = useState(null);
  const byDay = new Map(data);
  const values = lastDays.map((d) => byDay.get(d) ?? 0);
  const max = Math.max(...values, 1);
  return (
    <figure className="days">
      <figcaption>
        <h3>{title}</h3>
        <p aria-live="polite">{at === null ? `${format(values.reduce((a, b) => a + b, 0))} in the last 30 days` : `${dayName(lastDays[at])}: ${format(values[at])}`}</p>
      </figcaption>
      <div className="bars" onMouseLeave={() => setAt(null)}>
        {values.map((v, i) => (
          <button key={lastDays[i]} type="button" aria-label={`${dayName(lastDays[i])}: ${format(v)}`} onMouseEnter={() => setAt(i)} onFocus={() => setAt(i)} onBlur={() => setAt(null)} onClick={() => setAt(i)}>
            <span style={{ height: `${(v / max) * 100}%` }} />
          </button>
        ))}
      </div>
      <div className="axis"><span>{dayName(lastDays[0])}</span><span>{dayName(lastDays[29])}</span></div>
    </figure>
  );
}

function Overview() {
  const { data: d, error, reload } = useLoad('/staff/admin/overview');
  const { busy, error: failed, run } = useAction();
  const [asked, setAsked] = useState(false);
  if (!d) return <Waiting list={{ error, reload }} />;
  const checkAll = () => run(async () => {
    await post('/staff/admin/payments/check-all');
    setAsked(true);
  });
  const sweep = d.portal.lastSweep;
  return (
    <>
      {d.issues > 0 && <p className="note"><Link to="/admin/problems">{d.issues === 1 ? '1 payment problem needs' : `${count(d.issues)} payment problems need`} a decision</Link></p>}
      <dl className="tiles">
        <div><dt>Collected</dt><dd>{money(d.money.portal + d.money.offline)}</dd><dd>{money(d.money.portal)} on the portal, {money(d.money.offline)} recorded by hand</dd></div>
        <div><dt>Still to be paid</dt><dd>{money(d.money.expected)}</dd><dd>by {count(d.teams.pending)} unpaid {d.teams.pending === 1 ? 'team' : 'teams'}</dd></div>
        <div><dt>Paid or free teams</dt><dd>{count(d.teams.confirmed)}</dd><dd>{count(d.teams.expired)} released, {count(d.teams.cancelled)} cancelled</dd></div>
        <div><dt>Members approved</dt><dd>{count(d.members.approved)} of {count(d.members.places)}</dd><dd>{count(d.members.checkedIn)} checked in</dd></div>
        <div><dt>Accounts</dt><dd>{count(d.people)}</dd><dd>with a confirmed email</dd></div>
      </dl>
      <div className="charts">
        <Days title="Teams registered" data={d.days.registrations} format={(n) => `${count(n)} ${n === 1 ? 'team' : 'teams'}`} />
        <Days title="Money confirmed" data={d.days.money} format={money} />
      </div>
      <section>
        <h2>Payment checks</h2>
        {!d.portal.ready && <p className="note">Set EMS_EVENT_ID in the settings file to turn on payments.</p>}
        <dl className="spec">
          <div><dt>Unpaid teams last checked</dt><dd>{when(sweep?.at)}{sweep?.unreachable ? `, ${sweep.unreachable} could not be checked` : ''}</dd></div>
          <div><dt>Webhook</dt><dd>{d.portal.webhook ? `On. Last call: ${when(d.portal.lastHook)}` : 'Off'}</dd></div>
          <div><dt>Portal report last imported</dt><dd>{when(d.portal.lastReport)}</dd></div>
        </dl>
        <div className="actions"><button className="button quiet" disabled={busy} onClick={checkAll}>Check every payment now</button>{asked && <span role="status">Checking. Reload in a minute to see the result.</span>}</div>
        <Problem error={failed} />
      </section>
      <section>
        <h2>Events</h2>
        <p>Money is counted under the event it was paid for, as in the portal’s ledger, even if the team has changed event since.</p>
        <Table label="Events" head={['Event', 'Paid', 'Unpaid', 'Seats', 'Collected']}>
          {d.events.toSorted((a, b) => b.seatsTaken - a.seatsTaken).map((e) => (
            <tr key={e.slug}>
              <td><Link to={`/admin/registrations?event=${e.slug}`}>{e.title}</Link></td>
              <td className="num">{count(e.confirmed)}</td><td className="num">{count(e.pending)}</td>
              <td className="num"><span className="meter" aria-hidden="true"><span style={{ width: `${Math.min(100, (e.seatsTaken / e.capacity) * 100)}%` }} /></span>{count(e.seatsTaken)} of {count(e.capacity)}</td>
              <td className="num">{money(e.collected)}{e.movedOut > 0 && <><br /><small>{money(e.movedOut)} for teams now in other events</small></>}{e.movedIn > 0 && <><br /><small>and {money(e.movedIn)} paid under other events</small></>}</td>
            </tr>
          ))}
        </Table>
      </section>
      {d.colleges.length > 0 && (
        <section>
          <h2>Colleges with the most people</h2>
          <Table label="Colleges" head={['College', 'People']}>{d.colleges.map((c) => <tr key={c.name}><td>{c.name}</td><td className="num">{count(c.people)}</td></tr>)}</Table>
        </section>
      )}
    </>
  );
}

function Registrations() {
  const list = useList('registrations');
  return (
    <>
      <Search list={list} placeholder="Team, name, email, phone or college">
        <EventPick list={list} />
        <Pick list={list} name="status" label="Payment" options={[['', 'Paid or not'], ['confirmed', 'Paid or free'], ['pending', 'Unpaid'], ['expired', 'Seats released'], ['cancelled', 'Cancelled']]} />
        <Pick list={list} name="team" label="Approval" options={[['', 'Approved or not'], ['waiting', 'Waiting for members'], ['complete', 'Everyone approved']]} />
      </Search>
      {!list.data ? <Waiting list={list} /> : (
        <>
          <p>{count(list.data.total)} {list.data.total === 1 ? 'team' : 'teams'}. <a href={`/api/staff/admin/registrations.csv?${list.params}`} download>Download as a spreadsheet</a></p>
          <Table label="Registrations" head={['Team', 'Members', 'Payment', 'Actions']}>
            {list.data.rows.map((r) => (
              <tr key={r.id}>
                <td><strong>{r.teamName || r.members[0].name}</strong><br />{r.event?.title}{r.stageName && r.stageName !== 'Entry' && `, ${r.stageName}`}{r.note && <><br />{r.note}</>}<br /><small>{when(r.createdAt)}</small></td>
                <td><Members reg={r} reload={list.reload} />{r.declined.length > 0 && <small>Declined: {r.declined.join(', ')}</small>}</td>
                <td>{teamStatus(r)}<br />{rupees(r.fee)}</td>
                <td><TeamActions reg={r} admin reload={list.reload} /></td>
              </tr>
            ))}
          </Table>
          <Pages list={list} />
        </>
      )}
    </>
  );
}

function Report() {
  const { busy, error, run } = useAction();
  const [done, setDone] = useState(null);
  const choose = (e) => {
    const [file] = e.target.files;
    e.target.value = '';
    if (!file) return;
    setDone(null);
    run(async () => {
      const { readReport } = await import('../portalReport.js');
      const { rows, skipped } = await readReport(file);
      if (!rows.length) throw new Error('This report has no payments in it.');
      for (let i = 0; i < rows.length; i += 150) await post('/staff/admin/receipts', { rows: rows.slice(i, i + 150) });
      setDone({ ...(await post('/staff/admin/receipts/match')), skipped });
    });
  };
  return (
    <section className="report">
      <h2>Compare with the portal’s report</h2>
      <p>Download the payment report (Excel) from the PSG portal and choose it here. Every receipt is compared with the payments on this site, including the amount. You can import a newer report at any time.</p>
      <label className="button quiet">{busy ? 'Comparing…' : 'Choose the report'}<input type="file" accept=".xlsx" onChange={choose} disabled={busy} hidden /></label>
      {done && (
        <p role="status">
          Compared {count(done.receipts)} receipts: {count(done.matched)} matched. {done.problems ? <><Link to="/admin/problems">{count(done.problems)} to look at</Link>.</> : 'No problems found.'}
          {done.skipped.length > 0 && ` Skipped because the phone number or amount is missing: ${done.skipped.slice(0, 5).join(', ')}${done.skipped.length > 5 ? ` and ${done.skipped.length - 5} more` : ''}.`}
        </p>
      )}
      <Problem error={error} />
    </section>
  );
}

function Payments() {
  const list = useList('payments');
  return (
    <>
      <Report />
      <Search list={list} placeholder="Team, name, phone or receipt number">
        <EventPick list={list} />
        <Pick list={list} name="method" label="Method" options={[['', 'Any method'], ['ems', 'PSG portal'], ['offline', 'Recorded by hand']]} />
      </Search>
      {!list.data ? <Waiting list={list} /> : (
        <>
          <p>{count(list.data.total)} {list.data.total === 1 ? 'payment' : 'payments'}, {money(list.data.amount)}. <a href={`/api/staff/admin/payments.csv?${list.params}`} download>Download as a spreadsheet</a></p>
          <Table label="Payments" head={['Date', 'Paid for', 'Team', 'Amount', 'How']}>
            {list.data.rows.map((p) => (
              <tr key={p.id}>
                <td>{when(p.at)}</td><td>{p.event}{p.stageName !== 'Entry' && <><br />{p.stageName}</>}{p.nowIn && <><br /><small>Team now in {p.nowIn}</small></>}</td>
                <td>{p.teamName || p.leader}<br /><small>{p.leader}, {p.phone}{p.status === 'cancelled' && '. Team removed'}</small></td>
                <td className="num">{money(p.amount)}</td>
                <td>{p.method === 'ems' ? <>PSG portal{p.receipt && <><br /><small>Receipt {p.receipt}</small></>}</> : <>{{ cash: 'Cash', upi: 'UPI', bank: 'Bank transfer' }[p.how]}, {p.reference}<br /><small>{[p.note, `recorded by ${p.recordedBy}`].filter(Boolean).join(', ')}</small></>}</td>
              </tr>
            ))}
          </Table>
          <Pages list={list} />
        </>
      )}
    </>
  );
}

const problems = {
  blocked: 'Payment could not be used', payer: 'Paid by someone else', cancelled: 'Paid after cancelling', reversed: 'Payment reversed', webhook: 'Webhook not confirmed', refund: 'Refund to decide',
  'wrong-event': 'Paid for a different event', receipt: 'Unknown entry', short: 'Paid too little', duplicate: 'Paid twice', missing: 'Paid, not confirmed here', 'no-receipt': 'No receipt',
};
function Problems() {
  const list = useList('issues');
  const { error, run } = useAction();
  const close = (id) => {
    const note = window.prompt('What did you do about it? This is kept on record.');
    if (note) run(async () => { await post('/staff/admin/issues/resolve', { id, note }); await list.reload(); });
  };
  return (
    <>
      <p>Payments the site could not settle by itself. Nothing here is decided until you close it.</p>
      <div className="admin-filters"><Pick list={list} name="state" label="Show" options={[['', 'Open'], ['resolved', 'Closed']]} /></div>
      <Problem error={error} />
      {!list.data ? <Waiting list={list} /> : list.data.total === 0 ? <p>{list.params.get('state') ? 'Nothing has been closed yet.' : 'No open problems.'}</p> : (
        <>
          <Table label="Problems" head={['Problem', 'Details', 'Found', 'Actions']}>
            {list.data.rows.map((p) => (
              <tr key={p._id}>
                <td><strong>{problems[p.kind] ?? p.kind}</strong></td>
                <td>{p.message}{p.resolvedBy && <><br /><small>Closed by {p.resolvedBy}: {p.note}</small></>}</td>
                <td>{when(p.at)}</td>
                <td className="row-actions">{p.open && p.paymentId && <PlacePayment issue={p} reload={list.reload} />}{p.phone && <Link to={`/admin/registrations?q=${p.phone}`}>Find the team</Link>}{p.open && <button className="link" onClick={() => close(p._id)}>Close</button>}</td>
              </tr>
            ))}
          </Table>
          <Pages list={list} />
        </>
      )}
    </>
  );
}

function People() {
  const list = useList('people');
  return (
    <>
      <Search list={list} placeholder="Name, email, phone, college or Yuktaha ID" />
      {!list.data ? <Waiting list={list} /> : (
        <>
          <p>{count(list.data.total)} {list.data.total === 1 ? 'account' : 'accounts'}</p>
          <Table label="People" head={['Name', 'Contact', 'College', 'Events', 'On the portal', 'Joined']}>
            {list.data.rows.map((u) => (
              <tr key={u.yuktahaId}>
                <td><strong>{u.name}</strong><br /><small>{u.yuktahaId}{u.role !== 'user' && `, ${u.role}`}</small></td>
                <td>{u.email}<br /><a href={`tel:+91${u.phone}`}>{u.phone}</a>{!u.confirmed && <><br /><small className="wait">Email not confirmed</small></>}</td>
                <td>{u.college}</td><td>{u.events.join(', ')}</td><td>{u.confirmed && <PortalLookup id={u.yuktahaId} />}</td><td>{when(u.joined)}</td>
              </tr>
            ))}
          </Table>
          <Pages list={list} />
        </>
      )}
    </>
  );
}

const plain = (v) => (v && typeof v === 'object' ? Object.entries(v).map(([k, x]) => `${k}: ${x && typeof x === 'object' ? JSON.stringify(x) : x}`).join(', ') : '');
function Activity() {
  const list = useList('audit');
  return (
    <>
      <Search list={list} placeholder="Person, action or team" />
      {!list.data ? <Waiting list={list} /> : (
        <>
          <Table label="Activity" head={['When', 'Who', 'Action', 'Details']}>
            {list.data.rows.map((a) => <tr key={a._id}><td>{when(a.at)}</td><td>{a.actor}</td><td>{a.action}</td><td>{a.target}<br /><small>{plain(a.detail)}</small></td></tr>)}
          </Table>
          <Pages list={list} />
        </>
      )}
    </>
  );
}

const tabs = { overview: ['Overview', Overview], registrations: ['Registrations', Registrations], payments: ['Payments', Payments], problems: ['Problems', Problems], checks: ['Checks', Checks], errors: ['Errors', Errors], people: ['People', People], colleges: ['Colleges', Colleges], 'portal-ids': ['Portal IDs', PortalIds], activity: ['Activity', Activity] };

export default function Admin() {
  const { tab = 'overview' } = useParams();
  const [title, Tab] = tabs[tab] ?? [];
  useTitle(title ?? 'Admin');
  if (!Tab) return <NotFound />;
  return (
    <div className="wrap staff admin">
      <h1>{title}</h1>
      <nav className="admin-tabs" aria-label="Admin">
        {Object.entries(tabs).map(([key, [name]]) => <NavLink key={key} to={key === 'overview' ? '/admin' : `/admin/${key}`} end>{name}</NavLink>)}
        <Link to="/staff">Events and staff</Link>
      </nav>
      <Tab key={tab} />
    </div>
  );
}
