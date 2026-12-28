import { lazy, StrictMode, Suspense, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router';
import { Private, SessionProvider } from './hooks.jsx';
import { Footer, Header } from './Layout.jsx';
import Events from './pages/Events.jsx';
import Home from './pages/Home.jsx';
import { Loading } from './ui.jsx';
import './style.css';

const page = (name) => lazy(() => pages[`./pages/${name}.jsx`]());
const pages = import.meta.glob(['./pages/*.jsx', '!./pages/Home.jsx', '!./pages/Events.jsx']);
const Event = page('Event');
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
const NotFound = page('NotFound');

function ScrollToTop() {
  const { pathname, hash } = useLocation();
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView();
    else window.scrollTo(0, 0);
  }, [pathname, hash]);
  return null;
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <SessionProvider>
        <ScrollToTop />
        <a className="skip" href="#main">Skip to content</a>
        <Header />
        <main id="main">
          <Suspense fallback={<Loading />}>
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
          </Suspense>
        </main>
        <Footer />
      </SessionProvider>
    </BrowserRouter>
  </StrictMode>,
);
