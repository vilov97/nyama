/**
 * The audit trail in words. The database keeps who did what as ids and codes
 * (`audit_logs`); `audit_trail()` fills in the names, and this file turns each
 * row into a sentence an owner can read. Kept apart from the screen so the
 * wording can be tested without one. Covered by auditTrail.test.ts.
 */
import type { AppRole } from "./supabase";
import { ROLE_LABEL } from "../auth/roles";
import { addDays, shopDate, shopTime } from "./checkout";
import { ksh } from "./staff";

export type TrailPerson = { id: string; name: string; role: AppRole | null; gone: boolean };

export type TrailRow = {
  id: number;
  at: string;
  /** Null when no signed-in person did it: maintenance, or the database itself. */
  actor: { id: string; name: string | null; email: string | null; role: AppRole | null } | null;
  action: string;
  object_type: string;
  object_id: string;
  /** The name of what the row is about: a person, an order's receiver, a cut, a slot's hours. */
  subject: string | null;
  subject_role: AppRole | null;
  /** The account, order, cut or slot no longer exists. */
  subject_gone: boolean;
  rider_name: string | null;
  staff_name: string | null;
  details: Record<string, unknown>;
};

export type TrailPage = {
  rows: TrailRow[];
  /** There are older rows than these. */
  more: boolean;
  /** How many rows match the filters, shown or not. */
  total: number;
  people: TrailPerson[];
  actions: string[];
};

export type TrailFilters = { person: string; action: string; from: string; to: string };

export const NO_FILTERS: TrailFilters = { person: "", action: "", from: "", to: "" };

export const TRAIL_PAGE = 50;

export const hasFilters = (f: TrailFilters): boolean => Boolean(f.person || f.action || f.from || f.to);

/** What is wrong with the filters, in words, or null. Checked before the database is asked. */
export function filtersProblem(f: TrailFilters): string | null {
  if (f.from && f.to && f.from > f.to) return "The first day is after the last day.";
  return null;
}

/** The arguments of audit_trail() for these filters. `before` is the oldest id on screen, for "show older". */
export function trailArgs(f: TrailFilters, before: number | null = null, limit = TRAIL_PAGE) {
  return {
    p_person: f.person || null,
    p_action: f.action || null,
    p_from: f.from || null,
    p_to: f.to || null,
    p_before: before,
    p_limit: limit,
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Reads the database's answer without trusting its shape: a missing part becomes empty, never a crash. */
export function parseTrail(data: unknown): TrailPage {
  const d = isRecord(data) ? data : {};
  const rows = Array.isArray(d.rows) ? d.rows.filter(isRecord) : [];
  return {
    rows: rows.map((r) => ({
      id: num(r.id) ?? 0,
      at: str(r.at) ?? "",
      actor: isRecord(r.actor)
        ? {
            id: str(r.actor.id) ?? "",
            name: str(r.actor.name),
            email: str(r.actor.email),
            role: (str(r.actor.role) as AppRole | null) ?? null,
          }
        : null,
      action: str(r.action) ?? "",
      object_type: str(r.object_type) ?? "",
      object_id: str(r.object_id) ?? "",
      subject: str(r.subject),
      subject_role: (str(r.subject_role) as AppRole | null) ?? null,
      subject_gone: r.subject_gone === true,
      rider_name: str(r.rider_name),
      staff_name: str(r.staff_name),
      details: isRecord(r.details) ? r.details : {},
    })),
    more: d.more === true,
    total: num(d.total) ?? rows.length,
    people: (Array.isArray(d.people) ? d.people.filter(isRecord) : []).flatMap((p) => {
      const id = str(p.id);
      return id
        ? [{ id, name: str(p.name) ?? "Unnamed account", role: (str(p.role) as AppRole | null) ?? null, gone: p.gone === true }]
        : [];
    }),
    actions: (Array.isArray(d.actions) ? d.actions : []).flatMap((a) => (str(a) ? [str(a)!] : [])),
  };
}

/* ---------------------------------------------------------------- wording */

const cap = (s: string): string => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

/** "kitchen_note" or "order.refund_approved" as words. */
const words = (code: string): string => code.replace(/[._]+/g, " ").trim();

const roleText = (v: unknown): string => {
  const s = str(v);
  if (!s) return "no role";
  return ROLE_LABEL[s as AppRole] ?? cap(words(s));
};

/** What each action is called in the filter and on the tag of a row. */
const ACTION_LABEL: Record<string, string> = {
  "shop.settings_changed": "Shop settings changed",
  "delivery_window.created": "Time slot added",
  "delivery_window.changed": "Time slot changed",
  "delivery_window.removed": "Time slot removed",
  "menu.price_changed": "Price changed",
  "order.edited": "Order edited",
  "order.payment": "Payment recorded",
  "order.payment_reported": "M-Pesa code sent by rider",
  "order.payment_not_found": "M-Pesa payment not found",
  "order.payment_code_reused": "M-Pesa code used twice",
  "rider.cash_received": "Rider's cash received",
  "order.placed_for_staff": "Staff order placed",
  "order.returned_to_kitchen": "Order sent back to kitchen",
  "order.refund_approved": "Refund approved",
  "profile.privilege_change": "Role or access changed",
  "staff.register": "Staff registered",
  "staff.promote": "Customer made staff",
  "staff.password_reset": "Password reset",
  "staff.removed": "Staff account removed",
  "staff.retired": "Staff account switched off",
  "customer.created": "Customer account created",
  "customer.removed": "Customer account removed",
};

/** A code the app does not know yet still reads as words: "stock.count_fixed" is "Stock count fixed". */
export const actionLabel = (action: string): string => ACTION_LABEL[action] ?? cap(words(action));

/** The actions for the filter, by their labels in alphabetical order. */
export function actionOptions(actions: readonly string[]): Array<{ value: string; label: string }> {
  return [...new Set(actions)]
    .map((value) => ({ value, label: actionLabel(value) }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * Who did it. A row without a signed-in person says what stood in for one:
 * maintenance (done in the database at the owner's request), an account that
 * has since been removed, or the system itself.
 */
export function actorText(row: TrailRow): { name: string; note: string | null } {
  const d = row.details;
  if (row.actor) {
    // The role they held when they did it, when the row recorded it.
    const role = str(d.by_role) ?? str(d.placed_by_role) ?? row.actor.role;
    return { name: row.actor.name ?? row.actor.email ?? "Unnamed account", note: role ? roleText(role) : null };
  }
  const gone = str(d.actor_email);
  if (gone) return { name: gone, note: "account since removed" };
  const by = str(d.by);
  if (by) {
    const [first, ...rest] = by.split(",");
    return { name: cap(first!.trim()), note: rest.join(",").trim() || null };
  }
  return { name: "System", note: "no person signed in" };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** "Mon 30 Nov" for a calendar date; the year is added when it is not this one. */
function dateWords(date: string, today: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  const base = `${WEEKDAYS[dt.getUTCDay()]} ${dt.getUTCDate()} ${MONTHS[dt.getUTCMonth()]}`;
  return date.slice(0, 4) === today.slice(0, 4) ? base : `${base} ${y}`;
}

/** The heading of a day in the trail: "Today", "Yesterday" or "Mon 30 Nov". */
export function trailDay(date: string, today: string): string {
  if (date === today) return "Today";
  if (date === addDays(today, -1)) return "Yesterday";
  return dateWords(date, today);
}

/** The rows under their shop days, newest day first, in the order they came. */
export function groupByDay(rows: readonly TrailRow[], today: string): Array<{ date: string; label: string; rows: TrailRow[] }> {
  const days: Array<{ date: string; label: string; rows: TrailRow[] }> = [];
  for (const row of rows) {
    const date = row.at ? shopDate(row.at) : "";
    const last = days[days.length - 1];
    if (last && last.date === date) last.rows.push(row);
    else days.push({ date, label: date ? trailDay(date, today) : "Undated", rows: [row] });
  }
  return days;
}

/** A delivery window as "Wed 2 Dec, 19:00–21:00". */
function windowWords(from: unknown, by: unknown, today: string): string | null {
  const a = str(from);
  const b = str(by);
  if (!a || !b || Number.isNaN(Date.parse(a)) || Number.isNaN(Date.parse(b))) return null;
  return `${dateWords(shopDate(a), today)}, ${shopTime(a)}–${shopTime(b)}`;
}

const money = (v: unknown): string | null => (num(v) === null ? null : ksh(num(v)!));
const orNone = (v: unknown): string => str(v) ?? "none";

/** One value of an unknown detail, flat enough to read. */
function plain(v: unknown): string {
  if (v === null || v === undefined || v === "") return "none";
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (typeof v === "number") return v.toLocaleString("en-KE");
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map(plain).join(", ") || "none";
  if (isRecord(v)) {
    if ("from" in v && "to" in v) return `${plain(v.from)} → ${plain(v.to)}`;
    return Object.entries(v).map(([k, x]) => `${words(k)} ${plain(x)}`).join(", ") || "none";
  }
  return String(v);
}

const fromTo = (c: unknown): { from: unknown; to: unknown } | null =>
  isRecord(c) && "from" in c && "to" in c ? { from: c.from, to: c.to } : null;

/** The four shop settings, each as "delivery fee from KSh 200 to KSh 250". */
const SETTING_PHRASE: Record<string, (from: unknown, to: unknown) => string> = {
  delivery_fee_ksh: (a, b) => `the delivery fee from ${money(a) ?? plain(a)} to ${money(b) ?? plain(b)}`,
  asap_minutes: (a, b) => `the delivery time for orders wanted now from ${plain(a)} to ${plain(b)} minutes`,
  pickup_minutes: (a, b) => `the pickup time for orders wanted now from ${plain(a)} to ${plain(b)} minutes`,
  days_ahead: (a, b) => `how far ahead customers can book from ${plain(a)} to ${plain(b)} days`,
};

const SLOT_LINE: Record<string, (from: unknown, to: unknown) => string> = {
  start_time: (a, b) => `Starts: ${plain(a)} → ${plain(b)}`,
  end_time: (a, b) => `Ends: ${plain(a)} → ${plain(b)}`,
  capacity: (a, b) => `Orders per slot: ${plain(a)} → ${plain(b)}`,
  is_active: (_a, b) => (b === true ? "Switched on: customers can pick it again" : "Switched off: customers can no longer pick it"),
};

const PAY_METHOD: Record<string, string> = { cash: "cash", mpesa: "M-Pesa" };

/**
 * What happened, as a sentence without the person who did it, and any lines
 * worth reading under it. Never raw data: an action the app does not know is
 * spelled out from its code and its details.
 */
export function entryText(row: TrailRow, today: string): { text: string; lines: string[] } {
  const d = row.details;
  const lines: string[] = [];
  const who = row.subject ?? (row.subject_gone ? "an account that was removed" : "an account");
  const order = `order #${row.object_id.slice(0, 6)}${row.subject ? ` for ${row.subject}` : ""}`;
  let text: string;
  /** Detail keys already said in the sentence or the lines. */
  const said = new Set<string>(["by_role", "by", "actor_email", "actor_removed", "source", "placed_by_role"]);
  const use = (...keys: string[]) => keys.forEach((k) => said.add(k));

  switch (row.action) {
    case "shop.settings_changed": {
      use("changes");
      const changes = isRecord(d.changes) ? Object.entries(d.changes) : [];
      const phrases = changes.flatMap(([key, c]) => {
        const ft = fromTo(c);
        if (!ft) return [];
        return [SETTING_PHRASE[key]?.(ft.from, ft.to) ?? `${words(key)} from ${plain(ft.from)} to ${plain(ft.to)}`];
      });
      if (phrases.length === 1) text = `Changed ${phrases[0]}.`;
      else {
        text = "Changed the shop settings.";
        lines.push(...phrases.map((p) => cap(p.replace(/^the /, ""))));
      }
      break;
    }
    case "delivery_window.created": {
      use("start_time", "end_time", "capacity", "is_active", "shift_code");
      const hours = str(d.start_time) && str(d.end_time) ? `${str(d.start_time)}–${str(d.end_time)}` : row.subject;
      text = `Added a time slot${hours ? `, ${hours}` : ""}${num(d.capacity) !== null ? `, for up to ${num(d.capacity)} orders` : ""}.`;
      if (d.is_active === false) lines.push("Added switched off: customers cannot pick it yet");
      break;
    }
    case "delivery_window.changed": {
      use("changes");
      text = row.subject ? `Changed the time slot ${row.subject}.` : "Changed a time slot that has since been removed.";
      const changes = isRecord(d.changes) ? Object.entries(d.changes) : [];
      for (const [key, c] of changes) {
        const ft = fromTo(c);
        if (ft) lines.push(SLOT_LINE[key]?.(ft.from, ft.to) ?? `${cap(words(key))}: ${plain(ft.from)} → ${plain(ft.to)}`);
      }
      break;
    }
    case "delivery_window.removed": {
      use("start_time", "end_time", "capacity", "is_active");
      const hours = str(d.start_time) && str(d.end_time) ? `${str(d.start_time)}–${str(d.end_time)}` : null;
      text = `Removed the time slot${hours ? ` ${hours}` : ""}${num(d.capacity) !== null ? `, which took up to ${num(d.capacity)} orders` : ""}.`;
      break;
    }
    case "menu.price_changed": {
      use("name", "from_ksh", "to_ksh");
      const name = row.subject ?? str(d.name) ?? "a cut";
      text = `Changed the price of ${name} from ${money(d.from_ksh) ?? "?"} to ${money(d.to_ksh) ?? "?"}.`;
      break;
    }
    case "order.edited": {
      use("changed", "before", "after");
      text = `Edited ${order}.`;
      const before = isRecord(d.before) ? d.before : {};
      const after = isRecord(d.after) ? d.after : {};
      const changed = Array.isArray(d.changed) ? d.changed.flatMap((c) => (str(c) ? [str(c)!] : [])) : [];
      for (const what of changed) {
        if (what === "time") {
          const a = windowWords(before.due_from, before.due_by, today);
          const b = windowWords(after.due_from, after.due_by, today);
          lines.push(a && b ? `Time: ${a} → ${b}` : "Time changed");
        } else if (what === "receiver") lines.push(`Name: ${orNone(before.receiver)} → ${orNone(after.receiver)}`);
        else if (what === "phone") lines.push(`Phone: ${orNone(before.phone)} → ${orNone(after.phone)}`);
        else if (what === "address") lines.push(`Address: ${orNone(before.address)} → ${orNone(after.address)}`);
        else if (what === "pin") lines.push("Map pin moved");
        else if (what === "rider note") lines.push("Note for the rider changed");
        else if (what === "kitchen note") lines.push("Note for the kitchen changed");
        else if (what === "items") lines.push("Items changed");
        else lines.push(`${cap(what)} changed`);
      }
      if (num(before.total_ksh) !== null && num(after.total_ksh) !== null && before.total_ksh !== after.total_ksh) {
        lines.push(`Total: ${money(before.total_ksh)} → ${money(after.total_ksh)}`);
      }
      break;
    }
    case "order.payment": {
      use("paid", "was_paid", "method", "ref", "total_ksh", "collected_by", "reported_ref", "rider_id");
      if (d.paid === true) {
        const method = str(d.method);
        const how = method ? (PAY_METHOD[method] ?? method) : null;
        if (d.collected_by === "rider") {
          text = `Collected ${money(d.total_ksh) ?? "the money"} in cash at the door for ${order}.`;
          lines.push("Recorded by the rider. The cash is with the rider until the office receives it");
        } else {
          text = `Marked ${order} as paid${money(d.total_ksh) ? `: ${money(d.total_ksh)}` : ""}${how ? ` by ${how}` : ""}.`;
        }
        if (str(d.ref)) lines.push(`Reference: ${str(d.ref)}`);
        if (str(d.reported_ref)) {
          lines.push(
            str(d.reported_ref) === str(d.ref)
              ? `The code was sent by ${row.rider_name ?? "the rider"} and found on the till`
              : `${row.rider_name ?? "The rider"} had sent code ${str(d.reported_ref)}`
          );
        }
      } else {
        text = `Marked ${order} as not paid${money(d.total_ksh) ? ` (${money(d.total_ksh)})` : ""}.`;
      }
      break;
    }
    case "order.payment_reported": {
      use("method", "ref", "total_ksh");
      text = `Sent M-Pesa code ${str(d.ref) ?? ""} for ${order}${money(d.total_ksh) ? ` (${money(d.total_ksh)})` : ""} to the office to check.`.replace("  ", " ");
      lines.push("A report from the rider, not a payment: the order stays unpaid until the office confirms");
      break;
    }
    case "order.payment_not_found": {
      use("ref", "total_ksh", "rider_id");
      text = `Did not find an M-Pesa payment${str(d.ref) ? ` with code ${str(d.ref)}` : ""} for ${order}${money(d.total_ksh) ? ` (${money(d.total_ksh)})` : ""}.`;
      lines.push(`${row.rider_name ? `${row.rider_name} was` : "The rider was"} told not to hand over`);
      break;
    }
    case "order.payment_code_reused": {
      use("ref", "total_ksh", "other_order");
      const other = str(d.other_order);
      text = `Tried M-Pesa code ${str(d.ref) ?? ""} for ${order}, but it is already on ${other ? `order #${other.slice(0, 6)}` : "another order"}.`.replace("  ", " ");
      lines.push("Refused: one payment pays one order. Worth a look");
      break;
    }
    case "rider.cash_received": {
      use("orders", "total_ksh", "order_ids");
      const n = num(d.orders);
      text = `Received ${money(d.total_ksh) ?? "cash"} in cash from ${row.subject ?? (row.subject_gone ? "a rider whose account was removed" : "a rider")}${n !== null ? `, for ${n} ${n === 1 ? "order" : "orders"}` : ""}.`;
      const ids = Array.isArray(d.order_ids) ? d.order_ids.filter((x): x is string => typeof x === "string") : [];
      if (ids.length > 0) lines.push(`Orders: ${ids.map((id) => `#${id.slice(0, 6)}`).join(", ")}`);
      break;
    }
    case "order.placed_for_staff": {
      use("staff_id", "staff_role", "total_ksh");
      const staff = row.staff_name ?? "a staff member";
      text = `Placed ${order.replace(/ for .*$/, "")} for ${staff}${str(d.staff_role) ? ` (${roleText(d.staff_role)})` : ""}${money(d.total_ksh) ? `: ${money(d.total_ksh)}` : ""}.`;
      break;
    }
    case "order.returned_to_kitchen": {
      use("reason", "was_picked_up", "rider_id");
      text = `Sent ${order} back to the kitchen.`;
      if (str(d.reason)) lines.push(`Reason: ${str(d.reason)}`);
      if (row.rider_name) lines.push(`Rider: ${row.rider_name}${d.was_picked_up === true ? ", who had already picked it up" : ""}`);
      else if (d.was_picked_up === true) lines.push("The rider had already picked it up");
      break;
    }
    case "profile.privilege_change": {
      use("old_role", "new_role", "old_active", "new_active");
      const self = row.actor !== null && row.actor.id === row.object_id;
      const whose = self ? "their own account" : `the account of ${who}`;
      const parts: string[] = [];
      if (str(d.old_role) !== str(d.new_role)) {
        parts.push(`Changed the role of ${self ? "their own account" : who} from ${roleText(d.old_role)} to ${roleText(d.new_role)}.`);
      }
      if (d.old_active !== d.new_active && typeof d.new_active === "boolean") {
        parts.push(d.new_active ? `Switched ${whose} back on.` : `Switched ${whose} off.`);
      }
      text = parts.length > 0 ? parts.join(" ") : `Updated ${whose}.`;
      break;
    }
    case "staff.register":
      use("role", "email");
      text = `Registered ${who} as ${roleText(d.role)}.`;
      break;
    case "staff.promote":
      use("role", "email");
      text = `Made ${who}, who had a customer account, ${roleText(d.role)}.`;
      break;
    case "staff.password_reset":
      use("role", "email");
      text = `Reset the password of ${who}.`;
      break;
    case "staff.removed":
      use("role", "email");
      text = `Removed the staff account of ${who}${str(d.role) ? ` (${roleText(d.role)})` : ""}.`;
      break;
    case "staff.retired":
      use("email", "reversible");
      text = `Switched off the staff account of ${who}.`;
      if (str(d.reversible)) lines.push(`Can be undone: ${str(d.reversible)}`);
      break;
    case "customer.created":
      use("role", "email");
      text = `Created a customer account for ${who}.`;
      break;
    case "customer.removed": {
      use("email", "orders_removed", "kept_in");
      text = `Removed the customer account of ${who}.`;
      const n = num(d.orders_removed);
      if (n !== null) lines.push(n === 1 ? "1 order was removed with it" : `${n} orders were removed with it`);
      if (str(d.kept_in)) lines.push(`A copy is kept in ${str(d.kept_in)}`);
      break;
    }
    default: {
      const about = row.object_type === "orders" ? order : row.subject;
      text = `${actionLabel(row.action)}${about ? `: ${about}` : ""}.`;
    }
  }

  // The email, when the sentence used a name instead.
  const email = str(d.email);
  if (email && row.object_type === "profiles" && row.subject !== email && !lines.includes(`Email: ${email}`)) {
    lines.push(`Email: ${email}`);
  }
  use("email");
  if (str(d.reason) && !lines.some((l) => l.startsWith("Reason: "))) lines.push(`Reason: ${str(d.reason)}`);
  use("reason");

  // Anything else the row recorded is still shown, as "name: value", never as raw data.
  for (const [key, value] of Object.entries(d)) {
    if (said.has(key)) continue;
    lines.push(`${cap(words(key))}: ${plain(value)}`);
  }

  // The thing has gone since, unless the row is itself the removal.
  if (row.subject_gone && !/\.removed$/.test(row.action)) {
    if (row.object_type === "profiles") lines.push("This account has since been removed");
    else if (row.object_type === "orders") lines.push("This order has since been removed");
    else if (row.object_type === "menu_items") lines.push("This cut is no longer on the menu");
  }

  return { text, lines };
}

/** "3 entries", "Showing 50 of 132 entries" or the reason there are none. */
export function countText(shown: number, total: number, filtered: boolean): string {
  if (total === 0) return filtered ? "Nothing matches these filters." : "Nothing has been logged yet.";
  const noun = total === 1 ? "entry" : "entries";
  return shown < total ? `Showing ${shown} of ${total} ${noun}` : `${total} ${noun}`;
}

/* ----------------------------------------------------------------- search */

/** How many entries a search reads at most, newest first. */
export const SEARCH_CAP = 1000;
/** How many it asks the database for at a time. */
export const SEARCH_PAGE = 200;

/** Lower case, and without accents, so "wanjiku" finds "Wanjikũ". */
const fold = (s: string): string => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** The words of a search, as typed: "  Beef   price " is ["beef", "price"]. */
export const searchWords = (query: string): string[] => fold(query).split(/\s+/).filter(Boolean);

/**
 * Everything an entry shows on screen, as one line to search in: the day and
 * time, who did it, the kind of action, the sentence and its detail lines.
 * Searching this means a search finds exactly what can be read, and nothing
 * that cannot.
 */
export function searchText(row: TrailRow, today: string): string {
  const who = actorText(row);
  const what = entryText(row, today);
  const day = row.at ? trailDay(shopDate(row.at), today) : "";
  const time = row.at ? shopTime(row.at) : "";
  const date = row.at ? shopDate(row.at) : "";
  return fold([day, date, time, who.name, who.note ?? "", actionLabel(row.action), what.text, ...what.lines].join(" \n "));
}

/** The entries that hold every word of the search, in the order they came. No words means all of them. */
export function searchRows(rows: readonly TrailRow[], query: string, today: string): TrailRow[] {
  const words = searchWords(query);
  if (words.length === 0) return [...rows];
  return rows.filter((row) => {
    const text = searchText(row, today);
    return words.every((w) => text.includes(w));
  });
}

/**
 * What the count line says for a search. `read` is how many entries were
 * looked through and `total` how many the filters match in all; when the
 * search stopped at its limit, it says so instead of implying it saw them all.
 */
export function searchCountText(found: number, read: number, total: number, query: string): string {
  const q = query.trim();
  const base =
    found === 0
      ? `Nothing found for “${q}”`
      : `${found} ${found === 1 ? "entry" : "entries"} found for “${q}”`;
  if (read < total) {
    return `${base} in the newest ${read.toLocaleString("en-KE")} of ${total.toLocaleString("en-KE")} entries. Set the days to search older ones.`;
  }
  return `${base}.`;
}
