import QRCode from 'qrcode';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { api, post, rupees } from '../api.js';
import { clashes } from '../clash.js';
import { useAction, useLoad, useSession, useTitle } from '../hooks.jsx';
import { Team } from '../Team.jsx';
import { Loading, Problem } from '../ui.jsx';

const when = (iso) => new Date(iso).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

function Invitation({ reg, all, reload }) {
  const { busy, error, run } = useAction();
  const answer = (path) => run(async () => {
    await post(`/me/registrations/${reg.id}/${path}`);
    await reload();
  });
  return (
    <li className="entry invitation">
      <h3>{reg.leaderName} added you to {reg.teamName ? `“${reg.teamName}”` : 'their team'} for {reg.event.title}</h3>
      <Clash reg={reg} all={all} />
      <p>Approve to keep your place. You cannot enter the event without approving, and you can be on only one team for it.</p>
      <div className="actions">
        <button className="button" disabled={busy} onClick={() => answer('approve')}>Approve</button>
        <button className="button quiet" disabled={busy} onClick={() => window.confirm(`Decline your place in ${reg.event.title}?`) && answer('decline')}>Decline</button>
        <Link className="link" to={`/events/${reg.event.slug}`}>Read about the event</Link>
      </div>
      <Problem error={error} />
    </li>
  );
}

const Clash = ({ reg, all }) => {
  const names = clashes(reg.event, all.filter((r) => r.active && r.id !== reg.id).map((r) => r.event)).map((e) => e.title);
  return names.length > 0 && <p className="note">This is at the same time as {names.join(' and ')}.</p>;
};

function Entry({ reg, all, payUrl, phone, reload }) {
  const { busy, error, run } = useAction();
  const [result, setResult] = useState(null);
  const paying = useRef(false);
  const { title } = reg.event;
  const unpaid = reg.status === 'pending' || reg.status === 'expired';
  const check = useCallback(() => run(async () => {
    const { paid, processing, paidFor, placedIn } = await post(`/me/registrations/${reg.id}/check-payment`);
    if (paid || placedIn) await reload();
    if (paid) return;
    if (placedIn) setResult(`You paid for ${placedIn} on the portal, so you now have a place there.`);
    else if (processing) setResult('The portal is still processing your payment. Do not pay again. We keep checking and will email you.');
    else if (paidFor) setResult(`The portal shows a payment from ${phone} for ${paidFor}, not for ${title}. Do not pay again. The organisers can see this and will settle it.`);
    else setResult(`No payment from ${phone} has reached us yet. If you have just paid, you can close this page: we keep checking and will email you.`);
  }), [run, reg.id, reload, phone, title]);
  const goToPay = () => {
    paying.current = true;
    post(`/me/registrations/${reg.id}/paying`).catch(() => {}); // only makes the checks more frequent
  };
  // Coming back from the payment page checks by itself.
  useEffect(() => {
    const back = () => {
      if (document.visibilityState !== 'visible' || !paying.current) return;
      paying.current = false;
      check();
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [check]);
  const cancel = () => run(async () => {
    if (!window.confirm(`Give up your seats in ${reg.event.title}?`)) return;
    try {
      await api(`/me/registrations/${reg.id}`, { method: 'DELETE' });
    } finally {
      await reload(); // it may turn out that the payment has arrived
    }
  });
  return (
    <li className={`entry ${reg.status}`}>
      <div className="entry-head">
        <h3><Link to={`/events/${reg.event.slug}`}>{reg.event.title}</Link></h3>
        <span className="status">{reg.out ? 'Finished' : { confirmed: reg.paidInsteadOf ? 'Paid' : 'Confirmed', pending: 'Payment due', expired: 'Seats released' }[reg.status]}</span>
      </div>
      <p>{[reg.teamName, !reg.rounds && reg.stage, !reg.isLeader && reg.members.map((m) => m.name).join(', ')].filter(Boolean).join('. ')}</p>
      <p className="muted">{[reg.event.date, reg.event.time, reg.event.venue].filter(Boolean).join(', ') || 'Time and venue to be announced'}</p>
      {reg.rounds && (
        <ol className="rounds">{reg.rounds.map((r) => <li key={r.name} className={r.state}><strong>{r.name}</strong> {{ done: 'Passed', now: 'You are here', next: 'If you qualify', out: 'You did not go on from this round' }[r.state]}{r.when && r.state !== 'done' && <small>{r.when}</small>}</li>)}</ol>
      )}
      {reg.paidInsteadOf && <p className="note">You registered for {reg.paidInsteadOf}, but on the portal you paid for {title}, so this is the place you have. If you meant {reg.paidInsteadOf}, do not pay again. Ask the organisers to change your event, which they can do if the price is the same.</p>}
      {unpaid && all.some((r) => r.paidInsteadOf === title && r.active) && <p className="note">Your payment went to {all.find((r) => r.paidInsteadOf === title && r.active).event.title}. Pay here only if you want to enter both events.</p>}
      {reg.active && <Clash reg={reg} all={all} />}
      {reg.isLeader && (reg.members.length > 1 || reg.emptyPlaces > 0 || reg.canGrow) && <Team reg={reg} reload={reload} />}
      {unpaid && !reg.isLeader && <p>Your team leader needs to pay for this entry.</p>}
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
                {reg.status === 'pending' && <a className="button" href={payUrl} target="_blank" rel="noopener" onClick={goToPay}>Pay on the PSG portal</a>}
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
  const sorted = data.registrations.toSorted((a, b) => b.invited - a.invited);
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
          <ul className="entries">{sorted.map((r) => (r.invited ? <Invitation key={r.id} reg={r} all={sorted} reload={reload} /> : <Entry key={r.id} reg={r} all={sorted} payUrl={data.payUrl} phone={user.phone} reload={reload} />))}</ul>
        ) : <p>You have not registered for anything yet. <Link to="/events">Choose an event</Link></p>}
        <p><button className="link" onClick={logout}>Log out</button></p>
      </section>
    </div>
  );
}
