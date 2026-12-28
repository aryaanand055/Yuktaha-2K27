export const Loading = () => <p className="loading" role="status">Loading…</p>;

export const Problem = ({ error, retry }) =>
  error ? (
    <div className="problem" role="alert">
      <p>{error.message}</p>
      {retry && <button className="button quiet" onClick={retry}>Try again</button>}
    </div>
  ) : null;

export function Field({ label, hint, error, name, ...props }) {
  const bad = error?.field === name;
  return (
    <label className="field">
      <span>{label}</span>
      <input name={name} aria-invalid={bad || undefined} {...props} />
      {bad ? <small className="bad">{error.message}</small> : hint && <small>{hint}</small>}
    </label>
  );
}

export const formData = (e) => {
  e.preventDefault();
  return Object.fromEntries(new FormData(e.currentTarget));
};
