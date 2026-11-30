/**
 * Address search: turns what someone typed ("Pheroze", "Yaya Centre") into
 * places with coordinates, so a pin can be put near the right spot.
 *
 * It uses MapTiler's geocoding API with the same browser key as the map
 * tiles. Results are streets, estates and landmarks, not house numbers: the
 * person placing the pin still has to check it on the map.
 *
 * What is typed in the box is sent to MapTiler. Nothing else about the order
 * or the customer is.
 */
import { DEPOT, type LatLng } from "./dispatch";
import { maptilerKey } from "./tiles";

export type Place = {
  /** Stable within one result list. */
  id: string;
  /** "Pheroze Nowrojee Road" */
  title: string;
  /** "Kilimani, Westlands, Nairobi": enough to tell two streets of one name apart. */
  detail: string;
  lat: number;
  lng: number;
  /** "map" came from the address search, "used" from this customer's earlier orders. */
  source: "map" | "used";
};

/** Shorter than this and the search would only return noise. */
export const MIN_QUERY = 3;
const LIMIT = 5;

const KEY = maptilerKey(import.meta.env.VITE_MAPTILER_KEY as string | undefined);

/** False when the build has no map key: the screen then offers no address search. */
export const GEOCODING_ON = KEY !== null;

/** The request for a search, or null when there is nothing worth asking. */
export function geocodeUrl(query: string, key: string | null, near: LatLng = DEPOT): string | null {
  const q = query.trim().replace(/\s+/g, " ");
  if (!key || q.length < MIN_QUERY) return null;
  const params = new URLSearchParams({
    key,
    // Kenya only, and places near the butchery first.
    country: "ke",
    proximity: `${near.lng},${near.lat}`,
    language: "en",
    limit: String(LIMIT),
  });
  // A semicolon would start a second query in MapTiler's batch syntax.
  return `https://api.maptiler.com/geocoding/${encodeURIComponent(q.replace(/;/g, " "))}.json?${params}`;
}

type Context = { id?: unknown; text?: unknown };
type Feature = {
  id?: unknown;
  text?: unknown;
  place_name?: unknown;
  center?: unknown;
  context?: unknown;
};

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** "Kilimani sublocation" and "Mowlem ward" are the same area names with an office suffix. */
const plainArea = (name: string) => name.replace(/\s+(sublocation|location|ward|division|sub-county|subcounty|constituency)$/i, "");

/** The levels worth showing, nearest first. The rest (postcode, river, timezone, continent) is noise. */
const AREA_LEVELS = ["neighbourhood", "locality", "municipal_district", "municipality", "joint_municipality", "place", "county"];

function detailOf(feature: Feature, title: string): string {
  const context = Array.isArray(feature.context) ? (feature.context as Context[]) : [];
  const parts: string[] = [];
  for (const level of AREA_LEVELS) {
    const hit = context.find((c) => str(c.id).startsWith(`${level}.`));
    const name = hit ? plainArea(str(hit.text)) : "";
    if (!name || name.toLowerCase() === title.toLowerCase()) continue;
    if (!parts.some((p) => p.toLowerCase() === name.toLowerCase())) parts.push(name);
  }
  if (parts.length > 0) return parts.slice(0, 3).join(", ");
  // No usable context: fall back to MapTiler's own line, without the title it starts with.
  const line = str(feature.place_name);
  return line.toLowerCase().startsWith(title.toLowerCase()) ? line.slice(title.length).replace(/^[,\s]+/, "") : line;
}

/** Reads a MapTiler geocoding answer. Anything without a name or a sane position is dropped. */
export function parsePlaces(json: unknown): Place[] {
  const features = (json as { features?: unknown } | null)?.features;
  if (!Array.isArray(features)) return [];
  const places: Place[] = [];
  for (const raw of features as Feature[]) {
    const title = str(raw?.text) || str(raw?.place_name).split(",")[0]!.trim();
    const center = Array.isArray(raw?.center) ? (raw.center as unknown[]) : [];
    const lng = center[0];
    const lat = center[1];
    if (!title || typeof lat !== "number" || typeof lng !== "number") continue;
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
    places.push({
      id: str(raw.id) || `${lat},${lng}`,
      title,
      detail: detailOf(raw, title),
      lat,
      lng,
      source: "map",
    });
  }
  return places;
}

/** What goes into the address box when a place is picked: the name and its nearest area. */
export function addressFor(place: Place): string {
  if (place.source === "used") return place.title;
  const area = place.detail.split(",")[0]?.trim();
  return area ? `${place.title}, ${area}` : place.title;
}

const cache = new Map<string, Place[]>();
const CACHE_MAX = 60;

/**
 * Looks an address up. Rejects when the search cannot be reached or refuses
 * the request; resolves with an empty list when it simply found nothing.
 */
export async function searchPlaces(query: string, signal?: AbortSignal): Promise<Place[]> {
  const url = geocodeUrl(query, KEY);
  if (!url) return [];
  const cached = cache.get(url);
  if (cached) return cached;
  const res = await fetch(url, { signal, credentials: "omit", referrerPolicy: "strict-origin-when-cross-origin" });
  if (!res.ok) throw new Error(`Address search answered ${res.status}.`);
  const places = parsePlaces(await res.json());
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
  cache.set(url, places);
  return places;
}

type PastOrder = {
  id: string;
  drop_address: string | null;
  drop_lat: number | null;
  drop_lng: number | null;
  created_at: string;
};

/**
 * Where this customer has been delivered to before: one entry per address,
 * the latest pin for each, newest first. The order being edited is left out.
 */
export function usedPlaces(orders: readonly PastOrder[], exceptOrderId: string): Place[] {
  const byAddress = new Map<string, Place & { at: string }>();
  for (const o of orders) {
    const address = (o.drop_address ?? "").trim();
    if (o.id === exceptOrderId || !address || o.drop_lat == null || o.drop_lng == null) continue;
    const key = address.toLowerCase().replace(/\s+/g, " ");
    const seen = byAddress.get(key);
    if (seen && seen.at >= o.created_at) continue;
    byAddress.set(key, {
      id: `used-${o.id}`,
      title: address,
      detail: "",
      lat: o.drop_lat,
      lng: o.drop_lng,
      source: "used",
      at: o.created_at,
    });
  }
  return [...byAddress.values()]
    .sort((a, b) => b.at.localeCompare(a.at))
    .map(({ at: _at, ...place }) => place);
}
