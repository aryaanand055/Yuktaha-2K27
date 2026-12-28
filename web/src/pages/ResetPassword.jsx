import { Link, useNavigate, useSearchParams } from 'react-router';
import { post } from '../api.js';
import { useAction, useSession, useTitle } from '../hooks.jsx';
import { Field, formData, Problem } from '../ui.jsx';

export default function ResetPassword() {
  useTitle('Choose a new password');
  const { setUser } = useSession();
  const { busy, error, run } = useAction();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const submit = (e) => {
    const { password } = formData(e);
    run(async () => {
      setUser((await post('/auth/reset-password', { token: params.get('token') ?? '', password })).user);
      navigate('/me', { replace: true });
    });
  };
  return (
    <form className="wrap form-page" onSubmit={submit}>
      <h1>Choose a new password</h1>
      <Field label="New password" name="password" type="password" autoComplete="new-password" minLength="8" required hint="At least 8 characters. This logs you out on other devices." error={error} />
      {error && error.field !== 'password' && <><Problem error={error} /><p><Link to="/forgot-password">Ask for a new link</Link></p></>}
      <button className="button wide" disabled={busy}>Save password</button>
    </form>
  );
}
