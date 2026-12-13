import { useEffect, useRef, useState } from 'react';
import { potsAdapter } from '../services/potsAdapter';
import type { WindowActivityState } from '../types/pots';

function readBrowserVisibilityHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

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
  // Once native BrowserWindow state is available, it is authoritative for focus so transient
  // cross-process focus lag or DevTools/titlebar focus cannot pin the renderer in 'unfocused'.
  const browserVisibilityHidden = browserState === 'hidden';
  return nativeState === 'hidden' || browserVisibilityHidden ? 'hidden' : nativeState;
}

export function useWindowActivity(): WindowActivityState {
  const [browserState, setBrowserState] = useState<WindowActivityState>(readBrowserWindowActivity);
  const [nativeState, setNativeState] = useState<WindowActivityState | null>(null);
  const nativeReadyRef = useRef(false);

  const windowActivity = mergeStrictWindowActivity(nativeState, browserState);

  useEffect(() => {
    document.documentElement.dataset.windowActivity = windowActivity;
  }, [windowActivity]);

  useEffect(() => {
    let disposed = false;

    const syncVisibilityState = () => {
      if (nativeReadyRef.current) {
        setBrowserState(readBrowserVisibilityHidden() ? 'hidden' : 'active');
        return;
      }
      setBrowserState(readBrowserWindowActivity());
    };

    const syncFallbackFocusState = () => {
      if (nativeReadyRef.current) return;
      setBrowserState(readBrowserWindowActivity());
    };

    document.addEventListener('visibilitychange', syncVisibilityState);
    window.addEventListener('focus', syncFallbackFocusState);
    window.addEventListener('blur', syncFallbackFocusState);

    void potsAdapter
      .getWindowActivity?.()
      .then((snapshot) => {
        if (disposed) return;
        nativeReadyRef.current = true;
        setNativeState(snapshot.state);
        syncVisibilityState();
      })
      .catch(() => {
        // Fallback to browser visibility/focus state when native IPC query fails.
      });

    const unsubscribe = potsAdapter.onWindowActivityChanged?.((snapshot) => {
      nativeReadyRef.current = true;
      setNativeState(snapshot.state);
      syncVisibilityState();
    });

    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', syncVisibilityState);
      window.removeEventListener('focus', syncFallbackFocusState);
      window.removeEventListener('blur', syncFallbackFocusState);
      unsubscribe?.();
    };
  }, []);

  return windowActivity;
}
