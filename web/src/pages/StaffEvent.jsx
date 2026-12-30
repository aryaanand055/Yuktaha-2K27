import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { api, post } from '../api.js';
import { useAction, useLoad, useSession, useTitle } from '../hooks.jsx';
import { Field, formData, Loading, Problem } from '../ui.jsx';

// What a date-and-time box needs, in Indian time whatever the computer's own zone is.
const local = (iso) => (iso ? new Date(new Date(iso).getTime() + 5.5 * 3600_000).toISOString().slice(0, 16) : '');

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
          status: f.status, startsAt: f.startsAt || null, endsAt: f.endsAt || null, venue: f.venue,
          contacts: [0, 1, 2].map((i) => ({ name: f[`contact${i}`].trim(), phone: f[`contactPhone${i}`].trim() })).filter((c) => c.name || c.phone), capacity: Number(f.capacity),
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
          <Field label="Starts" name="startsAt" type="datetime-local" defaultValue={local(event.startsAt)} hint="Leave empty to show “To be announced”." error={error} />
          <Field label="Ends" name="endsAt" type="datetime-local" defaultValue={local(event.endsAt)} error={error} />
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
        <fieldset>
          <legend>Contacts shown on the event page</legend>
          {[0, 1, 2].map((i) => (
            <div className="two" key={i}>
              <Field label={`Contact ${i + 1}`} name={`contact${i}`} maxLength="80" defaultValue={event.contacts?.[i]?.name} />
              <Field label="Phone" name={`contactPhone${i}`} type="tel" inputMode="numeric" defaultValue={event.contacts?.[i]?.phone} />
            </div>
          ))}
        </fieldset>
        {error && !['capacity', 'startsAt', 'endsAt', 'venue'].includes(error.field) && <Problem error={error} />}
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

const states = {
  ready: 'Will qualify', moved: 'Qualified and emailed', 'not-found': 'No team here has this person', unclear: 'On more than one team', repeated: 'Same team as a line above',
  already: 'Already in a later round', earlier: 'Still in an earlier round', unpaid: 'Has not paid for this round', changed: 'Changed while you were working. Try again',
};
function QualifyList({ event, reload }) {
  const { busy, error, run } = useAction();
  const [answer, setAnswer] = useState(null);
  const [text, setText] = useState('');
  const [stage, setStage] = useState(0);
  const send = (preview) => run(async () => {
    const rows = text.split('\n').map((l) => l.trim()).filter(Boolean).map((line) => {
      const [who, ...note] = line.split(/[,\t]/);
      return { who: who.trim(), note: note.join(',').trim() || undefined };
    });
    setAnswer({ ...(await post(`/staff/events/${event.slug}/qualify`, { rows, stage, preview })), preview });
    if (!preview) await reload();
  });
  const ready = answer?.preview ? answer.results.filter((r) => r.state === 'ready').length : 0;
  const change = (set) => (e) => { set(e.target.value); setAnswer(null); };
  return (
    <details className="settings">
      <summary>Qualify a list of teams</summary>
      <form onSubmit={(e) => { e.preventDefault(); send(true); }}>
        {event.stages.length > 2 && (
          <label className="field"><span>Moving on from</span><select value={stage} onChange={(e) => { setStage(Number(e.target.value)); setAnswer(null); }}>{event.stages.slice(0, -1).map((s, i) => <option key={s.name} value={i}>{s.name}</option>)}</select></label>
        )}
        <label className="field"><span>Teams going to {event.stages[stage + 1].name}</span>
          <textarea rows="6" required value={text} onChange={change(setText)} placeholder={'9876543210, Problem statement 2\n9876501234'} />
          <small>One team on each line: the phone number, email or Yuktaha ID of any member. You can add a note after a comma, such as their problem statement.</small>
        </label>
        <button className="button quiet" disabled={busy}>Check the list</button>
        <Problem error={error} />
        {answer && (
          <>
            <ul className="plain-list" role="status">{answer.results.map((r, i) => <li key={i}>{r.team ? `${r.team} (${r.who})` : r.who}: <span className={/ready|moved/.test(r.state) ? 'yes' : 'wait'}>{states[r.state]}</span></li>)}</ul>
            {answer.preview && ready > 0 && <button type="button" className="button" disabled={busy} onClick={() => window.confirm(`Move ${ready} ${ready === 1 ? 'team' : 'teams'} to ${answer.round} and email them?`) && send(false)}>Qualify {ready} {ready === 1 ? 'team' : 'teams'}</button>}
          </>
        )}
      </form>
    </details>
  );
}

function TeamRow({ reg, admin, reload }) {
  return (
    <tr>
      <td><strong>{reg.teamName || reg.members[0].name}</strong><br />{reg.stageName}{reg.note && <><br /><small>{reg.note}</small></>}</td>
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
      {event.stages.length > 1 && <QualifyList event={event} reload={reload} />}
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
