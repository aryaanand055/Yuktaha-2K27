import { Link, useNavigate, useSearchParams } from 'react-router';
import { post } from '../api.js';
import { safeNext, useAction, useSession, useTitle } from '../hooks.jsx';
import { CollegeField } from '../College.jsx';
import { Field, formData, Problem } from '../ui.jsx';

export default function Signup() {
  useTitle('Create an account');
  const { setUser } = useSession();
  const { busy, error, run } = useAction();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const submit = (e) => {
    const data = formData(e);
    run(async () => {
      setUser((await post('/auth/signup', data)).user);
      navigate(`/confirm-email?next=${encodeURIComponent(safeNext(params))}`);
    });
  };
  return (
    <form className="wrap form-page" onSubmit={submit}>
      <h1>Create an account</h1>
      <Field label="Full name" name="name" autoComplete="name" required maxLength="80" hint="As you want it on your certificate." error={error} />
      <Field label="Email" name="email" type="email" autoComplete="email" required error={error} />
      <Field label="Phone" name="phone" type="tel" inputMode="numeric" autoComplete="tel-national" required hint="Use the number you will pay with." error={error} />
      <CollegeField name="college" autoComplete="organization" required hint="Pick it from the list if it is there." error={error} />
      <div className="two">
        <Field label="Department" name="department" maxLength="80" error={error} />
        <Field label="Year of study" name="year" maxLength="20" error={error} />
      </div>
      <Field label="Password" name="password" type="password" autoComplete="new-password" required minLength="8" hint="At least 8 characters." error={error} />
      {error && !error.field && <Problem error={error} />}
      <button className="button wide" disabled={busy}>{busy ? 'Creating account…' : 'Create account'}</button>
      <p>Already have one? <Link to={`/login?${params}`}>Log in</Link></p>
    </form>
  );
}
