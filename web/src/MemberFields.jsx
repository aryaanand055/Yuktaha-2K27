import { CollegeField } from './College.jsx';
import { Field } from './ui.jsx';

// `at` is where the member sits in the request, so that an error lands on the right box.
export function MemberFields({ value, onChange, at = '', error, hint }) {
  const field = (key) => ({ name: `${at}${key}`, required: true, value: value[key], error, onChange: (e) => onChange({ ...value, [key]: e.target.value }) });
  return (
    <div className="two">
      <Field label="Name" maxLength="80" {...field('name')} />
      <CollegeField {...field('college')} />
      <Field label="Email" type="email" hint={hint} {...field('email')} />
      <Field label="Phone" type="tel" inputMode="numeric" {...field('phone')} />
    </div>
  );
}
