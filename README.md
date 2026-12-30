# FlightFocus

An offline-first calm focus timer modeled after an instrument-grade flight deck. Pick a focus duration, board a geodesic route between 87 real airports, tear the boarding pass, and work beside a procedural cabin window and live route map.

Design inspiration: Braun / Dieter Rams matte instruments and classic airport departure boards — obsidian (`#0D0F12`), crisp hairlines, signal amber (`#F5C542`), system monospace numerals (`tabular-nums`), zero neon glows, zero blur filters, and zero network dependencies.

## Features

- **Book Flight**
  - Precision duration scrubber (5–180 min, 5 min steps) with quick presets (`25m`, `45m`, `60m`, `90m`, `120m`)
  - 87 offline airports across `IN`, `EU`, `US`, and `GLOBAL` with duration-matched route recommendations and random route picker
  - 8 aircraft profiles (A320neo, A350-900, 787-9, 777-300ER, 747-8, ATR 72-600, G650, Concorde) with distinct wing/winglet silhouettes, engine counts, cruise speeds, and altitudes
  - Cabin seat selector, custom focus intent tags, and interactive perforated boarding pass tear stub
- **In-Flight HUD**
  - Drift-free `Date.now()` timer with pause/resume, automatic reload recovery, overdue arrival handling, and screen keep-awake
  - Four view modes: **Wing**, **Horizon**, **Split**, and **Pure** (zero-canvas distraction-free timer), plus expandable full-screen **Map**
  - Offline **FlightMap**: 3D orthographic globe (drag/zoom/re-center) and 2D Natural Earth projection with great-circle arcs and runway alignment vectors
  - Procedural **CabinWindow**: aircraft-specific wings, engine nacelles, time-of-day sky lighting (`Auto`, `Dawn`, `Day`, `Golden`, `Night`), parallax clouds, stars/city lights, and draggable ribbed window shade
  - Synthesized **CabinAudioEngine**: pure Web Audio filtered airflow noise, twin-engine harmonic hum, and phase-triggered seatbelt chimes (zero audio asset files)
- **Flight Log**
  - Local IndexedDB persistence (with `localStorage` fallback)
  - KPI strip (hours, distance in `KM`/`NM`, streak, airports visited, completed flights)
  - 90-day focus heatmap, 8-week bar chart, intent breakdown, route history map, boarding pass archive, and JSON backup import/export

## Keyboard Shortcuts (In-Flight)

| Key | Action |
| --- | --- |
| `Space` | Pause / resume flight |
| `M` | Mute / unmute cabin audio |
| `F` | Toggle fullscreen |
| `W` | Cycle view mode (`Wing` → `Horizon` → `Split` → `Pure`) |
| `Esc` | Dismiss abort confirmation modal |

## Getting Started

```bash
npm install
npm run build
npm run launch
```

`npm run launch` executes [`start.sh`](start.sh), which serves `dist/` on `http://127.0.0.1:4173`, opens it in a standalone browser app window when available (Chrome/Chromium/Brave), and shuts down cleanly on `Ctrl-C`. Pass `./start.sh --build` to force a fresh production build first.

### Development Scripts

- `npm run dev` — start the Vite dev server (`127.0.0.1:5173`)
- `npm run typecheck` — run strict TypeScript typechecking (`tsc --noEmit`)
- `npm run build` — build the production bundle into `dist/`
- `npm run preview` — serve `dist/` on `127.0.0.1:4173`
- `npm run android:add` — generate the Capacitor Android project
- `npm run android:sync` — rebuild web assets and sync into Android

## Hardware & Performance Architecture

Engineered to stay quiet and cool on modest laptops (e.g., Intel Core i3-10110U / Intel UHD / 8 GB RAM):

- **Lean offline bundle:** ~104 kB total gzipped (including bundled `world-atlas/countries-110m.json` TopoJSON parsed once at module load).
- **Strict render budget:** Both `FlightMap` and `CabinWindow` cap rendering at `<= 30 FPS`, cap canvas DPR at `<= 2`, stop idle `requestAnimationFrame` loops, and suspend rendering when `document.hidden === true`, paused, in `Pure` mode, or when the window shade is fully closed (`100%`).
- **No heavy compositing:** Zero `backdrop-filter: blur()`, zero drop-shadow layers, zero continuous CSS filter animations, and pre-generated deterministic sky/cloud/light arrays to avoid per-frame GC churn.
- **Offline PWA:** Includes `public/manifest.json` and a cache-first service worker (`public/sw.js`).

## Android Build

See [ANDROID.md](ANDROID.md) for Capacitor prerequisites, Android build commands, wake-lock setup, and offline WebView notes.
