import { describe, expect, it } from "vitest";
import {
  amountParts,
  arrivedIds,
  arrivedText,
  canHandOver,
  feeText,
  hasPin,
  mapStops,
  mpesaCode,
  mpesaCodeProblem,
  payNews,
  payState,
  paymentText,
  receiverName,
  runStage,
  shortPlace,
  toCollect,
  type Run,
} from "./riderRuns";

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

describe("where the money stands", () => {
  const unpaid = { is_paid: false, total_ksh: 1570, pay_claim_ref: null, pay_claim_rejected_at: null, pay_method: null };

  it("names the five states", () => {
    expect(payState(unpaid)).toBe("unpaid");
    expect(payState({ ...unpaid, is_paid: true })).toBe("paid");
    expect(payState({ ...unpaid, total_ksh: 0 })).toBe("nothing");
    expect(payState({ ...unpaid, pay_claim_ref: "SGR7XY12AB" })).toBe("waiting");
    expect(payState({ ...unpaid, pay_claim_ref: "SGR7XY12AB", pay_claim_rejected_at: "2026-11-30T09:05:00Z" })).toBe("not_found");
    // Paid wins over an old code that was turned down.
    expect(payState({ ...unpaid, is_paid: true, pay_claim_ref: "SGR7XY12AB", pay_claim_rejected_at: "x" })).toBe("paid");
  });

  it("lets the order go only when it is paid or there is nothing to pay", () => {
    expect(canHandOver(unpaid)).toBe(false);
    expect(canHandOver({ ...unpaid, pay_claim_ref: "SGR7XY12AB" })).toBe(false);
    expect(canHandOver({ ...unpaid, pay_claim_ref: "SGR7XY12AB", pay_claim_rejected_at: "x" })).toBe(false);
    expect(canHandOver({ ...unpaid, is_paid: true })).toBe(true);
    expect(canHandOver({ ...unpaid, total_ksh: 0 })).toBe(true);
  });

  it("says each state in one line", () => {
    expect(paymentText({ ...unpaid, is_paid: true, pay_method: "cash" })).toBe("Paid \u00b7 cash");
    expect(paymentText({ ...unpaid, is_paid: true, pay_method: "mpesa" })).toBe("Paid \u00b7 M-Pesa");
    expect(paymentText({ ...unpaid, total_ksh: 0 })).toBe("Nothing to pay");
    expect(paymentText({ ...unpaid, pay_claim_ref: "SGR7XY12AB" })).toBe("M-Pesa being checked \u00b7 KSh 1,570");
    expect(paymentText({ ...unpaid, pay_claim_ref: "SGR7XY12AB", pay_claim_rejected_at: "x" })).toBe(
      "M-Pesa not found \u00b7 collect KSh 1,570"
    );
  });

  it("adds up what is still to collect", () => {
    expect(toCollect([unpaid, { ...unpaid, is_paid: true }, { ...unpaid, total_ksh: 650, pay_claim_ref: "SGR7XY12AB" }])).toBe(2220);
    expect(toCollect([])).toBe(0);
  });

  it("says the delivery fee, which differs with the distance", () => {
    expect(feeText({ delivery_fee_ksh: 200 })).toBe("Delivery KSh 200");
    expect(feeText({ delivery_fee_ksh: 1500 })).toBe("Delivery KSh 1,500");
    expect(feeText({ delivery_fee_ksh: 0 })).toBe("Free delivery");
    expect(feeText({ delivery_fee_ksh: null })).toBeNull();
    expect(feeText({})).toBeNull();
  });

  it("splits the amount into meat and delivery", () => {
    expect(amountParts({ subtotal_ksh: 1370, delivery_fee_ksh: 200 })).toBe("Meat KSh 1,370 + delivery KSh 200");
    expect(amountParts({ subtotal_ksh: 1370, delivery_fee_ksh: 0 })).toBe("Meat KSh 1,370, free delivery");
    expect(amountParts({ subtotal_ksh: null, delivery_fee_ksh: 200 })).toBeNull();
  });
});

describe("an M-Pesa code typed by the rider", () => {
  it("is tidied to capitals without spaces", () => {
    expect(mpesaCode(" sgr7 xy12ab ")).toBe("SGR7XY12AB");
    expect(mpesaCode("SGR7-XY12-AB.")).toBe("SGR7XY12AB");
  });

  it("must be ten letters and numbers with at least one letter", () => {
    expect(mpesaCodeProblem("SGR7XY12AB")).toBeNull();
    expect(mpesaCodeProblem("sgr7xy12ab")).toBeNull();
    expect(mpesaCodeProblem("")).toBe("Type the M-Pesa code from the customer's message.");
    expect(mpesaCodeProblem("SGR7XY12A")).toMatch(/10 letters and numbers/);
    expect(mpesaCodeProblem("SGR7XY12ABC")).toMatch(/10 letters and numbers/);
    // A phone number or an amount is not a code.
    expect(mpesaCodeProblem("0712345678")).toMatch(/10 letters and numbers/);
  });
});

describe("shortPlace", () => {
  it("takes the first part of the address", () => {
    expect(shortPlace("Upper Hill, near Radisson Blu")).toBe("Upper Hill");
    expect(shortPlace("Gate 4")).toBe("Gate 4");
    expect(shortPlace("  ")).toBeNull();
    expect(shortPlace(null)).toBeNull();
  });
});

describe("payNews", () => {
  const base = {
    delivery_id: "d-1", order_id: "o-1", delivery_status: "picked_up", created_at: "", receiver: "Wanjiru",
    receiver_phone: null, drop_address: null, drop_lat: null, drop_lng: null, drop_note: null, total_ksh: 1570,
    is_paid: false, due_from: "", due_by: "", cook_status: "ready", items: [],
  } as unknown as Run;
  const waiting = { ...base, pay_claim_ref: "SGR7XY12AB" };

  it("reports the office's answer for an order that was waiting", () => {
    expect(payNews([waiting], [{ ...waiting, is_paid: true, pay_claim_ref: null }])).toEqual([
      { id: "d-1", name: "Wanjiru", kind: "paid" },
    ]);
    expect(payNews([waiting], [{ ...waiting, pay_claim_rejected_at: "x" }])).toEqual([
      { id: "d-1", name: "Wanjiru", kind: "not_found" },
    ]);
  });

  it("says nothing while it still waits, when the rider recorded cash, or when the run is gone", () => {
    expect(payNews([waiting], [waiting])).toEqual([]);
    expect(payNews([base], [{ ...base, is_paid: true }])).toEqual([]);
    expect(payNews([waiting], [])).toEqual([]);
    expect(payNews([], [{ ...base, is_paid: true }])).toEqual([]);
  });
});
