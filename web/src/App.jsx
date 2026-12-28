import { lazy, Suspense, useEffect } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import { Cache, Private, SessionProvider } from './hooks.jsx';
import { Footer, Header } from './Layout.jsx';
import Event from './pages/Event.jsx';
import Events from './pages/Events.jsx';
import Home from './pages/Home.jsx';
import NotFound from './pages/NotFound.jsx';
import { Loading } from './ui.jsx';
import './style.css';

// The public pages come with the first download, because the server sends them ready-made.
const pages = import.meta.glob(['./pages/*.jsx', '!./pages/{Home,Events,Event,NotFound}.jsx']);
const page = (name) => {
  const Page = lazy(() => pages[`./pages/${name}.jsx`]());
  // Only here, not around every page: the server would split long pages at it with inline scripts, which the site forbids.
  return () => <Suspense fallback={<Loading />}><Page /></Suspense>;
};
const Join = page('Join');
const Login = page('Login');
const Signup = page('Signup');
const ConfirmEmail = page('ConfirmEmail');
const ForgotPassword = page('ForgotPassword');
const ResetPassword = page('ResetPassword');
const Me = page('Me');
const Staff = page('Staff');
const StaffEvent = page('StaffEvent');
const Admin = page('Admin');
const CheckIn = page('CheckIn');

function OnMove() {
  const { pathname, search, hash } = useLocation();
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView();
    else window.scrollTo(0, 0);
  }, [pathname, hash]);
  // Phones share the canonical address, so it has to follow the page.
  useEffect(() => {
    const kind = new URLSearchParams(search).get('kind');
    const link = document.querySelector('link[rel=canonical]');
    if (link) link.href = new URL(pathname + (kind ? `?kind=${encodeURIComponent(kind)}` : ''), link.href).href;
  }, [pathname, search]);
  return null;
}

// `cache` holds the public data already fetched, by API path.
export const App = ({ cache }) => (
  <Cache value={cache}>
    <SessionProvider>
      <OnMove />
      <a className="skip" href="#main">Skip to content</a>
      <Header />
      <main id="main">
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/events" element={<Events />} />
          <Route path="/events/:slug" element={<Event />} />
          <Route path="/events/:slug/register" element={<Private><Join /></Private>} />
          <Route path="/login" element={<Login />} />
          <Route path="/signup" element={<Signup />} />
          <Route path="/confirm-email" element={<ConfirmEmail />} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/me" element={<Private><Me /></Private>} />
          <Route path="/staff" element={<Private staff><Staff /></Private>} />
          <Route path="/admin/:tab?" element={<Private staff="admin"><Admin /></Private>} />
          <Route path="/staff/events/:slug" element={<Private staff><StaffEvent /></Private>} />
          <Route path="/staff/check-in/:slug" element={<Private staff><CheckIn /></Private>} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </main>
      <Footer />
    </SessionProvider>
  </Cache>
);
