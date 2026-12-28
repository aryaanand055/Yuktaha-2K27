import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { api, post } from '../api.js';
import { useAction, useLoad, useSession, useTitle } from '../hooks.jsx';
import { Field, formData, Loading, Problem } from '../ui.jsx';

function Settings({ event, reload }) {
  const { busy, error, run } = useAction();
  const [saved, setSaved] = useState(false);
  const submit = (e) => {
    const f = formData(e);
    setSaved(false);
    run(async () => {
      await api(`/staff/events/${event.slug}`, {
        method: 'PATCH',
        body: {
          status: f.status, date: f.date, time: f.time, venue: f.venue, capacity: Number(f.capacity),
          stages: event.stages.map((s, i) => ({ name: s.name, feeUnit: f[`unit${i}`], fee: Number(f[`fee${i}`]), paymentId: f[`pay${i}`] ? Number(f[`pay${i}`]) : null })),
        },
      });
      await reload();
      setSaved(true);
    });
  };
  return (
    <details className="settings">
      <summary>Event settings</summary>
      <form onSubmit={submit}>
        <div className="two">
          <label className="field"><span>Registration</span>
            <select name="status" defaultValue={event.status}><option value="announced">Not open yet</option><option value="open">Open</option><option value="closed">Closed</option></select>
          </label>
          <Field label="Seats, counted in people" name="capacity" type="number" min="1" required defaultValue={event.capacity} error={error} />
          <Field label="Date" name="date" defaultValue={event.date} error={error} />
          <Field label="Time" name="time" defaultValue={event.time} error={error} />
          <Field label="Venue" name="venue" defaultValue={event.venue} error={error} />
        </div>
        {event.stages.map((s, i) => (
          <fieldset key={s.name}>
            <legend>{s.name}</legend>
            <div className="three">
              <Field label="Fee in rupees" name={`fee${i}`} type="number" min="0" required defaultValue={s.fee} />
              <label className="field"><span>Charged</span><select name={`unit${i}`} defaultValue={s.feeUnit}><option value="team">Per team</option><option value="person">Per person</option></select></label>
              <Field label="Payment portal ID" name={`pay${i}`} type="number" min="1" defaultValue={s.paymentId ?? ''} hint="The Participant ID for this entry on the PSG portal." />
            </div>
          </fieldset>
        ))}
        {error && !error.field && <Problem error={error} />}
        <button className="button" disabled={busy}>Save settings</button> {saved && <span role="status">Settings saved</span>}
      </form>
    </details>
  );
}

function TeamRow({ reg, admin, reload }) {
  const { busy, error, run } = useAction();
  const act = (question, fn) => window.confirm(question) && run(async () => { await fn(); await reload(); });
  const offline = () => {
    const note = window.prompt('How was this paid? For example: cash at desk 2, receipt 118.');
    if (note) run(async () => { await post(`/staff/registrations/${reg.id}/confirm-offline`, { note }); await reload(); });
  };
  const remove = () => {
    const reason = window.prompt(`Remove ${reg.teamName || reg.members[0].name} and free their seats? Give the reason, which is kept on record.`);
    if (reason) run(async () => { await post(`/staff/registrations/${reg.id}/cancel`, { reason }); await reload(); });
  };
  return (
    <tr>
      <td><strong>{reg.teamName || reg.members[0].name}</strong><br />{reg.stageName}</td>
      <td>{reg.members.map((m) => <div key={m.email}>{m.name}, {m.college}, <a href={`tel:+91${m.phone}`}>{m.phone}</a>{m.checkedInAt && ' (checked in)'}</div>)}</td>
      <td>{reg.status === 'confirmed' ? 'Confirmed' : 'Unpaid'}</td>
      <td>
        {reg.canAdvance && <button className="link" disabled={busy} onClick={() => act(`Move ${reg.teamName || reg.members[0].name} to the next round and email them?`, () => post(`/staff/registrations/${reg.id}/advance`))}>Qualify for next round</button>}
        {admin && reg.status === 'pending' && <button className="link" disabled={busy} onClick={offline}>Record a payment</button>}
        {(admin || reg.status === 'pending') && <button className="link" disabled={busy} onClick={remove}>Remove team</button>}
        <Problem error={error} />
      </td>
    </tr>
  );
}

export default function StaffEvent() {
  const { slug } = useParams();
  const { user } = useSession();
  const events = useLoad('/staff/events');
  const teams = useLoad(`/staff/events/${encodeURIComponent(slug)}/registrations`);
  const event = events.data?.events.find((e) => e.slug === slug);
  useTitle(event?.title);
  const error = events.error ?? teams.error;
  const reload = () => Promise.all([events.reload(), teams.reload()]);
  if (error) return <div className="wrap"><Problem error={error} retry={reload} /></div>;
  if (!event || !teams.data) return <Loading />;
  const list = teams.data.registrations;
  return (
    <div className="wrap staff">
      <p><Link to="/staff">All your events</Link></p>
      <h1>{event.title}</h1>
      <p>{event.confirmed} paid, {event.pending} unpaid, {event.seatsTaken} of {event.capacity} seats taken.</p>
      <div className="actions">
        <Link className="button" to={`/staff/check-in/${slug}`}>Check people in</Link>
        <a className="button quiet" href={`/api/staff/events/${slug}/registrations.csv`} download>Download spreadsheet</a>
      </div>
      {user.role === 'admin' && <Settings event={event} reload={events.reload} />}
      {list.length === 0 ? <p>No teams have registered yet.</p> : (
        <div className="table-scroll" tabIndex="0" role="region" aria-label="Teams">
          <table>
            <thead><tr><th>Team</th><th>Members</th><th>Payment</th><th /></tr></thead>
            <tbody>{list.map((r) => <TeamRow key={r.id} reg={r} admin={user.role === 'admin'} reload={reload} />)}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}
