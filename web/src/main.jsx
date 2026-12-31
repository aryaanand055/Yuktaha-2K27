import { StrictMode } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './App.jsx';
import { watchErrors } from './report.js';

watchErrors();

const root = document.getElementById('root');
const sent = document.getElementById('data');
const app = <StrictMode><BrowserRouter><App cache={sent ? JSON.parse(sent.textContent) : {}} /></BrowserRouter></StrictMode>;
// Public pages arrive already drawn. The rest start empty.
if (sent) hydrateRoot(root, app);
else createRoot(root).render(app);
