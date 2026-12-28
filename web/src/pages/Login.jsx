import { useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router';
import { post } from '../api.js';
import { safeNext, useAction, useSession, useTitle } from '../hooks.jsx';
import { Field, formData, Problem } from '../ui.jsx';

export default function Login() {
  useTitle('Log in');
  const { user, setUser } = useSession();
  const { busy, error, run } = useAction();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const next = safeNext(params);
  // Set once a staff password is accepted and a code is on its way.
  const [step, setStep] = useState(null);
  if (user) return <Navigate to={next} replace />;
  const submit = (e) => {
    const data = formData(e);
    run(async () => {
      const done = await post(step ? '/auth/login-code' : '/auth/login', step ? { ...data, step } : data);
      if (done.step) return setStep(done.step);
      setUser(done.user);
      navigate(next, { replace: true });
    });
  };
  if (step) {
    return (
      <form key="code" className="wrap form-page" onSubmit={submit}>
        <h1>Check your email</h1>
        <p>Staff accounts need a second step. We sent you a 6-digit code, which works for 10 minutes.</p>
        <Field label="Code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="\s*\d{6}\s*" title="The 6-digit code from the email" required autoFocus error={error} />
        {error && !error.field && <Problem error={error} />}
        <button className="button wide" disabled={busy}>Log in</button>
        <p><button type="button" className="link" onClick={() => setStep(null)}>Start again</button></p>
      </form>
    );
  }
  return (
    <form className="wrap form-page" onSubmit={submit}>
      <h1>Log in</h1>
      <Field label="Email" name="email" type="email" autoComplete="email" required error={error} />
      <Field label="Password" name="password" type="password" autoComplete="current-password" required error={error} />
      {error && !error.field && <Problem error={error} />}
      <button className="button wide" disabled={busy}>{busy ? 'Logging in…' : 'Log in'}</button>
      <p><Link to="/forgot-password">Forgot your password?</Link></p>
      <p>New this season? <Link to={`/signup?${params}`}>Create an account</Link>. Last year’s accounts do not carry over.</p>
    </form>
  );
}
