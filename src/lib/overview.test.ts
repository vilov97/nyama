import { describe, expect, it } from "vitest";
import {
  OPEN_STATUSES,
  countOf,
  moneyRange,
  moneySummary,
  orderSummary,
  shiftSummary,
  stockSummary,
  type MoneyReport,
  type ShiftRow,
} from "./overview";

const NOW = new Date("2026-11-30T09:00:00Z");
const order = (status: string, due_by = "2026-11-30T10:00:00Z") => ({ id: `${status}-${due_by}`, status, due_by });

describe("orderSummary", () => {
  it("puts every open status in exactly one stage", () => {
    const s = orderSummary(OPEN_STATUSES.map((st) => order(st)), NOW);
    expect(s.open).toBe(OPEN_STATUSES.length);
    expect(s.stages.reduce((sum, st) => sum + st.count, 0)).toBe(OPEN_STATUSES.length);
    expect(Object.fromEntries(s.stages.map((st) => [st.label, st.count]))).toEqual({
      New: 1,
      "In the kitchen": 2,
      Ready: 1,
      "Rider assigned": 1,
      "On the road": 1,
    });
  });

  it("leaves finished and cancelled orders out, even when the query returns them", () => {
    const s = orderSummary(["delivered", "collected", "cancelled", "failed"].map((st) => order(st)), NOW);
    expect(s.open).toBe(0);
    expect(s.late).toBe(0);
  });

  it("counts an order as late only once its deadline has passed", () => {
    const s = orderSummary(
      [order("pending", "2026-11-30T08:59:59Z"), order("preparing", "2026-11-30T09:00:00Z"), order("ready", "2026-11-30T09:00:01Z")],
      NOW
    );
    expect(s.open).toBe(3);
    expect(s.late).toBe(1);
  });

  it("is all zeros with no orders", () => {
    const s = orderSummary([], NOW);
    expect(s.open).toBe(0);
    expect(s.stages.every((st) => st.count === 0)).toBe(true);
  });
});

describe("money", () => {
  it("asks for the last 31 shop days, today included", () => {
    expect(moneyRange("2026-11-30")).toEqual({ from: "2026-10-31", to: "2026-11-30" });
    expect(moneyRange("2026-01-05")).toEqual({ from: "2025-12-06", to: "2026-01-05" });
  });

  const report = (over: Partial<MoneyReport> = {}): MoneyReport => ({
    totals: { outstanding_ksh: 2300 },
    days: [
      { day: "2026-11-29", sales_ksh: 9000, open_ksh: 0, collected_ksh: 6700 },
      { day: "2026-11-30", sales_ksh: 4300, open_ksh: 950, collected_ksh: 2000 },
    ],
    unpaid: [{ id: "a" }],
    ...over,
  });

  it("takes today's money from today's row and the unpaid figure from the whole range", () => {
    expect(moneySummary(report(), "2026-11-30")).toEqual({
      receivedToday: 2000,
      soldToday: 4300,
      openToday: 950,
      unpaid: 2300,
      unpaidOrders: 1,
      unpaidOrdersCapped: false,
    });
  });

  it("reads a day with no orders as zeros", () => {
    const s = moneySummary(report(), "2026-12-01");
    expect([s.receivedToday, s.soldToday, s.openToday]).toEqual([0, 0, 0]);
    expect(s.unpaid).toBe(2300);
  });

  it("says when the list of unpaid orders was cut at 100", () => {
    const s = moneySummary(report({ unpaid: Array.from({ length: 100 }, (_, i) => ({ id: String(i) })) }), "2026-11-30");
    expect(s.unpaidOrdersCapped).toBe(true);
  });
});

describe("shiftSummary", () => {
  const row = (over: Partial<ShiftRow>): ShiftRow => ({
    shift_code: "afternoon", label: "Afternoon", is_current: false,
    managers_rostered: 1, kitchen_rostered: 2, riders_rostered: 1, ...over,
  });

  it("reports the shift running now", () => {
    expect(shiftSummary([row({ shift_code: "morning", label: "Morning" }), row({ is_current: true })])).toEqual({
      running: true, label: "Afternoon", cover: "1 mgr · 2 kitchen · 1 rider", gaps: [], nobody: false,
    });
  });

  it("names each group the shift is missing", () => {
    const s = shiftSummary([row({ is_current: true, managers_rostered: 0, riders_rostered: 0 })]);
    expect(s).toMatchObject({ running: true, gaps: ["no manager", "no rider"], nobody: false });
  });

  it("says so when nobody at all is rostered", () => {
    const s = shiftSummary([row({ is_current: true, managers_rostered: 0, kitchen_rostered: 0, riders_rostered: 0 })]);
    expect(s).toMatchObject({ running: true, nobody: true });
  });

  it("is closed when no shift is current", () => {
    expect(shiftSummary([row({}), row({ shift_code: "evening" })])).toEqual({ running: false });
    expect(shiftSummary([])).toEqual({ running: false });
  });
});

describe("stockSummary", () => {
  const MENU = [
    { id: "beef", name: "Beef Premium", unit: "kg", is_available: true },
    { id: "ribs", name: "Goat Ribs", unit: "kg", is_available: true },
    { id: "chicken", name: "Chicken", unit: "pc", is_available: true },
    { id: "liver", name: "Liver", unit: "kg", is_available: true },
    { id: "tripe", name: "Tripe", unit: "kg", is_available: false },
  ];

  it("sorts items on sale into out, low, fine and not counted", () => {
    const s = stockSummary(MENU, [
      { menu_item_id: "beef", qty: 0, low_at: 5, is_tracked: true },
      { menu_item_id: "ribs", qty: 2.5, low_at: 5, is_tracked: true },
      { menu_item_id: "chicken", qty: 40, low_at: 5, is_tracked: true },
      { menu_item_id: "tripe", qty: 0, low_at: 5, is_tracked: true },
    ]);
    expect(s).toEqual({ onSale: 4, out: ["Beef Premium"], low: ["Goat Ribs (2.5 kg left)"], notCounted: 1 });
  });

  it("does not flag an item that has a reorder level but was never counted", () => {
    const s = stockSummary(MENU.slice(0, 1), [{ menu_item_id: "beef", qty: 0, low_at: 5, is_tracked: false }]);
    expect(s).toEqual({ onSale: 1, out: [], low: [], notCounted: 1 });
  });

  it("ignores items that are off the menu", () => {
    const s = stockSummary(MENU.slice(4), [{ menu_item_id: "tripe", qty: 0, low_at: 5, is_tracked: true }]);
    expect(s).toEqual({ onSale: 0, out: [], low: [], notCounted: 0 });
  });
});

describe("countOf", () => {
  it("picks the singular for one", () => {
    expect(countOf(1, "order")).toBe("1 order");
    expect(countOf(0, "order")).toBe("0 orders");
    expect(countOf(3, "item")).toBe("3 items");
  });
});
