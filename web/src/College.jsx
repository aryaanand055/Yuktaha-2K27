import { useEffect, useState } from 'react';
import { Field } from './ui.jsx';

let list; // fetched once, for every college box on the page
const load = () => (list ??= fetch('/colleges.json').then((r) => (r.ok ? r.json() : [])).catch(() => []));
const LIST = 'college-names';

// Suggests the usual spelling, so that reports do not end up with five versions of one college. Any other name still works.
export function CollegeField(props) {
  const [names, setNames] = useState([]);
  const [typed, setTyped] = useState('');
  useEffect(() => { load().then(setNames); }, []);
  const id = `${LIST}-${props.name}`;
  const value = (props.value ?? typed).trim().toLowerCase();
  const near = value.length < 2 ? [] : names.filter((n) => n.toLowerCase().includes(value)).slice(0, 12);
  return (
    <>
      <Field label="College" maxLength="160" list={id} {...props} onChange={(e) => { setTyped(e.target.value); props.onChange?.(e); }} />
      <datalist id={id}>{near.map((n) => <option key={n} value={n} />)}</datalist>
    </>
  );
}
