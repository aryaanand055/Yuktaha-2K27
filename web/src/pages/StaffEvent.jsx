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

export const teamStatus = (reg) => ({ confirmed: 'Paid', pending: 'Unpaid', expired: 'Seats released', cancelled: 'Cancelled' })[reg.status];

function RecordPayment({ reg, onDone }) {
  const { busy, error, run } = useAction();
  const submit = (e) => {
    const { how, reference, note } = formData(e);
    run(async () => {
      await post(`/staff/registrations/${reg.id}/confirm-offline`, { how, reference, note: note || undefined });
      await onDone();
    });
  };
  return (
    <details className="record">
      <summary>Record a payment</summary>
      <form onSubmit={submit}>
        <label className="field"><span>Paid by</span><select name="how"><option value="cash">Cash</option><option value="upi">UPI</option><option value="bank">Bank transfer</option></select></label>
        <Field label="Receipt or transaction number" name="reference" required maxLength="60" error={error} />
        <Field label="Note (optional)" name="note" maxLength="200" error={error} />
        {error && !error.field && <Problem error={error} />}
        <button className="button" disabled={busy}>Mark as paid</button>
      </form>
    </details>
  );
}

export function TeamActions({ reg, admin, reload }) {
  const { busy, error, run } = useAction();
  const [result, setResult] = useState(null);
  const name = reg.teamName || reg.members[0].name;
  const send = (path, body) => run(async () => {
    const answer = await post(`/staff/registrations/${reg.id}/${path}`, body);
    await reload();
    return answer;
  });
  const remove = () => {
    const reason = window.prompt(`Remove ${name} and free their seats? Give the reason, which is kept on record.`);
    if (reason) send('cancel', { reason });
  };
  const check = async () => {
    const answer = await send('check-payment');
    if (answer) setResult(answer.paid ? 'Paid' : 'The portal shows no payment yet.');
  };
  const active = reg.status === 'pending' || reg.status === 'confirmed';
  return (
    <div className="row-actions">
      {reg.canAdvance && <button className="link" disabled={busy} onClick={() => window.confirm(`Move ${name} to the next round and email them?`) && send('advance')}>Qualify for next round</button>}
      {(reg.status === 'pending' || reg.status === 'expired') && <button className="link" disabled={busy} onClick={check}>Check the portal</button>}
      {result && <span role="status">{result}</span>}
      {admin && reg.status === 'pending' && <RecordPayment reg={reg} onDone={reload} />}
      {active && (admin || reg.status === 'pending') && <button className="link" disabled={busy} onClick={remove}>Remove team</button>}
      <Problem error={error} />
    </div>
  );
}

export function Members({ reg, reload }) {
  const { error, run } = useAction();
  const takeOut = (m) => {
    const reason = window.prompt(`Take ${m.name} out of the team? Their leader can then add someone else. Give the reason, which is kept on record.`);
    if (reason) run(async () => { await post(`/staff/registrations/${reg.id}/members/remove`, { email: m.email, reason }); await reload(); });
  };
  const active = reg.status === 'pending' || reg.status === 'confirmed';
  return (
    <ul className="members">
      {reg.members.map((m, i) => (
        <li key={m.email}>
          {m.name}, {m.college}, <a href={`tel:+91${m.phone}`}>{m.phone}</a>
          <small className={m.approvedAt ? 'yes' : 'wait'}>{i === 0 ? 'Leader' : m.approvedAt ? 'Approved' : 'Waiting for approval'}{m.checkedInAt && ', checked in'}</small>
          {active && i > 0 && !m.checkedInAt && <button className="link small" onClick={() => takeOut(m)}>Take out</button>}
        </li>
      ))}
      {reg.size > reg.members.length && <li className="wait">{reg.size - reg.members.length} empty {reg.size - reg.members.length === 1 ? 'place' : 'places'}</li>}
      <Problem error={error} />
    </ul>
  );
}

function TeamRow({ reg, admin, reload }) {
  return (
    <tr>
      <td><strong>{reg.teamName || reg.members[0].name}</strong><br />{reg.stageName}</td>
      <td><Members reg={reg} reload={reload} /></td>
      <td>{teamStatus(reg)}</td>
      <td><TeamActions reg={reg} admin={admin} reload={reload} /></td>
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
