/**
 * The rider's run list: what each card says, and which pins go on the map.
 * Kept apart from the page so the wording can be tested on its own.
 */

export type RunItem = { name: string; qty: number; unit: string };

export type Run = {
  delivery_id: string;
  order_id: string;
  delivery_status: "assigned" | "picked_up" | string;
  created_at: string;
  receiver: string | null;
  receiver_phone: string | null;
  drop_address: string | null;
  due_from: string;
  due_by: string;
  drop_lat: number | null;
  drop_lng: number | null;
  drop_note: string | null;
  total_ksh: number;
  is_paid: boolean;
  cook_status: string;
  items: RunItem[];
};

export type StageTone = "wait" | "go" | "moving" | "later";

/** Where a delivery stands, in the rider's words. */
export type RunStage = {
  /** The badge: "Assigned" or "Picked up". */
  label: string;
  /** What that means for the rider right now. */
  detail: string;
  tone: StageTone;
};

/**
 * `dueToday` is false for an order booked for a later day: the rider sees it
 * early but cannot pick it up yet.
 */
export function runStage(
  run: Pick<Run, "delivery_status" | "cook_status">,
  dueToday: boolean
): RunStage {
  if (run.delivery_status === "picked_up") {
    return { label: "Picked up", detail: "On the way to the customer", tone: "moving" };
  }
  if (!dueToday) {
    return { label: "Assigned", detail: "Booked for a later day", tone: "later" };
  }
  if (run.cook_status === "ready" || run.cook_status === "done") {
    return { label: "Assigned", detail: "Ready to collect at the butchery", tone: "go" };
  }
  return { label: "Assigned", detail: "The kitchen is still preparing it", tone: "wait" };
}

export const kshText = (amount: number): string => `KSh ${Math.round(amount).toLocaleString("en-KE")}`;

/** "Paid", or "Unpaid · collect KSh 1,570". */
export function paymentText(run: Pick<Run, "is_paid" | "total_ksh">): string {
  return run.is_paid ? "Paid" : `Unpaid \u00b7 collect ${kshText(run.total_ksh)}`;
}

/** A usable pin: both numbers present and on the globe. (0, 0) is a missing pin, not a place we deliver. */
export function hasPin(run: Pick<Run, "drop_lat" | "drop_lng">): boolean {
  const { drop_lat: lat, drop_lng: lng } = run;
  if (typeof lat !== "number" || typeof lng !== "number") return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat === 0 && lng === 0) return false;
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}

export type MapStop = {
  /** The delivery id. */
  id: string;
  /** The number on the card and on the pin: the place in the list, from 1. */
  label: string;
  name: string;
  lat: number;
  lng: number;
};

export const receiverName = (run: Pick<Run, "receiver">): string => run.receiver?.trim() || "Customer";

/**
 * The pins for the rider's map. Every run keeps its number from the list,
 * so "2" on the map is the second card even when the first has no pin.
 */
export function mapStops(runs: Run[]): MapStop[] {
  const stops: MapStop[] = [];
  runs.forEach((run, index) => {
    if (!hasPin(run)) return;
    stops.push({
      id: run.delivery_id,
      label: String(index + 1),
      name: receiverName(run),
      lat: run.drop_lat as number,
      lng: run.drop_lng as number,
    });
  });
  return stops;
}

/** Deliveries in `after` that were not in `before`: what the manager has just assigned. */
export function arrivedIds(before: ReadonlyArray<Pick<Run, "delivery_id">>, after: ReadonlyArray<Pick<Run, "delivery_id">>): string[] {
  const known = new Set(before.map((r) => r.delivery_id));
  return after.filter((r) => !known.has(r.delivery_id)).map((r) => r.delivery_id);
}

/** "1 new delivery assigned to you." */
export const arrivedText = (count: number): string =>
  `${count} new ${count === 1 ? "delivery" : "deliveries"} assigned to you.`;
