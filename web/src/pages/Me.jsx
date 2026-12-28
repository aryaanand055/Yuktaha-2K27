import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { api, post, rupees } from '../api.js';
import { useAction, useLoad, useSession, useTitle } from '../hooks.jsx';
import { Loading, Problem } from '../ui.jsx';

const when = (iso) => new Date(iso).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

function Entry({ reg, payUrl, phone, reload }) {
  const { busy, error, run } = useAction();
  const [result, setResult] = useState(null);
  const unpaid = reg.status === 'pending' || reg.status === 'expired';
  const check = () => run(async () => {
    const { paid } = await post(`/me/registrations/${reg.id}/check-payment`);
    if (paid) await reload();
    else setResult(`No payment from ${phone} has reached us yet. If you have just paid, wait a few minutes and check again.`);
  });
  const cancel = () => run(async () => {
    if (!window.confirm(`Give up your seats in ${reg.event.title}?`)) return;
    await api(`/me/registrations/${reg.id}`, { method: 'DELETE' });
    await reload();
  });
  const leave = () => run(async () => {
    if (!window.confirm(`Leave this team for ${reg.event.title}? If the team becomes too small, its registration is cancelled.`)) return;
    await post(`/me/registrations/${reg.id}/leave`);
    await reload();
  });
  return (
    <li className={`entry ${reg.status}`}>
      <div className="entry-head">
        <h3><Link to={`/events/${reg.event.slug}`}>{reg.event.title}</Link></h3>
        <span className="status">{{ confirmed: 'Confirmed', pending: 'Payment due', expired: 'Seats released' }[reg.status]}</span>
      </div>
      <p>{[reg.teamName, reg.stage, reg.members.map((m) => m.name).join(', ')].filter(Boolean).join('. ')}</p>
      <p className="muted">{[reg.event.date, reg.event.time, reg.event.venue].filter(Boolean).join(', ') || 'Time and venue to be announced'}</p>
      {unpaid && !reg.isLeader && (
        <>
          <p>Your team leader needs to pay for this entry.</p>
          {reg.status === 'pending' && reg.holdUntil && <button className="link" onClick={leave} disabled={busy}>Leave this team</button>}
          <Problem error={error} />
        </>
      )}
      {unpaid && reg.isLeader && (
        <div className="pay">
          <p>
            <strong>{rupees(reg.amountDue)}</strong> to pay.{' '}
            {reg.status === 'expired' ? 'Your seats were released because we found no payment in time. If you did pay, check it below and you get your place back.'
              : reg.holdUntil ? `Your seats are held until ${when(reg.holdUntil)}.` : 'Your place is kept while you pay.'}
          </p>
          {reg.payReady ? (
            <>
              <p>On the portal, choose <strong>{reg.event.title}</strong> and use the phone number <strong>{phone}</strong>.</p>
              <div className="actions">
                {reg.status === 'pending' && <a className="button" href={payUrl} target="_blank" rel="noopener">Pay on the PSG portal</a>}
                <button className="button quiet" onClick={check} disabled={busy}>{busy ? 'Checking…' : 'Check my payment'}</button>
              </div>
            </>
          ) : <p>Payment is not open for this event yet. Your seats stay held until it is.</p>}
          {result && <p role="status">{result}</p>}
          {reg.status === 'pending' && reg.holdUntil && <button className="link" onClick={cancel} disabled={busy}>Cancel registration</button>}
          <Problem error={error} />
        </div>
      )}
    </li>
  );
}

export default function Me() {
  useTitle('My pass');
  const { user, setUser } = useSession();
  const { state } = useLocation();
  const { data, error, reload } = useLoad('/me');
  const [qr, setQr] = useState(null);
  useEffect(() => {
    if (data?.pass) QRCode.toDataURL(data.pass, { margin: 1, width: 480, color: { dark: '#1d1647' } }).then(setQr);
  }, [data?.pass]);
  const logout = async () => {
    await post('/auth/logout').catch(() => {});
    setUser(null);
  };
  if (error) return <div className="wrap"><Problem error={error} retry={reload} /></div>;
  if (!data) return <Loading />;
  return (
    <div className="wrap me">
      <aside className="pass">
        <h1>{user.name}</h1>
        <p>{user.college}</p>
        {qr && <img src={qr} alt="Your pass as a QR code" width="240" height="240" />}
        <p className="pass-id">{user.yuktahaId}</p>
        <p>Show this with your college ID at every event.</p>
      </aside>
      <section>
        <h2>Your events</h2>
        {state?.registered && <p className="note" role="status">You are registered for {state.registered}.</p>}
        {data.registrations.length ? (
          <ul className="entries">{data.registrations.map((r) => <Entry key={r.id} reg={r} payUrl={data.payUrl} phone={user.phone} reload={reload} />)}</ul>
        ) : <p>You have not registered for anything yet. <Link to="/events">Choose an event</Link></p>}
        <p><button className="link" onClick={logout}>Log out</button></p>
      </section>
    </div>
  );
}
