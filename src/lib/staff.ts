/**
 * Staff registration: what a manager fills in, checked before it is sent.
 * The database checks the same things again (staff_register); this copy only
 * exists so the form can point at the field that needs fixing.
 */
import type { AppRole } from "./supabase";

export type StaffRole = Extract<AppRole, "rider" | "assistant_manager" | "kitchen" | "manager">;

export type StaffForm = {
  full_name: string;
  email: string;
  phone: string;
  role: StaffRole;
  max_stops: string;
};

export const EMPTY_STAFF_FORM: StaffForm = {
  full_name: "",
  email: "",
  phone: "",
  role: "rider",
  max_stops: "5",
};

export type StaffField = "full_name" | "email" | "phone" | "role" | "max_stops";

/** Roles the signed-in person may register. A manager registers the floor staff. */
export function registrableRoles(actor: AppRole | null | undefined): StaffRole[] {
  if (actor === "admin") return ["rider", "assistant_manager", "kitchen", "manager"];
  if (actor === "manager") return ["rider", "assistant_manager"];
  return [];
}

/** Digits (and a leading +) only, the way the database stores it. */
export function compactPhone(raw: string): string {
  return raw.trim().replace(/[\s-]/g, "");
}

/** First thing wrong with the form, or null when it can be sent. */
export function staffFormProblem(
  form: StaffForm,
  actor: AppRole | null | undefined
): { field: StaffField; message: string } | null {
  const name = form.full_name.trim();
  if (name.length < 2 || name.length > 80) {
    return { field: "full_name", message: "Enter the full name." };
  }
  const email = form.email.trim();
  if (email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return { field: "email", message: "Enter a valid email address. They sign in with it." };
  }
  if (!/^\+?\d{9,15}$/.test(compactPhone(form.phone))) {
    return { field: "phone", message: "Enter a phone number, for example 0712 345 678." };
  }
  if (!registrableRoles(actor).includes(form.role)) {
    return { field: "role", message: "You cannot register this role." };
  }
  if (form.role === "rider") {
    const stops = Number(form.max_stops);
    if (!Number.isInteger(stops) || stops < 1 || stops > 50) {
      return { field: "max_stops", message: "Stops per run must be a whole number from 1 to 50." };
    }
  }
  return null;
}

/** Arguments for the staff_register() database function. */
export function staffRegisterArgs(form: StaffForm) {
  return {
    p_full_name: form.full_name.trim(),
    p_email: form.email.trim().toLowerCase(),
    p_phone: compactPhone(form.phone),
    p_role: form.role,
    p_max_stops: form.role === "rider" ? Number(form.max_stops) : 5,
  };
}

/** The message to hand to a new member of staff, with their one-time password. */
export function welcomeText(args: {
  name: string;
  email: string;
  password: string;
  siteUrl: string;
}): string {
  return [
    `Hello ${args.name}, your Kwa Maiko staff account is ready.`,
    `Sign in at ${args.siteUrl}/staff/login`,
    `Email: ${args.email}`,
    `Password: ${args.password}`,
  ].join("\n");
}

/* ----------------------------------------------------------------- reports */

export type ReportRange = { from: string; to: string };
export type ReportPreset = "today" | "yesterday" | "week" | "month";

export const REPORT_PRESETS: Array<{ id: ReportPreset; label: string }> = [
  { id: "today", label: "Today" },
  { id: "yesterday", label: "Yesterday" },
  { id: "week", label: "Last 7 days" },
  { id: "month", label: "This month" },
];

function plusDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
}

/** Date range for a report preset. `today` is the shop's calendar date. */
export function reportRange(preset: ReportPreset, today: string): ReportRange {
  switch (preset) {
    case "yesterday":
      return { from: plusDays(today, -1), to: plusDays(today, -1) };
    case "week":
      return { from: plusDays(today, -6), to: today };
    case "month":
      return { from: `${today.slice(0, 8)}01`, to: today };
    default:
      return { from: today, to: today };
  }
}

/** "KSh 12,340". */
export function ksh(amount: number): string {
  return `KSh ${Math.round(amount).toLocaleString("en-KE")}`;
}

/** Stock quantities: whole numbers plain, otherwise up to two decimals. */
export function qtyText(qty: number): string {
  return Number.isInteger(qty) ? String(qty) : qty.toFixed(2).replace(/0$/, "");
}

export type StockState = "untracked" | "out" | "low" | "ok";

/**
 * Where an item stands. `level` is null until something is recorded for it,
 * and `is_tracked` is false while the row only holds a warning level: such an
 * item has still not been counted, so it is not "out of stock".
 */
export function stockState(
  level: { qty: number; low_at: number; is_tracked?: boolean } | null | undefined
): StockState {
  if (!level || level.is_tracked === false) return "untracked";
  if (level.qty <= 0) return "out";
  if (level.qty <= level.low_at) return "low";
  return "ok";
}
