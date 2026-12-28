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
  if (user) return <Navigate to={next} replace />;
  const submit = (e) => {
    const data = formData(e);
    run(async () => {
      setUser((await post('/auth/login', data)).user);
      navigate(next, { replace: true });
    });
  };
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
