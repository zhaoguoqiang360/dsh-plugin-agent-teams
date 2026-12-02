window.__ModuleLoader__.load({
  id: 'dsh-plugin-agent-teams',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const ENDPOINT = '/dsh-plugin-agent-teams/terminals'

    // The same split-terminal mark as the bundle icon.
    function PanellistIcon() {
      return h('svg', {
        viewBox: '0 0 36 36', width: 18, height: 18, fill: 'none',
        'aria-hidden': true, style: { display: 'block' },
      },
        h('rect', { x: 5, y: 7, width: 26, height: 22, rx: 3.5, stroke: 'currentColor', strokeWidth: 2 }),
        h('line', { x1: 5, y1: 13.5, x2: 31, y2: 13.5, stroke: 'currentColor', strokeWidth: 2 }),
        h('line', { x1: 17.5, y1: 13.5, x2: 17.5, y2: 29, stroke: 'currentColor', strokeWidth: 2 }),
        h('path', {
          d: 'M9.5 18.5 L12.5 21 L9.5 23.5', stroke: 'currentColor', strokeWidth: 2,
          strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
        h('line', { x1: 21.5, y1: 19, x2: 26.5, y2: 19, stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' }),
        h('line', { x1: 21.5, y1: 23.5, x2: 24.5, y2: 23.5, stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' }),
      )
    }

    // Status colours are semantic, not decorative: only an agent's own report
    // earns one, and "no report" stays neutral rather than guessing.
    const STATUS_COLOR = {
      working: 'var(--dsh-color-accent, #2f9e8f)',
      blocked: 'var(--dsh-color-warning, #c2820a)',
      done: 'var(--dsh-color-success, #2f9e5f)',
      error: 'var(--dsh-color-danger, #c0392b)',
      idle: 'var(--dsh-color-muted, #8a8f98)',
    }

    const styles = {
      root: {
        display: 'flex', flexDirection: 'column', gap: 10, padding: 14,
        height: '100%', overflow: 'auto', fontFamily: 'inherit',
      },
      head: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 },
      title: { fontSize: 14, fontWeight: 600 },
      refresh: {
        fontSize: 12, cursor: 'pointer', border: '1px solid currentColor',
        borderRadius: 6, padding: '2px 8px', background: 'transparent',
        color: 'inherit', opacity: 0.75,
      },
      row: {
        display: 'flex', flexDirection: 'column', gap: 2, padding: '8px 10px',
        border: '1px solid var(--dsh-color-border, rgba(127,127,127,0.25))',
        borderRadius: 8, cursor: 'pointer', background: 'transparent',
        textAlign: 'left', color: 'inherit',
      },
      line: { display: 'flex', alignItems: 'center', gap: 8 },
      address: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12, fontWeight: 600 },
      agent: { fontSize: 12, opacity: 0.85 },
      dot: { width: 7, height: 7, borderRadius: '50%', flex: 'none' },
      cwd: {
        fontSize: 11, opacity: 0.6, overflow: 'hidden', textOverflow: 'ellipsis',
        whiteSpace: 'nowrap', direction: 'rtl', textAlign: 'left',
      },
      note: { fontSize: 12, opacity: 0.7, lineHeight: 1.5 },
      tip: { fontSize: 11, opacity: 0.55, marginTop: 4 },
    }

    function TerminalRow({ terminal, onCopy, copied }) {
      const [hover, setHover] = React.useState(false)
      const status = terminal.status
      return h('button', {
        type: 'button',
        style: { ...styles.row, background: hover ? 'var(--dsh-color-hover, rgba(127,127,127,0.10))' : 'transparent' },
        onMouseEnter: () => setHover(true),
        onMouseLeave: () => setHover(false),
        onClick: () => onCopy(terminal.address),
        title: `Copy ${terminal.address}`,
      },
        h('span', { style: styles.line },
          h('span', { style: styles.address }, terminal.address),
          status !== undefined && status !== null
            ? h('span', { style: { ...styles.dot, background: STATUS_COLOR[status] ?? STATUS_COLOR.idle } })
            : null,
          h('span', { style: styles.agent }, terminal.agent ?? 'program'),
          status !== undefined && status !== null ? h('span', { style: styles.agent }, `· ${status}`) : null,
          copied === terminal.address ? h('span', { style: styles.agent }, '· copied') : null,
        ),
        terminal.cwd ? h('span', { style: styles.cwd }, terminal.cwd) : null,
      )
    }

    // Rendered by the host when its layout supports this panel; kept exported for
    // that path and for future host versions that accept a panel body.
    function AgentTeamsPanel() {
      const [state, setState] = React.useState({ loading: true, terminals: [], error: null })
      const [copied, setCopied] = React.useState(null)
      const [nonce, setNonce] = React.useState(0)

      React.useEffect(() => {
        let cancelled = false
        const controller = new AbortController()
        fetch(ENDPOINT, { cache: 'no-store', signal: controller.signal })
          .then((response) => response.json())
          .then((body) => {
            if (cancelled) return
            if (body !== null && typeof body === 'object' && 'error' in body) {
              setState({ loading: false, terminals: [], error: String(body.error) })
              return
            }
            const terminals = Array.isArray(body?.terminals) ? body.terminals : []
            setState({ loading: false, terminals, error: null })
          })
          .catch((error) => {
            if (cancelled || error?.name === 'AbortError') return
            setState({ loading: false, terminals: [], error: 'Could not reach the host route.' })
          })
        return () => { cancelled = true; controller.abort() }
      }, [nonce])

      const copy = (address) => {
        try { navigator.clipboard?.writeText(address) } catch { /* clipboard unavailable */ }
        setCopied(address)
        setTimeout(() => setCopied(null), 1200)
      }

      return h('div', { style: styles.root },
        h('div', { style: styles.head },
          h('span', { style: styles.title }, 'Agent Teams'),
          h('button', { type: 'button', style: styles.refresh, onClick: () => setNonce((n) => n + 1) }, 'Refresh'),
        ),
        state.loading ? h('div', { style: styles.note }, 'Reading terminals…') : null,
        state.error !== null && !state.loading
          ? h('div', { style: styles.note }, state.error)
          : null,
        !state.loading && state.error === null && state.terminals.length === 0
          ? h('div', { style: styles.note }, 'No live terminals. Ask the agent to start one.')
          : null,
        ...state.terminals.map((terminal) => h(TerminalRow, {
          key: terminal.address, terminal, onCopy: copy, copied,
        })),
        h('div', { style: styles.tip },
          'Click a terminal to copy its address. Terminals keep running after the session ends.'),
      )
    }

    return {
      inject: ['slots'],
      instances: { AgentTeamsPanel },
      apply(ctx) {
        // The glyph the sidebar draws for this panel, both in the pinned list
        // (`sidebar.panellist`, which delegates here) and beside the panel name.
        ctx.slots.inject('sidebar.panel.icon', () => ctx.slots.register({
          name: 'sidebar.panel.icon',
          id: 'agent-teams',
        }, PanellistIcon))
      },
    }
  },
})
