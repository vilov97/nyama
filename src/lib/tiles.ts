/**
 * Where the map background comes from.
 *
 * With a MapTiler key the maps use MapTiler's raster tiles. Without one they
 * fall back to OpenStreetMap's public tile servers, which are fine for local
 * development but carry no service guarantee and refuse any request that
 * arrives without a Referer header (they answer with "Access blocked" tiles).
 *
 * The key is a browser key: it ships in the page and is visible to anyone, so
 * it must never be a secret. Restrict it to our origins in the MapTiler
 * dashboard instead.
 */

export type TileSource = {
  provider: "maptiler" | "osm";
  url: string;
  options: {
    attribution: string;
    maxZoom: number;
    minZoom?: number;
    tileSize?: number;
    zoomOffset?: number;
  };
};

const OSM_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';

const MAPTILER_ATTRIBUTION =
  '<a href="https://www.maptiler.com/copyright/" target="_blank" rel="noopener">&copy; MapTiler</a> ' +
  '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">&copy; OpenStreetMap contributors</a>';

/** MapTiler keys are short alphanumeric tokens; anything else is a misconfiguration. */
const KEY_SHAPE = /^[A-Za-z0-9]{8,64}$/;

/** The key if it looks like one, otherwise null. */
export function maptilerKey(key: string | null | undefined): string | null {
  const trimmed = (key ?? "").trim();
  return KEY_SHAPE.test(trimmed) ? trimmed : null;
}

export function tileSource(key: string | null | undefined): TileSource {
  const trimmed = maptilerKey(key);
  if (trimmed) {
    return {
      provider: "maptiler",
      // 512px tiles: a quarter of the requests of 256px tiles for the same view,
      // which matters because the free plan is metered per tile request.
      url: `https://api.maptiler.com/maps/streets-v2/{z}/{x}/{y}.png?key=${trimmed}`,
      options: {
        attribution: MAPTILER_ATTRIBUTION,
        tileSize: 512,
        zoomOffset: -1,
        minZoom: 1,
        maxZoom: 19,
      },
    };
  }
  return {
    provider: "osm",
    url: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
    options: { attribution: OSM_ATTRIBUTION, maxZoom: 19 },
  };
}

/** The source both maps use, resolved once from the build-time environment. */
export const TILES: TileSource = tileSource(
  import.meta.env.VITE_MAPTILER_KEY as string | undefined
);
