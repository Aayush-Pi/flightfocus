import { Component, render, type ComponentChildren } from 'preact';
import './styles/tokens.css';
import './styles/base.css';
import { App } from './App';

interface ErrorBoundaryState {
  error: Error | null;
}

class ErrorBoundary extends Component<{ children: ComponentChildren }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            minHeight: '100vh',
            background: '#0D0F12',
            color: '#EAECEF',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px',
            fontFamily: 'var(--font-mono)',
          }}
        >
          <div
            style={{
              maxWidth: '520px',
              width: '100%',
              background: '#15181E',
              border: '1px solid #242933',
              borderRadius: '6px',
              padding: '20px',
            }}
          >
            <div style={{ color: '#F5C542', fontSize: '12px', letterSpacing: '0.1em', marginBottom: '8px' }}>
              FLIGHT DECK FAULT
            </div>
            <div style={{ fontSize: '13px', color: '#EAECEF', marginBottom: '12px', wordBreak: 'break-word' }}>
              {this.state.error.message || 'Unexpected runtime error'}
            </div>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                background: '#F5C542',
                color: '#0D0F12',
                border: 'none',
                borderRadius: '4px',
                padding: '8px 14px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              RELOAD FLIGHT DECK
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const root = document.getElementById('app');
if (root) {
  render(
    <ErrorBoundary>
      <App />
    </ErrorBoundary>,
    root,
  );
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController && !reloaded) {
        reloaded = true;
        window.location.reload();
      }
    });
    navigator.serviceWorker
      .register('/sw.js')
      .then((reg) => {
        void reg.update();
      })
      .catch(() => {
        // Non-fatal: app remains usable without offline worker registration.
      });
  });
}
