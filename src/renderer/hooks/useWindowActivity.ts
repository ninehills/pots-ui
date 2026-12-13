import { useEffect, useState } from 'react';
import { potsAdapter } from '../services/potsAdapter';
import type { WindowActivityState } from '../types/pots';

const ACTIVITY_STRICTNESS: Readonly<Record<WindowActivityState, number>> = {
  active: 0,
  unfocused: 1,
  hidden: 2,
};

function readBrowserWindowActivity(): WindowActivityState {
  if (typeof document === 'undefined') return 'active';
  if (document.visibilityState === 'hidden') return 'hidden';
  return document.hasFocus() ? 'active' : 'unfocused';
}

export function mergeStrictWindowActivity(
  nativeState: WindowActivityState | null,
  browserState: WindowActivityState,
): WindowActivityState {
  if (nativeState === null) return browserState;
  return ACTIVITY_STRICTNESS[nativeState] >= ACTIVITY_STRICTNESS[browserState]
    ? nativeState
    : browserState;
}

export function useWindowActivity(): WindowActivityState {
  const [browserState, setBrowserState] = useState<WindowActivityState>(readBrowserWindowActivity);
  const [nativeState, setNativeState] = useState<WindowActivityState | null>(null);

  const windowActivity = mergeStrictWindowActivity(nativeState, browserState);

  useEffect(() => {
    document.documentElement.dataset.windowActivity = windowActivity;
  }, [windowActivity]);

  useEffect(() => {
    let disposed = false;

    const syncBrowserState = () => {
      setBrowserState(readBrowserWindowActivity());
    };

    document.addEventListener('visibilitychange', syncBrowserState);
    window.addEventListener('focus', syncBrowserState);
    window.addEventListener('blur', syncBrowserState);

    void potsAdapter
      .getWindowActivity?.()
      .then((snapshot) => {
        if (disposed) return;
        setNativeState(snapshot.state);
        // Re-read browser focus/visibility synchronously to avoid stale state when focus shifts during IPC startup.
        syncBrowserState();
      })
      .catch(() => {
        // Fallback to browser visibility/focus state when native IPC query fails.
      });

    const unsubscribe = potsAdapter.onWindowActivityChanged?.((snapshot) => {
      setNativeState(snapshot.state);
      syncBrowserState();
    });

    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', syncBrowserState);
      window.removeEventListener('focus', syncBrowserState);
      window.removeEventListener('blur', syncBrowserState);
      unsubscribe?.();
    };
  }, []);

  return windowActivity;
}
