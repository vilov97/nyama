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
};

const MENU: Row[] = [
  { id: "m-beef", name: "Beef Premium", price_ksh: 720, unit: "kg", is_available: true, sort_order: 1 },
  { id: "m-ribs", name: "Goat Ribs", price_ksh: 900, unit: "kg", is_available: true, sort_order: 2 },
];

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
  };
};

const rpc = async (fn: string, args: Row = {}) => {
  state.calls.push({ fn, args });
  if (state.refuse && fn !== "staff_list" && fn !== "finance_report") {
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
      let level = state.levels.find((l) => l.menu_item_id === args.p_item);
      if (!level) {
        level = { menu_item_id: args.p_item, qty: 0, low_at: 5, counted_at: null, updated_at: "2026-11-30T09:00:00Z" };
        state.levels.push(level);
      }
      const before = Number(level.qty);
      const amount = Number(args.p_qty);
      level.qty = args.p_kind === "received" ? before + amount : args.p_kind === "waste" ? before - amount : amount;
      state.moves.unshift({
        id: state.moves.length + 1, menu_item_id: args.p_item, delta: Number(level.qty) - before,
        qty_after: level.qty, reason: args.p_kind, note: args.p_note, created_at: "2026-11-30T09:00:00Z",
      });
      return { data: { menu_item_id: args.p_item, qty: level.qty }, error: null };
    }
    case "stock_set_low": {
      const level = state.levels.find((l) => l.menu_item_id === args.p_item);
      if (level) level.low_at = args.p_low;
      return { data: null, error: null };
    }
    case "finance_report":
      return { data: report(), error: null };
    case "order_set_paid": {
      const order = state.unpaid.find((u) => u.id === args.p_order);
      if (args.p_paid && order) {
        state.unpaid = state.unpaid.filter((u) => u !== order);
        state.collected += Number(order.total_ksh);
      }
      return { data: null, error: null };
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
  table === "menu_items" ? MENU : table === "stock_levels" ? state.levels : table === "stock_moves" ? state.moves : [];

const client = {
  rpc,
  from(table: string) {
    const q: Row = {};
    const self = () => q;
    q.select = self;
    q.order = self;
    q.eq = self;
    q.in = self;
    q.limit = self;
    q.update = self;
    q.then = (resolve: (v: unknown) => unknown) =>
      Promise.resolve({ data: tableRows(table), count: tableRows(table).length, error: null }).then(resolve);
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
  it("gives a manager dispatch, orders, staff orders, inventory, money and staff", () => {
    open();
    expect(tabNames()).toEqual(["Dispatch", "Orders", "Staff order", "Inventory", "Money", "Staff"]);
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

  it("starts every item as not counted", async () => {
    open("/manager?tab=inventory");
    await screen.findByText("Stock on hand");
    expect(within(row("Beef Premium")).getByText("Not counted yet")).toBeTruthy();
    expect((within(row("Beef Premium")).getByRole("button", { name: "Wasted" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("records a delivery in and shows the new quantity and the movement", async () => {
    open("/manager?tab=inventory");
    await screen.findByText("Stock on hand");
    fireEvent.click(within(row("Beef Premium")).getByRole("button", { name: "Received" }));
    fireEvent.change(screen.getByLabelText("Quantity (kg)"), { target: { value: "25,5" } });
    fireEvent.change(screen.getByLabelText("Note (optional)"), { target: { value: "Kiambu supplier" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(callsTo("stock_adjust")[0]?.args).toEqual({
        p_item: "m-beef", p_kind: "received", p_qty: 25.5, p_note: "Kiambu supplier",
      })
    );
    expect(await within(row("Beef Premium")).findByText("25.5 kg")).toBeTruthy();
    expect(within(row("Beef Premium")).getByText("In stock")).toBeTruthy();
    expect(screen.getByText("+25.5 kg")).toBeTruthy();
    expect(screen.getByText("Kiambu supplier")).toBeTruthy();
  });

  it("flags low and out-of-stock items that are still on sale", async () => {
    state.levels = [
      { menu_item_id: "m-beef", qty: 3, low_at: 5, counted_at: null, updated_at: "2026-11-30T09:00:00Z" },
      { menu_item_id: "m-ribs", qty: 0, low_at: 5, counted_at: null, updated_at: "2026-11-30T09:00:00Z" },
    ];
    open("/manager?tab=inventory");
    await screen.findByText("Stock on hand");
    expect(within(row("Beef Premium")).getByText("Low")).toBeTruthy();
    expect(within(row("Goat Ribs")).getByText("Out")).toBeTruthy();
    expect(within(row("Goat Ribs")).getByText("Still on sale")).toBeTruthy();
    // 3 kg of beef at KSh 720.
    expect(screen.getByText("KSh 2,160")).toBeTruthy();
  });

  it("refuses an empty or negative quantity without calling the database", async () => {
    open("/manager?tab=inventory");
    await screen.findByText("Stock on hand");
    fireEvent.click(within(row("Beef Premium")).getByRole("button", { name: "Received" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Enter a quantity above zero.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Quantity (kg)"), { target: { value: "-4" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(callsTo("stock_adjust")).toHaveLength(0);
  });

  it("accepts a count of zero: the shelf can be empty", async () => {
    open("/manager?tab=inventory");
    await screen.findByText("Stock on hand");
    fireEvent.click(within(row("Goat Ribs")).getByRole("button", { name: "Count" }));
    fireEvent.change(screen.getByLabelText("Quantity (kg)"), { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(callsTo("stock_adjust")[0]?.args).toMatchObject({ p_kind: "count", p_qty: 0 }));
    expect(await within(row("Goat Ribs")).findByText("Out")).toBeTruthy();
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
    expect(screen.getByText("Riders: cash to hand in")).toBeTruthy();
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
