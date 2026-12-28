import { useState } from 'react';
import { Navigate, useSearchParams } from 'react-router';
import { post } from '../api.js';
import { safeNext, useAction, useSession, useTitle } from '../hooks.jsx';
import { Field, formData, Loading, Problem } from '../ui.jsx';

export default function ConfirmEmail() {
  useTitle('Confirm your email');
  const { user, setUser } = useSession();
  const { busy, error, run } = useAction();
  const [sent, setSent] = useState(false);
  const [params] = useSearchParams();
  if (user === undefined) return <Loading />;
  if (!user) return <Navigate to="/login" replace />;
  if (user.emailVerified) return <Navigate to={safeNext(params)} replace />;
  const submit = (e) => {
    const data = formData(e);
    run(async () => setUser((await post('/auth/verify-email', data)).user));
  };
  const resend = () => run(async () => {
    await post('/auth/resend-code');
    setSent(true);
  });
  return (
    <form className="wrap form-page" onSubmit={submit}>
      <h1>Confirm your email</h1>
      <p>We sent a 6-digit code to <strong>{user.email}</strong>. It works for 15 minutes. Check your spam folder if you cannot see it.</p>
      <Field label="Code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="\s*\d{6}\s*" title="The 6-digit code from the email" required error={error} />
      {error && !error.field && <Problem error={error} />}
      <button className="button wide" disabled={busy}>Confirm email</button>
      <p role="status">{sent ? 'We sent a new code. Earlier codes no longer work.' : <button type="button" className="link" onClick={resend} disabled={busy}>Send a new code</button>}</p>
    </form>
  );
}
