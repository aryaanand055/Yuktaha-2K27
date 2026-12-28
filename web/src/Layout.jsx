import { Link, NavLink } from 'react-router';
import { useSession } from './hooks.jsx';
import { season } from './season.js';

export function Header() {
  const { user } = useSession();
  return (
    <header className="header">
      <Link className="brand" to="/"><img src="/feather.svg" alt="" width="34" height="34" />Yuktaha 2K27</Link>
      <nav aria-label="Main">
        <NavLink to="/events">Events</NavLink>
        {user?.role === 'admin' && <NavLink to="/admin">Admin</NavLink>}
        {user && !['user', 'admin'].includes(user.role) && <NavLink to="/staff">Staff</NavLink>}
        {user ? <NavLink to="/me">My pass</NavLink> : <NavLink to="/login">Log in</NavLink>}
      </nav>
    </header>
  );
}

export const Footer = () => (
  <footer className="footer">
    <div className="wrap">
      <p className="footer-name">Yuktaha 2K27</p>
      <p>{season.college}<br /><a href={season.mapUrl}>{season.place}</a></p>
      <p><a href={`mailto:${season.email}`}>{season.email}</a><br /><Link to="/events">All events</Link></p>
    </div>
  </footer>
);
