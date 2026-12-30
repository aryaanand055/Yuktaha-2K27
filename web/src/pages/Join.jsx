import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { feeText, post, rupees, teamSize } from '../api.js';
import { clashes } from '../clash.js';
import { useAction, useLoad, useSession, useTitle } from '../hooks.jsx';
import { MemberFields } from '../MemberFields.jsx';
import { Field, Loading, Problem } from '../ui.jsx';

const blank = (college) => ({ key: crypto.randomUUID(), name: '', email: '', phone: '', college });

export default function Join() {
  const { slug } = useParams();
  const { user } = useSession();
  const navigate = useNavigate();
  const { data, error: loadError, reload } = useLoad(`/events/${encodeURIComponent(slug)}`);
  const mine = useLoad('/me').data?.registrations ?? [];
  const { busy, error, run } = useAction();
  const [teamName, setTeamName] = useState('');
  const [others, setOthers] = useState(null);
  const e = data?.event;
  useTitle(e && `Register for ${e.title}`);
  if (loadError) return <div className="wrap"><Problem error={loadError} retry={reload} /></div>;
  if (!e) return <Loading />;

  const members = others ?? Array.from({ length: e.teamMin - 1 }, () => blank(user.college));
  const edit = (key, next) => setOthers(members.map((m) => (m.key === key ? next : m)));
  const clash = clashes(e, mine.filter((r) => r.active).map((r) => r.event));
  const people = members.length + 1;
  const fee = e.fee * (e.feeUnit === 'person' ? people : 1);

  const submit = (ev) => {
    ev.preventDefault();
    run(async () => {
      await post(`/events/${e.slug}/register`, {
        teamName: teamName || undefined,
        members: members.map(({ name, email, phone, college }) => ({ name, email, phone, college })),
      });
      navigate('/me', { state: { registered: e.title } });
    });
  };

  return (
    <form className="wrap form-page wide-form" onSubmit={submit}>
      <h1>Register for {e.title}</h1>
      <p className="muted">{teamSize(e)}. {feeText(e)}. <Link to={`/events/${e.slug}`}>Read the event details</Link></p>
      {clash.length > 0 && <p className="note">This is at the same time as {clash.map((c) => c.title).join(' and ')}, which you have already entered.</p>}
      {e.teamMax > 1 && <Field label="Team name" name="teamName" required maxLength="60" value={teamName} onChange={(ev) => setTeamName(ev.target.value)} error={error} />}
      <fieldset>
        <legend>{e.teamMax > 1 ? 'You, the team leader' : 'You'}</legend>
        <p>{user.name}, {user.college}<br />{user.phone}, {user.email}</p>
        <p className="muted">Pay with this phone number. It is how we find your payment.</p>
      </fieldset>
      {members.map((m, i) => (
        <fieldset key={m.key}>
          <legend>Member {i + 2}</legend>
          <MemberFields value={m} onChange={(next) => edit(m.key, next)} at={`members.${i}.`} error={error} hint="We email them to approve. They must log in with this address." />
          {people > e.teamMin && <button type="button" className="link" onClick={() => setOthers(members.filter((x) => x.key !== m.key))}>Remove member {i + 2}</button>}
        </fieldset>
      ))}
      {people < e.teamMax && <button type="button" className="button quiet" onClick={() => setOthers([...members, blank(user.college)])}>Add a member</button>}
      {error && !error.field && <Problem error={error} />}
      <div className="submit-row">
        <p><strong>{rupees(fee)}</strong>{fee > 0 && ' to pay on the next page'}</p>
        <button className="button" disabled={busy}>{busy ? 'Registering…' : e.teamMax > 1 ? 'Register team' : 'Register'}</button>
      </div>
    </form>
  );
}
