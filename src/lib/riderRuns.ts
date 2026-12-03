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
  /** The meat and food, without the delivery fee. */
  subtotal_ksh?: number | null;
  delivery_fee_ksh?: number | null;
  /** How it was paid, once it is paid: "cash" or "mpesa". */
  pay_method?: string | null;
  /** An M-Pesa code this rider sent to the office. Not proof of payment. */
  pay_claim_ref?: string | null;
  pay_claim_at?: string | null;
  /** Set when the office looked for that code and did not find the money. */
  pay_claim_rejected_at?: string | null;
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

/**
 * Where the money stands. Only "paid" and "nothing" let the rider hand over.
 *  - waiting: the rider sent an M-Pesa code and the office has not answered;
 *  - not_found: the office looked and the money is not on the till.
 */
export type PayState = "paid" | "nothing" | "waiting" | "not_found" | "unpaid";

type PayFacts = Pick<Run, "is_paid" | "total_ksh" | "pay_claim_ref" | "pay_claim_rejected_at">;

export function payState(run: PayFacts): PayState {
  if (run.is_paid) return "paid";
  if (run.total_ksh <= 0) return "nothing";
  if (run.pay_claim_ref) return run.pay_claim_rejected_at ? "not_found" : "waiting";
  return "unpaid";
}

/** The order may leave the rider's hands: it is paid, or there is nothing to pay. */
export function canHandOver(run: PayFacts): boolean {
  const state = payState(run);
  return state === "paid" || state === "nothing";
}

const METHOD_TEXT: Record<string, string> = { cash: "cash", mpesa: "M-Pesa" };

/** One line for the list: "Paid · cash", "Unpaid · collect KSh 1,570", "M-Pesa being checked · KSh 1,570". */
export function paymentText(run: PayFacts & Pick<Run, "pay_method">): string {
  switch (payState(run)) {
    case "paid": {
      const how = run.pay_method ? METHOD_TEXT[run.pay_method] : null;
      return how ? `Paid \u00b7 ${how}` : "Paid";
    }
    case "nothing":
      return "Nothing to pay";
    case "waiting":
      return `M-Pesa being checked \u00b7 ${kshText(run.total_ksh)}`;
    case "not_found":
      return `M-Pesa not found \u00b7 collect ${kshText(run.total_ksh)}`;
    default:
      return `Unpaid \u00b7 collect ${kshText(run.total_ksh)}`;
  }
}

/** "Delivery KSh 200", or "Free delivery". Null when the order does not say. */
export function feeText(run: Pick<Run, "delivery_fee_ksh">): string | null {
  const fee = run.delivery_fee_ksh;
  if (typeof fee !== "number" || !Number.isFinite(fee)) return null;
  return fee > 0 ? `Delivery ${kshText(fee)}` : "Free delivery";
}

/** "Meat KSh 1,370 + delivery KSh 200", for the payment box. Null when the order does not say. */
export function amountParts(run: Pick<Run, "subtotal_ksh" | "delivery_fee_ksh">): string | null {
  const { subtotal_ksh: meat, delivery_fee_ksh: fee } = run;
  if (typeof meat !== "number" || typeof fee !== "number") return null;
  return fee > 0 ? `Meat ${kshText(meat)} + delivery ${kshText(fee)}` : `Meat ${kshText(meat)}, free delivery`;
}

/** What the rider still has to bring in from these runs. */
export function toCollect(runs: ReadonlyArray<PayFacts>): number {
  return runs.reduce((sum, r) => (canHandOver(r) ? sum : sum + r.total_ksh), 0);
}

/** An M-Pesa code as the till prints it: capitals, no spaces. */
export const mpesaCode = (typed: string): string => typed.replace(/[^A-Za-z0-9]/g, "").toUpperCase();

/** What is wrong with a typed M-Pesa code, or null. The database checks again. */
export function mpesaCodeProblem(typed: string): string | null {
  const code = mpesaCode(typed);
  if (code === "") return "Type the M-Pesa code from the customer's message.";
  if (code.length !== 10 || !/[A-Z]/.test(code)) {
    return "An M-Pesa code is 10 letters and numbers, like SGR7XY12AB. Check it and type it again.";
  }
  return null;
}

/** The first part of an address, for a row in the list: "Upper Hill" from "Upper Hill, near Radisson Blu". */
export function shortPlace(address: string | null | undefined): string | null {
  const first = address?.split(/[,;\n]/)[0]?.trim();
  return first ? first : null;
}

export type PayNews = { id: string; name: string; kind: "paid" | "not_found" };

/**
 * What the office decided since the last look: a payment confirmed, or a code
 * not found. Only for runs that were waiting, so the rider's own cash button
 * is not reported back to them.
 */
export function payNews(before: ReadonlyArray<Run>, after: ReadonlyArray<Run>): PayNews[] {
  const was = new Map(before.map((r) => [r.delivery_id, payState(r)]));
  const news: PayNews[] = [];
  for (const run of after) {
    if (was.get(run.delivery_id) !== "waiting") continue;
    const now = payState(run);
    if (now === "paid" || now === "not_found") news.push({ id: run.delivery_id, name: receiverName(run), kind: now });
  }
  return news;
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
