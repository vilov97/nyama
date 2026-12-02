// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

/**
 * The admin page against a stand-in backend. The stand-in answers the tables
 * and the one database function the overview reads, records every request,
 * and can be told to refuse any of them, so each test can check what the
 * admin sees and what was asked of the database.
 */
type Row = Record<string, unknown>;

const state = {
  role: "admin" as string,
  orders: [] as Row[],
  shifts: [] as Row[],
  menu: [] as Row[],
  levels: [] as Row[],
  profiles: [] as Row[],
  /** What audit_trail() answers. */
  trail: {} as Row,
  report: {} as Row,
  /** Table or function names that answer with an error. */
  refuse: [] as string[],
  asked: [] as Array<{ what: string; args: Row }>,
};

const TABLES: Record<string, () => Row[]> = {
  orders: () => state.orders,
  shift_board: () => state.shifts,
  menu_items: () => state.menu,
  stock_levels: () => state.levels,
  profiles: () => state.profiles,
};

const client = {
  rpc: async (fn: string, args: Row = {}) => {
    state.asked.push({ what: fn, args });
    if (state.refuse.includes(fn)) return { data: null, error: { message: `${fn} refused` } };
    if (fn === "finance_report") return { data: state.report, error: null };
    if (fn === "audit_trail") return { data: state.trail, error: null };
    if (fn === "staff_set_role" || fn === "staff_set_active") return { data: null, error: null };
    return { data: null, error: { message: `unknown function ${fn}` } };
  },
  from(table: string) {
    const q: Row = {};
    const args: Row = {};
    const self = () => q;
    q.select = (columns: string) => {
      args.select = columns;
      return q;
    };
    q.order = self;
    q.limit = self;
    q.in = (column: string, values: unknown[]) => {
      args.in = { column, values };
      return q;
    };
    q.then = (resolve: (v: unknown) => unknown) => {
      state.asked.push({ what: table, args });
      const answer = state.refuse.includes(table)
        ? { data: null, error: { message: `${table} refused` } }
        : { data: (TABLES[table]?.() ?? []).map((r) => ({ ...r })), error: null };
      return Promise.resolve(answer).then(resolve);
    };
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
    user: { id: "me", email: "owner@example.com" },
    loading: false,
    signOutEverywhere: async () => undefined,
  }),
}));

import AdminApp, { findUsers } from "./AdminApp";
import PortalShell from "../auth/PortalShell";
import { ADMIN_SHORTCUTS } from "./AdminOverview";
import { ROUTE_ACCESS, canAccess, guardedArea } from "../auth/roles";

/** The fake clock is Monday 30 November 2026, 12:00 in Nairobi. */
const NOW = "2026-11-30T09:00:00Z";

const board = (current: string | null, cover = { m: 1, k: 2, r: 1 }): Row[] =>
  [
    ["morning", "Morning"],
    ["afternoon", "Afternoon"],
    ["evening", "Evening"],
  ].map(([code, label]) => ({
    shift_code: code, label, is_current: code === current,
    managers_rostered: cover.m, kitchen_rostered: cover.k, riders_rostered: cover.r,
  }));

const reportOf = (over: Row = {}): Row => ({
  from: "2026-10-31",
  to: "2026-11-30",
  totals: { outstanding_ksh: 2300 },
  days: [
    { day: "2026-11-29", sales_ksh: 9000, open_ksh: 0, collected_ksh: 6700 },
    { day: "2026-11-30", sales_ksh: 4300, open_ksh: 950, collected_ksh: 2000 },
  ],
  unpaid: [{ id: "u1" }],
  ...over,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
  state.role = "admin";
  state.refuse = [];
  state.asked = [];
  state.orders = [
    { id: "o1", status: "pending", due_by: "2026-11-30T08:30:00Z" },
    { id: "o2", status: "preparing", due_by: "2026-11-30T10:00:00Z" },
    { id: "o3", status: "picked_up", due_by: "2026-11-30T10:30:00Z" },
  ];
  state.shifts = board("afternoon");
  state.menu = [
    { id: "beef", name: "Beef Premium", unit: "kg", is_available: true },
    { id: "ribs", name: "Goat Ribs", unit: "kg", is_available: true },
    { id: "chicken", name: "Chicken", unit: "pc", is_available: true },
  ];
  state.levels = [
    { menu_item_id: "beef", qty: 0, low_at: 5, is_tracked: true },
    { menu_item_id: "ribs", qty: 3, low_at: 5, is_tracked: true },
    { menu_item_id: "chicken", qty: 40, low_at: 5, is_tracked: true },
  ];
  state.profiles = [
    { id: "11111111-aaaa", full_name: "Wairimu", role: "manager", phone: "0711000111", is_active: true, created_at: NOW },
  ];
  state.trail = { rows: [], more: false, total: 0, people: [], actions: [] };
  state.report = reportOf();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const show = () =>
  render(
    <MemoryRouter initialEntries={["/admin"]}>
      <AdminApp />
    </MemoryRouter>
  );

const tile = (name: string) => screen.findByRole("region", { name });

describe("admin overview", () => {
  it("shows open orders by stage and how many are late", async () => {
    show();
    const orders = within(await tile("Open orders"));
    expect(orders.getByText("3")).toBeTruthy();
    expect(orders.getByText("1 late")).toBeTruthy();
    const stage = (label: string) => orders.getByText(label).parentElement?.textContent;
    expect(stage("New")).toBe("1New");
    expect(stage("In the kitchen")).toBe("1In the kitchen");
    expect(stage("Ready")).toBe("0Ready");
    expect(stage("Rider assigned")).toBe("0Rider assigned");
    expect(stage("On the road")).toBe("1On the road");
  });

  it("asks only for orders that are still open", async () => {
    show();
    await tile("Open orders");
    const asked = state.asked.find((a) => a.what === "orders");
    expect(asked?.args.in).toEqual({
      column: "status",
      values: ["pending", "accepted", "preparing", "ready", "assigned", "picked_up"],
    });
  });

  it("shows today's money and what is still unpaid over the last 31 days", async () => {
    show();
    const money = within(await tile("Money in today"));
    expect(money.getByText("KSh 2,000")).toBeTruthy();
    expect(money.getByText(/Completed today: KSh 4,300\. Still open: KSh 950\./)).toBeTruthy();
    const unpaid = within(await tile("Not yet paid"));
    expect(unpaid.getByText("KSh 2,300")).toBeTruthy();
    expect(unpaid.getByText(/^1 order completed in the last 31 days without a payment recorded\.$/)).toBeTruthy();
    expect(state.asked.find((a) => a.what === "finance_report")?.args).toEqual({ p_from: "2026-10-31", p_to: "2026-11-30" });
  });

  it("says everything is paid when nothing is outstanding", async () => {
    state.report = reportOf({ totals: { outstanding_ksh: 0 }, unpaid: [] });
    show();
    const unpaid = within(await tile("Not yet paid"));
    expect(unpaid.getByText("KSh 0")).toBeTruthy();
    expect(unpaid.getByText("Every order completed in the last 31 days is paid.")).toBeTruthy();
  });

  it("shows who is rostered on the shift running now", async () => {
    show();
    const shift = within(await tile("On shift now"));
    expect(shift.getByText("Afternoon")).toBeTruthy();
    expect(shift.getByText("1 mgr · 2 kitchen · 1 rider")).toBeTruthy();
    expect(shift.queryByText(/Needs cover/)).toBeNull();
  });

  it("flags a shift with no manager or rider", async () => {
    state.shifts = board("afternoon", { m: 0, k: 1, r: 0 });
    show();
    const shift = within(await tile("On shift now"));
    expect(shift.getByText("Needs cover: no manager, no rider.")).toBeTruthy();
  });

  it("says the shop is closed when no shift is running", async () => {
    state.shifts = board(null);
    show();
    const shift = within(await tile("On shift now"));
    expect(shift.getByText("Closed")).toBeTruthy();
    expect(shift.getByText("No shift is running now.")).toBeTruthy();
  });

  it("names what is out of stock and what is low", async () => {
    show();
    const stock = within(await tile("Stock"));
    expect(stock.getByText("2")).toBeTruthy();
    expect(stock.getByText("2 items on sale need restocking.")).toBeTruthy();
    expect(stock.getByText("Out: Beef Premium")).toBeTruthy();
    expect(stock.getByText("Low: Goat Ribs (3 kg left)")).toBeTruthy();
  });

  it("does not show a reassuring zero when nothing was ever counted", async () => {
    state.levels = [];
    show();
    const stock = within(await tile("Stock"));
    expect(stock.getByText("—")).toBeTruthy();
    expect(stock.getByText("No stock take yet, so nothing can be flagged.")).toBeTruthy();
    expect(stock.queryByText("0")).toBeNull();
  });

  it("keeps the other tiles and the user list when the money report is refused", async () => {
    state.refuse = ["finance_report"];
    show();
    expect(within(await tile("Money in today")).getByText("Could not load.")).toBeTruthy();
    expect(within(await tile("Not yet paid")).getByText("Could not load.")).toBeTruthy();
    expect(within(await tile("Open orders")).getByText("3")).toBeTruthy();
    expect(within(await tile("Stock")).getByText("Out: Beef Premium")).toBeTruthy();
    expect(
      screen.getByText("Could not load money: finance_report refused. The rest of this page still works.")
    ).toBeTruthy();
    expect(await screen.findByText("Wairimu")).toBeTruthy();
  });

  it("still shows the overview when the user list cannot be read", async () => {
    state.refuse = ["profiles"];
    show();
    expect(within(await tile("Open orders")).getByText("3")).toBeTruthy();
    expect(await screen.findByText("profiles refused")).toBeTruthy();
  });

  it("updates by itself when the admin comes back to the window, without blanking", async () => {
    show();
    expect(within(await tile("Open orders")).getByText("3")).toBeTruthy();
    state.orders.push({ id: "o4", status: "ready", due_by: "2026-11-30T11:00:00Z" });
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Open orders" })).getByText("4")).toBeTruthy());
    expect(screen.getByText(/Updates by itself · last at 12:00/)).toBeTruthy();
  });

  it("keeps the last numbers and says so when a background check fails", async () => {
    show();
    expect(within(await tile("Open orders")).getByText("3")).toBeTruthy();
    state.refuse = ["orders"];
    fireEvent(window, new Event("focus"));
    expect(await screen.findByText(/Not updated since 12:00\. Check the connection\. Still trying\./)).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Open orders" })).getByText("3")).toBeTruthy();
    expect(screen.queryByText("Could not load.")).toBeNull();
  });

  it("changes nothing in the database", async () => {
    show();
    await tile("Stock");
    expect(state.asked.map((a) => a.what).sort()).toEqual(
      ["audit_trail", "finance_report", "menu_items", "orders", "profiles", "shift_board", "stock_levels"].sort()
    );
  });
});

describe("audit trail on the admin page", () => {
  const entry = (id: number, text: Row): Row => ({
    id, at: NOW, actor: { id: "me", name: "Owner", email: "owner@example.com", role: "admin" },
    object_type: "profiles", object_id: "11111111-aaaa", subject: "Wairimu", subject_role: "manager",
    subject_gone: false, rider_name: null, staff_name: null, ...text,
  });
  const trailOf = (rows: Row[]): Row => ({ rows, more: false, total: rows.length, people: [], actions: [] });
  const trail = () => screen.findByRole("region", { name: "Audit trail" });
  const trailAsks = () => state.asked.filter((a) => a.what === "audit_trail");

  it("is read through audit_trail(), never from the log table", async () => {
    state.trail = trailOf([entry(7, { action: "staff.password_reset", details: { role: "manager" } })]);
    show();
    expect(await within(await trail()).findByText("Reset the password of Wairimu.")).toBeTruthy();
    expect(state.asked.some((a) => a.what === "audit_logs")).toBe(false);
    expect(trailAsks()).toHaveLength(1);
  });

  it("shows a role change at once, in words", async () => {
    show();
    const select = await screen.findByDisplayValue("Manager");
    state.trail = trailOf([
      entry(8, { action: "profile.privilege_change", details: { old_role: "manager", new_role: "kitchen", old_active: true, new_active: true } }),
    ]);
    fireEvent.change(select, { target: { value: "kitchen" } });
    expect(await within(await trail()).findByText("Changed the role of Wairimu from Manager to Kitchen.")).toBeTruthy();
    expect(state.asked.find((a) => a.what === "staff_set_role")?.args).toEqual({ p_id: "11111111-aaaa", p_role: "kitchen" });
    expect(trailAsks()).toHaveLength(2);
  });

  it("stays on the page when the list of users cannot be loaded", async () => {
    state.refuse = ["profiles"];
    state.trail = trailOf([entry(7, { action: "staff.password_reset", details: { role: "manager" } })]);
    show();
    expect(await screen.findByText("profiles refused")).toBeTruthy();
    expect(await within(await trail()).findByText("Reset the password of Wairimu.")).toBeTruthy();
  });
});

describe("search over the user list", () => {
  const people = [
    { id: "a", full_name: "Wairimu Kamau", role: "manager" as const, phone: "0711000111", is_active: true },
    { id: "b", full_name: "Otieno", role: "kitchen" as const, phone: "0722000222", is_active: false },
    { id: "c", full_name: null, role: "assistant_manager" as const, phone: null, is_active: true },
  ];
  const ids = (q: string) => findUsers(people, q).map((p) => p.id);

  it("finds by name, phone, role as written for people, and status", () => {
    expect(ids("")).toEqual(["a", "b", "c"]);
    expect(ids("wairimu")).toEqual(["a"]);
    expect(ids("0722")).toEqual(["b"]);
    expect(ids("assistant manager")).toEqual(["c"]);
    expect(ids("manager")).toEqual(["a", "c"]);
    expect(ids("switched off")).toEqual(["b"]);
    expect(ids("KITCHEN off")).toEqual(["b"]);
    expect(ids("kitchen wairimu")).toEqual([]);
  });

  it("narrows the table as the admin types, and says how many are shown", async () => {
    state.profiles = [
      { id: "11111111-aaaa", full_name: "Wairimu", role: "manager", phone: "0711000111", is_active: true, created_at: NOW },
      { id: "22222222-bbbb", full_name: "Otieno", role: "kitchen", phone: "0722000222", is_active: true, created_at: NOW },
    ];
    show();
    const box = await screen.findByRole("searchbox", { name: "Search users" });
    expect(screen.getByText("2 users")).toBeTruthy();
    fireEvent.change(box, { target: { value: "otieno" } });
    expect(screen.getByText("1 of 2 users")).toBeTruthy();
    expect(screen.queryByText("Wairimu")).toBeNull();
    expect(screen.getByText("Otieno")).toBeTruthy();
    fireEvent.change(box, { target: { value: "nobody" } });
    expect(screen.getByText("No user matches “nobody”.")).toBeTruthy();
    fireEvent.change(box, { target: { value: "" } });
    expect(screen.getByText("Wairimu")).toBeTruthy();
  });
});

describe("admin shortcuts", () => {
  it("links every tile to the screen that deals with it", async () => {
    show();
    const href = async (name: string, link: string) =>
      within(await tile(name)).getByRole("link", { name: link }).getAttribute("href");
    expect(await href("Open orders", "See the orders")).toBe("/manager?tab=orders");
    expect(await href("Money in today", "See the money report")).toBe("/manager?tab=money");
    expect(await href("Not yet paid", "Record a payment")).toBe("/manager?tab=money");
    expect(await href("On shift now", "See the roster")).toBe("/manager?tab=staff");
    expect(await href("Stock", "See the inventory")).toBe("/manager?tab=inventory");
  });

  it("lists the working screens", async () => {
    show();
    const nav = within(await screen.findByRole("navigation", { name: "Working screens" }));
    expect(nav.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual([
      "/manager?tab=dispatch",
      "/manager?tab=orders",
      "/manager?tab=staff-order",
      "/manager?tab=inventory",
      "/manager?tab=money",
      "/manager?tab=staff",
      "/manager?tab=setup",
      "/kitchen",
      "/shop",
    ]);
  });

  it("only points at screens the admin is allowed to open", () => {
    for (const s of ADMIN_SHORTCUTS) {
      const area = guardedArea(s.to);
      // No guarded area means a public page, such as the shop.
      if (area) expect(canAccess("admin", ROUTE_ACCESS[area]), s.to).toBe(true);
    }
  });
});

describe("admin screens in the header", () => {
  const shell = (path: string) =>
    render(
      <MemoryRouter initialEntries={[path]}>
        <PortalShell kicker="k" title="t">
          <p>body</p>
        </PortalShell>
      </MemoryRouter>
    );

  it("gives the admin a way to each staff screen and back", () => {
    shell("/manager");
    const nav = within(screen.getByRole("navigation", { name: "Admin screens" }));
    expect(nav.getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Admin", "/admin"],
      ["Manager screen", "/manager"],
      ["Kitchen screen", "/kitchen"],
    ]);
    expect(nav.getByRole("link", { name: "Manager screen" }).getAttribute("aria-current")).toBe("page");
    expect(nav.getByRole("link", { name: "Admin" }).getAttribute("aria-current")).toBeNull();
  });

  it.each(["manager", "assistant_manager", "kitchen", "rider", "customer"])("shows no admin links to a %s", (role) => {
    state.role = role;
    shell("/manager");
    expect(screen.queryByRole("navigation", { name: "Admin screens" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Admin" })).toBeNull();
  });
});
