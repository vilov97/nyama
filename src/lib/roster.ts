import type { AppRole } from "./supabase";

/**
 * The weekly roster: who works which shift on which weekday. It repeats every
 * week. The database stores weekdays the Postgres way (0 Sunday .. 6 Saturday);
 * the screen starts the week on Monday.
 */

export type RosterShift = {
  code: string;
  label: string;
  /** "07:00" */
  start_time: string;
  end_time: string;
  is_current: boolean;
};

export type RosterStaff = { id: string; full_name: string | null; role: AppRole };

export type RosterTick = { profile_id: string; weekday: number; shift_code: string };

export type RosterData = {
  /** Today's weekday at the shop, 0 Sunday .. 6 Saturday. */
  today: number;
  shifts: RosterShift[];
  staff: RosterStaff[];
  on: RosterTick[];
};

export const WEEK: ReadonlyArray<{ dow: number; short: string; name: string }> = [
  { dow: 1, short: "Mon", name: "Monday" },
  { dow: 2, short: "Tue", name: "Tuesday" },
  { dow: 3, short: "Wed", name: "Wednesday" },
  { dow: 4, short: "Thu", name: "Thursday" },
  { dow: 5, short: "Fri", name: "Friday" },
  { dow: 6, short: "Sat", name: "Saturday" },
  { dow: 0, short: "Sun", name: "Sunday" },
];

export const dayName = (dow: number): string => WEEK.find((d) => d.dow === dow)?.name ?? "That day";

export const tickKey = (profileId: string, weekday: number, shiftCode: string): string =>
  `${profileId}|${weekday}|${shiftCode}`;

export const tickSet = (on: RosterTick[]): Set<string> =>
  new Set(on.map((t) => tickKey(t.profile_id, t.weekday, t.shift_code)));

/** Headcount on one shift, in the three groups the roster bar shows. */
export type Cover = { managers: number; kitchen: number; riders: number };

/**
 * Which group a role counts towards. The manager, an assistant manager and
 * the admin all count as someone in charge of the shift.
 */
export function coverGroup(role: AppRole): keyof Cover | null {
  if (role === "manager" || role === "assistant_manager" || role === "admin") return "managers";
  if (role === "kitchen") return "kitchen";
  if (role === "rider") return "riders";
  return null;
}

export function shiftCover(
  staff: RosterStaff[],
  ticks: Set<string>,
  weekday: number,
  shiftCode: string
): Cover {
  const cover: Cover = { managers: 0, kitchen: 0, riders: 0 };
  staff.forEach((s) => {
    const group = coverGroup(s.role);
    if (group && ticks.has(tickKey(s.id, weekday, shiftCode))) cover[group] += 1;
  });
  return cover;
}

/** "1 mgr · 2 kitchen · 1 rider", or "no manager · 0 kitchen · 2 riders". */
export const coverText = (c: Cover): string =>
  `${c.managers > 0 ? `${c.managers} mgr` : "no manager"} · ${c.kitchen} kitchen · ${c.riders} ${
    c.riders === 1 ? "rider" : "riders"
  }`;

/** What a shift is missing: any of "No manager", "No kitchen", "No rider". */
export function coverGaps(c: Cover): string[] {
  const gaps: string[] = [];
  if (c.managers === 0) gaps.push("No manager");
  if (c.kitchen === 0) gaps.push("No kitchen");
  if (c.riders === 0) gaps.push("No rider");
  return gaps;
}

export const coverTotal = (c: Cover): number => c.managers + c.kitchen + c.riders;

export type DayStatus = "empty" | "gaps" | "covered";

/** A day is empty with nobody ticked at all, and covered when no shift lacks a group. */
export function dayStatus(
  staff: RosterStaff[],
  ticks: Set<string>,
  weekday: number,
  shifts: RosterShift[]
): DayStatus {
  const covers = shifts.map((s) => shiftCover(staff, ticks, weekday, s.code));
  if (covers.every((c) => coverTotal(c) === 0)) return "empty";
  return covers.some((c) => coverGaps(c).length > 0) ? "gaps" : "covered";
}

export const DAY_STATUS_TEXT: Record<DayStatus, string> = {
  empty: "not set",
  gaps: "a shift needs cover",
  covered: "covered",
};

export const timeRange = (start: string, end: string): string => `${start.slice(0, 5)}–${end.slice(0, 5)}`;
