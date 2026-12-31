<div align="center">
  <img src="public/icon-192.png" alt="FlightFocus icon" width="96" height="96" />
  <h1>FlightFocus</h1>
  <p>An offline-first, low-overhead aviation focus timer for Linux, Web, and Android.</p>
  <p><strong><a href="https://flightfocus-omega.vercel.app">Live Web App → flightfocus-omega.vercel.app</a></strong></p>
  <p>
    <a href="https://flightfocus-omega.vercel.app"><img src="https://img.shields.io/badge/Live-Vercel-15181E?style=flat-square&logo=vercel&logoColor=F5C542" alt="Live Demo on Vercel" /></a>
    <img src="https://img.shields.io/badge/TypeScript-5%2B-15181E?style=flat-square&logo=typescript&logoColor=F5C542" alt="TypeScript" />
    <img src="https://img.shields.io/badge/Preact-11-15181E?style=flat-square&logo=preact&logoColor=F5C542" alt="Preact" />
    <img src="https://img.shields.io/badge/Capacitor-Android-15181E?style=flat-square&logo=capacitor&logoColor=F5C542" alt="Capacitor Android" />
    <img src="https://img.shields.io/badge/License-GPLv3-15181E?style=flat-square&labelColor=0D0F12&color=F5C542" alt="GPLv3 License" />
  </p>
</div>

Inspired by FocusFlight on iOS—built as a free, lightweight, offline-first alternative for Linux and Android.

<!--
## Preview

| Desktop — Booking Deck | Desktop — In-Flight | Android — Mobile Cockpit |
| :---: | :---: | :---: |
| ![Desktop Booking](docs/screenshots/desktop-booking.png) | ![Desktop In-Flight](docs/screenshots/desktop-inflight.png) | ![Android In-Flight](docs/screenshots/android-inflight.png) |
-->

---

## What's Inside

- **3D Globe & Real Airway Corridors:** Interactive MapLibre GL JS map (`3D Globe` and `2D Flat` projections; `Dark`, `Fiord`, and `Satellite` no-API-key styles with offline fallback) rendering curved SID/STAR runway turns and real-world airway corridors across 87 airports and a 14-aircraft fleet (`A320neo`, `A321XLR`, `737 MAX 8`, `E195-E2`, `A350-900`, `A380-800`, `787-9`, `777-300ER`, `747-8`, `ATR 72-600`, `Dash 8-400`, `Concorde`, `G650ER`, `Citation Longitude`).
- **Parallax Cabin Window:** Pure 2D Canvas starboard wing view with real-time phase transitions (`Boarding` → `Taxi` → `Takeoff` → `Cruise` → `Descent` → `Landing`), airport tarmac/runway/PAPI scenery, aircraft-specific wing silhouettes, time-of-day sky lighting (`Auto`, `Dawn`, `Day`, `Golden`, `Night`), night takeoff/landing cabin dimming, starboard green nav light + wingtip strobe, and an interactive draggable shade.
- **Ambient Aviation Realism:** Deterministic local simulation of 20 ambient NPC corridor flights (zero external APIs) with clickable map transponders, a single-line phase-aware ATC radio ticker, simulated upper-air headwind/tailwind (`TAS` vs `GS`), local METAR weather badges feeding window cloud/haze density, procedural Web Audio cabin ambience (5 engine profiles + runway rumble + seatbelt chimes), and an overhead `SEAT BELT` indicator light.
- **Local-First FlightLog:** IndexedDB persistence (with `localStorage` fallback), a 26-week activity heatmap with route tooltips, 8-week duration bar chart, **Pilot Logbook** (hours by aircraft), offline route history globe, collectible stamped boarding pass archive, and 1-click JSON export/import.
- **Built for Low-End Hardware:** Engineered to run quietly on an Intel Core i3-10110U + Intel UHD Graphics + 8 GB RAM—strict 1 Hz drift-free `Date.now()` telemetry, pre-baked static audio buffer, Eco Mode (12 FPS dynamic / static cruise), offscreen canvas caching, zero `backdrop-filter` blur, unmounted inactive renderers, and automatic pause when `document.hidden === true`.

---

## Tech Stack

| Layer | Technology |
| --- | --- |
| UI & State | Preact 11 + TypeScript + Vanilla CSS (custom properties) |
| Build Tooling | Vite 8 + offline Service Worker (`public/sw.js`) |
| Map & Globe | MapLibre GL JS (3D Globe / 2D Mercator, bundled worker, zero API keys) |
| Audio | Pure Web Audio API (procedural cabin noise, engine profiles, chimes) |
| Storage | IndexedDB with `localStorage` fallback + JSON backup |
| Android Packaging | Capacitor 7 (Android 15 safe-area insets + native Immersive Mode) |

---

## Quick Start

### Web Development

```bash
npm install
npm run dev
```

Opens the Vite dev server on `http://127.0.0.1:5173`. Run `npm run typecheck` to verify strict TypeScript types.

### Linux Standalone App

Build the static production bundle, serve `dist/` locally, and launch it in a clean frameless browser window:

```bash
npm install
npm run build
python3 -m http.server 4173 --directory dist --bind 127.0.0.1 &
chromium --app=http://127.0.0.1:4173
```

Substitute `google-chrome` or `brave-browser` if preferred, or run `./start.sh` (`npm run launch`) to handle build, local serving, and cleanup automatically.

### Android Debug APK

Requires JDK 17+ and the Android CLI SDK (`platforms;android-35` and `build-tools;35.0.0`). Set `ANDROID_HOME` or point `android/local.properties` to your SDK path:

```properties
# android/local.properties
sdk.dir=/path/to/android-sdk
```

Then build and assemble the debug APK using low-RAM Gradle flags:

```bash
npm run build
npx cap sync android
cd android
./gradlew assembleDebug --no-daemon -Dorg.gradle.jvmargs="-Xmx2048m -XX:MaxMetaspaceSize=512m"
```

The output APK is written to `android/app/build/outputs/apk/debug/app-debug.apk`. Install over ADB with:

```bash
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

See [ANDROID.md](ANDROID.md) for SDK setup details and native wake-lock / Immersive Mode notes.

---

## Keyboard Shortcuts (In-Flight)

| Key | Action |
| --- | --- |
| `Space` | Pause / resume flight |
| `M` | Mute / unmute cabin audio |
| `F` | Toggle fullscreen (native Immersive Mode on Android) |
| `W` | Cycle view mode (`Wing` → `Horizon` → `Split` → `Pure`) |
| `Esc` | Close active drawer or confirmation dialog |

---

## License

Licensed under the [GNU General Public License v3.0](LICENSE).
