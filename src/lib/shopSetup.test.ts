import { describe, expect, it } from "vitest";
import {
  bookedText,
  checkSettings,
  checkSlot,
  clock,
  dailyCapacity,
  daysAheadText,
  minutesOf,
  overlapping,
  settingsChanges,
  settingsForm,
  slotChangeWarning,
  slotLabel,
  sortedWindows,
  wholeNumber,
  type SetupWindow,
  type ShopSettings,
} from "./shopSetup";

const SETTINGS: ShopSettings = {
  delivery_fee_ksh: 200,
  asap_minutes: 90,
  pickup_minutes: 45,
  days_ahead: 6,
  updated_at: "2026-11-27T15:17:15Z",
};

const HOURS = { opens: "07:00", closes: "21:00" };

const win = (over: Partial<SetupWindow> & { code: string }): SetupWindow => ({
  start_time: "08:00",
  end_time: "10:00",
  capacity: 12,
  is_active: true,
  shift_code: "morning",
  upcoming: 0,
  busiest_day: 0,
  used: false,
  ...over,
});

const WINDOWS: SetupWindow[] = [
  win({ code: "m1" }),
  win({ code: "m2", start_time: "10:00", end_time: "12:00" }),
  win({ code: "e2", start_time: "19:00", end_time: "21:00", shift_code: "evening" }),
];

describe("wholeNumber", () => {
  it("reads whole numbers, with spaces or a thousands comma", () => {
    expect(wholeNumber("90")).toBe(90);
    expect(wholeNumber(" 45 ")).toBe(45);
    expect(wholeNumber("1,500")).toBe(1500);
    expect(wholeNumber("0")).toBe(0);
    expect(wholeNumber("-1")).toBe(-1);
  });

  it("refuses anything that is not a whole number", () => {
    for (const bad of ["", " ", "1.5", "abc", "12a", "-", "1e3", "9999999999"]) {
      expect(wholeNumber(bad), bad).toBeNull();
    }
  });
});

describe("checkSettings", () => {
  it("passes the live values through as numbers", () => {
    expect(checkSettings(settingsForm(SETTINGS))).toEqual({
      ok: true,
      values: { delivery_fee_ksh: 200, asap_minutes: 90, pickup_minutes: 45, days_ahead: 6 },
    });
  });

  it("allows the edges of every range", () => {
    expect(
      checkSettings({ delivery_fee_ksh: "0", asap_minutes: "15", pickup_minutes: "10", days_ahead: "0" }).ok
    ).toBe(true);
    expect(
      checkSettings({ delivery_fee_ksh: "10,000", asap_minutes: "480", pickup_minutes: "480", days_ahead: "30" }).ok
    ).toBe(true);
  });

  it.each([
    ["delivery_fee_ksh", "-1", "Delivery fee: enter a whole number from 0 to 10,000."],
    ["delivery_fee_ksh", "10001", "Delivery fee: enter a whole number from 0 to 10,000."],
    ["delivery_fee_ksh", "", "Delivery fee: enter a whole number from 0 to 10,000."],
    ["asap_minutes", "14", "Delivery time: enter a whole number from 15 to 480."],
    ["asap_minutes", "481", "Delivery time: enter a whole number from 15 to 480."],
    ["pickup_minutes", "9", "Pickup time: enter a whole number from 10 to 480."],
    ["pickup_minutes", "45.5", "Pickup time: enter a whole number from 10 to 480."],
    ["days_ahead", "31", "Book ahead: enter a whole number from 0 to 30."],
    ["days_ahead", "-1", "Book ahead: enter a whole number from 0 to 30."],
  ] as const)("refuses %s = %j", (field, value, error) => {
    expect(checkSettings({ ...settingsForm(SETTINGS), [field]: value })).toEqual({ ok: false, field, error });
  });

  it("names the first wrong box when several are wrong", () => {
    const res = checkSettings({ delivery_fee_ksh: "200", asap_minutes: "x", pickup_minutes: "x", days_ahead: "x" });
    expect(res).toMatchObject({ ok: false, field: "asap_minutes" });
  });
});

describe("settingsChanges", () => {
  it("says nothing when nothing changed", () => {
    expect(
      settingsChanges(SETTINGS, { delivery_fee_ksh: 200, asap_minutes: 90, pickup_minutes: 45, days_ahead: 6 })
    ).toEqual([]);
  });

  it("lists each changed value, old to new, in words", () => {
    expect(
      settingsChanges(SETTINGS, { delivery_fee_ksh: 1250, asap_minutes: 60, pickup_minutes: 45, days_ahead: 1 })
    ).toEqual([
      "Delivery fee: KSh 200 to KSh 1,250",
      "Delivery time: 90 min to 60 min",
      "Book ahead: today and the next 6 days to today and tomorrow",
    ]);
  });

  it("calls a fee of 0 free", () => {
    expect(
      settingsChanges(SETTINGS, { delivery_fee_ksh: 0, asap_minutes: 90, pickup_minutes: 45, days_ahead: 6 })
    ).toEqual(["Delivery fee: KSh 200 to free"]);
  });
});

describe("daysAheadText", () => {
  it("words the booking range", () => {
    expect(daysAheadText(0)).toBe("today only");
    expect(daysAheadText(1)).toBe("today and tomorrow");
    expect(daysAheadText(6)).toBe("today and the next 6 days");
  });
});

describe("times", () => {
  it("reads a time with or without seconds", () => {
    expect(minutesOf("08:30")).toBe(510);
    expect(minutesOf("08:30:00")).toBe(510);
    expect(minutesOf("7:05")).toBe(425);
    expect(minutesOf("00:00")).toBe(0);
  });

  it("refuses what is not a time", () => {
    for (const bad of ["", "24:00", "12:60", "noon", "8", "08.30"]) expect(minutesOf(bad), bad).toBeNull();
  });

  it("writes minutes back as a clock time", () => {
    expect(clock(510)).toBe("08:30");
    expect(clock(0)).toBe("00:00");
    expect(clock(1260)).toBe("21:00");
  });

  it("labels a slot", () => {
    expect(slotLabel({ start_time: "08:00", end_time: "10:00" })).toBe("08:00 \u2013 10:00");
    expect(slotLabel({ start_time: "08:00:00", end_time: "10:00:00" })).toBe("08:00 \u2013 10:00");
  });
});

describe("checkSlot", () => {
  const check = (start: string, end: string, capacity: string, code: string | null = null) =>
    checkSlot({ start, end, capacity }, HOURS, WINDOWS, code);

  it("accepts a new slot inside opening hours", () => {
    expect(check("13:00", "15:00", "8")).toEqual({ ok: true, values: { start: "13:00", end: "15:00", capacity: 8 } });
  });

  it("accepts a slot that runs from opening to closing", () => {
    expect(check("07:00", "21:00", "500").ok).toBe(true);
  });

  it("accepts a slot of exactly 30 minutes", () => {
    expect(check("13:00", "13:30", "1").ok).toBe(true);
  });

  it.each([
    ["", "10:00", "12", "Enter a start and an end time."],
    ["08:00", "", "12", "Enter a start and an end time."],
    ["10:00", "09:00", "12", "The slot must end after it starts."],
    ["10:00", "10:00", "12", "The slot must end after it starts."],
    ["09:00", "09:29", "12", "A slot must be at least 30 minutes long."],
    ["06:59", "09:00", "12", "The slot must be inside opening hours, 07:00 to 21:00."],
    ["20:00", "21:01", "12", "The slot must be inside opening hours, 07:00 to 21:00."],
    ["13:00", "15:00", "0", "Orders per slot: enter a whole number from 1 to 500. To stop taking orders, switch the slot off."],
    ["13:00", "15:00", "501", "Orders per slot: enter a whole number from 1 to 500. To stop taking orders, switch the slot off."],
    ["13:00", "15:00", "", "Orders per slot: enter a whole number from 1 to 500. To stop taking orders, switch the slot off."],
    ["10:00", "12:00", "12", "There is already a slot from 10:00 to 12:00."],
  ])("refuses %s to %s with %j orders", (start, end, capacity, error) => {
    expect(check(start, end, capacity)).toEqual({ ok: false, error });
  });

  it("lets a slot keep its own times when only the number changes", () => {
    expect(check("08:00", "10:00", "20", "m1")).toEqual({
      ok: true,
      values: { start: "08:00", end: "10:00", capacity: 20 },
    });
  });

  it("refuses moving a slot onto another slot's times", () => {
    expect(check("10:00", "12:00", "12", "m1")).toEqual({ ok: false, error: "There is already a slot from 10:00 to 12:00." });
  });

  it("refuses a 25th slot but still lets an existing one change", () => {
    const many = Array.from({ length: 24 }, (_, i) =>
      win({ code: `s${i}`, start_time: clock(420 + i * 30), end_time: clock(450 + i * 30) })
    );
    expect(checkSlot({ start: "07:00", end: "21:00", capacity: "5" }, HOURS, many, null)).toEqual({
      ok: false,
      error: "There are already 24 slots. Remove or reuse one.",
    });
    expect(checkSlot({ start: "07:00", end: "07:30", capacity: "5" }, HOURS, many, "s0").ok).toBe(true);
  });
});

describe("overlapping", () => {
  it("names the other slots that share time with this one", () => {
    expect(overlapping({ start: "09:00", end: "11:00" }, WINDOWS, null)).toEqual([
      "08:00 \u2013 10:00",
      "10:00 \u2013 12:00",
    ]);
  });

  it("does not count slots that only touch, or the slot itself", () => {
    expect(overlapping({ start: "12:00", end: "19:00" }, WINDOWS, null)).toEqual([]);
    expect(overlapping({ start: "08:00", end: "10:00" }, WINDOWS, "m1")).toEqual([]);
  });
});

describe("bookedText", () => {
  it("words what is booked", () => {
    expect(bookedText({ upcoming: 0, busiest_day: 0 })).toBe("None booked");
    expect(bookedText({ upcoming: 1, busiest_day: 1 })).toBe("1 order booked ahead");
    expect(bookedText({ upcoming: 3, busiest_day: 3 })).toBe("3 orders booked ahead");
    expect(bookedText({ upcoming: 5, busiest_day: 2 })).toBe("5 orders booked ahead, 2 on the busiest day");
  });
});

describe("slotChangeWarning", () => {
  const busy = win({ code: "m1", upcoming: 5, busiest_day: 3 });
  const same = { start: "08:00", end: "10:00", capacity: 12, is_active: true };

  it("says nothing for a slot with no orders ahead", () => {
    expect(slotChangeWarning(win({ code: "m1" }), { ...same, is_active: false })).toBeNull();
  });

  it("says nothing when the change does not touch the booked orders", () => {
    expect(slotChangeWarning(busy, { ...same, capacity: 20 })).toBeNull();
    expect(slotChangeWarning(busy, { ...same, capacity: 3 })).toBeNull();
  });

  it("warns that switching off keeps the booked orders", () => {
    expect(slotChangeWarning(busy, { ...same, is_active: false })).toBe(
      "5 orders already booked in this slot. They stay booked; no new orders are taken."
    );
  });

  it("warns that moving the slot does not move the booked orders", () => {
    expect(slotChangeWarning(busy, { ...same, start: "08:30" })).toBe(
      "5 orders already booked in this slot. They keep the old time, 08:00 \u2013 10:00."
    );
  });

  it("warns when the new number is below what one day already holds", () => {
    expect(slotChangeWarning(busy, { ...same, capacity: 2 })).toBe(
      "3 already booked on the busiest day, more than 2. They stay booked; that day takes no more."
    );
  });

  it("uses the singular for one order", () => {
    expect(slotChangeWarning(win({ code: "m1", upcoming: 1, busiest_day: 1 }), { ...same, is_active: false })).toBe(
      "1 order already booked in this slot. It stays booked; no new orders are taken."
    );
  });
});

describe("sortedWindows and dailyCapacity", () => {
  it("orders slots by start, then end", () => {
    const mixed = [
      win({ code: "c", start_time: "19:00", end_time: "21:00" }),
      win({ code: "b", start_time: "08:00", end_time: "12:00" }),
      win({ code: "a", start_time: "08:00", end_time: "10:00" }),
    ];
    expect(sortedWindows(mixed).map((w) => w.code)).toEqual(["a", "b", "c"]);
    expect(mixed.map((w) => w.code)).toEqual(["c", "b", "a"]);
  });

  it("adds up only the slots that are on", () => {
    expect(dailyCapacity(WINDOWS)).toBe(36);
    expect(dailyCapacity([...WINDOWS, win({ code: "off", capacity: 50, is_active: false })])).toBe(36);
    expect(dailyCapacity([])).toBe(0);
  });
});
