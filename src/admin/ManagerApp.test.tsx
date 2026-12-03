// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

/**
 * The manager portal against a stand-in backend. The stand-in answers the
 * database functions the panels call (staff_*, stock_*, finance_report,
 * order_set_paid) and records every call, so each test can check both what
 * the manager sees and what was asked of the database.
 */
type Row = Record<string, unknown>;
type Call = { fn: string; args: Row };

const state = {
  role: "manager" as string,
  calls: [] as Call[],
  staff: [] as Row[],
  levels: [] as Row[],
  moves: [] as Row[],
  unpaid: [] as Row[],
  collected: 0,
  refuse: null as string | null,
  orderStaff: [] as Row[],
  asap: true,
  menu: [] as Row[],
  prep: {} as Record<string, { orders: number; qty: number }>,
  shifts: [] as Row[],
  /** The weekly roster: who can be rostered, and ticks as "id|weekday|shift". */
  rosterStaff: [] as Row[],
  ticks: [] as string[],
  /** When on, the roster bar is worked out from the ticks, as the database view does. */
  liveBoard: false,
  /** M-Pesa codes riders sent, waiting for the manager's answer. */
  checks: [] as Row[],
  /** Cash riders recorded at the door and have not handed in. */
  cashHeld: [] as Row[],
};

const SHIFT_DEFS: Row[] = [
  { code: "morning", label: "Morning", start_time: "07:00", end_time: "12:00", is_current: false },
  { code: "afternoon", label: "Afternoon", start_time: "12:00", end_time: "17:00", is_current: true },
  { code: "evening", label: "Evening", start_time: "17:00", end_time: "21:00", is_current: false },
];
/** The fake clock is Monday 30 November 2026. */
const TODAY_DOW = 1;

const boardFromTicks = (): Row[] =>
  SHIFT_DEFS.map((sh) => {
    const count = (roles: string[]) =>
      state.rosterStaff.filter(
        (p) => roles.includes(p.role as string) && state.ticks.includes(`${p.id}|${TODAY_DOW}|${sh.code}`)
      ).length;
    return {
      shift_code: sh.code, label: sh.label, is_current: sh.is_current,
      managers_rostered: count(["manager", "assistant_manager", "admin"]),
      kitchen_rostered: count(["kitchen"]),
      riders_rostered: count(["rider"]),
    };
  });

const MENU: Row[] = [
  { id: "m-beef", name: "Beef Premium", price_ksh: 720, unit: "kg", is_available: true, sort_order: 1 },
  { id: "m-ribs", name: "Goat Ribs", price_ksh: 900, unit: "kg", is_available: true, sort_order: 2 },
];
const CHICKEN: Row = { id: "m-chicken", name: "Chicken", price_ksh: 700, unit: "pc", is_available: true, sort_order: 3 };

/** What stock_overview() answers: last count and delivery per item, open orders, and the movements. */
const overview = (): Row => {
  const last = (id: unknown, reason: string) => {
    const mv = state.moves.find((m) => m.menu_item_id === id && m.reason === reason);
    return mv
      ? { at: mv.created_at, by: mv.by_name, role: mv.by_role, qty: reason === "count" ? mv.qty_after : mv.delta }
      : null;
  };
  return {
    items: state.menu.map((m) => ({
      menu_item_id: m.id,
      last_count: last(m.id, "count"),
      last_received: last(m.id, "received"),
      prep_orders: state.prep[m.id as string]?.orders ?? 0,
      prep_qty: state.prep[m.id as string]?.qty ?? 0,
    })),
    moves: state.moves,
  };
};

/** One stock change, as the database functions make it. */
const adjust = (item: unknown, kind: string, amount: number, note: unknown) => {
  let level = state.levels.find((l) => l.menu_item_id === item);
  if (!level) {
    level = { menu_item_id: item, qty: 0, low_at: 5, is_tracked: false, counted_at: null, updated_at: "2026-11-30T09:00:00Z" };
    state.levels.push(level);
  }
  const before = Number(level.qty);
  level.qty = kind === "received" ? before + amount : kind === "waste" ? before - amount : amount;
  level.is_tracked = true;
  if (kind === "count") level.counted_at = "2026-11-30T09:00:00Z";
  state.moves.unshift({
    id: state.moves.length + 1, menu_item_id: item, delta: Number(level.qty) - before, qty_after: level.qty,
    reason: kind, note, created_at: "2026-11-30T09:00:00Z", order_id: null, by_name: "Wairimu", by_role: "manager",
  });
  return level;
};

const SLOTS: Row[] = [
  { slot_date: "2026-11-30", window_code: "a1", shift_code: "afternoon", starts_at: "2026-11-30T12:00:00+03:00", ends_at: "2026-11-30T14:30:00+03:00", left_count: 12, available: true, reason: null },
  { slot_date: "2026-12-01", window_code: "m1", shift_code: "morning", starts_at: "2026-12-01T08:00:00+03:00", ends_at: "2026-12-01T10:00:00+03:00", left_count: 12, available: true, reason: null },
];

const report = (): Row => {
  const outstanding = state.unpaid.reduce((sum, u) => sum + Number(u.total_ksh), 0);
  return {
    from: "2026-11-30",
    to: "2026-11-30",
    totals: {
      orders: 3, completed: 2, open: 1, cancelled: 0, failed: 0,
      sales_ksh: 4300, items_ksh: 4000, delivery_fees_ksh: 300, open_ksh: 950, lost_ksh: 0,
      collected_ksh: state.collected, outstanding_ksh: outstanding,
    },
    days: [{ day: "2026-11-30", orders: 3, sales_ksh: 4300, open_ksh: 950, collected_ksh: state.collected, outstanding_ksh: outstanding, lost: 0 }],
    fulfilment: [{ fulfilment: "delivery", orders: 2, sales_ksh: 4300 }],
    methods: state.collected > 0 ? [{ method: "cash", orders: 1, ksh: state.collected }] : [],
    items: [{ name: "Beef Premium", unit: "kg", qty: 5.5, revenue_ksh: 3960 }],
    riders: [{ rider: "Kimani", delivered: 2, delivered_ksh: 4300, to_hand_in_ksh: outstanding }],
    unpaid: state.unpaid,
    cash_held: state.cashHeld,
  };
};

const rpc = async (fn: string, args: Row = {}) => {
  state.calls.push({ fn, args });
  if (state.refuse && !["staff_list", "finance_report", "stock_overview", "roster_overview", "payment_checks"].includes(fn)) {
    const message = state.refuse;
    state.refuse = null;
    return { data: null, error: { message } };
  }
  switch (fn) {
    case "staff_list":
      return { data: state.staff, error: null };
    case "staff_register": {
      const row = {
        id: `s-${state.staff.length + 1}`, full_name: args.p_full_name, role: args.p_role, phone: args.p_phone,
        email: args.p_email, is_active: true, max_stops: args.p_max_stops, last_sign_in_at: null,
        created_at: "2026-11-30T09:00:00Z", can_manage: true,
      };
      state.staff.push(row);
      return {
        data: { id: row.id, email: row.email, role: row.role, full_name: row.full_name, created: true, temp_password: "Kx7-pq2_Wm9z" },
        error: null,
      };
    }
    case "staff_set_active": {
      const row = state.staff.find((s) => s.id === args.p_id);
      if (row) row.is_active = args.p_active;
      return { data: null, error: null };
    }
    case "staff_reset_password":
      return { data: { id: args.p_id, email: "kimani@example.com", temp_password: "Nw4_tt8-Rb2c" }, error: null };
    case "stock_adjust": {
      const level = adjust(args.p_item, String(args.p_kind), Number(args.p_qty), args.p_note);
      return { data: { menu_item_id: args.p_item, qty: level.qty }, error: null };
    }
    case "stock_count_many": {
      const list = args.p_counts as Array<{ menu_item_id: string; qty: number }>;
      list.forEach((c) => adjust(c.menu_item_id, "count", c.qty, args.p_note));
      return { data: { counted: list.length }, error: null };
    }
    case "stock_set_low": {
      let level = state.levels.find((l) => l.menu_item_id === args.p_item);
      if (!level) {
        // A warning level alone does not make the item counted.
        level = { menu_item_id: args.p_item, qty: 0, low_at: 5, is_tracked: false, counted_at: null, updated_at: "2026-11-30T09:00:00Z" };
        state.levels.push(level);
      }
      level.low_at = args.p_low;
      return { data: null, error: null };
    }
    case "stock_overview":
      return { data: overview(), error: null };
    case "roster_overview":
      return {
        data: {
          today: TODAY_DOW,
          shifts: SHIFT_DEFS,
          staff: state.rosterStaff,
          on: state.ticks.map((t) => {
            const [profile_id, weekday, shift_code] = t.split("|");
            return { profile_id, weekday: Number(weekday), shift_code };
          }),
        },
        error: null,
      };
    case "roster_set": {
      const key = `${args.p_staff}|${args.p_weekday}|${args.p_shift}`;
      state.ticks = state.ticks.filter((t) => t !== key);
      if (args.p_on) state.ticks.push(key);
      return { data: { profile_id: args.p_staff, weekday: args.p_weekday, shift_code: args.p_shift, on: args.p_on }, error: null };
    }
    case "roster_copy_day": {
      const to = args.p_to as number[];
      const source = state.ticks.filter((t) => t.split("|")[1] === String(args.p_from));
      state.ticks = state.ticks.filter((t) => !to.includes(Number(t.split("|")[1])));
      to.forEach((d) => source.forEach((t) => state.ticks.push(`${t.split("|")[0]}|${d}|${t.split("|")[2]}`)));
      return { data: { days: to.length, shifts: source.length * to.length }, error: null };
    }
    case "menu_set_price": {
      const item = state.menu.find((m) => m.id === args.p_item);
      const was = item?.price_ksh;
      if (item) item.price_ksh = args.p_price;
      return { data: { menu_item_id: args.p_item, price_ksh: args.p_price, was_ksh: was, changed: was !== args.p_price }, error: null };
    }
    case "finance_report":
      return { data: report(), error: null };
    case "order_set_paid": {
      const order = state.unpaid.find((u) => u.id === args.p_order);
      if (args.p_paid && order) {
        state.unpaid = state.unpaid.filter((u) => u !== order);
        state.collected += Number(order.total_ksh);
      }
      if (args.p_paid) state.checks = state.checks.filter((c) => c.order_id !== args.p_order);
      return { data: null, error: null };
    }
    case "payment_checks":
      return { data: state.checks, error: null };
    case "order_payment_not_found": {
      const check = state.checks.find((c) => c.order_id === args.p_order);
      state.checks = state.checks.filter((c) => c !== check);
      return { data: { order_id: args.p_order, ref: check?.ref, found: false }, error: null };
    }
    case "rider_cash_received": {
      const held = state.cashHeld.find((h) => h.rider_id === args.p_rider);
      if (!held) return { data: null, error: { message: "This rider holds no cash." } };
      if (held.ksh !== args.p_amount) {
        return { data: null, error: { message: `This rider now holds KSh ${Number(held.ksh).toLocaleString("en-KE")}. Count again and try again.` } };
      }
      state.cashHeld = state.cashHeld.filter((h) => h !== held);
      return { data: { rider_id: args.p_rider, orders: held.orders, total_ksh: held.ksh }, error: null };
    }
    case "staff_for_orders":
      return { data: state.orderStaff, error: null };
    case "checkout_options":
      return {
        data: {
          delivery_fee_ksh: 200, asap_minutes: 90, pickup_minutes: 45, open_now: state.asap, today: "2026-11-30",
          asap: { delivery: state.asap, pickup: state.asap },
          slots: { delivery: SLOTS, pickup: SLOTS },
        },
        error: null,
      };
    case "place_order_for_staff": {
      const who = state.orderStaff.find((m) => m.id === args.p_staff);
      const payload = args.p as { fulfilment: string; items: Array<{ menu_item_id: string; qty: number }> };
      const subtotal = payload.items.reduce(
        (sum, i) => sum + i.qty * Number(MENU.find((m) => m.id === i.menu_item_id)?.price_ksh ?? 0), 0);
      const fee = payload.fulfilment === "delivery" ? 200 : 0;
      return {
        data: {
          order_id: "5taff0rd-0000-0000-0000-000000000001", lines: payload.items.length, subtotal_ksh: subtotal,
          delivery_fee_ksh: fee, total_ksh: subtotal + fee, due_from: "2026-11-30T09:00:00Z",
          due_by: "2026-11-30T09:45:00Z", for_name: who?.full_name, for_role: who?.role,
        },
        error: null,
      };
    }
    default:
      return { data: null, error: { message: `unknown function ${fn}` } };
  }
};

const tableRows = (table: string): Row[] =>
  table === "menu_items"
    ? state.menu
    : table === "stock_levels"
      ? state.levels
      : table === "shift_board"
        ? state.liveBoard
          ? boardFromTicks()
          : state.shifts
        : [];

const client = {
  rpc,
  from(table: string) {
    const q: Row = {};
    const self = () => q;
    let patch: Row | null = null;
    q.select = self;
    q.order = self;
    q.in = self;
    q.limit = self;
    q.update = (values: Row) => {
      patch = values;
      return q;
    };
    q.eq = (column: string, value: unknown) => {
      if (patch) {
        state.calls.push({ fn: `update:${table}`, args: { ...patch, [column]: value } });
        tableRows(table).filter((r) => r[column] === value).forEach((r) => Object.assign(r, patch));
      }
      return q;
    };
    q.then = (resolve: (v: unknown) => unknown) =>
      // Copies, as a real query returns: the page must not see later changes by reference.
      Promise.resolve({ data: tableRows(table).map((r) => ({ ...r })), count: tableRows(table).length, error: null }).then(resolve);
    return q;
  },
};

vi.mock("../lib/supabase", () => ({
  isSupabaseConfigured: true,
  getSupabase: () => client,
}));

vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({
    role: state.role,
    user: { id: "me", email: "me@example.com" },
    loading: false,
    signOutEverywhere: async () => undefined,
  }),
}));

// The real pin map needs Leaflet and tiles. This one drops a pin when asked.
vi.mock("../components/PinMap", () => ({
  default: ({ onChange }: { onChange: (p: { lat: number; lng: number }) => void }) => (
    <button type="button" onClick={() => onChange({ lat: -1.2, lng: 36.9 })}>
      drop pin
    </button>
  ),
}));

// The dispatch board has its own test; here it only needs to exist.
vi.mock("./DispatchBoard", () => ({ default: () => <p>dispatch board</p> }));

import ManagerApp from "./ManagerApp";

const KIMANI: Row = {
  id: "s-kimani", full_name: "Kimani", role: "rider", phone: "0711000111", email: "kimani@example.com",
  is_active: true, max_stops: 5, last_sign_in_at: null, created_at: "2026-11-01T09:00:00Z", can_manage: true,
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-30T09:00:00Z"));
  state.role = "manager";
  state.calls = [];
  state.staff = [{ ...KIMANI }];
  state.levels = [];
  state.moves = [];
  state.menu = MENU.map((m) => ({ ...m }));
  state.prep = {};
  state.shifts = [];
  state.rosterStaff = [];
  state.ticks = [];
  state.liveBoard = false;
  state.checks = [];
  state.cashHeld = [];
  state.unpaid = [
    { id: "aaaaaa11-0000-0000-0000-000000000001", receiver: "Wanjiru", total_ksh: 2500, fulfilment: "delivery", status: "delivered", day: "2026-11-30", due_by: "2026-11-30T09:00:00Z", rider: "Kimani" },
  ];
  state.collected = 1800;
  state.refuse = null;
  state.asap = true;
  state.orderStaff = [
    { id: "s-kimani", full_name: "Kimani", role: "rider", phone: "0711000111" },
    { id: "s-achieng", full_name: "Achieng", role: "kitchen", phone: null },
  ];
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const open = (path = "/manager") =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <ManagerApp />
    </MemoryRouter>
  );

const tabNames = () => screen.getAllByRole("tab").map((t) => t.textContent);
const callsTo = (fn: string) => state.calls.filter((c) => c.fn === fn);

describe("manager portal sections", () => {
  it("gives a manager dispatch, orders, staff orders, inventory, money, staff and shop setup", () => {
    open();
    expect(tabNames()).toEqual(["Dispatch", "Orders", "Staff order", "Inventory", "Money", "Staff", "Shop setup"]);
    expect(screen.getByText("dispatch board")).toBeTruthy();
  });

  it("gives an assistant manager dispatch, orders, staff orders and inventory only", () => {
    state.role = "assistant_manager";
    open();
    expect(tabNames()).toEqual(["Dispatch", "Orders", "Staff order", "Inventory"]);
  });

  it("does not open money or staff for an assistant manager from a saved link", async () => {
    state.role = "assistant_manager";
    open("/manager?tab=staff");
    expect(await screen.findByText("dispatch board")).toBeTruthy();
    expect(screen.queryByText("Register staff")).toBeNull();
    cleanup();
    open("/manager?tab=money");
    expect(await screen.findByText("dispatch board")).toBeTruthy();
    expect(callsTo("finance_report")).toHaveLength(0);
    expect(callsTo("staff_list")).toHaveLength(0);
    cleanup();
    open("/manager?tab=setup");
    expect(await screen.findByText("dispatch board")).toBeTruthy();
    expect(callsTo("shop_setup")).toHaveLength(0);
  });

  it("opens shop setup for a manager and for the admin", async () => {
    open("/manager?tab=setup");
    await waitFor(() => expect(callsTo("shop_setup")).toHaveLength(1));
    cleanup();
    state.role = "admin";
    open("/manager?tab=setup");
    await waitFor(() => expect(callsTo("shop_setup")).toHaveLength(2));
    expect(screen.getByRole("tab", { name: "Shop setup" }).getAttribute("aria-selected")).toBe("true");
  });
});

describe("registering staff", () => {
  const fill = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });

  it("offers a manager the rider and assistant manager roles only", async () => {
    open("/manager?tab=staff");
    await screen.findByText("Register staff");
    const roles = within(screen.getByLabelText("Role")).getAllByRole("option").map((o) => o.textContent);
    expect(roles).toEqual(["Rider", "Assistant manager"]);
  });

  it("registers a rider and shows the one-time password to hand over", async () => {
    open("/manager?tab=staff");
    await screen.findByText("Register staff");
    fill("Full name", "Peter Kamau");
    fill("Email (they sign in with it)", "Peter@Example.com");
    fill("Phone", "0712 345 678");
    fireEvent.click(screen.getByRole("button", { name: "Register" }));

    const notice = await screen.findByRole("status");
    expect(within(notice).getByText("Peter Kamau is registered")).toBeTruthy();
    expect(within(notice).getByText("Kx7-pq2_Wm9z")).toBeTruthy();
    expect(callsTo("staff_register")[0]?.args).toEqual({
      p_full_name: "Peter Kamau",
      p_email: "peter@example.com",
      p_phone: "0712345678",
      p_role: "rider",
      p_max_stops: 5,
    });
    // The new rider is in the list, and the form is ready for the next person.
    expect(await screen.findByText("peter@example.com", { selector: "td" })).toBeTruthy();
    expect((screen.getByLabelText("Full name") as HTMLInputElement).value).toBe("");
  });

  it("registers an assistant manager without asking for stops per run", async () => {
    open("/manager?tab=staff");
    await screen.findByText("Register staff");
    fireEvent.change(screen.getByLabelText("Role"), { target: { value: "assistant_manager" } });
    expect(screen.queryByLabelText("Most stops on one run")).toBeNull();
    fill("Full name", "Mary Atieno");
    fill("Email (they sign in with it)", "mary@example.com");
    fill("Phone", "0722000222");
    fireEvent.click(screen.getByRole("button", { name: "Register" }));

    await screen.findByText("Mary Atieno is registered");
    expect(callsTo("staff_register")[0]?.args.p_role).toBe("assistant_manager");
  });

  it("points at the field to fix and sends nothing while the form is incomplete", async () => {
    open("/manager?tab=staff");
    await screen.findByText("Register staff");
    fill("Full name", "Peter Kamau");
    fill("Email (they sign in with it)", "peter-at-example");
    fireEvent.click(screen.getByRole("button", { name: "Register" }));

    expect(await screen.findByText(/email/i, { selector: "p.text-red-600" })).toBeTruthy();
    expect(callsTo("staff_register")).toHaveLength(0);
  });

  it("shows the database's reason when it refuses, and keeps what was typed", async () => {
    state.refuse = "That email belongs to a manager account";
    open("/manager?tab=staff");
    await screen.findByText("Register staff");
    fill("Full name", "Peter Kamau");
    fill("Email (they sign in with it)", "boss@example.com");
    fill("Phone", "0712345678");
    fireEvent.click(screen.getByRole("button", { name: "Register" }));

    expect(await screen.findByText("That email belongs to a manager account")).toBeTruthy();
    expect((screen.getByLabelText("Full name") as HTMLInputElement).value).toBe("Peter Kamau");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("switches a rider off after asking, and keeps them listed as switched off", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    open("/manager?tab=staff");
    fireEvent.click(await screen.findByRole("button", { name: "Switch off" }));

    await waitFor(() => expect(callsTo("staff_set_active")[0]?.args).toEqual({ p_id: "s-kimani", p_active: false }));
    expect(await screen.findByText("Staff (0 active)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show switched-off accounts (1)" }));
    expect(screen.getByRole("button", { name: "Switch on" })).toBeTruthy();
  });

  it("leaves the account alone when the manager backs out of switching off", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    open("/manager?tab=staff");
    fireEvent.click(await screen.findByRole("button", { name: "Switch off" }));
    expect(callsTo("staff_set_active")).toHaveLength(0);
  });

  it("issues a new one-time password", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    open("/manager?tab=staff");
    fireEvent.click(await screen.findByRole("button", { name: "New password" }));
    expect(await screen.findByText("Nw4_tt8-Rb2c")).toBeTruthy();
    expect(screen.getByText("New password for Kimani")).toBeTruthy();
  });

  it("offers no actions on accounts the manager may not manage", async () => {
    state.staff = [{ ...KIMANI, id: "s-cook", full_name: "Cook", role: "kitchen", can_manage: false }];
    open("/manager?tab=staff");
    expect(await screen.findByText("Admin only")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Switch off" })).toBeNull();
  });
});

describe("inventory", () => {
  const row = (name: string) => screen.getByText(name, { selector: "span" }).closest("tr") as HTMLElement;
  const openInventory = async (role = "manager") => {
    state.role = role;
    open("/manager?tab=inventory");
    await screen.findByText(/^Stock in hand/);
  };
  const more = (name: string) => fireEvent.click(screen.getByRole("button", { name: `More for ${name}` }));
  /** The cells of the stock card line that holds this text: Date, Item, Details, In, Out, Balance, By, Note. */
  const cardCells = (text: string) =>
    Array.from((screen.getByText(text, { selector: "td" }).closest("tr") as HTMLElement).querySelectorAll("td")).map(
      (td) => td.textContent
    );
  const tile = (label: string) => screen.getByText(label, { selector: "p" }).parentElement as HTMLElement;
  const level = (id: string, qty: number, over: Row = {}): Row => ({
    menu_item_id: id, qty, low_at: 5, is_tracked: true, counted_at: null, updated_at: "2026-11-30T09:00:00Z", ...over,
  });

  it("starts every item as not counted, and says how many items there are", async () => {
    await openInventory();
    expect(screen.getByText("Stock in hand (2)")).toBeTruthy();
    expect(within(row("Beef Premium")).getByText("No stock take yet")).toBeTruthy();
    expect(within(tile("No stock take yet")).getByText("2")).toBeTruthy();
    expect(within(tile("No stock take yet")).getByText("of 2 items")).toBeTruthy();
  });

  it("shows the stock value as pending, not KSh 0, until something is counted", async () => {
    await openInventory();
    const value = tile("Stock value at selling price");
    expect(within(value).getByText("—")).toBeTruthy();
    expect(within(value).getByText("Pending stock take")).toBeTruthy();
    expect(screen.queryByText("KSh 0")).toBeNull();
  });

  it("says what the stock value is based on once some items are counted", async () => {
    state.levels = [level("m-beef", 3)];
    await openInventory();
    const value = tile("Stock value at selling price");
    // 3 kg of beef at KSh 720.
    expect(within(value).getByText("KSh 2,160")).toBeTruthy();
    expect(within(value).getByText("From 1 of 2 items counted")).toBeTruthy();
  });

  it("keeps Count and Received on the row and the rest under More", async () => {
    await openInventory();
    const beef = row("Beef Premium");
    expect(within(beef).getByRole("button", { name: "Stock take" })).toBeTruthy();
    expect(within(beef).getByRole("button", { name: "Stock in" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Wastage" })).toBeNull();

    more("Beef Premium");
    expect(screen.getByRole("button", { name: "Wastage" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Change the reorder level for Beef Premium" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Change the selling price of Beef Premium" })).toBeTruthy();
  });

  it("explains why Wasted is off when there is nothing on record to write off", async () => {
    await openInventory();
    more("Beef Premium");
    expect((screen.getByRole("button", { name: "Wastage" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/no kg on record to write off\. Record a stock take or stock in first/)).toBeTruthy();
  });

  it("lays the stock card out as a shop keeps it: in, out and balance", async () => {
    state.levels = [level("m-beef", 10)];
    state.moves = [
      { id: 5, menu_item_id: "m-beef", delta: -2, qty_after: 10, reason: "waste", note: "Trimmings", created_at: "2026-11-30T09:30:00Z", order_id: null, by_name: "Wairimu", by_role: "manager" },
      { id: 4, menu_item_id: "m-beef", delta: 1, qty_after: 12, reason: "returned", note: null, created_at: "2026-11-30T09:10:00Z", order_id: "def456ab-0000-0000-0000-000000000002", by_name: null, by_role: null },
      { id: 3, menu_item_id: "m-beef", delta: 0, qty_after: 11, reason: "count", note: "Closing stock", created_at: "2026-11-29T15:00:00Z", order_id: null, by_name: "Achieng", by_role: "assistant_manager" },
    ];
    await openInventory();
    expect(screen.getByText("Stock card: stock in and stock out (latest 30)")).toBeTruthy();
    const table = screen.getByText("Trimmings", { selector: "td" }).closest("table") as HTMLElement;
    expect(Array.from(table.querySelectorAll("th")).map((th) => th.textContent)).toEqual([
      "Date", "Item", "Details", "In", "Out", "Balance", "By", "Note",
    ]);
    expect(cardCells("Trimmings").slice(2, 6)).toEqual(["Wastage", "", "2 kg", "10 kg"]);
    expect(cardCells("Order #def456").slice(2, 6)).toEqual(["Sales return (order cancelled)", "1 kg", "", "12 kg"]);
    // A stock take that agrees with the record moves nothing in or out.
    expect(cardCells("Closing stock").slice(2, 6)).toEqual(["Stock take", "", "", "11 kg"]);
  });

  it("puts a shilling value beside the stock in hand, and none where there is nothing to value", async () => {
    state.menu.push({ ...CHICKEN });
    state.levels = [level("m-beef", 12), level("m-chicken", 0)];
    await openInventory();
    // 12 kg at KSh 720.
    expect(within(row("Beef Premium")).getByText("Worth KSh 8,640")).toBeTruthy();
    expect(within(row("Chicken")).queryByText(/^Worth/)).toBeNull();
    expect(within(row("Goat Ribs")).queryByText(/^Worth/)).toBeNull();
  });

  it("uses the shop's words on the table: in hand, reorder level, stock take, stock in", async () => {
    state.levels = [level("m-beef", 12)];
    await openInventory();
    const table = row("Beef Premium").closest("table") as HTMLElement;
    expect(Array.from(table.querySelectorAll("th")).map((th) => th.textContent)).toEqual([
      "Item", "In hand", "Reorder level", "On the menu", "Record",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Start stock take" }));
    expect(screen.getByText("Stock take in progress")).toBeTruthy();
    expect(Array.from(table.querySelectorAll("th")).map((th) => th.textContent)?.[4]).toBe("Physical count");
  });

  it("will not write off more wastage than is in hand, and says to do a stock take", async () => {
    state.levels = [level("m-beef", 3)];
    await openInventory();
    more("Beef Premium");
    fireEvent.click(screen.getByRole("button", { name: "Wastage" }));
    fireEvent.change(screen.getByLabelText("Quantity (kg)"), { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Only 3 kg in hand. Do a stock take instead.")).toBeTruthy();
    expect(callsTo("stock_adjust")).toHaveLength(0);
  });

  it("writes waste off once there is stock, and leaves the item on the menu", async () => {
    state.levels = [level("m-beef", 12)];
    await openInventory();
    more("Beef Premium");
    const wasted = screen.getByRole("button", { name: "Wastage" }) as HTMLButtonElement;
    expect(wasted.disabled).toBe(false);
    fireEvent.click(wasted);
    fireEvent.change(screen.getByLabelText("Quantity (kg)"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(callsTo("stock_adjust")[0]?.args).toMatchObject({ p_kind: "waste", p_qty: 2 }));
    expect(await within(row("Beef Premium")).findByText("10 kg")).toBeTruthy();
    expect(within(row("Beef Premium")).getByText("On sale")).toBeTruthy();
    expect(callsTo("update:menu_items")).toHaveLength(0);
  });

  it("records a delivery in and shows the new quantity, the movement and who recorded it", async () => {
    await openInventory();
    fireEvent.click(within(row("Beef Premium")).getByRole("button", { name: "Stock in" }));
    fireEvent.change(screen.getByLabelText("Quantity (kg)"), { target: { value: "25,5" } });
    fireEvent.change(screen.getByLabelText("Note (optional)"), { target: { value: "Kiambu supplier" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(callsTo("stock_adjust")[0]?.args).toEqual({
        p_item: "m-beef", p_kind: "received", p_qty: 25.5, p_note: "Kiambu supplier",
      })
    );
    const beef = row("Beef Premium");
    expect(await within(beef).findByText("25.5 kg")).toBeTruthy();
    expect(within(beef).getByText("In stock")).toBeTruthy();
    // 09:00 UTC is 12:00 at the shop.
    expect(within(beef).getByText("Stock in today 12:00 · Wairimu")).toBeTruthy();
    // On the stock card it is an entry in the In column, with the balance after it.
    expect(cardCells("Kiambu supplier")).toEqual([
      "Today 12:00", "Beef Premium", "Stock in", "25.5 kg", "", "25.5 kg", "Wairimu (Manager)", "Kiambu supplier",
    ]);
    expect(screen.getByText("Wairimu (Manager)")).toBeTruthy();
  });

  it("flags low and out-of-stock items that are still on sale", async () => {
    state.levels = [level("m-beef", 3), level("m-ribs", 0)];
    await openInventory();
    expect(within(row("Beef Premium")).getByText("Reorder")).toBeTruthy();
    expect(within(row("Goat Ribs")).getByText("Out of stock")).toBeTruthy();
    expect(within(row("Goat Ribs")).getByText("Still on sale")).toBeTruthy();
  });

  it("refuses an empty or negative quantity without calling the database", async () => {
    await openInventory();
    fireEvent.click(within(row("Beef Premium")).getByRole("button", { name: "Stock in" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Enter a quantity above zero.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Quantity (kg)"), { target: { value: "-4" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(callsTo("stock_adjust")).toHaveLength(0);
  });

  it("accepts a count of zero: the shelf can be empty", async () => {
    await openInventory();
    fireEvent.click(within(row("Goat Ribs")).getByRole("button", { name: "Stock take" }));
    fireEvent.change(screen.getByLabelText("Quantity (kg)"), { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(callsTo("stock_adjust")[0]?.args).toMatchObject({ p_kind: "count", p_qty: 0 }));
    expect(await within(row("Goat Ribs")).findByText("Out of stock")).toBeTruthy();
    expect(within(tile("Stock value at selling price")).getByText("KSh 0")).toBeTruthy();
  });

  it("pairs every quantity with the item's own unit, kg or pc", async () => {
    state.menu.push({ ...CHICKEN });
    state.levels = [level("m-beef", 12), level("m-chicken", 4, { low_at: 6 })];
    await openInventory();
    expect(within(row("Chicken")).getByText("4 pc")).toBeTruthy();
    expect(within(row("Chicken")).getByText("6 pc")).toBeTruthy();
    expect(within(row("Chicken")).getByText("Sells at KSh 700 per pc")).toBeTruthy();
    expect(within(row("Beef Premium")).getByText("12 kg")).toBeTruthy();
    expect(within(row("Beef Premium")).getByText("5 kg")).toBeTruthy();

    fireEvent.click(within(row("Chicken")).getByRole("button", { name: "Stock in" }));
    expect(screen.getByLabelText("Quantity (pc)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(within(row("Beef Premium")).getByRole("button", { name: "Stock in" }));
    expect(screen.getByLabelText("Quantity (kg)")).toBeTruthy();
  });

  describe("search and filters", () => {
    beforeEach(() => {
      state.menu.push({ ...CHICKEN, is_available: false });
      state.levels = [level("m-beef", 3), level("m-ribs", 0)];
    });
    const names = () => screen.getAllByRole("row").slice(1).map((r) => r.querySelector("td span")?.textContent);
    const pill = (label: RegExp) => within(screen.getByRole("group", { name: "Show" })).getByRole("button", { name: label });

    it("counts every pill", async () => {
      await openInventory();
      expect(pill(/^All/).textContent).toBe("All 3");
      expect(pill(/^No stock take/).textContent).toBe("No stock take 1");
      expect(pill(/^Below reorder level/).textContent).toBe("Below reorder level 1");
      expect(pill(/^Out of stock/).textContent).toBe("Out of stock 1");
      expect(pill(/^Off menu/).textContent).toBe("Off menu 1");
    });

    it("jumps to the problem items and says how many of the total are shown", async () => {
      await openInventory();
      fireEvent.click(pill(/^Below reorder level/));
      expect(names()).toEqual(["Beef Premium"]);
      expect(screen.getByText("Stock in hand (1 of 3)")).toBeTruthy();
      expect(pill(/^Below reorder level/).getAttribute("aria-pressed")).toBe("true");

      fireEvent.click(pill(/^Out of stock/));
      expect(names()).toEqual(["Goat Ribs"]);
      fireEvent.click(pill(/^Off menu/));
      expect(names()).toEqual(["Chicken"]);
      fireEvent.click(pill(/^No stock take/));
      expect(names()).toEqual(["Chicken"]);
      fireEvent.click(pill(/^All/));
      expect(names()).toEqual(["Beef Premium", "Goat Ribs", "Chicken"]);
      expect(screen.getByText("Stock in hand (3)")).toBeTruthy();
    });

    it("searches by name, and offers the way back when nothing matches", async () => {
      await openInventory();
      fireEvent.change(screen.getByLabelText("Search items"), { target: { value: "goat" } });
      expect(names()).toEqual(["Goat Ribs"]);

      fireEvent.change(screen.getByLabelText("Search items"), { target: { value: "lamb" } });
      expect(screen.getByText(/No items match/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Show all 3" }));
      expect(names()).toEqual(["Beef Premium", "Goat Ribs", "Chicken"]);
    });
  });

  describe("who and when", () => {
    it("shows who counted an item last, and the full history under More", async () => {
      state.levels = [level("m-beef", 20)];
      state.moves = [
        { id: 2, menu_item_id: "m-beef", delta: -5, qty_after: 20, reason: "count", note: null, created_at: "2026-11-30T09:15:00Z", order_id: null, by_name: "Achieng", by_role: "assistant_manager" },
        { id: 1, menu_item_id: "m-beef", delta: 25, qty_after: 25, reason: "received", note: null, created_at: "2026-11-28T06:40:00Z", order_id: null, by_name: "Wairimu", by_role: "manager" },
      ];
      await openInventory();
      expect(within(row("Beef Premium")).getByText("Stock take today 12:15 · Achieng")).toBeTruthy();

      more("Beef Premium");
      expect(screen.getByText(/Today 12:15 · 20 kg · Achieng \(Assistant manager\)/)).toBeTruthy();
      expect(screen.getByText(/Sat 28 Nov 09:40 · \+25 kg · Wairimu \(Manager\)/)).toBeTruthy();
    });

    it("says never counted for an item with no history", async () => {
      await openInventory();
      more("Goat Ribs");
      expect(screen.getByText(/none yet/)).toBeTruthy();
      expect(screen.getByText(/none recorded/)).toBeTruthy();
    });

    it("names the order, not the customer, on a sale", async () => {
      state.levels = [level("m-beef", 18)];
      state.moves = [
        { id: 3, menu_item_id: "m-beef", delta: -2, qty_after: 18, reason: "sold", note: null, created_at: "2026-11-30T09:20:00Z", order_id: "abc123ef-0000-0000-0000-000000000001", by_name: null, by_role: null },
      ];
      await openInventory();
      // A sale is stock out: the Out column, no minus sign.
      expect(cardCells("Order #abc123").slice(2, 7)).toEqual(["Sale", "", "2 kg", "18 kg", "Order #abc123"]);
    });
  });

  describe("warning level and price", () => {
    it("changes the warning level without turning an uncounted item into out of stock", async () => {
      await openInventory();
      more("Beef Premium");
      fireEvent.click(screen.getByRole("button", { name: "Change the reorder level for Beef Premium" }));
      const box = screen.getByLabelText("Reorder at or below (kg)") as HTMLInputElement;
      expect(box.value).toBe("5");
      fireEvent.change(box, { target: { value: "8" } });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));

      await waitFor(() => expect(callsTo("stock_set_low")[0]?.args).toEqual({ p_item: "m-beef", p_low: 8 }));
      expect(await within(row("Beef Premium")).findByText("8 kg")).toBeTruthy();
      expect(within(row("Beef Premium")).getByText("No stock take yet")).toBeTruthy();
      expect(within(tile("Out of stock")).getByText("0")).toBeTruthy();
    });

    it("lets a manager change a price and says open orders keep theirs", async () => {
      await openInventory();
      more("Beef Premium");
      fireEvent.click(screen.getByRole("button", { name: "Change the selling price of Beef Premium" }));
      const box = screen.getByLabelText("Selling price per kg (KSh)") as HTMLInputElement;
      expect(box.value).toBe("720");
      fireEvent.change(box, { target: { value: "750" } });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));

      await waitFor(() => expect(callsTo("menu_set_price")[0]?.args).toEqual({ p_item: "m-beef", p_price: 750 }));
      expect((await screen.findByRole("status")).textContent).toMatch(
        /Beef Premium now sells at KSh 750 per kg \(was KSh 720\)\. Orders already placed keep their price/
      );
      expect(within(row("Beef Premium")).getByText("Sells at KSh 750 per kg")).toBeTruthy();
    });

    it("refuses a price that is not a whole number of shillings", async () => {
      await openInventory();
      more("Beef Premium");
      fireEvent.click(screen.getByRole("button", { name: "Change the selling price of Beef Premium" }));
      for (const bad of ["0", "749.50", "", "abc"]) {
        fireEvent.change(screen.getByLabelText("Selling price per kg (KSh)"), { target: { value: bad } });
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        expect(screen.getByText("Enter a whole number of shillings, 1 or more.")).toBeTruthy();
      }
      expect(callsTo("menu_set_price")).toHaveLength(0);
    });

    it("does not offer the price to an assistant manager", async () => {
      await openInventory("assistant_manager");
      more("Beef Premium");
      expect(screen.getByRole("button", { name: "Change the reorder level for Beef Premium" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Change the selling price of Beef Premium" })).toBeNull();
    });

    it("shows the database's reason when a price change is refused", async () => {
      await openInventory();
      more("Beef Premium");
      fireEvent.click(screen.getByRole("button", { name: "Change the selling price of Beef Premium" }));
      fireEvent.change(screen.getByLabelText("Selling price per kg (KSh)"), { target: { value: "750" } });
      state.refuse = "Confirm your authenticator code first.";
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await screen.findByText("Confirm your authenticator code first.");
      expect(within(row("Beef Premium")).getByText("Sells at KSh 720 per kg")).toBeTruthy();
    });
  });

  describe("stock count for the whole shelf", () => {
    const countBox = (name: string, unit = "kg") => screen.getByLabelText(`Physical count for ${name} (${unit})`) as HTMLInputElement;
    const saveButton = () => screen.getByRole("button", { name: /^Save stock take/ });

    it("saves every number typed in one call and leaves blank rows alone", async () => {
      state.menu.push({ ...CHICKEN });
      state.levels = [level("m-beef", 12)];
      await openInventory();
      fireEvent.click(screen.getByRole("button", { name: "Start stock take" }));

      // The current number is a hint, not a value: nothing is counted until it is typed.
      expect(countBox("Beef Premium").value).toBe("");
      expect(countBox("Beef Premium").placeholder).toBe("12");
      expect(saveButton().textContent).toBe("Save stock take (0 of 3)");
      expect(screen.queryByRole("button", { name: "Stock in" })).toBeNull();

      fireEvent.change(countBox("Beef Premium"), { target: { value: "10,5" } });
      fireEvent.change(countBox("Chicken", "pc"), { target: { value: "0" } });
      fireEvent.change(screen.getByLabelText("Note for this stock take (optional)"), { target: { value: "Afternoon check" } });
      expect(saveButton().textContent).toBe("Save stock take (2 of 3)");
      fireEvent.click(saveButton());

      await waitFor(() => expect(callsTo("stock_count_many")).toHaveLength(1));
      expect(callsTo("stock_count_many")[0].args).toEqual({
        p_counts: [
          { menu_item_id: "m-beef", qty: 10.5 },
          { menu_item_id: "m-chicken", qty: 0 },
        ],
        p_note: "Afternoon check",
      });
      expect((await screen.findByRole("status")).textContent).toBe(
        "Stock take saved: 2 items counted, 1 left as it was."
      );
      expect(within(row("Beef Premium")).getByText("10.5 kg")).toBeTruthy();
      expect(within(row("Chicken")).getByText("Out of stock")).toBeTruthy();
      expect(within(row("Goat Ribs")).getByText("No stock take yet")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Start stock take" })).toBeTruthy();
    });

    it("asks for at least one count", async () => {
      await openInventory();
      fireEvent.click(screen.getByRole("button", { name: "Start stock take" }));
      fireEvent.click(saveButton());
      expect(screen.getByText(/Enter at least one physical count/)).toBeTruthy();
      expect(callsTo("stock_count_many")).toHaveLength(0);
    });

    it("points at the row with a bad number and saves nothing", async () => {
      await openInventory();
      fireEvent.click(screen.getByRole("button", { name: "Start stock take" }));
      fireEvent.change(countBox("Beef Premium"), { target: { value: "12" } });
      fireEvent.change(countBox("Goat Ribs"), { target: { value: "-3" } });
      fireEvent.click(saveButton());
      expect(screen.getByText("Goat Ribs: enter a number of kg, zero or more.")).toBeTruthy();
      expect(countBox("Goat Ribs").getAttribute("aria-invalid")).toBe("true");
      expect(callsTo("stock_count_many")).toHaveLength(0);
    });

    it("keeps what was typed while the list is searched, and saves it all", async () => {
      await openInventory();
      fireEvent.click(screen.getByRole("button", { name: "Start stock take" }));
      fireEvent.change(countBox("Beef Premium"), { target: { value: "7" } });
      fireEvent.change(screen.getByLabelText("Search items"), { target: { value: "goat" } });
      fireEvent.change(countBox("Goat Ribs"), { target: { value: "4" } });
      expect(screen.getByText(/hidden by the search or filter\. They will be saved too/)).toBeTruthy();
      fireEvent.click(saveButton());
      await waitFor(() => expect(callsTo("stock_count_many")).toHaveLength(1));
      expect((callsTo("stock_count_many")[0].args.p_counts as unknown[]).length).toBe(2);
    });

    it("changes nothing when the count is cancelled", async () => {
      await openInventory();
      fireEvent.click(screen.getByRole("button", { name: "Start stock take" }));
      fireEvent.change(countBox("Beef Premium"), { target: { value: "7" } });
      fireEvent.click(screen.getByRole("button", { name: "Cancel stock take" }));
      expect(callsTo("stock_count_many")).toHaveLength(0);
      expect(within(row("Beef Premium")).getByText("No stock take yet")).toBeTruthy();
    });

    it("keeps the count on screen and says nothing was changed when the database refuses", async () => {
      await openInventory();
      fireEvent.click(screen.getByRole("button", { name: "Start stock take" }));
      fireEvent.change(countBox("Beef Premium"), { target: { value: "7" } });
      state.refuse = "This account is switched off.";
      fireEvent.click(saveButton());
      await screen.findByText("This account is switched off.");
      expect(countBox("Beef Premium").value).toBe("7");
    });
  });

  describe("what open orders need", () => {
    it("shows what the kitchen still has to cut from an item", async () => {
      state.levels = [level("m-beef", 20)];
      state.prep = { "m-beef": { orders: 2, qty: 3 } };
      await openInventory();
      expect(within(row("Beef Premium")).getByText("2 open orders need 3 kg")).toBeTruthy();
      more("Beef Premium");
      expect(screen.getByText(/2 still to prepare, 3 kg in all\. Already taken off the stock in hand/)).toBeTruthy();
    });

    it("warns when a low item is still on sale with orders waiting", async () => {
      state.levels = [level("m-beef", 3)];
      state.prep = { "m-beef": { orders: 1, qty: 2 } };
      await openInventory();
      expect(within(row("Beef Premium")).getByText("Still on sale · 1 open order needs 2 kg")).toBeTruthy();
    });

    it("calls out a shortfall when more is promised than is on record", async () => {
      state.levels = [level("m-beef", -4)];
      state.prep = { "m-beef": { orders: 3, qty: 9 } };
      await openInventory();
      expect(within(row("Beef Premium")).getByText("Short by 4 kg: 3 open orders need 9 kg")).toBeTruthy();
    });

    it("says what is still owed when an item is taken off the menu", async () => {
      state.levels = [level("m-beef", 20)];
      state.prep = { "m-beef": { orders: 2, qty: 3 } };
      await openInventory();
      fireEvent.click(screen.getByRole("button", { name: "Take off the menu: Beef Premium" }));

      await waitFor(() => expect(callsTo("update:menu_items")[0]?.args).toEqual({ is_available: false, id: "m-beef" }));
      expect((await screen.findByRole("status")).textContent).toBe(
        "Beef Premium is off the menu. 2 open orders still need 3 kg: they are not cancelled."
      );
      const beef = row("Beef Premium");
      expect(within(beef).getByText("Off the menu")).toBeTruthy();
      expect(within(beef).getByText("Off the menu, but 2 open orders need 3 kg")).toBeTruthy();
      // The stock on record is untouched: taking off the menu is not a write-off.
      expect(within(beef).getByText("20 kg")).toBeTruthy();
      expect(callsTo("stock_adjust")).toHaveLength(0);
    });

    it("says so when nothing is waiting on an item taken off the menu", async () => {
      await openInventory();
      fireEvent.click(screen.getByRole("button", { name: "Take off the menu: Goat Ribs" }));
      expect((await screen.findByRole("status")).textContent).toBe("Goat Ribs is off the menu. No open order needs it.");
      fireEvent.click(await screen.findByRole("button", { name: "Put back on the menu: Goat Ribs" }));
      expect((await screen.findByText("Goat Ribs is back on the menu.")).textContent).toBeTruthy();
    });
  });
});

describe("the roster bar", () => {
  it("is labelled as today's roster, not as who is present", async () => {
    state.shifts = [
      { shift_code: "morning", label: "Morning", is_current: false, managers_rostered: 1, kitchen_rostered: 2, riders_rostered: 1 },
      { shift_code: "afternoon", label: "Afternoon", is_current: true, managers_rostered: 0, kitchen_rostered: 1, riders_rostered: 2 },
    ];
    open();
    await screen.findByText("Rostered today");
    expect(screen.getByText(/It does not show who has clocked in/)).toBeTruthy();
    expect(screen.getByText("1 mgr · 2 kitchen · 1 rider")).toBeTruthy();
    expect(screen.getByText("no manager · 1 kitchen · 2 riders")).toBeTruthy();
    expect(screen.getByText("Needs cover")).toBeTruthy();
  });

  it("says no roster is set instead of showing a row of zeros", async () => {
    state.liveBoard = true;
    open();
    expect(await screen.findByText("No roster set for today.")).toBeTruthy();
    expect(screen.getByText(/Set it under Staff, Weekly roster/)).toBeTruthy();
    expect(screen.queryByText(/0 kitchen/)).toBeNull();
    expect(screen.queryByText("Needs cover")).toBeNull();
  });

  it("takes a manager to the roster from the bar", async () => {
    state.liveBoard = true;
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Edit roster" }));
    expect(await screen.findByText("Weekly roster")).toBeTruthy();
    // Already there: the link is not repeated on the Staff section.
    expect(screen.queryByRole("button", { name: "Edit roster" })).toBeNull();
  });

  it("tells an assistant manager to ask, since they cannot set the roster", async () => {
    state.role = "assistant_manager";
    state.liveBoard = true;
    open();
    expect(await screen.findByText(/Ask the manager to set the weekly roster/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit roster" })).toBeNull();
  });
});

describe("weekly roster", () => {
  const PEOPLE: Row[] = [
    { id: "p-wairimu", full_name: "Wairimu", role: "manager" },
    { id: "p-achieng", full_name: "Achieng", role: "assistant_manager" },
    { id: "p-otieno", full_name: "Otieno", role: "kitchen" },
    { id: "p-kimani", full_name: "Kimani", role: "rider" },
  ];
  const openRoster = async () => {
    open("/manager?tab=staff");
    await screen.findByRole("group", { name: "Day" });
  };
  const box = (who: string, shift: string, day = "Monday") =>
    screen.getByRole("checkbox", { name: `${who}: ${shift}, ${day}` }) as HTMLInputElement;
  const dayButton = (name: RegExp) => within(screen.getByRole("group", { name: "Day" })).getByRole("button", { name });
  const under = (shift: string) => document.querySelector(`td[data-shift="${shift}"]`) as HTMLElement;
  /** The three boxes of the bar at the top of the page, as text. */
  const bar = () => screen.queryAllByText(/kitchen · \d+ riders?$/).filter((n) => !n.closest("table")).map((n) => n.textContent);

  beforeEach(() => {
    state.liveBoard = true;
    state.rosterStaff = PEOPLE.map((p) => ({ ...p }));
    state.ticks = [
      "p-wairimu|1|morning", "p-otieno|1|morning", "p-kimani|1|morning",
      "p-wairimu|1|afternoon", "p-otieno|1|afternoon",
    ];
  });

  it("opens on today and shows who is ticked on each shift, with the shift hours", async () => {
    await openRoster();
    expect(dayButton(/^Monday, today/).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("07:00–12:00")).toBeTruthy();
    expect(screen.getByText("12:00–17:00 · on now")).toBeTruthy();
    expect(box("Wairimu", "Morning").checked).toBe(true);
    expect(box("Kimani", "Morning").checked).toBe(true);
    expect(box("Kimani", "Afternoon").checked).toBe(false);
    expect(box("Achieng", "Evening").checked).toBe(false);
    expect(within(under("morning")).getByText("1 mgr · 1 kitchen · 1 rider")).toBeTruthy();
    expect(within(under("afternoon")).getByText("No rider")).toBeTruthy();
    expect(within(under("evening")).getByText("No manager · No kitchen · No rider")).toBeTruthy();
  });

  it("shows each shift's own numbers in the bar, not the same three", async () => {
    await openRoster();
    expect(bar()).toEqual([
      "1 mgr · 1 kitchen · 1 rider",
      "1 mgr · 1 kitchen · 0 riders",
      "no manager · 0 kitchen · 0 riders",
    ]);
  });

  it("saves a tick as it is made and updates the count and the bar", async () => {
    await openRoster();
    fireEvent.click(box("Kimani", "Afternoon"));
    await waitFor(() =>
      expect(callsTo("roster_set")[0]?.args).toEqual({ p_staff: "p-kimani", p_weekday: 1, p_shift: "afternoon", p_on: true })
    );
    expect(box("Kimani", "Afternoon").checked).toBe(true);
    expect(within(under("afternoon")).getByText("1 mgr · 1 kitchen · 1 rider")).toBeTruthy();
    expect(within(under("afternoon")).queryByText("No rider")).toBeNull();
    await waitFor(() => expect(bar()[1]).toBe("1 mgr · 1 kitchen · 1 rider"));
  });

  it("counts an assistant manager as the manager on a shift", async () => {
    await openRoster();
    fireEvent.click(box("Achieng", "Evening"));
    await waitFor(() => expect(callsTo("roster_set")).toHaveLength(1));
    expect(within(under("evening")).getByText("1 mgr · 0 kitchen · 0 riders")).toBeTruthy();
    await waitFor(() => expect(bar()[2]).toBe("1 mgr · 0 kitchen · 0 riders"));
  });

  it("takes someone off a shift and says what the shift now lacks", async () => {
    await openRoster();
    fireEvent.click(box("Wairimu", "Morning"));
    await waitFor(() =>
      expect(callsTo("roster_set")[0]?.args).toEqual({ p_staff: "p-wairimu", p_weekday: 1, p_shift: "morning", p_on: false })
    );
    expect(box("Wairimu", "Morning").checked).toBe(false);
    expect(within(under("morning")).getByText("No manager")).toBeTruthy();
  });

  it("marks each day as covered, needing cover or not set", async () => {
    await openRoster();
    expect(dayButton(/^Monday/).getAttribute("aria-label")).toBe("Monday, today: a shift needs cover");
    expect(dayButton(/^Tuesday/).getAttribute("aria-label")).toBe("Tuesday: not set");
    for (const shift of ["Evening"]) {
      for (const who of ["Wairimu", "Otieno", "Kimani"]) fireEvent.click(box(who, shift));
    }
    fireEvent.click(box("Kimani", "Afternoon"));
    await waitFor(() => expect(callsTo("roster_set")).toHaveLength(4));
    expect(dayButton(/^Monday/).getAttribute("aria-label")).toBe("Monday, today: covered");
  });

  it("edits another day without touching today", async () => {
    await openRoster();
    fireEvent.click(dayButton(/^Saturday/));
    expect(screen.getByText(/Nobody is rostered on Saturday yet/)).toBeTruthy();
    expect(box("Otieno", "Morning", "Saturday").checked).toBe(false);
    fireEvent.click(box("Otieno", "Morning", "Saturday"));
    await waitFor(() =>
      expect(callsTo("roster_set")[0]?.args).toEqual({ p_staff: "p-otieno", p_weekday: 6, p_shift: "morning", p_on: true })
    );
    expect(screen.queryByText(/Nobody is rostered on Saturday yet/)).toBeNull();
    fireEvent.click(dayButton(/^Monday/));
    expect(box("Otieno", "Morning").checked).toBe(true);
    expect(box("Otieno", "Evening").checked).toBe(false);
  });

  it("sends Sunday as day 0, the way the database counts", async () => {
    await openRoster();
    fireEvent.click(dayButton(/^Sunday/));
    fireEvent.click(box("Kimani", "Evening", "Sunday"));
    await waitFor(() => expect(callsTo("roster_set")[0]?.args).toMatchObject({ p_weekday: 0, p_shift: "evening" }));
  });

  it("puts the box back and shows the reason when the database refuses", async () => {
    await openRoster();
    state.refuse = "That account is switched off.";
    fireEvent.click(box("Kimani", "Afternoon"));
    expect(await screen.findByText("That account is switched off.")).toBeTruthy();
    expect(box("Kimani", "Afternoon").checked).toBe(false);
    expect(within(under("afternoon")).getByText("No rider")).toBeTruthy();
  });

  it("copies a day to the rest of the week after asking", async () => {
    const ask = vi.spyOn(window, "confirm").mockReturnValue(true);
    await openRoster();
    fireEvent.click(screen.getByRole("button", { name: "Copy Monday to every other day" }));
    await waitFor(() =>
      expect(callsTo("roster_copy_day")[0]?.args).toEqual({ p_from: 1, p_to: [2, 3, 4, 5, 6, 0] })
    );
    expect(ask.mock.calls[0][0]).toMatch(/Copy Monday to the other six days\? Whatever is ticked on those days now is replaced/);
    expect((await screen.findByRole("status")).textContent).toBe("Monday copied to the other six days.");
    fireEvent.click(dayButton(/^Thursday/));
    expect(box("Wairimu", "Morning", "Thursday").checked).toBe(true);
    expect(box("Kimani", "Afternoon", "Thursday").checked).toBe(false);
  });

  it("copies nothing when the manager backs out", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    await openRoster();
    fireEvent.click(screen.getByRole("button", { name: "Copy Monday to every other day" }));
    expect(callsTo("roster_copy_day")).toHaveLength(0);
  });

  it("will not copy an empty day over the week", async () => {
    await openRoster();
    fireEvent.click(dayButton(/^Tuesday/));
    const copy = screen.getByRole("button", { name: "Copy Tuesday to every other day" }) as HTMLButtonElement;
    expect(copy.disabled).toBe(true);
    expect(screen.getByText(/there is nothing to copy/)).toBeTruthy();
  });

  it("says so when there is nobody to roster", async () => {
    state.rosterStaff = [];
    state.ticks = [];
    open("/manager?tab=staff");
    expect(await screen.findByText(/No staff to roster yet/)).toBeTruthy();
  });

  it("is not offered to an assistant manager", async () => {
    state.role = "assistant_manager";
    open("/manager?tab=staff");
    await screen.findByText("dispatch board");
    expect(screen.queryByText("Weekly roster")).toBeNull();
    expect(callsTo("roster_overview")).toHaveLength(0);
  });
});

describe("financial report", () => {
  it("opens on today and shows sales, money received and what is still owed", async () => {
    open("/manager?tab=money");
    expect(await screen.findByText("Money to bring in (1)")).toBeTruthy();
    expect(callsTo("finance_report")[0]?.args).toEqual({ p_from: "2026-11-30", p_to: "2026-11-30" });
    const tile = (label: string) => screen.getByText(label, { selector: "p" }).parentElement as HTMLElement;
    expect(within(tile("Sales")).getByText("KSh 4,300")).toBeTruthy();
    expect(within(tile("Money received")).getByText("KSh 1,800")).toBeTruthy();
    expect(within(tile("Not paid in yet")).getByText("KSh 2,500")).toBeTruthy();
    expect(screen.getByText("Riders: deliveries in this period")).toBeTruthy();
    expect(screen.queryByText("Cash with riders now")).toBeNull();
  });

  it("asks for the last seven days when that range is chosen", async () => {
    open("/manager?tab=money");
    await screen.findByText("Money to bring in (1)");
    fireEvent.click(screen.getByRole("button", { name: "Last 7 days" }));
    await waitFor(() =>
      expect(callsTo("finance_report").at(-1)?.args).toEqual({ p_from: "2026-11-24", p_to: "2026-11-30" })
    );
  });

  it("records a cash payment, moves the money to received, and offers an undo", async () => {
    open("/manager?tab=money");
    await screen.findByText("Money to bring in (1)");
    fireEvent.click(screen.getByRole("button", { name: /^Paid in cash: Wanjiru/ }));

    await waitFor(() =>
      expect(callsTo("order_set_paid")[0]?.args).toEqual({
        p_order: "aaaaaa11-0000-0000-0000-000000000001", p_paid: true, p_method: "cash", p_ref: null,
      })
    );
    expect(await screen.findByText("Money to bring in (0)")).toBeTruthy();
    expect(screen.getByText("Recorded KSh 2,500 from Wanjiru.")).toBeTruthy();
    expect(within(screen.getByText("Money received").parentElement as HTMLElement).getByText("KSh 4,300")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(callsTo("order_set_paid").at(-1)?.args).toMatchObject({ p_paid: false }));
  });

  it("sends the M-Pesa code with the payment, and records nothing if the prompt is cancelled", async () => {
    const prompt = vi.spyOn(window, "prompt").mockReturnValue(null);
    open("/manager?tab=money");
    await screen.findByText("Money to bring in (1)");
    fireEvent.click(screen.getByRole("button", { name: /^Paid by M-Pesa: Wanjiru/ }));
    expect(callsTo("order_set_paid")).toHaveLength(0);

    prompt.mockReturnValue(" QWE123 ");
    fireEvent.click(screen.getByRole("button", { name: /^Paid by M-Pesa: Wanjiru/ }));
    await waitFor(() =>
      expect(callsTo("order_set_paid")[0]?.args).toMatchObject({ p_paid: true, p_method: "mpesa", p_ref: "QWE123" })
    );
  });

  it("shows the database's reason when a payment is refused", async () => {
    state.refuse = "sign in with your authenticator code to record payments";
    open("/manager?tab=money");
    await screen.findByText("Money to bring in (1)");
    fireEvent.click(screen.getByRole("button", { name: /^Paid in cash: Wanjiru/ }));
    expect(await screen.findByText("sign in with your authenticator code to record payments")).toBeTruthy();
    expect(screen.getByText("Money to bring in (1)")).toBeTruthy();
  });
});

describe("M-Pesa codes sent by riders", () => {
  const CHECK: Row = {
    order_id: "cccccc33-0000-0000-0000-000000000003", receiver: "Otieno", receiver_phone: "+254722000333",
    total_ksh: 3100, ref: "SGR7XY12AB", reported_at: "2026-11-30T08:57:00Z", rider: "Kimani", rider_phone: "0711000111",
  };
  const bar = () => within(screen.getByRole("region", { name: "M-Pesa payments to check" }));

  it("shows nothing while no code is waiting", async () => {
    open();
    await waitFor(() => expect(callsTo("payment_checks")).toHaveLength(1));
    expect(screen.queryByRole("region", { name: "M-Pesa payments to check" })).toBeNull();
  });

  it("shows the code, the amount, the customer, the rider and how long ago, on every tab", async () => {
    state.checks = [{ ...CHECK }];
    open("/manager?tab=inventory");
    await screen.findByRole("region", { name: "M-Pesa payments to check" });
    expect(bar().getByText("M-Pesa to check (1)")).toBeTruthy();
    expect(bar().getByText("SGR7XY12AB")).toBeTruthy();
    expect(bar().getByText(/KSh 3,100/)).toBeTruthy();
    expect(bar().getByText(/Otieno, \+254722000333/).textContent).toContain("sent by Kimani 3 min ago");
    expect(bar().getByText(/not on\s+a photo of a message/)).toBeTruthy();
    expect(bar().getByRole("link", { name: "Call rider" }).getAttribute("href")).toBe("tel:0711000111");
  });

  it("records the payment with that code when the manager says the money is there", async () => {
    state.checks = [{ ...CHECK }];
    open();
    await screen.findByRole("region", { name: "M-Pesa payments to check" });
    fireEvent.click(bar().getByRole("button", { name: "Money is there: SGR7XY12AB" }));
    await waitFor(() =>
      expect(callsTo("order_set_paid")[0]?.args).toEqual({
        p_order: "cccccc33-0000-0000-0000-000000000003", p_paid: true, p_method: "mpesa", p_ref: "SGR7XY12AB",
      })
    );
    expect(await screen.findByText("Recorded: KSh 3,100 from Otieno by M-Pesa, code SGR7XY12AB. The rider can hand over.")).toBeTruthy();
    expect(screen.queryByText("M-Pesa to check (1)")).toBeNull();
    fireEvent.click(bar().getByRole("button", { name: "OK" }));
    expect(screen.queryByRole("region", { name: "M-Pesa payments to check" })).toBeNull();
  });

  it("tells the rider when the money is not there, and leaves the order unpaid", async () => {
    state.checks = [{ ...CHECK }];
    open();
    await screen.findByRole("region", { name: "M-Pesa payments to check" });
    fireEvent.click(bar().getByRole("button", { name: "Not there: SGR7XY12AB" }));
    await waitFor(() =>
      expect(callsTo("order_payment_not_found")[0]?.args).toEqual({ p_order: "cccccc33-0000-0000-0000-000000000003" })
    );
    expect(callsTo("order_set_paid")).toHaveLength(0);
    expect(await screen.findByText("Told Kimani: no payment with code SGR7XY12AB. The order stays unpaid.")).toBeTruthy();
  });

  it("shows the database's reason when the code is already on another order, and keeps the code listed", async () => {
    state.checks = [{ ...CHECK }];
    open();
    await screen.findByRole("region", { name: "M-Pesa payments to check" });
    state.refuse = "This M-Pesa code is already recorded on order #aaaaaa. One payment pays one order.";
    fireEvent.click(bar().getByRole("button", { name: "Money is there: SGR7XY12AB" }));
    expect((await bar().findByRole("alert")).textContent).toBe(
      "This M-Pesa code is already recorded on order #aaaaaa. One payment pays one order."
    );
    expect(bar().getByText("M-Pesa to check (1)")).toBeTruthy();
  });

  it("lets an assistant manager see the code but not answer", async () => {
    state.role = "assistant_manager";
    state.checks = [{ ...CHECK }];
    open();
    await screen.findByRole("region", { name: "M-Pesa payments to check" });
    expect(bar().getByText("SGR7XY12AB")).toBeTruthy();
    expect(bar().queryByRole("button", { name: /Money is there/ })).toBeNull();
    expect(bar().queryByRole("button", { name: /Not there/ })).toBeNull();
    expect(bar().getByText("Only the manager can answer. Tell the manager now.")).toBeTruthy();
  });

  it("reads the money report again after an answer, so the Money tab is not stale", async () => {
    state.checks = [{ ...CHECK }];
    open("/manager?tab=money");
    await screen.findByText("Money to bring in (1)");
    const before = callsTo("finance_report").length;
    fireEvent.click(bar().getByRole("button", { name: "Money is there: SGR7XY12AB" }));
    await waitFor(() => expect(callsTo("finance_report").length).toBe(before + 1));
  });
});

describe("cash with riders", () => {
  const HELD: Row = { rider_id: "s-kimani", rider: "Kimani", orders: 2, ksh: 4140, since: "2026-11-30T07:10:00Z" };

  it("lists each rider holding cash, with the amount and the number of orders", async () => {
    state.cashHeld = [{ ...HELD }];
    open("/manager?tab=money");
    await screen.findByText("Cash with riders now");
    const rowEl = screen.getByRole("button", { name: "Cash received from Kimani: KSh 4,140" }).closest("tr") as HTMLElement;
    expect(within(rowEl).getByText("Kimani")).toBeTruthy();
    expect(within(rowEl).getByText("2")).toBeTruthy();
    expect(within(rowEl).getByText("KSh 4,140")).toBeTruthy();
    expect(within(rowEl).getByText("Today")).toBeTruthy();
  });

  it("records the hand-in only after the manager confirms the counted amount", async () => {
    state.cashHeld = [{ ...HELD }];
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    open("/manager?tab=money");
    await screen.findByText("Cash with riders now");
    fireEvent.click(screen.getByRole("button", { name: "Cash received from Kimani: KSh 4,140" }));
    expect(confirm.mock.calls[0]?.[0]).toContain("Have you counted KSh 4,140 in cash from Kimani?");
    expect(callsTo("rider_cash_received")).toHaveLength(0);

    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Cash received from Kimani: KSh 4,140" }));
    await waitFor(() => expect(callsTo("rider_cash_received")[0]?.args).toEqual({ p_rider: "s-kimani", p_amount: 4140 }));
    expect(await screen.findByText("Received KSh 4,140 in cash from Kimani.")).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("Cash with riders now")).toBeNull());
  });

  it("shows the new figure when the rider collected more since the page was read", async () => {
    state.cashHeld = [{ ...HELD }];
    vi.spyOn(window, "confirm").mockReturnValue(true);
    open("/manager?tab=money");
    await screen.findByText("Cash with riders now");
    state.cashHeld = [{ ...HELD, orders: 3, ksh: 5780 }];
    fireEvent.click(screen.getByRole("button", { name: "Cash received from Kimani: KSh 4,140" }));
    expect(await screen.findByText("This rider now holds KSh 5,780. Count again and try again.")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Cash received from Kimani: KSh 5,780" })).toBeTruthy();
  });
});

describe("ordering for a member of staff", () => {
  const openForm = async (role = "manager") => {
    state.role = role;
    open("/manager?tab=staff-order");
    await waitFor(() => expect(screen.getByLabelText("Who is it for")).toBeTruthy());
  };
  const placeButton = () => screen.getByRole("button", { name: "Place staff order" });
  const placed = () => callsTo("place_order_for_staff");

  it("lists the active staff to choose from, with their roles", async () => {
    await openForm();
    const names = within(screen.getByLabelText("Who is it for")).getAllByRole("option").map((o) => o.textContent);
    expect(names).toEqual(["Choose a member of staff…", "Kimani · Rider", "Achieng · Kitchen"]);
  });

  it("places a collect order for a rider and never sends a price", async () => {
    await openForm();
    fireEvent.change(screen.getByLabelText("Who is it for"), { target: { value: "s-kimani" } });
    expect((screen.getByLabelText("Their phone") as HTMLInputElement).value).toBe("0711000111");
    fireEvent.click(screen.getByRole("button", { name: "Add one Beef Premium" }));
    fireEvent.click(screen.getByRole("button", { name: "Add one Beef Premium" }));
    fireEvent.click(screen.getByRole("button", { name: "Add one Goat Ribs" }));
    expect(screen.getByText("KSh 2,340")).toBeTruthy();
    fireEvent.click(placeButton());

    await waitFor(() => expect(placed().length).toBe(1));
    const { p_staff, p } = placed()[0].args as { p_staff: string; p: Row };
    expect(p_staff).toBe("s-kimani");
    expect(p).toMatchObject({
      fulfilment: "pickup", when: "asap", receiver: "Kimani", receiver_phone: "+254711000111",
      drop_address: null, drop_lat: null, drop_lng: null,
      items: [
        { menu_item_id: "m-beef", qty: 2, note: null },
        { menu_item_id: "m-ribs", qty: 1, note: null },
      ],
    });
    expect(JSON.stringify(p)).not.toMatch(/price|total|720|900/);

    const done = await screen.findByRole("status");
    expect(done.textContent).toMatch(/Order #5taff0 placed for Kimani\..*KSh 2,340/);
    // The form is clean for the next person.
    expect((screen.getByLabelText("Who is it for") as HTMLSelectElement).value).toBe("");
  });

  it("works the same for an assistant manager", async () => {
    await openForm("assistant_manager");
    fireEvent.change(screen.getByLabelText("Who is it for"), { target: { value: "s-kimani" } });
    fireEvent.click(screen.getByRole("button", { name: "Add one Goat Ribs" }));
    fireEvent.click(placeButton());
    await waitFor(() => expect(placed().length).toBe(1));
  });

  it("says who is missing, then what is missing, and sends nothing meanwhile", async () => {
    await openForm();
    fireEvent.click(placeButton());
    expect(screen.getByText("Choose who the order is for.")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Who is it for"), { target: { value: "s-achieng" } });
    fireEvent.click(placeButton());
    expect(screen.getByText("Add at least one cut.")).toBeTruthy();

    // Achieng has no phone on file, so it has to be typed.
    fireEvent.click(screen.getByRole("button", { name: "Add one Beef Premium" }));
    fireEvent.click(placeButton());
    expect(screen.getByText(/Enter a Kenyan mobile number/)).toBeTruthy();
    expect(placed().length).toBe(0);

    fireEvent.change(screen.getByLabelText("Their phone"), { target: { value: "0722 000 222" } });
    fireEvent.click(placeButton());
    await waitFor(() => expect(placed().length).toBe(1));
    expect((placed()[0].args.p as Row).receiver_phone).toBe("+254722000222");
  });

  it("asks for an address and a pin before a delivery, and adds the delivery fee", async () => {
    await openForm();
    fireEvent.change(screen.getByLabelText("Who is it for"), { target: { value: "s-kimani" } });
    fireEvent.click(screen.getByRole("button", { name: "Add one Beef Premium" }));
    fireEvent.click(screen.getByRole("button", { name: "Deliver" }));
    expect(screen.getByText(/delivery KSh 200/)).toBeTruthy();
    expect(screen.getByText("KSh 920")).toBeTruthy();

    fireEvent.click(placeButton());
    expect(screen.getByText("Add the street, building or house.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Street, building or house"), { target: { value: "Gate 4, Kwamaiko" } });
    fireEvent.click(placeButton());
    expect(screen.getByText("Drop your pin on the map.")).toBeTruthy();
    expect(placed().length).toBe(0);

    fireEvent.click(screen.getByRole("button", { name: "drop pin" }));
    fireEvent.click(placeButton());
    await waitFor(() => expect(placed().length).toBe(1));
    expect(placed()[0].args.p).toMatchObject({
      fulfilment: "delivery", drop_address: "Gate 4, Kwamaiko", drop_lat: -1.2, drop_lng: 36.9,
    });
  });

  it("books a time slot when one is chosen", async () => {
    await openForm();
    fireEvent.change(screen.getByLabelText("Who is it for"), { target: { value: "s-kimani" } });
    fireEvent.click(screen.getByRole("button", { name: "Add one Beef Premium" }));
    fireEvent.change(screen.getByLabelText("When"), { target: { value: "2026-12-01|m1" } });
    fireEvent.click(placeButton());
    await waitFor(() => expect(placed().length).toBe(1));
    expect(placed()[0].args.p).toMatchObject({ when: "scheduled", slot_date: "2026-12-01", window_code: "m1" });
  });

  it("falls back to the first open slot when the shop cannot do it right away", async () => {
    state.asap = false;
    await openForm();
    await waitFor(() => expect((screen.getByLabelText("When") as HTMLSelectElement).value).toBe("2026-11-30|a1"));
    expect(screen.queryByRole("option", { name: "As soon as possible" })).toBeNull();
  });

  it("shows the database's reason when it refuses, and keeps the order on screen", async () => {
    await openForm();
    fireEvent.change(screen.getByLabelText("Who is it for"), { target: { value: "s-kimani" } });
    fireEvent.click(screen.getByRole("button", { name: "Add one Beef Premium" }));
    state.refuse = "That account is switched off.";
    fireEvent.click(placeButton());
    await screen.findByText("That account is switched off.");
    expect((screen.getByLabelText("Who is it for") as HTMLSelectElement).value).toBe("s-kimani");
    expect(screen.getByText("KSh 720")).toBeTruthy();
  });

  it("says so when there is nobody to order for", async () => {
    state.orderStaff = [];
    state.role = "manager";
    open("/manager?tab=staff-order");
    await screen.findByText(/There are no active staff accounts to order for/);
  });
});
