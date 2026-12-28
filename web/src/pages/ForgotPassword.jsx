import { useState } from 'react';
import { post } from '../api.js';
import { useAction, useTitle } from '../hooks.jsx';
import { Field, formData, Problem } from '../ui.jsx';

export default function ForgotPassword() {
  useTitle('Reset your password');
  const { busy, error, run } = useAction();
  const [sentTo, setSentTo] = useState(null);
  if (sentTo) {
    return (
      <div className="wrap form-page">
        <h1>Check your email</h1>
        <p>If {sentTo} has an account, a link to choose a new password is on its way. It works for 30 minutes.</p>
      </div>
    );
  }
  const submit = (e) => {
    const data = formData(e);
    run(async () => {
      await post('/auth/forgot-password', data);
      setSentTo(data.email);
    });
  };
  return (
    <form className="wrap form-page" onSubmit={submit}>
      <h1>Reset your password</h1>
      <Field label="Email" name="email" type="email" autoComplete="email" required error={error} />
      {error && !error.field && <Problem error={error} />}
      <button className="button wide" disabled={busy}>Send reset link</button>
    </form>
  );
}
