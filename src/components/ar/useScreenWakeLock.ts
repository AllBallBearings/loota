'use client';

import { useEffect } from 'react';

/** Keeps the phone's screen on while `active`. Browsers drop the lock whenever the page is hidden. */
export function useScreenWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return;
    let released = false;
    let lock: WakeLockSentinel | null = null;

    const acquire = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const next = await navigator.wakeLock.request('screen');
        if (released) void next.release();
        else lock = next;
      } catch {
        // Low battery mode can refuse it; the normal screen timeout applies.
      }
    };

    void acquire();
    document.addEventListener('visibilitychange', acquire);
    return () => {
      released = true;
      document.removeEventListener('visibilitychange', acquire);
      void lock?.release().catch(() => {});
    };
  }, [active]);
}
