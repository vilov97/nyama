/**
 * Light or dark staff screens. The choice is per device, kept in the
 * browser, and light until someone turns dark on. It applies to the staff
 * screens only (everything inside PortalShell for a staff role): the shop
 * and the home page are not affected.
 *
 * Dark is done in src/index.css by giving the colour names other values
 * while <html data-theme="dark"> is set, so no screen needs its own dark
 * styles. Covered by theme.test.tsx.
 */
import { useCallback, useEffect, useLayoutEffect, useState } from "react";

export type Theme = "light" | "dark";

export const THEME_KEY = "kwamaiko.theme";
const EVENT = "kwamaiko:theme";

/** The stored choice. Anything but "dark" is light, and so is a browser that refuses storage. */
export function readTheme(): Theme {
  try {
    return window.localStorage.getItem(THEME_KEY) === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

export function storeTheme(theme: Theme): void {
  try {
    if (theme === "dark") window.localStorage.setItem(THEME_KEY, "dark");
    else window.localStorage.removeItem(THEME_KEY);
  } catch {
    // Private mode or storage switched off: the choice lasts until the page is reloaded.
  }
  window.dispatchEvent(new CustomEvent<Theme>(EVENT, { detail: theme }));
}

/**
 * The theme for a staff screen. While `enabled`, the choice is put on <html>
 * so the whole page follows it, and taken off again when the screen is left,
 * so the shop stays light. Another tab changing the choice changes this one.
 */
export function useTheme(enabled: boolean): { theme: Theme; toggle: () => void } {
  const [theme, setTheme] = useState<Theme>(readTheme);

  useEffect(() => {
    const onChange = (e: Event) => setTheme((e as CustomEvent<Theme>).detail === "dark" ? "dark" : "light");
    const onStorage = (e: StorageEvent) => {
      if (e.key === THEME_KEY || e.key === null) setTheme(readTheme());
    };
    window.addEventListener(EVENT, onChange);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(EVENT, onChange);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  // Before the browser paints, so a dark screen never shows light first.
  useLayoutEffect(() => {
    if (!enabled) return;
    const root = document.documentElement;
    if (theme === "dark") root.setAttribute("data-theme", "dark");
    else root.removeAttribute("data-theme");
    return () => root.removeAttribute("data-theme");
  }, [enabled, theme]);

  const toggle = useCallback(() => {
    const next: Theme = readTheme() === "dark" ? "light" : "dark";
    setTheme(next);
    storeTheme(next);
  }, []);

  return { theme: enabled ? theme : "light", toggle };
}
