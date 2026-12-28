import { Link } from 'react-router';
import { useTitle } from '../hooks.jsx';

export default function NotFound() {
  useTitle('Page not found');
  return (
    <div className="wrap form-page">
      <h1>This page does not exist</h1>
      <p>The link may be old. Every event this season is on the <Link to="/events">events page</Link>.</p>
    </div>
  );
}
