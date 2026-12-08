import { useEffect, useRef } from "react";
import type * as LeafletNs from "leaflet";
import { TILES } from "./tiles";

/**
 * Loads Leaflet from our own site, on the pages that show a map.
 *
 * The files in `public/vendor/leaflet-<version>/` are a byte-for-byte copy of
 * the `leaflet` npm package (`src/lib/leaflet.test.ts` fails if they differ),
 * so the map code is covered by the lockfile like every other dependency and
 * no other host can change what runs on our pages. The Content-Security-Policy
 * therefore allows scripts from `'self'` only.
 *
 * It is still fetched at runtime rather than imported, so Leaflet stays out of
 * the shop's first download. Markers are drawn by `pinIcon` and `depotIcon`
 * below; see `styled` for the rule the policy puts on them.
 */
export const LEAFLET_VERSION = "1.9.4";
export const LEAFLET_BASE = `/vendor/leaflet-${LEAFLET_VERSION}`;
const CSS_URL = `${LEAFLET_BASE}/leaflet.css`;
const JS_URL = `${LEAFLET_BASE}/leaflet.js`;

declare global {
  interface Window {
    L?: typeof LeafletNs;
  }
}

let loading: Promise<typeof LeafletNs> | null = null;

/** Idempotent loader: concurrent callers share one promise. */
export function loadLeaflet(): Promise<typeof LeafletNs> {
  if (window.L) return Promise.resolve(window.L);
  if (loading) return loading;

  loading = new Promise((resolve, reject) => {
    if (!document.querySelector(`link[href="${CSS_URL}"]`)) {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = CSS_URL;
      document.head.appendChild(link);
    }
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${JS_URL}"]`);
    const script = existing ?? document.createElement("script");
    const done = () => {
      if (window.L) resolve(window.L);
      else reject(new Error("Leaflet failed to initialise."));
    };
    script.addEventListener("load", done, { once: true });
    script.addEventListener("error", () => reject(new Error("Could not load the map library.")), {
      once: true,
    });
    if (!existing) {
      script.src = JS_URL;
      script.async = true;
      document.head.appendChild(script);
    }
  });
  return loading;
}

/** Hex "#rrggbb" at a given opacity, for tinted fills/badges. */
export function withAlpha(hex: string, alpha: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m || !m[1]) return `rgba(115,115,115,${alpha})`;
  const int = parseInt(m[1], 16);
  const r = (int >> 16) & 255;
  const g = (int >> 8) & 255;
  const b = int & 255;
  return `rgba(${r},${g},${b},${alpha})`;
}

/**
 * Builds an element and styles it through the style object.
 *
 * The site's Content-Security-Policy has no 'unsafe-inline' in style-src, so a
 * `style="..."` attribute inside an HTML string is thrown away by the browser:
 * the marker stays on the map with no shape and no colour. Styles set from
 * script on `element.style` are allowed. Never pass Leaflet an HTML string
 * that carries a style attribute.
 */
function styled(tag: "div" | "span", css: Partial<CSSStyleDeclaration>, text?: string) {
  const el = document.createElement(tag);
  Object.assign(el.style, css);
  if (text !== undefined) el.textContent = text;
  return el;
}

/**
 * DivIcon marker: a teardrop pin in the route colour, which is far cheaper
 * than shipping image sprites.
 */
export function pinIcon(L: typeof LeafletNs, color: string, label: string, emphasised: boolean) {
  const size = emphasised ? 34 : 28;
  const drop = styled("div", {
    width: `${size}px`,
    height: `${size}px`,
    boxSizing: "border-box",
    borderRadius: "50% 50% 50% 0",
    transform: "rotate(-45deg)",
    background: color,
    border: `${emphasised ? 3 : 2}px solid #fff`,
    boxShadow: "0 2px 6px rgba(0,0,0,.35)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  });
  drop.appendChild(
    styled(
      "span",
      {
        transform: "rotate(45deg)",
        font: `700 ${size * 0.4}px/1 ui-sans-serif,system-ui,sans-serif`,
        color: "#fff",
        textShadow: "0 1px 1px rgba(0,0,0,.3)",
      },
      label
    )
  );
  return L.divIcon({
    html: drop,
    className: "kwamaiko-pin",
    iconSize: [size, size],
    iconAnchor: [size / 2, size],
    popupAnchor: [0, -size],
  });
}

/** Small square badge used for the depot marker. */
export function depotIcon(L: typeof LeafletNs) {
  const badge = styled(
    "div",
    {
      width: "26px",
      height: "26px",
      boxSizing: "border-box",
      background: "#111",
      border: "3px solid #ffe500",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      font: "700 13px/1 ui-sans-serif,system-ui,sans-serif",
      color: "#ffe500",
      boxShadow: "0 2px 6px rgba(0,0,0,.35)",
    },
    "K"
  );
  return L.divIcon({
    html: badge,
    className: "kwamaiko-depot",
    iconSize: [26, 26],
    iconAnchor: [13, 13],
    popupAnchor: [0, -13],
  });
}

/**
 * Mounts a Leaflet map into the returned ref. Kept deliberately thin: all
 * business state lives in React, this just mirrors it onto the map.
 */
export function useLeafletMap(
  center: [number, number],
  zoom: number,
  onReady?: (L: typeof LeafletNs, map: LeafletNs.Map) => void
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<LeafletNs.Map | null>(null);

  useEffect(() => {
    let cancelled = false;
    const container = containerRef.current;
    if (!container) return;

    void loadLeaflet()
      .then((L) => {
        if (cancelled || !containerRef.current || mapRef.current) return;
        const map = L.map(containerRef.current, {
          center,
          zoom,
          zoomControl: true,
          attributionControl: true,
          scrollWheelZoom: false, // page scroll stays usable on the dashboard
        });
        L.tileLayer(TILES.url, TILES.options).addTo(map);
        mapRef.current = map;
        onReady?.(L, map);
      })
      .catch(() => {
        /* the caller renders its own fallback notice */
      });

    return () => {
      cancelled = true;
      mapRef.current?.remove();
      mapRef.current = null;
    };
    // Center/zoom are initial values only; changing them must not rebuild the map.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { containerRef, mapRef };
}
