/**
 * Inventory rules that do not need a screen: what counts as counted, what the
 * stock is worth, which rows a filter shows, and what an item's open orders
 * mean for the person looking at it. Covered by stock.test.ts.
 */
import { dayLabel, shopDate, shopTime } from "./checkout";
import { ksh, qtyText, stockState, type StockState } from "./staff";

export type StockItem = {
  id: string;
  name: string;
  price_ksh: number;
  unit: string;
  is_available: boolean;
};

export type StockLevel = {
  menu_item_id: string;
  qty: number;
  low_at: number;
  is_tracked: boolean;
  counted_at: string | null;
  updated_at: string;
};

/** Who recorded something, and when. `by` is null if the account is gone. */
export type StockStamp = { at: string; by: string | null; role: string | null; qty: number };

export type StockInfo = {
  menu_item_id: string;
  last_count: StockStamp | null;
  last_received: StockStamp | null;
  /** Orders the kitchen has not finished that include this item. */
  prep_orders: number;
  prep_qty: number;
};

export const DEFAULT_LOW_AT = 5;

/** "12 kg", "0.5 kg", "3 pc": a quantity is never shown without its unit. */
export function qtyUnit(qty: number, unit: string): string {
  return `${qtyText(qty)} ${unit}`;
}

/** A typed quantity. Accepts a decimal comma. Null when it is not a number. */
export function parseQty(text: string): number | null {
  const trimmed = text.trim().replace(",", ".");
  if (trimmed === "" || !/^-?\d*\.?\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

/* ------------------------------------------------------------------ value */

export type StockValue = {
  /** Worth of counted stock at selling price. Null until something is counted. */
  value: number | null;
  counted: number;
  total: number;
  /** The line under the number, so a zero is never read as "worth nothing". */
  caption: string;
};

export function stockValue(
  items: readonly StockItem[],
  levels: Readonly<Record<string, StockLevel | undefined>>
): StockValue {
  let value = 0;
  let counted = 0;
  for (const item of items) {
    const level = levels[item.id];
    if (stockState(level) === "untracked" || !level) continue;
    counted += 1;
    if (level.qty > 0) value += level.qty * item.price_ksh;
  }
  const total = items.length;
  if (counted === 0) return { value: null, counted, total, caption: "Pending stock take" };
  return {
    value,
    counted,
    total,
    caption: counted === total ? `All ${total} items counted` : `From ${counted} of ${total} items counted`,
  };
}

/** What the value tile shows as its big figure. */
export function stockValueText(v: StockValue): string {
  return v.value === null ? "—" : ksh(v.value);
}

/* ---------------------------------------------------------------- filters */

export type StockFilter = "all" | "untracked" | "low" | "out" | "off";

export const STOCK_FILTERS: ReadonlyArray<{ id: StockFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "untracked", label: "No stock take" },
  { id: "low", label: "Below reorder level" },
  { id: "out", label: "Out of stock" },
  { id: "off", label: "Off menu" },
];

export function matchesFilter(filter: StockFilter, state: StockState, onSale: boolean): boolean {
  switch (filter) {
    case "all":
      return true;
    case "off":
      return !onSale;
    default:
      return state === filter;
  }
}

/** Every word typed has to appear in the name, in any order, any case. */
export function matchesSearch(name: string, query: string): boolean {
  const hay = name.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => hay.includes(word));
}

export function filterCounts(
  items: readonly StockItem[],
  levels: Readonly<Record<string, StockLevel | undefined>>
): Record<StockFilter, number> {
  const counts: Record<StockFilter, number> = { all: items.length, untracked: 0, low: 0, out: 0, off: 0 };
  for (const item of items) {
    const state = stockState(levels[item.id]);
    if (state !== "ok") counts[state] += 1;
    if (!item.is_available) counts.off += 1;
  }
  return counts;
}

/* ----------------------------------------------------------------- stamps */

/** "Today 12:15" or "Sat 28 Nov 09:40", in shop time. */
export function whenText(iso: string, today: string): string {
  return `${dayLabel(shopDate(iso), today)} ${shopTime(iso)}`;
}

/** The short line under a quantity: who touched this item last, and when. */
export function lastTouched(info: StockInfo | undefined, today: string): string | null {
  if (!info) return null;
  const { last_count: count, last_received: received } = info;
  const latest =
    count && received
      ? new Date(count.at) >= new Date(received.at)
        ? { verb: "Stock take", stamp: count }
        : { verb: "Stock in", stamp: received }
      : count
        ? { verb: "Stock take", stamp: count }
        : received
          ? { verb: "Stock in", stamp: received }
          : null;
  if (!latest) return null;
  return `${latest.verb} ${whenText(latest.stamp.at, today).replace(/^Today/, "today")}${
    latest.stamp.by ? ` · ${latest.stamp.by}` : ""
  }`;
}

/* ----------------------------------------------------------------- impact */

export type StockImpact = { text: string; tone: "plain" | "warn" | "bad" };

const orders = (n: number) => `${n} open ${n === 1 ? "order" : "orders"}`;

/**
 * What this item's situation means right now. Stock is taken off when an
 * order is placed, so "on hand" already allows for open orders; a negative
 * number means more has been promised than the record says is there.
 */
export function stockImpact(args: {
  state: StockState;
  qty: number | null;
  onSale: boolean;
  unit: string;
  prepOrders: number;
  prepQty: number;
}): StockImpact | null {
  const { state, qty, onSale, unit, prepOrders, prepQty } = args;
  const need = prepOrders > 0 ? `${orders(prepOrders)} ${prepOrders === 1 ? "needs" : "need"} ${qtyUnit(prepQty, unit)}` : null;

  if (state !== "untracked" && qty !== null && qty < 0 && need) {
    return { text: `Short by ${qtyUnit(-qty, unit)}: ${need}`, tone: "bad" };
  }
  if (!onSale) {
    return need ? { text: `Off the menu, but ${need}`, tone: "warn" } : null;
  }
  if (state === "out" || state === "low") {
    return { text: need ? `Still on sale · ${need}` : "Still on sale", tone: "warn" };
  }
  return need ? { text: need, tone: "plain" } : null;
}
