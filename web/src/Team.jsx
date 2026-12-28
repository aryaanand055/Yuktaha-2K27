import { useState } from 'react';
import { post } from './api.js';
import { useAction, useSession } from './hooks.jsx';
import { MemberFields } from './MemberFields.jsx';
import { Problem } from './ui.jsx';

function MemberForm({ title, submitLabel, onSave, onClose }) {
  const { user } = useSession();
  const { busy, error, run } = useAction();
  const [member, setMember] = useState({ name: '', email: '', phone: '', college: user.college });
  const submit = (e) => {
    e.preventDefault();
    run(() => onSave(member));
  };
  // A swap sends the member inside another object, so its errors arrive as "member.email".
  const shown = error && Object.assign(Object.create(error), { message: error.message, field: error.field?.replace(/^member\./, '') });
  return (
    <form className="member-form" onSubmit={submit}>
      <h4>{title}</h4>
      <MemberFields value={member} onChange={setMember} error={shown} hint="We email them to approve. They must log in with this address." />
      {error && !error.field && <Problem error={error} />}
      <div className="actions">
        <button className="button" disabled={busy}>{submitLabel}</button>
        <button type="button" className="button quiet" onClick={onClose}>Close</button>
      </div>
    </form>
  );
}

// The team as its leader sees it. Members can be changed until they approve.
export function Team({ reg, reload }) {
  const { busy, error, run } = useAction();
  const [form, setForm] = useState(null); // 'add', or the email of the member being changed
  const [sent, setSent] = useState(null);
  const url = `/me/registrations/${reg.id}/members`;
  const save = (path) => async (member) => {
    await post(`${url}/${path}`, path === 'add' ? member : { email: form, member });
    setForm(null);
    await reload();
  };
  const remove = (email, question) => window.confirm(question) && run(async () => {
    await post(`${url}/remove`, { email });
    await reload();
  });
  const remind = (m) => run(async () => {
    await post(`${url}/remind`, { email: m.email });
    setSent(m.email);
  });
  const waiting = reg.members.filter((m) => !m.approved).length;
  const editable = reg.active;
  return (
    <div className="team">
      <ul>
        {reg.members.map((m, i) => (
          <li key={m.email}>
            <span><strong>{m.name}</strong>{i === 0 ? ', leader' : ''}</span>
            <span className={m.approved ? 'yes' : 'wait'}>{m.approved ? 'Approved' : 'Waiting for approval'}</span>
            {editable && !m.approved && (
              <span className="team-actions">
                <button className="link" onClick={() => setForm(m.email)}>Change</button>
                {reg.canShrink && <button className="link" disabled={busy} onClick={() => remove(m.email, `Take ${m.name} off the team and give up the place?`)}>Remove</button>}
                {sent === m.email ? <span role="status">Email sent</span> : <button className="link" disabled={busy} onClick={() => remind(m)}>Email again</button>}
              </span>
            )}
          </li>
        ))}
        {Array.from({ length: reg.emptyPlaces }, (_, i) => (
          <li key={`empty-${i}`}>
            <span>Empty place</span>
            {editable && (
              <span className="team-actions">
                <button className="link" onClick={() => setForm('add')}>Add someone</button>
                {reg.canShrink && <button className="link" disabled={busy} onClick={() => remove(undefined, 'Give up this place?')}>Give it up</button>}
              </span>
            )}
          </li>
        ))}
      </ul>
      {reg.emptyPlaces > 0 && reg.declined.length > 0 && <p>Declined: {reg.declined.join(', ')}.</p>}
      {editable && waiting > 0 && <p className="muted">You can change people until they approve. You can pay without waiting for them.</p>}
      {reg.canGrow && reg.emptyPlaces === 0 && !form && <button className="link" onClick={() => setForm('add')}>Add another member</button>}
      {form && (form === 'add'
        ? <MemberForm title="Add a member" submitLabel="Add and email them" onSave={save('add')} onClose={() => setForm(null)} />
        : <MemberForm key={form} title={`Replace ${reg.members.find((m) => m.email === form)?.name ?? 'member'}`} submitLabel="Replace and email them" onSave={save('replace')} onClose={() => setForm(null)} />)}
      <Problem error={error} />
    </div>
  );
}
