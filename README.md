# FlightFocus

An offline-first calm focus timer modeled after an instrument-grade flight deck. Pick a focus duration, board a geodesic route between 87 real airports, tear the boarding pass, and work beside a procedural cabin window and live route map.

Design inspiration: Braun / Dieter Rams matte instruments and classic airport departure boards — obsidian (`#0D0F12`), crisp hairlines, signal amber (`#F5C542`), system monospace numerals (`tabular-nums`), zero neon glows, zero blur filters, and offline-resilient operation (graceful tile fallback when disconnected).

## Features

- **Book Flight**
  - Precision duration scrubber (5–180 min, 5 min steps) with quick presets (`25m`, `45m`, `60m`, `90m`, `120m`)
  - 87 offline airports across `IN`, `EU`, `US`, and `GLOBAL` with duration-matched route recommendations and random route picker
  - 14 real-world aircraft across `Narrowbody` (A320neo, A321XLR, B737 MAX 8, E195-E2), `Widebody` (A350-900, A380-800, B787-9, B777-300ER, B747-8), `Regional` (ATR 72-600, Dash 8-400), and `Specialty` (Concorde, G650ER, Citation Longitude) via category-filtered `AircraftSelector` cards with shaded top-down SVG silhouettes (`g650` legacy alias maps seamlessly to `g650er`)
  - Cabin seat selector, custom focus intent tags, editable/re-rollable departure gate, and tactile horizontal boarding pass with drag-or-click tear-to-board stub and `BOARDED` ink stamp
- **In-Flight HUD**
  - Drift-free `Date.now()` timer with pause/resume, automatic reload recovery, overdue arrival handling, and screen keep-awake
  - Four view modes: **Wing**, **Horizon**, **Split**, and **Pure** (zero-canvas distraction-free timer), plus expandable full-screen **Map**
  - **FlightMap (MapLibre GL JS 3D Globe)**: interactive `3D` globe and `2D` flat Mercator views with 3 free, no-API-key styles (`DARK` OpenFreeMap Dark Aviation, `FIORD` OpenFreeMap Fiord Slate, `SAT` Esri World Imagery) and graceful offline fallback banner keeping routes and telemetry active
  - **Realistic Airway Corridors**: `src/data/corridors.json` bidirectional airway paths with SID/STAR runway alignment turns, geodesic Catmull-Rom splines, antimeridian-safe GeoJSON route splitting, and Follow Plane / Free Roam + `RE-CENTER` camera tracking
  - **Aircraft Map Icons & Transponder Card**: 14 metallic/matte shaded top-down SVG aircraft silhouettes with altitude-offset ground shadow, port/starboard nav lights, high-altitude cruise contrails (zero contrails on turboprops), and click-to-toggle live transponder card (flight number, aircraft, altitude, ground speed, true heading, distance remaining)
  - Procedural **CabinWindow**: container-query-scaled rounded aircraft bezel with zero distortion across desktop, mobile, and split panes; all 14 aircraft wing & engine silhouettes (split-scimitar, wingtip fences, raked/blended tips, spinning turboprop discs, ogival delta, clean aft-engined bizjets) with phase-accurate wing-flex & vibration; time-of-day sky lighting (`Auto`, `Dawn`, `Day`, `Golden`, `Night`); layered airport & runway parallax scenery (terminal bays, jet bridges, ATC tower beacon, GSE, blue/green taxiway lights, wig-wag hold-short bars, runway piano keys, distance signs, approach lights, and 4-light PAPI glideslope indicator); and draggable ribbed window shade
  - Synthesized **CabinAudioEngine**: pure Web Audio filtered airflow noise, 5 engine-specific acoustic profiles (`twin-jet`, `quad-jet`, `turboprop` blade-pass AM pulse, `supersonic`, `bizjet`), ground runway-rumble vibration below 1,500 ft (`TAXI`/`TAKEOFF_CLIMB`/`LANDING`), and phase-triggered seatbelt chimes (zero audio asset files)
- **Flight Log**
  - Local IndexedDB persistence (with `localStorage` fallback), preserving boarding `gate` metadata and legacy backups
  - KPI strip (hours, distance in `KM`/`NM`, streak, airports visited, completed flights)
  - 26-week (182-day) SVG activity heatmap with hover/tap/keyboard route tooltips, 8-week bar chart, intent breakdown, route history map, collectible stamped boarding pass archive (`ARRIVED` / `DIVERTED` with perforated stub & barcode), and JSON backup import/export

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

- **Lean bundled assets:** ~348 kB gzipped app shell (`index.js` + `index.css`) plus self-contained MapLibre worker (`maplibre-gl-worker-*.mjs`, 507 kB raw) with zero API keys and no legacy D3/TopoJSON runtime dependency.
- **Strict render budget:** `FlightMap` caps `pixelRatio <= 1.5`, hides heavy `fill-extrusion` 3D buildings, throttles telemetry/GeoJSON updates to ~15 Hz (`65ms`), and pauses on `document.hidden`. `CabinWindow` caps rendering at `<= 30 FPS`, caps DPR at `<= 1.5`, stops idle `requestAnimationFrame` loops, and suspends rendering when hidden, paused, in `Pure` mode, or when the window shade is fully closed (`100%`).
- **No heavy compositing:** Zero `backdrop-filter: blur()`, zero drop-shadow layers, zero continuous CSS filter animations, and pre-generated deterministic sky/cloud/light arrays to avoid per-frame GC churn.
- **Offline PWA:** Includes `public/manifest.json` and a cache-first service worker (`public/sw.js`).

## Android Build

See [ANDROID.md](ANDROID.md) for Capacitor prerequisites, Android build commands, wake-lock setup, and offline WebView notes.
