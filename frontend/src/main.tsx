import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// Defines <skywatch-brand-live> and <skywatch-utc-clock> before React renders.
import './vendor/skywatch-live-strip.js';
import App from './App.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
