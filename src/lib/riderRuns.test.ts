import { describe, expect, it } from "vitest";
import { arrivedIds, arrivedText, hasPin, mapStops, paymentText, receiverName, runStage, type Run } from "./riderRuns";

const run = (over: Partial<Run> = {}): Run => ({
  delivery_id: "d-1",
  order_id: "abcdef12-0000-0000-0000-000000000001",
  delivery_status: "assigned",
  created_at: "2026-12-01T08:00:00Z",
  receiver: "Wanjiru",
  receiver_phone: "+254712345678",
  drop_address: "Gate 4, Kwamaiko",
  due_from: "2026-12-01T08:00:00Z",
  due_by: "2026-12-01T10:00:00Z",
  drop_lat: -1.288,
  drop_lng: 36.8295,
  drop_note: null,
  total_ksh: 1570,
  is_paid: false,
  cook_status: "ready",
  items: [],
  ...over,
});

describe("runStage", () => {
  it("says an assigned order is waiting on the kitchen until it is ready", () => {
    for (const cook of ["pending", "accepted", "preparing"]) {
      expect(runStage({ delivery_status: "assigned", cook_status: cook }, true)).toEqual({
        label: "Assigned",
        detail: "The kitchen is still preparing it",
        tone: "wait",
      });
    }
  });

  it("says an assigned, ready order can be collected", () => {
    expect(runStage({ delivery_status: "assigned", cook_status: "ready" }, true)).toEqual({
      label: "Assigned",
      detail: "Ready to collect at the butchery",
      tone: "go",
    });
  });

  it("says an order for a later day is booked, whatever the kitchen has done", () => {
    expect(runStage({ delivery_status: "assigned", cook_status: "ready" }, false)).toEqual({
      label: "Assigned",
      detail: "Booked for a later day",
      tone: "later",
    });
  });

  it("says a picked-up order is on the way", () => {
    expect(runStage({ delivery_status: "picked_up", cook_status: "ready" }, true)).toEqual({
      label: "Picked up",
      detail: "On the way to the customer",
      tone: "moving",
    });
    expect(runStage({ delivery_status: "picked_up", cook_status: "ready" }, false).label).toBe("Picked up");
  });
});

describe("paymentText", () => {
  it("says paid, or how much to collect", () => {
    expect(paymentText({ is_paid: true, total_ksh: 1570 })).toBe("Paid");
    expect(paymentText({ is_paid: false, total_ksh: 1570 })).toBe("Unpaid \u00b7 collect KSh 1,570");
    expect(paymentText({ is_paid: false, total_ksh: 650 })).toBe("Unpaid \u00b7 collect KSh 650");
  });
});

describe("hasPin", () => {
  it("accepts a real position", () => {
    expect(hasPin({ drop_lat: -1.288, drop_lng: 36.8295 })).toBe(true);
  });

  it("refuses a missing, half, zero or impossible position", () => {
    expect(hasPin({ drop_lat: null, drop_lng: null })).toBe(false);
    expect(hasPin({ drop_lat: -1.288, drop_lng: null })).toBe(false);
    expect(hasPin({ drop_lat: 0, drop_lng: 0 })).toBe(false);
    expect(hasPin({ drop_lat: 91, drop_lng: 36 })).toBe(false);
    expect(hasPin({ drop_lat: -1, drop_lng: 181 })).toBe(false);
    expect(hasPin({ drop_lat: Number.NaN, drop_lng: 36 })).toBe(false);
  });
});

describe("mapStops", () => {
  it("numbers pins by the card's place in the list, skipping runs with no pin", () => {
    const runs = [
      run({ delivery_id: "a", receiver: "Wanjiru" }),
      run({ delivery_id: "b", receiver: "Otieno", drop_lat: null, drop_lng: null }),
      run({ delivery_id: "c", receiver: "  ", drop_lat: -1.3, drop_lng: 36.8 }),
    ];
    expect(mapStops(runs)).toEqual([
      { id: "a", label: "1", name: "Wanjiru", lat: -1.288, lng: 36.8295 },
      { id: "c", label: "3", name: "Customer", lat: -1.3, lng: 36.8 },
    ]);
  });

  it("is empty when no run has a pin", () => {
    expect(mapStops([run({ drop_lat: null, drop_lng: null })])).toEqual([]);
    expect(mapStops([])).toEqual([]);
  });
});

describe("receiverName", () => {
  it("falls back to Customer", () => {
    expect(receiverName({ receiver: "Wanjiru" })).toBe("Wanjiru");
    expect(receiverName({ receiver: null })).toBe("Customer");
    expect(receiverName({ receiver: "" })).toBe("Customer");
  });
});

describe("arrivedIds and arrivedText", () => {
  it("finds the deliveries that were not there before", () => {
    const before = [{ delivery_id: "a" }, { delivery_id: "b" }];
    expect(arrivedIds(before, [{ delivery_id: "b" }, { delivery_id: "c" }, { delivery_id: "d" }])).toEqual(["c", "d"]);
    expect(arrivedIds(before, before)).toEqual([]);
    expect(arrivedIds(before, [{ delivery_id: "a" }])).toEqual([]);
    expect(arrivedIds([], [{ delivery_id: "a" }])).toEqual(["a"]);
  });

  it("words one and many", () => {
    expect(arrivedText(1)).toBe("1 new delivery assigned to you.");
    expect(arrivedText(3)).toBe("3 new deliveries assigned to you.");
  });
});
