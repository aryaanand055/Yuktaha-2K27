import { Link } from 'react-router';
import { Coordinators } from '../AdminTools.jsx';
import { api } from '../api.js';
import { useAction, useLoad, useSession, useTitle } from '../hooks.jsx';
import { kinds } from '../season.js';
import { Field, formData, Loading, Problem } from '../ui.jsx';

function Team({ events }) {
  const { data, error, reload } = useLoad('/staff/team');
  const action = useAction();
  const submit = (e) => {
    const form = e.currentTarget;
    const { email, role } = formData(e);
    const chosen = new FormData(form).getAll('events');
    action.run(async () => {
      await api('/staff/roles', { method: 'PUT', body: { email, role, events: chosen } });
      form.reset();
      await reload();
    });
  };
  return (
    <section>
      <h2>Staff accounts</h2>
      <Problem error={error} retry={reload} />
      <ul className="plain-list">
        {data?.users.map((u) => <li key={u.email}>{u.name}, {u.email}. {u.role === 'admin' ? 'Admin' : `Coordinator for ${u.events.map((s) => events.find((e) => e.slug === s)?.title ?? s).join(', ') || 'no events'}`}</li>)}
      </ul>
      <form className="role-form" onSubmit={submit}>
        <Field label="Email of an existing account" name="email" type="email" required error={action.error} />
        <label className="field"><span>Role</span>
          <select name="role" defaultValue="coordinator"><option value="coordinator">Coordinator</option><option value="admin">Admin</option><option value="user">No staff access</option></select>
        </label>
        <label className="field"><span>Events they coordinate</span>
          <select name="events" multiple size="6">{events.map((e) => <option key={e.slug} value={e.slug}>{e.title}</option>)}</select>
          <small>Hold Ctrl or Cmd to choose several.</small>
        </label>
        {action.error && !action.error.field && <Problem error={action.error} />}
        <button className="button" disabled={action.busy}>Save role</button>
      </form>
      <Coordinators onDone={reload} />
    </section>
  );
}

export default function Staff() {
  useTitle('Staff');
  const { user } = useSession();
  const { data, error, reload } = useLoad('/staff/events');
  if (error) return <div className="wrap"><Problem error={error} retry={reload} /></div>;
  if (!data) return <Loading />;
  return (
    <div className="wrap staff">
      <h1>{user.role === 'admin' ? 'All events' : 'Your events'}</h1>
      {data.events.length === 0 ? <p>You are not coordinating any events yet. Ask an admin to add you.</p> : (
        <div className="table-scroll" tabIndex="0" role="region" aria-label="Events">
          <table>
            <thead><tr><th>Event</th><th>Type</th><th>Registration</th><th className="num">Paid teams</th><th className="num">Unpaid</th><th className="num">Seats</th><th /></tr></thead>
            <tbody>
              {data.events.map((e) => (
                <tr key={e.slug}>
                  <td><Link to={`/staff/events/${e.slug}`}>{e.title}</Link></td>
                  <td>{kinds[e.kind].name}</td>
                  <td>{{ announced: 'Not open', open: 'Open', closed: 'Closed' }[e.status]}</td>
                  <td className="num">{e.confirmed}</td><td className="num">{e.pending}</td>
                  <td className="num">{e.seatsTaken} of {e.capacity}</td>
                  <td><Link to={`/staff/check-in/${e.slug}`}>Check in</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {user.role === 'admin' && <Team events={data.events} />}
    </div>
  );
}
