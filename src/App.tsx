export function App() {
  return (
    <main
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 'var(--space-6)',
        backgroundColor: 'var(--bg-obsidian)',
        color: 'var(--text-primary)',
      }}
    >
      <section
        style={{
          width: '100%',
          maxWidth: '480px',
          backgroundColor: 'var(--bg-surface)',
          border: '1px solid var(--border-hairline)',
          borderRadius: 'var(--radius-md)',
          padding: 'var(--space-6)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            borderBottom: '1px solid var(--border-hairline)',
            paddingBottom: 'var(--space-3)',
            marginBottom: 'var(--space-4)',
          }}
        >
          <span
            class="mono"
            style={{
              fontSize: 'var(--text-sm)',
              letterSpacing: 'var(--tracking-board)',
              color: 'var(--accent-amber)',
              textTransform: 'uppercase',
            }}
          >
            FLIGHTFOCUS
          </span>
          <span class="label-board tabular" style={{ color: 'var(--status-nominal)' }}>
            READY
          </span>
        </div>
        <h1
          style={{
            fontSize: 'var(--text-lg)',
            fontWeight: 500,
            letterSpacing: 'var(--tracking-tight)',
            marginBottom: 'var(--space-2)',
          }}
        >
          Flight Deck Initialized
        </h1>
        <p style={{ fontSize: 'var(--text-base)', color: 'var(--text-muted)' }}>
          Core scaffold, design tokens, and shared aviation type contracts are ready.
        </p>
      </section>
    </main>
  );
}
