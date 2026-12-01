/**
 * Shop setup: the four shop settings (delivery fee, the two lead times, how
 * far ahead customers can book) and the time slots customers pick from.
 *
 * The database checks every value again (shop_settings_set,
 * delivery_window_save); the checks here only spare a round trip and word the
 * problem next to the box it belongs to.
 */

export type ShopSettings = {
  delivery_fee_ksh: number;
  asap_minutes: number;
  pickup_minutes: number;
  days_ahead: number;
  updated_at: string;
};

export type SetupWindow = {
  code: string;
  /** "08:00" */
  start_time: string;
  end_time: string;
  /** Orders the slot takes on one day, delivery and pickup together. */
  capacity: number;
  is_active: boolean;
  shift_code: string;
  /** Orders still to come in this slot, over all days. */
  upcoming: number;
  /** The most booked single day still to come. */
  busiest_day: number;
  /** An order, past or cancelled, points at this slot: it cannot be removed. */
  used: boolean;
};

export type ShopSetup = {
  can_edit_settings: boolean;
  settings: ShopSettings;
  hours: { opens: string; closes: string };
  windows: SetupWindow[];
};

export type SettingKey = "delivery_fee_ksh" | "asap_minutes" | "pickup_minutes" | "days_ahead";
export type SettingValues = Record<SettingKey, number>;
export type SettingForm = Record<SettingKey, string>;

export const SETTING_FIELDS: ReadonlyArray<{
  key: SettingKey;
  label: string;
  unit: string;
  min: number;
  max: number;
  help: string;
}> = [
  {
    key: "delivery_fee_ksh",
    label: "Delivery fee",
    unit: "KSh",
    min: 0,
    max: 10000,
    help: "Added to every delivery order. Pickup is free. 0 makes delivery free.",
  },
  {
    key: "asap_minutes",
    label: "Delivery time",
    unit: "minutes",
    min: 15,
    max: 480,
    help: "\u201cAs soon as possible\u201d delivery is promised within this long.",
  },
  {
    key: "pickup_minutes",
    label: "Pickup time",
    unit: "minutes",
    min: 10,
    max: 480,
    help: "\u201cAs soon as possible\u201d pickup is ready within this long.",
  },
  {
    key: "days_ahead",
    label: "Book ahead",
    unit: "days",
    min: 0,
    max: 30,
    help: "How many days after today a customer can book. 0 is today only.",
  },
];

export const SLOT_MIN_MINUTES = 30;
export const SLOT_MAX_CAPACITY = 500;
export const SLOT_LIMIT = 24;

const grouped = (n: number): string => n.toLocaleString("en-KE");

/** A whole number typed in a box, or null. "1,500" and " 90 " count; "1.5", "-" and "" do not. */
export function wholeNumber(text: string): number | null {
  const t = text.trim().replace(/,/g, "");
  if (!/^-?\d{1,9}$/.test(t)) return null;
  return Number(t);
}

export const settingsForm = (s: ShopSettings): SettingForm => ({
  delivery_fee_ksh: String(s.delivery_fee_ksh),
  asap_minutes: String(s.asap_minutes),
  pickup_minutes: String(s.pickup_minutes),
  days_ahead: String(s.days_ahead),
});

export type SettingsCheck =
  | { ok: true; values: SettingValues }
  | { ok: false; field: SettingKey; error: string };

/** The first box that is wrong, or the four numbers to save. */
export function checkSettings(form: SettingForm): SettingsCheck {
  const values = {} as SettingValues;
  for (const f of SETTING_FIELDS) {
    const n = wholeNumber(form[f.key]);
    if (n === null || n < f.min || n > f.max) {
      return {
        ok: false,
        field: f.key,
        error: `${f.label}: enter a whole number from ${grouped(f.min)} to ${grouped(f.max)}.`,
      };
    }
    values[f.key] = n;
  }
  return { ok: true, values };
}

export const settingText = (key: SettingKey, value: number): string => {
  if (key === "delivery_fee_ksh") return value === 0 ? "free" : `KSh ${grouped(value)}`;
  if (key === "days_ahead") return daysAheadText(value);
  return `${value} min`;
};

/** "today only", "today and tomorrow", "today and the next 6 days". */
export function daysAheadText(days: number): string {
  if (days <= 0) return "today only";
  if (days === 1) return "today and tomorrow";
  return `today and the next ${days} days`;
}

/** What a save would change, one line each: "Delivery fee: KSh 200 to KSh 250". Empty: nothing. */
export function settingsChanges(before: ShopSettings, after: SettingValues): string[] {
  return SETTING_FIELDS.filter((f) => before[f.key] !== after[f.key]).map(
    (f) => `${f.label}: ${settingText(f.key, before[f.key])} to ${settingText(f.key, after[f.key])}`
  );
}

/** Minutes after midnight for "08:30" or "08:30:00"; null if it is not a time. */
export function minutesOf(time: string): number | null {
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(time.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

const two = (n: number): string => String(n).padStart(2, "0");
export const clock = (minutes: number): string => `${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;

/** "08:00 – 10:00" */
export const slotLabel = (w: { start_time: string; end_time: string }): string =>
  `${w.start_time.slice(0, 5)} \u2013 ${w.end_time.slice(0, 5)}`;

export type SlotForm = { start: string; end: string; capacity: string };
export type SlotValues = { start: string; end: string; capacity: number };
export type SlotCheck = { ok: true; values: SlotValues } | { ok: false; error: string };

/**
 * Checks one slot before it is saved. `code` is the slot being changed, or
 * null for a new one; it is left out of the "same times" comparison.
 */
export function checkSlot(
  form: SlotForm,
  hours: { opens: string; closes: string },
  windows: ReadonlyArray<Pick<SetupWindow, "code" | "start_time" | "end_time">>,
  code: string | null
): SlotCheck {
  const start = minutesOf(form.start);
  const end = minutesOf(form.end);
  if (start === null || end === null) return { ok: false, error: "Enter a start and an end time." };
  if (end <= start) return { ok: false, error: "The slot must end after it starts." };
  if (end - start < SLOT_MIN_MINUTES) {
    return { ok: false, error: `A slot must be at least ${SLOT_MIN_MINUTES} minutes long.` };
  }
  const opens = minutesOf(hours.opens);
  const closes = minutesOf(hours.closes);
  if (opens !== null && closes !== null && (start < opens || end > closes)) {
    return { ok: false, error: `The slot must be inside opening hours, ${hours.opens} to ${hours.closes}.` };
  }
  const capacity = wholeNumber(form.capacity);
  if (capacity === null || capacity < 1 || capacity > SLOT_MAX_CAPACITY) {
    return {
      ok: false,
      error: `Orders per slot: enter a whole number from 1 to ${SLOT_MAX_CAPACITY}. To stop taking orders, switch the slot off.`,
    };
  }
  const twin = windows.find(
    (w) => w.code !== code && minutesOf(w.start_time) === start && minutesOf(w.end_time) === end
  );
  if (twin) return { ok: false, error: `There is already a slot from ${clock(start)} to ${clock(end)}.` };
  if (code === null && windows.length >= SLOT_LIMIT) {
    return { ok: false, error: `There are already ${SLOT_LIMIT} slots. Remove or reuse one.` };
  }
  return { ok: true, values: { start: clock(start), end: clock(end), capacity } };
}

/** Other slots whose time overlaps this one. Allowed, but worth a word: a customer sees both. */
export function overlapping(
  values: { start: string; end: string },
  windows: ReadonlyArray<Pick<SetupWindow, "code" | "start_time" | "end_time">>,
  code: string | null
): string[] {
  const start = minutesOf(values.start) ?? 0;
  const end = minutesOf(values.end) ?? 0;
  return windows
    .filter((w) => w.code !== code)
    .filter((w) => (minutesOf(w.start_time) ?? 0) < end && (minutesOf(w.end_time) ?? 0) > start)
    .map(slotLabel);
}

const orders = (n: number): string => `${n} ${n === 1 ? "order" : "orders"}`;

/** "No orders booked", "3 orders booked ahead", "3 orders booked ahead, 2 on the busiest day". */
export function bookedText(w: Pick<SetupWindow, "upcoming" | "busiest_day">): string {
  if (w.upcoming <= 0) return "None booked";
  if (w.busiest_day >= w.upcoming) return `${orders(w.upcoming)} booked ahead`;
  return `${orders(w.upcoming)} booked ahead, ${w.busiest_day} on the busiest day`;
}

/**
 * What the person should know before a change to a slot that has orders in
 * it. Booked orders are never moved or cancelled by a change here. Null:
 * nothing to say.
 */
export function slotChangeWarning(
  before: SetupWindow,
  after: { start: string; end: string; capacity: number; is_active: boolean }
): string | null {
  if (before.upcoming <= 0) return null;
  const booked = orders(before.upcoming);
  const keeps = before.upcoming === 1 ? "It keeps" : "They keep";
  const stays = before.upcoming === 1 ? "It stays" : "They stay";
  if (before.is_active && !after.is_active) {
    return `${booked} already booked in this slot. ${stays} booked; no new orders are taken.`;
  }
  if (before.start_time.slice(0, 5) !== after.start || before.end_time.slice(0, 5) !== after.end) {
    return `${booked} already booked in this slot. ${keeps} the old time, ${slotLabel(before)}.`;
  }
  if (after.capacity < before.busiest_day) {
    return `${before.busiest_day} already booked on the busiest day, more than ${after.capacity}. ${stays} booked; that day takes no more.`;
  }
  return null;
}

/** Slots in the order a customer sees them. */
export const sortedWindows = (windows: SetupWindow[]): SetupWindow[] =>
  [...windows].sort(
    (a, b) =>
      (minutesOf(a.start_time) ?? 0) - (minutesOf(b.start_time) ?? 0) ||
      (minutesOf(a.end_time) ?? 0) - (minutesOf(b.end_time) ?? 0) ||
      a.code.localeCompare(b.code)
  );

/** Orders the shop can take in slots on one day, with what is on now. */
export const dailyCapacity = (windows: SetupWindow[]): number =>
  windows.filter((w) => w.is_active).reduce((sum, w) => sum + w.capacity, 0);
