import { describe, expect, it } from "vitest";
import {
  WEEK,
  coverGaps,
  coverGroup,
  coverText,
  dayName,
  dayStatus,
  shiftCover,
  tickKey,
  tickSet,
  timeRange,
  type RosterShift,
  type RosterStaff,
} from "./roster";

const STAFF: RosterStaff[] = [
  { id: "own", full_name: "Owner", role: "admin" },
  { id: "mgr", full_name: "Wairimu", role: "manager" },
  { id: "asst", full_name: "Achieng", role: "assistant_manager" },
  { id: "k1", full_name: "Otieno", role: "kitchen" },
  { id: "k2", full_name: "Njeri", role: "kitchen" },
  { id: "r1", full_name: "Kimani", role: "rider" },
];

const SHIFTS: RosterShift[] = [
  { code: "morning", label: "Morning", start_time: "07:00", end_time: "12:00", is_current: false },
  { code: "afternoon", label: "Afternoon", start_time: "12:00", end_time: "17:00", is_current: true },
];

const ticks = (...keys: Array<[string, number, string]>) => new Set(keys.map((k) => tickKey(...k)));

describe("the week", () => {
  it("starts on Monday and ends on Sunday, with the database's day numbers", () => {
    expect(WEEK.map((d) => d.short)).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
    expect(WEEK.map((d) => d.dow)).toEqual([1, 2, 3, 4, 5, 6, 0]);
    expect(dayName(0)).toBe("Sunday");
    expect(dayName(1)).toBe("Monday");
  });

  it("turns the saved ticks into a set that can be looked up", () => {
    const set = tickSet([{ profile_id: "k1", weekday: 2, shift_code: "morning" }]);
    expect(set.has(tickKey("k1", 2, "morning"))).toBe(true);
    expect(set.has(tickKey("k1", 3, "morning"))).toBe(false);
  });
});

describe("cover on a shift", () => {
  it("counts the manager, an assistant manager and the admin as someone in charge", () => {
    expect(coverGroup("manager")).toBe("managers");
    expect(coverGroup("assistant_manager")).toBe("managers");
    expect(coverGroup("admin")).toBe("managers");
    expect(coverGroup("kitchen")).toBe("kitchen");
    expect(coverGroup("rider")).toBe("riders");
    expect(coverGroup("customer")).toBeNull();
  });

  it("counts only the people ticked for that day and that shift", () => {
    const set = ticks(["asst", 1, "morning"], ["k1", 1, "morning"], ["k2", 1, "morning"], ["r1", 1, "afternoon"], ["mgr", 2, "morning"]);
    expect(shiftCover(STAFF, set, 1, "morning")).toEqual({ managers: 1, kitchen: 2, riders: 0 });
    expect(shiftCover(STAFF, set, 1, "afternoon")).toEqual({ managers: 0, kitchen: 0, riders: 1 });
    expect(shiftCover(STAFF, set, 2, "morning")).toEqual({ managers: 1, kitchen: 0, riders: 0 });
  });

  it("ignores a tick for someone who is no longer on the staff list", () => {
    expect(shiftCover(STAFF, ticks(["gone", 1, "morning"]), 1, "morning")).toEqual({ managers: 0, kitchen: 0, riders: 0 });
  });

  it("words the headcount the way the bar shows it", () => {
    expect(coverText({ managers: 1, kitchen: 2, riders: 1 })).toBe("1 mgr · 2 kitchen · 1 rider");
    expect(coverText({ managers: 0, kitchen: 1, riders: 2 })).toBe("no manager · 1 kitchen · 2 riders");
    expect(coverText({ managers: 2, kitchen: 0, riders: 0 })).toBe("2 mgr · 0 kitchen · 0 riders");
  });

  it("lists what a shift is missing", () => {
    expect(coverGaps({ managers: 1, kitchen: 2, riders: 1 })).toEqual([]);
    expect(coverGaps({ managers: 0, kitchen: 1, riders: 0 })).toEqual(["No manager", "No rider"]);
    expect(coverGaps({ managers: 0, kitchen: 0, riders: 0 })).toEqual(["No manager", "No kitchen", "No rider"]);
  });
});

describe("a day at a glance", () => {
  it("is not set when nobody is ticked on any shift", () => {
    expect(dayStatus(STAFF, ticks(["k1", 2, "morning"]), 1, SHIFTS)).toBe("empty");
  });

  it("needs cover when any shift lacks a manager, kitchen or a rider", () => {
    const set = ticks(
      ["mgr", 1, "morning"], ["k1", 1, "morning"], ["r1", 1, "morning"],
      ["mgr", 1, "afternoon"], ["k1", 1, "afternoon"]
    );
    expect(dayStatus(STAFF, set, 1, SHIFTS)).toBe("gaps");
  });

  it("is covered when every shift has all three", () => {
    const set = ticks(
      ["mgr", 1, "morning"], ["k1", 1, "morning"], ["r1", 1, "morning"],
      ["asst", 1, "afternoon"], ["k2", 1, "afternoon"], ["r1", 1, "afternoon"]
    );
    expect(dayStatus(STAFF, set, 1, SHIFTS)).toBe("covered");
  });
});

describe("shift hours", () => {
  it("drops the seconds", () => {
    expect(timeRange("07:00", "12:00")).toBe("07:00–12:00");
    expect(timeRange("17:00:00", "21:00:00")).toBe("17:00–21:00");
  });
});
