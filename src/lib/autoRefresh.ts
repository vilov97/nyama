import { useEffect, useRef } from "react";

/** How often a staff screen asks the database whether anything changed. */
export const AUTO_REFRESH_MS = 20_000;

/**
 * Keeps a screen up to date without anyone pressing Refresh.
 *
 * `refresh` runs on a timer while the page is in view, and at once when the
 * person comes back to the tab or the window. It does not run while `paused`
 * (the person is in the middle of something) or while the previous run is
 * still waiting for its answer, so slow networks do not pile requests up.
 *
 * A hidden tab asks nothing: a screen nobody is looking at costs no requests.
 * The exception is `whenHidden`: a screen that can make a sound for a new
 * order passes a function that says so, and then keeps checking in the
 * background, because being heard is the point of the sound. (The browser
 * slows a hidden tab's timers, to about once a minute after a few minutes.)
 */
export function useAutoRefresh(
  refresh: () => Promise<void>,
  paused: boolean,
  everyMs = AUTO_REFRESH_MS,
  whenHidden?: () => boolean
): void {
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const whenHiddenRef = useRef(whenHidden);
  whenHiddenRef.current = whenHidden;
  const waiting = useRef(false);

  useEffect(() => {
    const check = () => {
      if (pausedRef.current || waiting.current) return;
      if (document.visibilityState !== "visible" && !whenHiddenRef.current?.()) return;
      waiting.current = true;
      void refreshRef
        .current()
        .catch(() => undefined)
        .finally(() => {
          waiting.current = false;
        });
    };
    const timer = window.setInterval(check, everyMs);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, [everyMs]);
}

/**
 * True when two answers from the database hold the same rows. A background
 * check that found nothing new then leaves the screen's state untouched, so
 * lists and the map are not redrawn for nothing.
 */
export function sameData(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
