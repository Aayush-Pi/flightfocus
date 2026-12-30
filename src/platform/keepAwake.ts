/**
 * Lightweight screen keep-awake helper for both web browsers and optional
 * Capacitor Android builds.
 *
 * Strategy (zero extra web bundle dependencies):
 * 1. If running inside a Capacitor native shell that exposes a KeepAwake plugin
 *    (such as `@capacitor-community/keep-awake`), call `keepAwake()` / `allowSleep()`.
 * 2. Otherwise use the standard Web Screen Wake Lock API (`navigator.wakeLock`).
 * 3. Silently no-op if unsupported or rejected by browser/OS policy.
 */

interface CapacitorKeepAwakePlugin {
  keepAwake?: () => Promise<void>;
  allowSleep?: () => Promise<void>;
}

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  Plugins?: {
    KeepAwake?: CapacitorKeepAwakePlugin;
  };
}

function getNativeKeepAwake(): CapacitorKeepAwakePlugin | null {
  if (typeof window === 'undefined') return null;
  const cap = (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor;
  if (!cap?.Plugins?.KeepAwake) return null;
  if (typeof cap.isNativePlatform === 'function' && !cap.isNativePlatform()) {
    return null;
  }
  const plugin = cap.Plugins.KeepAwake;
  if (typeof plugin.keepAwake === 'function' && typeof plugin.allowSleep === 'function') {
    return plugin;
  }
  return null;
}

class ScreenKeepAwakeController {
  private sentinel: WakeLockSentinel | null = null;
  private nativeHeld = false;
  private desired = false;
  private requestToken = 0;

  async acquire(): Promise<void> {
    this.desired = true;
    const token = ++this.requestToken;

    if (typeof document !== 'undefined' && document.hidden) {
      return;
    }

    const nativePlugin = getNativeKeepAwake();
    if (nativePlugin) {
      if (this.nativeHeld) return;
      try {
        await nativePlugin.keepAwake?.();
        if (!this.desired || token !== this.requestToken || document.hidden) {
          await nativePlugin.allowSleep?.();
          return;
        }
        this.nativeHeld = true;
      } catch {
        // Optional native plugin failure should never interrupt a flight.
      }
      return;
    }

    if (this.sentinel) return;
    if (
      typeof navigator === 'undefined' ||
      !navigator.wakeLock ||
      typeof navigator.wakeLock.request !== 'function'
    ) {
      return;
    }

    try {
      const sentinel = await navigator.wakeLock.request('screen');
      if (!this.desired || token !== this.requestToken || document.hidden) {
        void sentinel.release().catch(() => {
          // Ignore already-released sentinel errors.
        });
        return;
      }
      this.sentinel = sentinel;
      sentinel.addEventListener('release', () => {
        if (this.sentinel === sentinel) {
          this.sentinel = null;
        }
      });
    } catch {
      // Wake Lock is optional; ignore permission or unsupported errors.
    }
  }

  release(): void {
    this.desired = false;
    this.requestToken++;

    if (this.nativeHeld) {
      this.nativeHeld = false;
      const nativePlugin = getNativeKeepAwake();
      if (nativePlugin) {
        void nativePlugin.allowSleep?.().catch(() => {
          // Ignore native release errors.
        });
      }
    }

    const sentinel = this.sentinel;
    this.sentinel = null;
    if (sentinel) {
      void sentinel.release().catch(() => {
        // Ignore release errors when browser already released the lock.
      });
    }
  }
}

export function createKeepAwakeController(): ScreenKeepAwakeController {
  return new ScreenKeepAwakeController();
}
