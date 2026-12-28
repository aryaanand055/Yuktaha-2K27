import { createContext, use, useCallback, useEffect, useState } from 'react';
import { Navigate, useLocation } from 'react-router';
import { api } from './api.js';
import { pageTitle } from './head.js';
import { Loading } from './ui.jsx';

const Session = createContext(null);
export const Cache = createContext({});

export function SessionProvider({ children }) {
  // undefined while we find out, null when signed out
  const [user, setUser] = useState(undefined);
  useEffect(() => {
    api('/auth/me').then((d) => setUser(d.user), () => setUser(null));
  }, []);
  return <Session value={{ user, setUser }}>{children}</Session>;
}
export const useSession = () => use(Session);

export function Private({ staff, children }) {
  const { user } = useSession();
  const { pathname } = useLocation();
  if (user === undefined) return <Loading />;
  const next = encodeURIComponent(pathname);
  if (!user) return <Navigate to={`/login?next=${next}`} replace />;
  if (!user.emailVerified) return <Navigate to={`/confirm-email?next=${next}`} replace />;
  if (staff && (user.role === 'user' || (staff === 'admin' && user.role !== 'admin'))) return <Navigate to="/me" replace />;
  return children;
}

// Only ever follow a path on this site after signing in.
export const safeNext = (params) => {
  const next = params.get('next') ?? '';
  return /^\/(?![/\\])/.test(next) ? next : '/me';
};

export function useLoad(path) {
  const cache = use(Cache);
  const [state, setState] = useState({});
  const reload = useCallback(
    () => api(path).then((data) => {
      if (path.startsWith('/events')) cache[path] = data;
      setState({ path, data });
    }, (error) => setState({ path, error })),
    [path, cache],
  );
  useEffect(() => {
    // The data that came with the page is only seconds old.
    if (!cache[path] || performance.now() > 15_000) reload();
  }, [reload, cache, path]);
  // Show what we already have while the newer version loads.
  return { data: cache[path], ...(state.path === path ? state : {}), reload };
}

// Runs an async action, tracking whether it is busy and what went wrong.
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const run = useCallback(async (fn) => {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, run };
}

export function useTitle(title) {
  useEffect(() => {
    document.title = pageTitle(title);
  }, [title]);
}
