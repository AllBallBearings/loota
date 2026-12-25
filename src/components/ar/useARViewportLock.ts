'use client';

import { useEffect } from 'react';

/**
 * Locks the document viewport and continuously syncs CSS custom properties
 * (`--ar-vv-top`, `--ar-vv-left`, `--ar-vv-width`, `--ar-vv-height`) to
 * `window.visualViewport` while full-screen AR or Walk Saver is active.
 *
 * Why: On iOS Safari (especially iOS 16–26 with floating/collapsing bars and
 * virtual keyboard transitions from the Join form), `position: fixed; inset: 0;
 * height: 100dvh` can drift or stay scrolled vertically so the top HUD row is
 * chopped off behind Safari's status bar or off the top of the visual viewport.
 */
export function useARViewportLock(active: boolean): void {
  useEffect(() => {
    if (!active || typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }

    const root = document.documentElement;
    const body = document.body;

    // Dismiss any focused Join-form input before locking so Safari closes the
    // keyboard and finishes restoring visualViewport cleanly.
    const activeEl = document.activeElement as HTMLElement | null;
    if (activeEl && typeof activeEl.blur === 'function') {
      activeEl.blur();
    }

    root.classList.add('ar-viewport-locked');
    body.classList.add('ar-viewport-locked');

    const syncViewport = () => {
      const vv = window.visualViewport;
      if (vv && vv.height > 0 && vv.width > 0) {
        // When not pinch-zoomed, offsetTop tracks any residual iOS Safari
        // visual-viewport vertical shift so the top HUD stays strictly visible.
        const top = vv.scale <= 1.02 ? Math.max(0, Math.round(vv.offsetTop)) : 0;
        const left = vv.scale <= 1.02 ? Math.max(0, Math.round(vv.offsetLeft)) : 0;
        root.style.setProperty('--ar-vv-top', `${top}px`);
        root.style.setProperty('--ar-vv-left', `${left}px`);
        root.style.setProperty('--ar-vv-width', `${Math.round(vv.width)}px`);
        root.style.setProperty('--ar-vv-height', `${Math.round(vv.height)}px`);
      } else {
        root.style.setProperty('--ar-vv-top', '0px');
        root.style.setProperty('--ar-vv-left', '0px');
        root.style.setProperty('--ar-vv-width', `${window.innerWidth}px`);
        root.style.setProperty('--ar-vv-height', `${window.innerHeight}px`);
      }
    };

    const resetScrollAndSync = () => {
      if (window.scrollX !== 0 || window.scrollY !== 0) {
        window.scrollTo(0, 0);
      }
      syncViewport();
    };

    resetScrollAndSync();
    const rafId = window.requestAnimationFrame(resetScrollAndSync);
    const settleTimer = window.setTimeout(resetScrollAndSync, 140);

    const onOrientationChange = () => {
      resetScrollAndSync();
      window.setTimeout(resetScrollAndSync, 200);
    };

    window.addEventListener('resize', syncViewport);
    window.addEventListener('scroll', resetScrollAndSync, { passive: true });
    window.addEventListener('orientationchange', onOrientationChange);
    window.visualViewport?.addEventListener('resize', syncViewport);
    window.visualViewport?.addEventListener('scroll', syncViewport);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(settleTimer);
      window.removeEventListener('resize', syncViewport);
      window.removeEventListener('scroll', resetScrollAndSync);
      window.removeEventListener('orientationchange', onOrientationChange);
      window.visualViewport?.removeEventListener('resize', syncViewport);
      window.visualViewport?.removeEventListener('scroll', syncViewport);
      root.classList.remove('ar-viewport-locked');
      body.classList.remove('ar-viewport-locked');
      root.style.removeProperty('--ar-vv-top');
      root.style.removeProperty('--ar-vv-left');
      root.style.removeProperty('--ar-vv-width');
      root.style.removeProperty('--ar-vv-height');
    };
  }, [active]);
}
