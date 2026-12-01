/**
 * The admin's "today at a glance": the sums behind the tiles, kept apart from
 * the screen so they can be tested without one. Covered by overview.test.ts.
 */
import { addDays } from "./checkout";
import { coverText } from "./roster";
import { qtyText, stockState } from "./staff";

/* ----------------------------------------------------------------- orders */

/** Every status an order can have while somebody still has work to do on it. */
export const OPEN_STATUSES = ["pending", "accepted", "preparing", "ready", "assigned", "picked_up"] as const;

export type OpenOrder = { id: string; status: string; due_by: string };

export type StageId = "new" | "kitchen" | "ready" | "assigned" | "road";

/**
 * Where an open order is, in the words the floor uses. "Rider assigned" is its
 * own stage because the database reports it as soon as a rider is picked,
 * whether or not the kitchen has finished.
 */
const STAGES: ReadonlyArray<{ id: StageId; label: string; statuses: readonly string[] }> = [
  { id: "new", label: "New", statuses: ["pending"] },
  { id: "kitchen", label: "In the kitchen", statuses: ["accepted", "preparing"] },
  { id: "ready", label: "Ready", statuses: ["ready"] },
  { id: "assigned", label: "Rider assigned", statuses: ["assigned"] },
  { id: "road", label: "On the road", statuses: ["picked_up"] },
];

export type OrderSummary = {
  open: number;
  /** Open orders whose deadline has passed. */
  late: number;
  stages: Array<{ id: StageId; label: string; count: number }>;
};

export function orderSummary(orders: readonly OpenOrder[], now: Date): OrderSummary {
  const open = orders.filter((o) => STAGES.some((s) => s.statuses.includes(o.status)));
  return {
    open: open.length,
    late: open.filter((o) => new Date(o.due_by).getTime() < now.getTime()).length,
    stages: STAGES.map((s) => ({
      id: s.id,
      label: s.label,
      count: open.filter((o) => s.statuses.includes(o.status)).length,
    })),
  };
}

/* ------------------------------------------------------------------ money */

/** How far back the "not yet paid" figure looks, today included. */
export const UNPAID_DAYS = 31;

/** The dates to ask finance_report() for: the last 31 shop days, ending today. */
export function moneyRange(today: string): { from: string; to: string } {
  return { from: addDays(today, -(UNPAID_DAYS - 1)), to: today };
}

/** The parts of finance_report() the overview reads. */
export type MoneyReport = {
  totals: { outstanding_ksh: number };
  days: Array<{ day: string; sales_ksh: number; open_ksh: number; collected_ksh: number }>;
  unpaid: Array<{ id: string }>;
};

export type MoneySummary = {
  /** Money recorded as received on orders for today. */
  receivedToday: number;
  /** Value of today's delivered and collected orders, paid or not. */
  soldToday: number;
  /** Value of today's orders that are still being worked on. */
  openToday: number;
  /** Delivered or collected in the last 31 days and still not paid. */
  unpaid: number;
  unpaidOrders: number;
  /** The report lists at most 100 unpaid orders; at 100 the count is "or more". */
  unpaidOrdersCapped: boolean;
};

export function moneySummary(report: MoneyReport, today: string): MoneySummary {
  // A day with no orders has no row: that is a day of zeros, not a failure.
  const day = report.days.find((d) => d.day === today);
  return {
    receivedToday: day?.collected_ksh ?? 0,
    soldToday: day?.sales_ksh ?? 0,
    openToday: day?.open_ksh ?? 0,
    unpaid: report.totals.outstanding_ksh,
    unpaidOrders: report.unpaid.length,
    unpaidOrdersCapped: report.unpaid.length >= 100,
  };
}

/* ------------------------------------------------------------------ shift */

export type ShiftRow = {
  shift_code: string;
  label: string;
  is_current: boolean;
  managers_rostered: number;
  kitchen_rostered: number;
  riders_rostered: number;
};

export type ShiftSummary =
  | { running: false }
  | { running: true; label: string; cover: string; gaps: string[]; nobody: boolean };

/** Who the weekly roster puts on the shift running now. Not who clocked in. */
export function shiftSummary(shifts: readonly ShiftRow[]): ShiftSummary {
  const now = shifts.find((s) => s.is_current);
  if (!now) return { running: false };
  const cover = { managers: now.managers_rostered, kitchen: now.kitchen_rostered, riders: now.riders_rostered };
  const gaps: string[] = [];
  if (cover.managers === 0) gaps.push("no manager");
  if (cover.kitchen === 0) gaps.push("no kitchen staff");
  if (cover.riders === 0) gaps.push("no rider");
  return {
    running: true,
    label: now.label,
    cover: coverText(cover),
    gaps,
    nobody: cover.managers + cover.kitchen + cover.riders === 0,
  };
}

/* ------------------------------------------------------------------ stock */

export type MenuRow = { id: string; name: string; unit: string; is_available: boolean };
export type LevelRow = { menu_item_id: string; qty: number; low_at: number; is_tracked: boolean };

export type StockSummary = {
  /** Items on sale. Items taken off the menu are nobody's emergency. */
  onSale: number;
  out: string[];
  /** "Beef Premium (3 kg left)". */
  low: string[];
  /** On sale but never counted, so nobody knows what is left. */
  notCounted: number;
};

export function stockSummary(items: readonly MenuRow[], levels: readonly LevelRow[]): StockSummary {
  const byItem = new Map(levels.map((l) => [l.menu_item_id, l]));
  const summary: StockSummary = { onSale: 0, out: [], low: [], notCounted: 0 };
  for (const item of items) {
    if (!item.is_available) continue;
    summary.onSale += 1;
    const level = byItem.get(item.id);
    const state = stockState(level);
    if (state === "untracked") summary.notCounted += 1;
    else if (state === "out") summary.out.push(item.name);
    else if (state === "low" && level) summary.low.push(`${item.name} (${qtyText(level.qty)} ${item.unit} left)`);
  }
  return summary;
}

/** "2 orders", "1 order": a count with its noun. */
export function countOf(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
