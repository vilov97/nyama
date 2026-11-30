/**
 * Pure dispatch-route helpers for the manager map.
 *
 * The product deliberately does NOT do live GPS tracking. This module only does
 * *static* planning: order the stops of a run so a rider drives a sensible
 * sequence, and detect when a run is over capacity.
 */

import { addDays, dayLabel, shopDate, shopTime } from "./checkout";

export type LatLng = { lat: number; lng: number };

export type Stop = LatLng & {
  /** Stable identifier — an order id in practice. */
  id: string;
};

/** Butchery default pickup point (Kikuyu / Ngong road area, Nairobi). */
export const DEPOT: LatLng = { lat: -1.2921, lng: 36.8219 };

const EARTH_RADIUS_KM = 6371;

/** Great-circle distance in km. */
export function haversineKm(a: LatLng, b: LatLng): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Nearest-neighbour ordering starting from the depot. Deterministic and
 * O(n²) — fine for the dozen or so stops a single rider carries.
 */
export function sequenceStops<T extends LatLng>(stops: T[], start: LatLng = DEPOT): T[] {
  const remaining = [...stops];
  const ordered: T[] = [];
  let cursor: LatLng = start;

  while (remaining.length > 0) {
    let bestIndex = 0;
    let bestDistance = Infinity;
    remaining.forEach((stop, index) => {
      const d = haversineKm(cursor, stop);
      if (d < bestDistance) {
        bestDistance = d;
        bestIndex = index;
      }
    });
    const [next] = remaining.splice(bestIndex, 1);
    if (next) {
      ordered.push(next);
      cursor = next;
    }
  }
  return ordered;
}

/** Total road distance of calling sequenceStops() then summing the legs. */
export function routeDistanceKm(stops: LatLng[], start: LatLng = DEPOT): number {
  const ordered = sequenceStops(stops, start);
  let total = 0;
  let cursor: LatLng = start;
  for (const stop of ordered) {
    total += haversineKm(cursor, stop);
    cursor = stop;
  }
  // Return leg to the depot, so a long trip home is not hidden.
  if (ordered.length > 0) total += haversineKm(cursor, start);
  return total;
}

export type CapacityState = "ok" | "near" | "over";

/** Compare a run's stop count against the rider's cap. */
export function capacityState(stopCount: number, maxStops: number): CapacityState {
  const cap = Number.isFinite(maxStops) && maxStops > 0 ? maxStops : 1;
  if (stopCount > cap) return "over";
  if (stopCount === cap) return "near";
  return "ok";
}

export function capacityLabel(stopCount: number, maxStops: number): string {
  const cap = Number.isFinite(maxStops) && maxStops > 0 ? maxStops : 1;
  const state = capacityState(stopCount, maxStops);
  if (state === "over") return `Overloaded — ${stopCount} of ${cap}`;
  if (state === "near") return `Full — ${stopCount} of ${cap}`;
  return `${stopCount} of ${cap} stops`;
}

/** Compact "12.4 km" style label. */
export function formatKm(km: number): string {
  if (!Number.isFinite(km)) return "—";
  if (km < 1) return `${Math.round(km * 1000)} m`;
  return `${km.toFixed(1)} km`;
}

/** Pin colour doubles as the route colour; keeps legend and markers in sync. */
export function pinColor(routeColor: string | null | undefined): string {
  return routeColor && /^#[0-9a-f]{6}$/i.test(routeColor) ? routeColor : "#737373";
}

/* ------------------------------------------------------------ planning days */

export type DispatchDay = {
  /** Shop-time calendar date, "2026-11-30". */
  date: string;
  /** "Today", "Tomorrow" or "Thu 3 Dec". */
  label: string;
  /** Orders to deliver on that day. */
  count: number;
};

/**
 * The day an order is planned on. Anything overdue belongs to today's board:
 * it still has to go out, and it must not vanish with yesterday.
 */
export function planningDay(dueFrom: string, today: string): string {
  const day = shopDate(dueFrom);
  return day < today ? today : day;
}

/**
 * The days a manager can plan: always today and tomorrow (so tomorrow's runs
 * can be handed out the evening before), then any later day with orders.
 */
export function dispatchDays(dueFroms: readonly string[], now: Date): DispatchDay[] {
  const today = shopDate(now);
  const counts = new Map<string, number>([
    [today, 0],
    [addDays(today, 1), 0],
  ]);
  for (const due of dueFroms) {
    const day = planningDay(due, today);
    counts.set(day, (counts.get(day) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, count]) => ({ date, label: dayLabel(date, today), count }));
}

export type RunSheetStop = {
  receiver: string | null;
  phone: string | null;
  address: string | null;
  note: string | null;
  due_from: string;
  due_by: string;
  total_ksh: number;
  is_paid: boolean;
};

export type RunSheetRider = {
  name: string;
  phone: string | null;
  /** Stops in the order they should be driven. */
  stops: RunSheetStop[];
};

/**
 * The day's rider list as plain text, ready to paste into WhatsApp or print.
 * Riders with no stops are left out: the list answers "who is going out".
 */
export function runSheetText(dayLabelText: string, riders: readonly RunSheetRider[]): string {
  const going = riders.filter((r) => r.stops.length > 0);
  const lines: string[] = [`Deliveries · ${dayLabelText}`];
  if (going.length === 0) {
    lines.push("", "No rider has been given a delivery yet.");
    return lines.join("\n");
  }
  for (const rider of going) {
    const stops = rider.stops.length;
    lines.push(
      "",
      `${rider.name}${rider.phone ? ` (${rider.phone})` : ""} · ${stops} ${stops === 1 ? "stop" : "stops"}`
    );
    rider.stops.forEach((stop, i) => {
      const who = stop.receiver || "Customer";
      const where = stop.address ? `, ${stop.address}` : "";
      const money = stop.is_paid ? "paid" : `collect KSh ${stop.total_ksh.toLocaleString("en-KE")}`;
      lines.push(
        `${i + 1}. ${shopTime(stop.due_from)}–${shopTime(stop.due_by)} ${who}${where}` +
          `${stop.phone ? `, ${stop.phone}` : ""} · ${money}`
      );
      if (stop.note) lines.push(`   Note: ${stop.note}`);
    });
  }
  return lines.join("\n");
}

/* ----------------------------------------------------------------- search */

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

/**
 * Does a row answer the search box? Every word typed has to appear somewhere
 * in the row's fields (name, address, rider…), in any order and ignoring
 * case. A word made of digits is matched against the digits of the fields, so
 * "0712 345" finds +254712345… however the number was stored.
 */
export function matchesSearch(query: string, fields: ReadonlyArray<string | null | undefined>): boolean {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const present = fields.filter((f): f is string => !!f);
  const text = fold(present.join(" \n "));
  const digits = present.map((f) => f.replace(/\D/g, "")).filter((d) => d.length >= 3);
  return words.every((word) => {
    if (text.includes(word)) return true;
    const num = word.replace(/[\s+\-()]/g, "");
    if (!/^\d{2,}$/.test(num)) return false;
    // 07… as typed on a phone is +2547… in the database.
    const intl = num.startsWith("0") ? `254${num.slice(1)}` : null;
    return digits.some((d) => d.includes(num) || (intl !== null && d.includes(intl)));
  });
}
