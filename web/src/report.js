// Tells the site about errors in this browser, so that someone can fix them. At most five from one visit.
const seen = new Set();
export function reportError(err) {
  const message = String(err?.message ?? err ?? '').slice(0, 300);
  // Errors the site shows people on purpose carry a status. Browser extensions are not ours to fix.
  if (!message || typeof err?.status === 'number' || seen.size >= 5 || seen.has(message) || /extension:\/\//.test(err?.stack ?? '')) return;
  seen.add(message);
  const page = /^\/[\w/-]*$/.test(location.pathname) ? location.pathname.slice(0, 200) : '/';
  fetch('/api/errors', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message, stack: String(err?.stack ?? '').slice(0, 3000), page }) }).catch(() => {});
}
export function watchErrors() {
  addEventListener('error', (e) => e.error && reportError(e.error));
  addEventListener('unhandledrejection', (e) => reportError(e.reason));
}
