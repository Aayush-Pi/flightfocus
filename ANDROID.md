# Android Packaging Guide (Capacitor)

FlightFocus ships with a lean [Capacitor](https://capacitorjs.com/) configuration (`capacitor.config.json`) that wraps the offline `dist/` web build into a native Android WebView without pulling native code into the web bundle.

> Note: `capacitor.config.json` is used instead of `capacitor.config.ts` because `@capacitor/cli` v7's `.ts` config loader expects the pre-TS-7 `typescript` JS `transpileModule` API, while this project uses TypeScript 7. An `android/` directory is intentionally **not** committed to this repository until you generate it on a machine with the Android SDK installed.

## Prerequisites

- **Node.js** 20+ and npm (Capacitor CLI v7)
- **JDK 17** (recommended for Android Gradle Plugin) or compatible JDK
- **Android SDK** with:
  - Platform Tools (`adb`)
  - Android SDK Platform (API 34 or newer)
  - Android Build Tools
  - `ANDROID_HOME` (or `ANDROID_SDK_ROOT`) exported in your shell
- **Gradle** (included automatically via `./gradlew` once `npx cap add android` generates the project)

## Step-by-Step Build

1. **Install dependencies** (if you haven't already):

   ```bash
   npm install
   ```

2. **Install the Android platform package and generate the project**:

   ```bash
   npm install @capacitor/android@7
   npm run build
   npm run android:add
   ```

   (`npm run android:add` runs `npx cap add android`.)

3. **Sync the latest web bundle into Android**:

   ```bash
   npm run android:sync
   ```

   (`npm run android:sync` runs `npm run build && npx cap sync android`.)

4. **Build a debug APK with Gradle**:

   ```bash
   cd android
   ./gradlew assembleDebug
   ```

   The output APK will be located at:

   ```text
   android/app/build/outputs/apk/debug/app-debug.apk
   ```

5. **Optional: open in Android Studio** (for signing release builds or running on an emulator):

   ```bash
   npx cap open android
   ```

## Installing on a Device

With USB debugging enabled:

```bash
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

## Screen Keep-Awake (Wake Lock)

During an active, running flight, FlightFocus keeps the screen awake using [`src/platform/keepAwake.ts`](src/platform/keepAwake.ts):

- **Web / Android WebView (default):** Uses the standard `navigator.wakeLock.request('screen')` API when supported, and cleanly releases it on pause, exit, arrival, or when backgrounded.
- **Optional native keep-awake:** If you want native `FLAG_KEEP_SCREEN_ON` behavior on older WebViews, install the community plugin inside your Android build environment:

  ```bash
  npm install @capacitor-community/keep-awake
  npm run android:sync
  ```

  `keepAwake.ts` detects `window.Capacitor.Plugins.KeepAwake` automatically at runtime, so the web build stays zero-bloat whether or not the plugin is installed.

## Offline WebView Notes

- `capacitor.config.json` sets `webDir: 'dist'`, `backgroundColor: '#0D0F12'`, `android.allowMixedContent: false`, and `server.androidScheme: 'https'`.
- All world map geometry (`world-atlas` TopoJSON), 87 airports, 8 aircraft, styles, and synthesized Web Audio cabin ambience are bundled directly inside `dist/` and served locally from the APK.
- Zero internet permission or external network calls are required for core operation.
- For release builds, keep `android.webContentsDebuggingEnabled: false` (the configured default).
- Session logs and settings persist locally via IndexedDB with a `localStorage` fallback inside the WebView storage sandbox. Use **Flight Log → Export JSON** to back up records externally.
