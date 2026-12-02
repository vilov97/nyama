// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

// The real map needs Leaflet and tiles; it has its own test. This one says what it was asked to show.
const mapMounts = { count: 0 };
vi.mock("./RunMap", async () => {
  const { useEffect } = await import("react");
  return {
    default: ({ stops, selectedId }: { stops: Array<{ id: string; label: string; name: string }>; selectedId: string }) => {
      useEffect(() => {
        mapMounts.count += 1;
      }, []);
      return (
        <p data-testid="run-map">
          map for {selectedId}: {stops.map((s) => `${s.label} ${s.name}`).join(", ")}
        </p>
      );
    },
  };
});

import RiderApp, { RIDER_REFRESH_MS } from "./RiderApp";
import { installFakeAudio, removeFakeAudio, type FakeAudio } from "../lib/orderSound.testkit";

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
  mapMounts.count = 0;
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

describe("what a run card tells the rider", () => {
  const at = (iso: string) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(iso));
  };
  const card = async (name: string, n = 1) => within(await screen.findByRole("listitem", { name: `Delivery ${n}: ${name}` }));

  it("shows the name, the delivery status, unpaid with the amount, and the time", async () => {
    at("2026-11-30T09:00:00Z");
    db.runs = [{ ...RUN }];
    open();
    const c = await card("Wanjiru");
    expect(c.getByText("Wanjiru")).toBeTruthy();
    expect(c.getByText("Assigned")).toBeTruthy();
    expect(c.getByText("Ready to collect at the butchery")).toBeTruthy();
    expect(c.getByText("Unpaid \u00b7 collect KSh 1,640")).toBeTruthy();
    expect(c.getByText("Due by 13:00 \u00b7 1 h left")).toBeTruthy();
    expect(c.getByText("Gate 4, Kwamaiko")).toBeTruthy();
    expect(c.getByRole("button", { name: "Picked up" })).toBeTruthy();
  });

  it("says Paid for an order that is paid", async () => {
    at("2026-11-30T09:00:00Z");
    db.runs = [{ ...RUN, is_paid: true }];
    open();
    const c = await card("Wanjiru");
    expect(c.getByText("Paid")).toBeTruthy();
    expect(c.queryByText(/Unpaid/)).toBeNull();
  });

  it("says the kitchen is still preparing an order that is not ready", async () => {
    at("2026-11-30T09:00:00Z");
    db.runs = [{ ...RUN, cook_status: "preparing" }];
    open();
    expect((await card("Wanjiru")).getByText("The kitchen is still preparing it")).toBeTruthy();
  });

  it("says Picked up and on the way once the rider has it", async () => {
    at("2026-11-30T09:00:00Z");
    db.runs = [{ ...RUN, delivery_status: "picked_up" }];
    open();
    const c = await card("Wanjiru");
    expect(c.getByText("Picked up")).toBeTruthy();
    expect(c.getByText("On the way to the customer")).toBeTruthy();
    expect(c.getByRole("button", { name: "Delivered" })).toBeTruthy();
  });

  it("says an order for tomorrow is booked for a later day, with no Picked up button", async () => {
    at("2026-11-29T09:00:00Z");
    db.runs = [{ ...RUN }];
    open();
    const c = await card("Wanjiru");
    expect(c.getByText("Booked for a later day")).toBeTruthy();
    expect(c.queryByRole("button", { name: "Picked up" })).toBeNull();
    expect(screen.getByText("Active runs (0 today \u00b7 1 later)")).toBeTruthy();
  });

  it("says late when the time has passed", async () => {
    at("2026-11-30T10:30:00Z");
    db.runs = [{ ...RUN }];
    open();
    expect((await card("Wanjiru")).getByText("Late by 30 min")).toBeTruthy();
  });
});

describe("show map", () => {
  const OTIENO: Row = {
    ...RUN, delivery_id: "d-2", order_id: "bbbbbb12-0000-0000-0000-000000000002", receiver: "Otieno",
    drop_lat: -1.3, drop_lng: 36.8, due_by: "2026-11-30T11:00:00Z",
  };
  const maps = () => screen.queryAllByTestId("run-map").map((m) => m.textContent);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-30T09:00:00Z"));
  });

  it("is a button at the foot of each order, and no map is open until it is pressed", async () => {
    db.runs = [{ ...RUN }, { ...OTIENO }];
    open();
    await screen.findByText("Otieno");
    expect(screen.getByRole("button", { name: "Show map: Wanjiru" }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("button", { name: "Show map: Otieno" })).toBeTruthy();
    expect(maps()).toEqual([]);
  });

  it("opens the map on that customer, with the rider's other stops numbered as in the list", async () => {
    db.runs = [{ ...RUN }, { ...OTIENO }];
    open();
    await screen.findByText("Otieno");
    fireEvent.click(screen.getByRole("button", { name: "Show map: Otieno" }));
    expect(maps()).toEqual(["map for d-2: 1 Wanjiru, 2 Otieno"]);
    const second = within(screen.getByRole("listitem", { name: "Delivery 2: Otieno" }));
    expect(second.getByTestId("run-map")).toBeTruthy();
    expect(second.getByRole("button", { name: "Hide map: Otieno" }).getAttribute("aria-expanded")).toBe("true");
  });

  it("keeps one map open at a time, and closes it with Hide map", async () => {
    db.runs = [{ ...RUN }, { ...OTIENO }];
    open();
    await screen.findByText("Otieno");
    fireEvent.click(screen.getByRole("button", { name: "Show map: Otieno" }));
    fireEvent.click(screen.getByRole("button", { name: "Show map: Wanjiru" }));
    expect(maps()).toEqual(["map for d-1: 1 Wanjiru, 2 Otieno"]);
    fireEvent.click(screen.getByRole("button", { name: "Hide map: Wanjiru" }));
    expect(maps()).toEqual([]);
  });

  it("offers no map for an order without a pin, and says what to use instead", async () => {
    db.runs = [{ ...RUN, drop_lat: null, drop_lng: null }, { ...OTIENO }];
    open();
    await screen.findByText("Otieno");
    const first = within(screen.getByRole("listitem", { name: "Delivery 1: Wanjiru" }));
    expect(first.queryByRole("button", { name: /map/i })).toBeNull();
    expect(first.queryByRole("link", { name: "Navigate" })).toBeNull();
    expect(first.getByText("No pin on this order.")).toBeTruthy();
    expect(first.getByText("Use the address above, or call the customer.")).toBeTruthy();
    // The other order's map leaves it out but keeps the list numbers.
    fireEvent.click(screen.getByRole("button", { name: "Show map: Otieno" }));
    expect(maps()).toEqual(["map for d-2: 2 Otieno"]);
  });

  it("does not rebuild an open map when a background check finds nothing new", async () => {
    db.runs = [{ ...RUN }];
    open();
    await screen.findByText("Wanjiru");
    fireEvent.click(screen.getByRole("button", { name: "Show map: Wanjiru" }));
    expect(mapMounts.count).toBe(1);
    const before = db.reads;
    db.runs = [{ ...RUN }];
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(db.reads).toBe(before + 1));
    expect(mapMounts.count).toBe(1);
    expect(maps()).toHaveLength(1);
  });

  it("keeps the map open, and the list on screen, when the order is marked picked up", async () => {
    db.runs = [{ ...RUN }];
    open();
    await screen.findByText("Wanjiru");
    fireEvent.click(screen.getByRole("button", { name: "Show map: Wanjiru" }));
    fireEvent.click(screen.getByRole("button", { name: "Picked up" }));
    await screen.findByText("On the way to the customer");
    expect(db.advanced).toEqual([{ p_delivery_id: "d-1", p_next: "picked_up" }]);
    expect(mapMounts.count).toBe(1);
    expect(maps()).toHaveLength(1);
  });
});

describe("a delivery assigned while the rider is on the page", () => {
  const LATER: Row = {
    ...RUN, delivery_id: "d-2", order_id: "bbbbbb12-0000-0000-0000-000000000002", receiver: "Otieno",
    due_by: "2026-11-30T11:00:00Z",
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-30T09:00:00Z"));
  });

  it("checks every five seconds", () => {
    expect(RIDER_REFRESH_MS).toBe(5000);
  });

  it("appears on the next check, marked New, with a line saying so", async () => {
    db.runs = [{ ...RUN }];
    open();
    await screen.findByText("Wanjiru");
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText("New")).toBeNull();

    db.runs = [{ ...RUN }, { ...LATER }];
    fireEvent(window, new Event("focus"));
    expect((await screen.findByRole("status")).textContent).toContain("1 new delivery assigned to you.");
    const second = within(screen.getByRole("listitem", { name: "Delivery 2: Otieno" }));
    expect(second.getByText("New")).toBeTruthy();
    expect(within(screen.getByRole("listitem", { name: "Delivery 1: Wanjiru" })).queryByText("New")).toBeNull();
    expect(screen.getByText("Active runs (2)")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText("New")).toBeNull();
  });

  it("is marked New when it is the first one and the home page turns into the run list", async () => {
    open();
    await waitFor(() => expect(homeIsShown()).toBe(true));
    db.runs = [{ ...RUN }];
    fireEvent(window, new Event("focus"));
    await screen.findByText("Wanjiru");
    expect(screen.getByRole("status").textContent).toContain("1 new delivery assigned to you.");
  });

  it("does not call the runs already there New when the page opens", async () => {
    db.runs = [{ ...RUN }, { ...LATER }];
    open();
    await screen.findByText("Otieno");
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText("New")).toBeNull();
  });

  it("drops the New mark from an order once its map is opened", async () => {
    db.runs = [{ ...RUN }];
    open();
    await screen.findByText("Wanjiru");
    db.runs = [{ ...RUN }, { ...LATER }];
    fireEvent(window, new Event("focus"));
    await screen.findByText("New");
    fireEvent.click(screen.getByRole("button", { name: "Show map: Otieno" }));
    expect(screen.queryByText("New")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("a sound for a new delivery", () => {
  let audio: FakeAudio;
  const LATER: Row = {
    ...RUN, delivery_id: "d-2", order_id: "bbbbbb12-0000-0000-0000-000000000002", receiver: "Otieno",
    due_by: "2026-11-30T11:00:00Z",
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-30T09:00:00Z"));
    audio = installFakeAudio();
    audio.tapped = true;
    // installFakeAudio replaced the globals; the home page still needs this one.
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
    removeFakeAudio();
  });

  const check = async () => {
    fireEvent(window, new Event("focus"));
    await act(async () => undefined);
    await act(async () => undefined);
  };

  it("is silent about the runs already there when the page opens", async () => {
    db.runs = [{ ...RUN }, { ...LATER }];
    open();
    await screen.findByText("Otieno");
    await act(async () => undefined);
    expect(screen.getByRole("button", { name: "Sound on" })).toBeTruthy();
    expect(audio.rings()).toBe(0);
  });

  it("plays when the manager assigns another delivery, once", async () => {
    db.runs = [{ ...RUN }];
    open();
    await screen.findByText("Wanjiru");
    db.runs = [{ ...RUN }, { ...LATER }];
    await check();
    await screen.findByText("Otieno");
    expect(audio.rings()).toBe(1);
    expect(audio.buzzes).toBe(1);

    await check();
    expect(audio.rings()).toBe(1);
  });

  it("plays for the first delivery, when the home page turns into the run list", async () => {
    open();
    await waitFor(() => expect(homeIsShown()).toBe(true));
    await act(async () => undefined);
    expect(screen.getByRole("button", { name: "Sound on" })).toBeTruthy();

    db.runs = [{ ...RUN }];
    await check();
    await screen.findByText("Wanjiru");
    expect(audio.rings()).toBe(1);
    expect(screen.getByRole("button", { name: "Sound on" })).toBeTruthy();
  });

  it("is silent when a run is taken away or finished", async () => {
    db.runs = [{ ...RUN }, { ...LATER }];
    open();
    await screen.findByText("Otieno");
    db.runs = [{ ...RUN }];
    await check();
    await waitFor(() => expect(screen.queryByText("Otieno")).toBeNull());
    expect(audio.rings()).toBe(0);
  });

  it("is silent once it is turned off, and the delivery is still marked New", async () => {
    db.runs = [{ ...RUN }];
    open();
    await screen.findByText("Wanjiru");
    await act(async () => undefined);
    fireEvent.click(screen.getByRole("button", { name: "Sound on" }));
    expect(screen.getByRole("button", { name: "Sound off" })).toBeTruthy();

    db.runs = [{ ...RUN }, { ...LATER }];
    await check();
    expect((await screen.findByRole("status")).textContent).toContain("1 new delivery assigned to you.");
    expect(audio.rings()).toBe(0);
    expect(audio.buzzes).toBe(0);
  });

  it("asks for a tap after a reload, and plays for a delivery that comes after the tap", async () => {
    audio.tapped = false;
    db.runs = [{ ...RUN }];
    open();
    await screen.findByText("Wanjiru");
    expect(screen.getByRole("button", { name: "Sound: tap to turn on" })).toBeTruthy();

    fireEvent.pointerUp(document.body);
    await act(async () => undefined);
    expect(screen.getByRole("button", { name: "Sound on" })).toBeTruthy();
    expect(audio.rings()).toBe(0);

    db.runs = [{ ...RUN }, { ...LATER }];
    await check();
    expect(audio.rings()).toBe(1);
  });
});
