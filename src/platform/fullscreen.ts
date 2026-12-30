/**
 * Fullscreen / Android Immersive Mode helper for FlightFocus.
 *
 * Strategy:
 * - On native Android (Capacitor shell exposing `window.AndroidFullscreen`),
 *   delegate to the native bridge so system bars hide cleanly with transient
 *   swipe-to-reveal behavior and dispatch `androidfullscreenchange` events.
 * - On desktop and mobile web browsers, fall back to the Fullscreen API and
 *   listen to `fullscreenchange` (plus legacy `webkitfullscreenchange`).
 */

interface AndroidFullscreenBridge {
  setImmersive?: (enabled: boolean) => void;
  isImmersive?: () => boolean;
}

interface WebkitDocument extends Document {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
}

interface WebkitElement extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

declare global {
  interface Window {
    AndroidFullscreen?: AndroidFullscreenBridge;
  }
}

const NATIVE_EVENT_NAME = 'androidfullscreenchange';

let nativeImmersiveState = false;

function readNativeImmersiveState(): boolean {
  if (typeof window === 'undefined') return false;
  const bridge = window.AndroidFullscreen;
  if (typeof bridge?.isImmersive === 'function') {
    try {
      nativeImmersiveState = Boolean(bridge.isImmersive());
    } catch {
      // Keep last known local state if bridge query throws.
    }
  }
  return nativeImmersiveState;
}

export function isNativeAndroidFullscreen(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.AndroidFullscreen?.setImmersive === 'function'
  );
}

export function getFullscreenState(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return false;
  }
  if (isNativeAndroidFullscreen()) {
    return readNativeImmersiveState();
  }
  const doc = document as WebkitDocument;
  return Boolean(document.fullscreenElement ?? doc.webkitFullscreenElement);
}

export async function setFullscreenState(enabled: boolean): Promise<boolean> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return false;
  }

  if (isNativeAndroidFullscreen()) {
    const previous = readNativeImmersiveState();
    try {
      nativeImmersiveState = enabled;
      window.AndroidFullscreen?.setImmersive?.(enabled);
      return readNativeImmersiveState();
    } catch {
      nativeImmersiveState = previous;
      return readNativeImmersiveState();
    }
  }

  const doc = document as WebkitDocument;
  const el = document.documentElement as WebkitElement;

  try {
    if (enabled) {
      if (getFullscreenState()) return true;
      if (typeof el.requestFullscreen === 'function') {
        await el.requestFullscreen();
      } else if (typeof el.webkitRequestFullscreen === 'function') {
        await el.webkitRequestFullscreen();
      }
    } else {
      if (!getFullscreenState()) return false;
      if (typeof document.exitFullscreen === 'function') {
        await document.exitFullscreen();
      } else if (typeof doc.webkitExitFullscreen === 'function') {
        await doc.webkitExitFullscreen();
      }
    }
  } catch {
    // Fullscreen can be rejected by browser policy or unsupported platforms.
  }

  return getFullscreenState();
}

export function toggleFullscreenState(): Promise<boolean> {
  return setFullscreenState(!getFullscreenState());
}

export function subscribeFullscreenChange(
  listener: (isFullscreen: boolean) => void
): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return () => {};
  }

  if (isNativeAndroidFullscreen()) {
    const handleNativeChange = (event: Event) => {
      const detail = (event as CustomEvent<{ immersive?: unknown }>).detail;
      if (detail && typeof detail.immersive === 'boolean') {
        nativeImmersiveState = detail.immersive;
        listener(detail.immersive);
        return;
      }
      listener(getFullscreenState());
    };
    window.addEventListener(NATIVE_EVENT_NAME, handleNativeChange);
    return () => {
      window.removeEventListener(NATIVE_EVENT_NAME, handleNativeChange);
    };
  }

  const handleWebChange = () => {
    listener(getFullscreenState());
  };
  document.addEventListener('fullscreenchange', handleWebChange);
  document.addEventListener('webkitfullscreenchange', handleWebChange);
  return () => {
    document.removeEventListener('fullscreenchange', handleWebChange);
    document.removeEventListener('webkitfullscreenchange', handleWebChange);
  };
}
