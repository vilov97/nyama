import { describe, expect, it } from "vitest";
import {
  filterCounts,
  lastTouched,
  matchesFilter,
  matchesSearch,
  parseQty,
  qtyUnit,
  stockImpact,
  stockValue,
  stockValueText,
  whenText,
  type StockInfo,
  type StockItem,
  type StockLevel,
} from "./stock";
import { stockState } from "./staff";

const item = (id: string, price: number, unit = "kg", on = true): StockItem => ({
  id, name: id, price_ksh: price, unit, is_available: on,
});
const level = (id: string, qty: number, tracked = true, low = 5): StockLevel => ({
  menu_item_id: id, qty, low_at: low, is_tracked: tracked, counted_at: null, updated_at: "2026-11-30T09:00:00Z",
});
const byId = (...rows: StockLevel[]) => Object.fromEntries(rows.map((r) => [r.menu_item_id, r]));

describe("an item with only a warning level", () => {
  it("is still not counted, not out of stock", () => {
    expect(stockState(level("beef", 0, false))).toBe("untracked");
    expect(stockState(level("beef", 0, true))).toBe("out");
  });
});

describe("stock value", () => {
  const items = [item("beef", 720), item("ribs", 900), item("chicken", 700, "pc")];

  it("is pending, not zero, before anything is counted", () => {
    const v = stockValue(items, {});
    expect(v.value).toBeNull();
    expect(stockValueText(v)).toBe("—");
    expect(v.caption).toBe("Pending stock take");
  });

  it("stays pending when the only rows are warning levels", () => {
    expect(stockValue(items, byId(level("beef", 0, false))).value).toBeNull();
  });

  it("says how many items the figure is based on", () => {
    const v = stockValue(items, byId(level("beef", 3), level("chicken", 2)));
    expect(v.value).toBe(3 * 720 + 2 * 700);
    expect(v.caption).toBe("From 2 of 3 items counted");
    expect(stockValueText(v)).toBe("KSh 3,560");
  });

  it("is a real zero once everything is counted and the shelves are empty", () => {
    const v = stockValue(items, byId(level("beef", 0), level("ribs", 0), level("chicken", 0)));
    expect(v.value).toBe(0);
    expect(stockValueText(v)).toBe("KSh 0");
    expect(v.caption).toBe("All 3 items counted");
  });

  it("does not let an oversold item pull the value down", () => {
    expect(stockValue(items, byId(level("beef", -4), level("ribs", 1))).value).toBe(900);
  });
});

describe("quantities", () => {
  it("always carry their unit", () => {
    expect(qtyUnit(5, "kg")).toBe("5 kg");
    expect(qtyUnit(5, "pc")).toBe("5 pc");
    expect(qtyUnit(0.5, "kg")).toBe("0.5 kg");
  });

  it("are read with a decimal point or comma, and refused otherwise", () => {
    expect(parseQty("12")).toBe(12);
    expect(parseQty(" 25,5 ")).toBe(25.5);
    expect(parseQty("0")).toBe(0);
    expect(parseQty(".5")).toBe(0.5);
    expect(parseQty("-4")).toBe(-4);
    expect(parseQty("")).toBeNull();
    expect(parseQty("five")).toBeNull();
    expect(parseQty("1.2.3")).toBeNull();
    expect(parseQty("12kg")).toBeNull();
  });
});

describe("filters and search", () => {
  const items = [item("Beef Premium", 720), item("Goat Ribs", 900), item("Chicken", 700, "pc", false)];
  const levels = byId(level("Beef Premium", 3), level("Goat Ribs", 0));

  it("counts each pill", () => {
    expect(filterCounts(items, levels)).toEqual({ all: 3, untracked: 1, low: 1, out: 1, off: 1 });
  });

  it("matches a row to a pill", () => {
    expect(matchesFilter("all", "ok", true)).toBe(true);
    expect(matchesFilter("low", "low", true)).toBe(true);
    expect(matchesFilter("low", "out", true)).toBe(false);
    expect(matchesFilter("off", "ok", false)).toBe(true);
    expect(matchesFilter("off", "ok", true)).toBe(false);
    expect(matchesFilter("untracked", "untracked", false)).toBe(true);
  });

  it("finds a name from any of its words, in any case", () => {
    expect(matchesSearch("Goat Choma Cut", "choma")).toBe(true);
    expect(matchesSearch("Goat Choma Cut", "CUT goat")).toBe(true);
    expect(matchesSearch("Goat Choma Cut", "beef")).toBe(false);
    expect(matchesSearch("Goat Choma Cut", "  ")).toBe(true);
  });
});

describe("who touched an item last", () => {
  const today = "2026-11-30";
  const info = (over: Partial<StockInfo>): StockInfo => ({
    menu_item_id: "beef", last_count: null, last_received: null, prep_orders: 0, prep_qty: 0, ...over,
  });

  it("says nothing when nothing was recorded", () => {
    expect(lastTouched(info({}), today)).toBeNull();
    expect(lastTouched(undefined, today)).toBeNull();
  });

  it("names the person and the shop time of a count", () => {
    // 09:15 UTC is 12:15 in Nairobi.
    const text = lastTouched(
      info({ last_count: { at: "2026-11-30T09:15:00Z", by: "Achieng", role: "kitchen", qty: 20 } }), today);
    expect(text).toBe("Stock take today 12:15 · Achieng");
  });

  it("shows the newer of a count and a delivery", () => {
    const text = lastTouched(
      info({
        last_count: { at: "2026-11-28T06:40:00Z", by: "Achieng", role: "kitchen", qty: 20 },
        last_received: { at: "2026-11-30T05:00:00Z", by: "Kimani", role: "manager", qty: 25 },
      }),
      today
    );
    expect(text).toBe("Stock in today 08:00 · Kimani");
  });

  it("gives the date for an older entry, and copes with a deleted account", () => {
    expect(whenText("2026-11-28T06:40:00Z", today)).toBe("Sat 28 Nov 09:40");
    expect(
      lastTouched(info({ last_count: { at: "2026-11-28T06:40:00Z", by: null, role: null, qty: 2 } }), today)
    ).toBe("Stock take Sat 28 Nov 09:40");
  });
});

describe("what open orders mean for an item", () => {
  const base = { state: "ok" as const, qty: 20, onSale: true, unit: "kg", prepOrders: 0, prepQty: 0 };

  it("says nothing when all is well and nothing is waiting", () => {
    expect(stockImpact(base)).toBeNull();
  });

  it("states what the kitchen still has to cut", () => {
    expect(stockImpact({ ...base, prepOrders: 2, prepQty: 3 })).toEqual({ text: "2 open orders need 3 kg", tone: "plain" });
    expect(stockImpact({ ...base, unit: "pc", prepOrders: 1, prepQty: 4 })?.text).toBe("1 open order needs 4 pc");
  });

  it("warns that a low or empty item is still being sold", () => {
    expect(stockImpact({ ...base, state: "low", qty: 3 })).toEqual({ text: "Still on sale", tone: "warn" });
    expect(stockImpact({ ...base, state: "out", qty: 0, prepOrders: 2, prepQty: 3 })?.text).toBe(
      "Still on sale · 2 open orders need 3 kg"
    );
  });

  it("warns when an item taken off the menu is still owed to open orders", () => {
    expect(stockImpact({ ...base, onSale: false, prepOrders: 2, prepQty: 3 })).toEqual({
      text: "Off the menu, but 2 open orders need 3 kg", tone: "warn",
    });
    expect(stockImpact({ ...base, onSale: false })).toBeNull();
  });

  it("calls out a shortfall when more is promised than is on record", () => {
    expect(stockImpact({ ...base, state: "out", qty: -4, prepOrders: 3, prepQty: 9 })).toEqual({
      text: "Short by 4 kg: 3 open orders need 9 kg", tone: "bad",
    });
  });

  it("does not call an uncounted item short", () => {
    expect(stockImpact({ ...base, state: "untracked", qty: null, prepOrders: 6, prepQty: 11 })).toEqual({
      text: "6 open orders need 11 kg", tone: "plain",
    });
  });
});
