import { render } from 'preact';
import './styles/tokens.css';
import './styles/base.css';
import { App } from './App';

const root = document.getElementById('app');
if (root) {
  render(<App />, root);
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Non-fatal: app remains usable without offline worker registration.
    });
  });
}
