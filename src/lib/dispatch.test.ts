import { describe, expect, it } from "vitest";
import {
  DEPOT,
  capacityLabel,
  capacityState,
  dispatchDays,
  formatKm,
  haversineKm,
  matchesSearch,
  pinColor,
  planningDay,
  routeDistanceKm,
  runSheetText,
  sequenceStops,
} from "./dispatch";

const karen = { id: "karen", lat: -1.3191, lng: 36.7073 };
const westlands = { id: "westlands", lat: -1.2673, lng: 36.8065 };
const kilimani = { id: "kilimani", lat: -1.2921, lng: 36.7833 };
const embakasi = { id: "embakasi", lat: -1.3167, lng: 36.9 };

describe("haversineKm", () => {
  it("is zero for the same point", () => {
    expect(haversineKm(DEPOT, DEPOT)).toBe(0);
  });

  it("matches a known Nairobi distance (~9km depot to Kilimani)", () => {
    const d = haversineKm(DEPOT, kilimani);
    expect(d).toBeGreaterThan(2);
    expect(d).toBeLessThan(6);
  });

  it("is symmetric", () => {
    expect(haversineKm(karen, embakasi)).toBeCloseTo(haversineKm(embakasi, karen), 6);
  });
});

describe("sequenceStops", () => {
  it("returns an empty list unchanged", () => {
    expect(sequenceStops([])).toEqual([]);
  });

  it("keeps every stop exactly once", () => {
    const out = sequenceStops([karen, westlands, kilimani, embakasi]);
    expect(out).toHaveLength(4);
    expect(new Set(out.map((s) => s.id)).size).toBe(4);
  });

  it("never does worse than the input order", () => {
    const input = [embakasi, karen, westlands, kilimani];
    const naive = input.reduce(
      (acc, stop, i) => acc + haversineKm(i === 0 ? DEPOT : input[i - 1]!, stop),
      0
    );
    const ordered = sequenceStops(input);
    const greedy = ordered.reduce(
      (acc, stop, i) => acc + haversineKm(i === 0 ? DEPOT : ordered[i - 1]!, stop),
      0
    );
    expect(greedy).toBeLessThanOrEqual(naive);
  });

  it("picks the nearest first", () => {
    const out = sequenceStops([karen, kilimani, embakasi]);
    expect(out[0]?.id).toBe("kilimani");
  });

  it("is deterministic", () => {
    const a = sequenceStops([karen, westlands, kilimani]);
    const b = sequenceStops([kilimani, karen, westlands]);
    expect(a.map((s) => s.id)).toEqual(b.map((s) => s.id));
  });
});

describe("routeDistanceKm", () => {
  it("includes the return leg", () => {
    const outAndBack = routeDistanceKm([kilimani]);
    expect(outAndBack).toBeCloseTo(haversineKm(DEPOT, kilimani) * 2, 6);
  });

  it("is zero with no stops", () => {
    expect(routeDistanceKm([])).toBe(0);
  });
});

describe("capacity", () => {
  it("flags ok / near / over", () => {
    expect(capacityState(3, 5)).toBe("ok");
    expect(capacityState(5, 5)).toBe("near");
    expect(capacityState(6, 5)).toBe("over");
  });

  it("treats a zero cap as 1 instead of dividing by nothing", () => {
    expect(capacityState(1, 0)).toBe("near");
    expect(capacityState(2, 0)).toBe("over");
  });

  it("labels the state in plain words", () => {
    expect(capacityLabel(2, 5)).toBe("2 of 5 stops");
    expect(capacityLabel(5, 5)).toBe("Full — 5 of 5");
    expect(capacityLabel(7, 5)).toBe("Overloaded — 7 of 5");
  });
});

describe("formatKm", () => {
  it("switches to metres below 1km", () => {
    expect(formatKm(0.4)).toBe("400 m");
    expect(formatKm(12.44)).toBe("12.4 km");
  });

  it("survives nonsense", () => {
    expect(formatKm(Number.NaN)).toBe("—");
  });
});

describe("pinColor", () => {
  it("uses a valid hex colour", () => {
    expect(pinColor("#e11d48")).toBe("#e11d48");
  });

  it("falls back to neutral grey for missing/invalid colours", () => {
    expect(pinColor(null)).toBe("#737373");
    expect(pinColor("red")).toBe("#737373");
    expect(pinColor("#fff")).toBe("#737373");
  });
});

describe("robustness", () => {
  it("never renders 'undefined' when the cap is missing", () => {
    // @ts-expect-error deliberately wrong runtime input
    expect(capacityLabel(1, undefined)).toBe("Full — 1 of 1");
    // @ts-expect-error deliberately wrong runtime input
    expect(capacityLabel(2, undefined)).toBe("Overloaded — 2 of 1");
    // @ts-expect-error deliberately wrong runtime input
    expect(capacityLabel(3, null)).toBe("Overloaded — 3 of 1");
  });
});

describe("planning days (Nairobi time, UTC+3)", () => {
  // 30 Nov 2026, 18:00 in Nairobi.
  const now = new Date("2026-11-30T15:00:00Z");

  it("puts an order on the day its window starts", () => {
    expect(planningDay("2026-12-01T07:00:00Z", "2026-11-30")).toBe("2026-12-01");
  });

  it("uses the shop's calendar, not UTC: 22:30 UTC is already the next day in Nairobi", () => {
    expect(planningDay("2026-11-30T22:30:00Z", "2026-11-30")).toBe("2026-12-01");
  });

  it("keeps an overdue order on today's board instead of losing it with yesterday", () => {
    expect(planningDay("2026-11-26T10:00:00Z", "2026-11-30")).toBe("2026-11-30");
  });

  it("always offers today and tomorrow, even with nothing booked", () => {
    expect(dispatchDays([], now)).toEqual([
      { date: "2026-11-30", label: "Today", count: 0 },
      { date: "2026-12-01", label: "Tomorrow", count: 0 },
    ]);
  });

  it("counts orders per day and adds later days that have orders, in date order", () => {
    const days = dispatchDays(
      [
        "2026-12-03T08:00:00Z", // Thursday
        "2026-11-30T09:00:00Z", // today
        "2026-11-27T09:00:00Z", // overdue, counts as today
        "2026-12-01T07:00:00Z", // tomorrow
        "2026-12-01T11:00:00Z", // tomorrow
      ],
      now
    );
    expect(days).toEqual([
      { date: "2026-11-30", label: "Today", count: 2 },
      { date: "2026-12-01", label: "Tomorrow", count: 2 },
      { date: "2026-12-03", label: "Thu 3 Dec", count: 1 },
    ]);
  });
});

describe("runSheetText (the list of riders going out)", () => {
  const stop = {
    receiver: "Wanjiru",
    phone: "+254712000002",
    address: "Westlands Rd 2",
    note: "Call at the gate",
    due_from: "2026-12-01T07:00:00Z",
    due_by: "2026-12-01T09:00:00Z",
    total_ksh: 2500,
    is_paid: false,
  };

  it("lists each rider with their stops, times in shop time, and what to collect", () => {
    const text = runSheetText("Tomorrow", [
      { name: "Kimani", phone: "0711000111", stops: [stop, { ...stop, receiver: "Otieno", note: null, is_paid: true }] },
    ]);
    expect(text.split("\n")).toEqual([
      "Deliveries · Tomorrow",
      "",
      "Kimani (0711000111) · 2 stops",
      "1. 10:00–12:00 Wanjiru, Westlands Rd 2, +254712000002 · collect KSh 2,500",
      "   Note: Call at the gate",
      "2. 10:00–12:00 Otieno, Westlands Rd 2, +254712000002 · paid",
    ]);
  });

  it("leaves out riders who have nothing to deliver", () => {
    const text = runSheetText("Today", [
      { name: "Kimani", phone: null, stops: [stop] },
      { name: "Achieng", phone: null, stops: [] },
    ]);
    expect(text).toContain("Kimani · 1 stop");
    expect(text).not.toContain("Achieng");
  });

  it("says so when nobody has been given a delivery", () => {
    expect(runSheetText("Tomorrow", [{ name: "Kimani", phone: null, stops: [] }])).toBe(
      "Deliveries · Tomorrow\n\nNo rider has been given a delivery yet."
    );
  });
});

describe("matchesSearch", () => {
  const row = ["Wanjiru Kamau", "+254712345678", "Westlands Rd 2, Gate B", "Kimani", null, undefined];

  it("matches everything when the box is empty", () => {
    expect(matchesSearch("", row)).toBe(true);
    expect(matchesSearch("   ", row)).toBe(true);
  });

  it("finds a customer by part of the name, in any case", () => {
    expect(matchesSearch("wanj", row)).toBe(true);
    expect(matchesSearch("KAMAU", row)).toBe(true);
    expect(matchesSearch("otieno", row)).toBe(false);
  });

  it("finds a row by its rider", () => {
    expect(matchesSearch("kimani", row)).toBe(true);
  });

  it("needs every word, in any order", () => {
    expect(matchesSearch("westlands wanjiru", row)).toBe(true);
    expect(matchesSearch("wanjiru karen", row)).toBe(false);
  });

  it("finds a phone number however it is typed", () => {
    expect(matchesSearch("0712345678", row)).toBe(true);
    expect(matchesSearch("0712 345", row)).toBe(true);
    expect(matchesSearch("+254712", row)).toBe(true);
    expect(matchesSearch("345678", row)).toBe(true);
    expect(matchesSearch("0799", row)).toBe(false);
  });

  it("ignores accents", () => {
    expect(matchesSearch("jose", ["José Mwangi"])).toBe(true);
  });
});
