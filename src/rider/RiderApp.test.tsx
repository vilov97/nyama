// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

/**
 * The rider's page: the usual home page while nothing is assigned, the run
 * list as soon as the manager assigns a delivery, and back again when the
 * last run is finished.
 */
type Row = Record<string, unknown>;

const db = {
  runs: [] as Row[],
  fail: null as string | null,
  reads: 0,
  advanced: [] as Row[],
};

const client = {
  from() {
    const q: Row = {};
    q.select = () => q;
    q.order = () => q;
    q.then = (resolve: (v: unknown) => unknown) => {
      db.reads += 1;
      const result = db.fail ? { data: null, error: { message: db.fail } } : { data: db.runs, error: null };
      return Promise.resolve(result).then(resolve);
    };
    return q;
  },
  rpc: async (_fn: string, args: Row) => {
    db.advanced.push(args);
    if (args.p_next === "delivered") db.runs = db.runs.filter((r) => r.delivery_id !== args.p_delivery_id);
    else db.runs = db.runs.map((r) => (r.delivery_id === args.p_delivery_id ? { ...r, delivery_status: args.p_next } : r));
    return { data: null, error: null };
  },
};

vi.mock("../lib/supabase", () => ({ isSupabaseConfigured: true, getSupabase: () => client }));
vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({
    user: { id: "rider-1", email: "rider@example.com" },
    role: "rider",
    loading: false,
    roleError: null,
    signOutEverywhere: async () => undefined,
  }),
}));

import RiderApp, { RIDER_REFRESH_MS } from "./RiderApp";

const RUN: Row = {
  delivery_id: "d-1", order_id: "abcdef12-0000-0000-0000-000000000001", delivery_status: "assigned",
  created_at: "2026-11-30T08:00:00Z", receiver: "Wanjiru", receiver_phone: "+254712345678",
  drop_address: "Gate 4, Kwamaiko", drop_lat: -1.2, drop_lng: 36.9, drop_note: null, total_ksh: 1640,
  is_paid: false, cook_status: "ready", due_from: "2026-11-30T08:00:00Z", due_by: "2026-11-30T10:00:00Z",
  items: [{ name: "Beef Premium", qty: 2, unit: "kg" }],
};

beforeEach(() => {
  db.runs = [];
  db.fail = null;
  db.reads = 0;
  db.advanced = [];
  // The home page sections fade in with an IntersectionObserver; jsdom has none.
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const open = () =>
  render(
    <MemoryRouter initialEntries={["/ride"]}>
      <RiderApp />
    </MemoryRouter>
  );

const homeIsShown = () => screen.queryByRole("heading", { level: 1, name: /Fresh Meat/ }) !== null;

describe("rider with nothing assigned", () => {
  it("sees the usual home page, with a line saying why", async () => {
    open();
    await waitFor(() => expect(homeIsShown()).toBe(true));
    expect(db.reads).toBe(1);
    expect(screen.getByRole("status").textContent).toMatch(/No deliveries assigned to you yet/);
    expect(screen.queryByText(/Active runs/)).toBeNull();
    expect(screen.queryByText("My runs")).toBeNull();
  });

  it("is not offered an order button there: staff do not order from the shop", async () => {
    open();
    await waitFor(() => expect(homeIsShown()).toBe(true));
    expect(screen.queryByRole("link", { name: "Order Now" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Order in the shop" })).toBeNull();
    expect(screen.getByRole("link", { name: "See the menu" })).toBeTruthy();
  });

  it("turns into the run list when the manager assigns a delivery", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-30T06:00:00Z"));
    const timers = vi.spyOn(window, "setInterval");
    open();
    await waitFor(() => expect(homeIsShown()).toBe(true));

    // The page set itself a repeating check. Run it as the clock would.
    const tick = timers.mock.calls.find(([, ms]) => ms === RIDER_REFRESH_MS)?.[0] as (() => void) | undefined;
    expect(tick).toBeTypeOf("function");
    db.runs = [{ ...RUN }];
    await act(async () => {
      tick?.();
    });

    expect(db.reads).toBe(2);
    await waitFor(() => expect(screen.getByText("Wanjiru")).toBeTruthy());
    expect(screen.getByText("Active runs (1)")).toBeTruthy();
    expect(homeIsShown()).toBe(false);
  });

  it("also checks at once when the rider comes back to the page or taps Check now", async () => {
    open();
    await waitFor(() => expect(homeIsShown()).toBe(true));
    const before = db.reads;

    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(db.reads).toBe(before + 1));

    db.runs = [{ ...RUN }];
    fireEvent.click(screen.getByRole("button", { name: "Check now" }));
    await waitFor(() => expect(screen.getByText("Wanjiru")).toBeTruthy());
  });

  it("shows the error, not the home page, when the runs cannot be read", async () => {
    db.fail = "permission denied for view rider_runs";
    open();
    await screen.findByText("permission denied for view rider_runs");
    expect(homeIsShown()).toBe(false);
    expect(screen.getByText("My runs")).toBeTruthy();
  });
});

describe("rider with runs", () => {
  it("opens straight on the run list", async () => {
    db.runs = [{ ...RUN }];
    open();
    await waitFor(() => expect(screen.getByText("Wanjiru")).toBeTruthy());
    expect(screen.getByText("My runs")).toBeTruthy();
    expect(homeIsShown()).toBe(false);
  });

  it("keeps the list on screen through a failed background check", async () => {
    db.runs = [{ ...RUN }];
    open();
    await waitFor(() => expect(screen.getByText("Wanjiru")).toBeTruthy());
    const before = db.reads;

    db.fail = "network down";
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(db.reads).toBe(before + 1));
    expect(screen.getByText("Wanjiru")).toBeTruthy();
    expect(screen.queryByText("network down")).toBeNull();
  });

  it("goes back to the home page once the last run is delivered", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-30T08:30:00Z"));
    db.runs = [{ ...RUN, delivery_status: "picked_up" }];
    open();
    await waitFor(() => expect(screen.getByText("Wanjiru")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "Delivered" }));
    await waitFor(() => expect(homeIsShown()).toBe(true));
    expect(db.advanced).toEqual([{ p_delivery_id: "d-1", p_next: "delivered" }]);
  });
});
