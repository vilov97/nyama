// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

type Row = Record<string, unknown>;

/**
 * Stand-in for the supabase-js query builder. It honours eq/in filters and
 * keeps inserts, updates and deletes, so assigning a rider on the board can be
 * checked by what ends up in the deliveries table.
 */
let tables: Record<string, Row[]> = {};
let failNextWrite: string | null = null;
let failNextRpc: string | null = null;
let rpcCalls: Array<{ name: string; args: Row }> = [];
/** How many times each table was read. */
let reads: Record<string, number> = {};
/** When true, nothing can be read: the connection is down. */
let offline = false;
/** How many times the map's pins were wiped and drawn again. */
let redraws = 0;

const SLOTS = [
  { slot_date: "2026-11-30", window_code: "w1500", shift_code: "afternoon", starts_at: "2026-11-30T12:00:00Z",
    ends_at: "2026-11-30T14:00:00Z", left_count: 4, available: true, reason: null },
  { slot_date: "2026-12-01", window_code: "w1000", shift_code: "morning", starts_at: "2026-12-01T07:00:00Z",
    ends_at: "2026-12-01T09:00:00Z", left_count: 0, available: false, reason: "full" },
  { slot_date: "2026-12-01", window_code: "w1300", shift_code: "afternoon", starts_at: "2026-12-01T10:00:00Z",
    ends_at: "2026-12-01T12:00:00Z", left_count: 6, available: true, reason: null },
];

/** The database functions the board calls, reduced to what the screen can observe. */
function runRpc(name: string, args: Row): unknown {
  if (name === "checkout_options") return { today: "2026-11-30", slots: { delivery: SLOTS, pickup: [] } };
  const order = (tables.orders ?? []).find((o) => o.id === args.p_order);
  if (!order) throw new Error("Order not found.");
  if (name === "order_return_to_kitchen") {
    const delivery = (tables.deliveries ?? []).find((d) => d.order_id === order.id);
    const wasPickedUp = delivery?.status === "picked_up";
    if (delivery) delivery.status = "assigned";
    Object.assign(order, { cook_status: "preparing", status: "preparing", kitchen_return_reason: args.p_reason });
    return { order_id: order.id, cook_status: "preparing", was_picked_up: wasPickedUp, rider_kept: !!delivery };
  }
  if (name === "order_set_paid") {
    Object.assign(order, { is_paid: args.p_paid, pay_method: args.p_paid ? args.p_method : null, pay_claim_ref: null });
    return { order_id: order.id, is_paid: args.p_paid };
  }
  if (name === "order_edit") {
    const p = args.p as Row;
    const was = order.total_ksh as number;
    const changed: string[] = [];
    const copy = (key: string, col: string, label: string) => {
      if (key in p) {
        order[col] = p[key] === "" ? null : p[key];
        changed.push(label);
      }
    };
    copy("receiver", "receiver", "receiver");
    copy("receiver_phone", "receiver_phone", "phone");
    copy("drop_address", "drop_address", "address");
    copy("drop_note", "drop_note", "rider note");
    copy("kitchen_note", "kitchen_note", "kitchen note");
    if ("drop_lat" in p) {
      Object.assign(order, { drop_lat: p.drop_lat, drop_lng: p.drop_lng });
      changed.push("pin");
    }
    if ("slot_date" in p) {
      const slot = SLOTS.find((s) => s.slot_date === p.slot_date && s.window_code === p.window_code)!;
      Object.assign(order, { due_from: slot.starts_at, due_by: slot.ends_at });
      changed.push("time");
    }
    let back = false;
    if ("items" in p) {
      const list = tables.order_items ?? (tables.order_items = []);
      (p.items as Row[]).forEach((it) => {
        if (it.id) {
          const line = list.find((l) => l.id === it.id)!;
          line.qty = it.qty;
        } else {
          const menu = (tables.menu_items ?? []).find((m) => m.id === it.menu_item_id)!;
          list.push({ id: `li-${list.length + 1}`, order_id: order.id, menu_item_id: menu.id, name_snapshot: menu.name,
            unit: menu.unit, qty: it.qty, unit_price_ksh: menu.price_ksh });
        }
      });
      tables.order_items = list.filter((l) => (l.qty as number) > 0);
      order.total_ksh =
        tables.order_items
          .filter((l) => l.order_id === order.id)
          .reduce((sum, l) => sum + (l.qty as number) * (l.unit_price_ksh as number), 0) +
        (order.delivery_fee_ksh as number);
      back = order.cook_status === "ready";
      if (back) Object.assign(order, { cook_status: "preparing", kitchen_return_reason: "The order was changed. Check the items." });
      changed.push("items");
    }
    return { order_id: order.id, changed, total_ksh: order.total_ksh, was_total_ksh: was, back_to_kitchen: back,
      kitchen_told: back, due_from: order.due_from, due_by: order.due_by };
  }
  throw new Error(`unexpected rpc ${name}`);
}

function makeClient() {
  return {
    rpc(name: string, args: Row = {}) {
      rpcCalls.push({ name, args });
      if (failNextRpc && name !== "checkout_options") {
        const message = failNextRpc;
        failNextRpc = null;
        return Promise.resolve({ data: null, error: { message } });
      }
      return Promise.resolve({ data: runRpc(name, args), error: null });
    },
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      let action: "select" | "insert" | "update" | "delete" = "select";
      let payload: Row = {};
      const q: Row = {};
      const matching = () => (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
      q.select = () => q;
      q.order = () => q;
      q.limit = () => q;
      q.eq = (col: string, val: unknown) => {
        filters.push((r) => r[col] === val);
        return q;
      };
      q.in = (col: string, vals: unknown[]) => {
        filters.push((r) => vals.includes(r[col]));
        return q;
      };
      q.insert = (row: Row) => {
        action = "insert";
        payload = row;
        return q;
      };
      q.update = (row: Row) => {
        action = "update";
        payload = row;
        return q;
      };
      q.delete = () => {
        action = "delete";
        return q;
      };
      q.then = (resolve: (v: unknown) => unknown) => {
        if (action !== "select" && failNextWrite) {
          const message = failNextWrite;
          failNextWrite = null;
          // The shape supabase-js returns: a plain object, not an Error.
          return Promise.resolve({ data: null, error: { message } }).then(resolve);
        }
        if (action === "insert") {
          const list = tables[table] ?? (tables[table] = []);
          list.push({ id: `new-${list.length + 1}`, ...payload });
        } else if (action === "update") {
          matching().forEach((r) => Object.assign(r, payload));
        } else if (action === "delete") {
          const gone = new Set(matching());
          tables[table] = (tables[table] ?? []).filter((r) => !gone.has(r));
        }
        if (action === "select") {
          reads[table] = (reads[table] ?? 0) + 1;
          if (offline) return Promise.resolve({ data: null, error: { message: "Failed to fetch" } }).then(resolve);
        }
        // Copies, as the real client gives: a later write must not change what a screen already read.
        const data = action === "select" ? matching().map((r) => ({ ...r })) : null;
        return Promise.resolve({ data, error: null }).then(resolve);
      };
      return q;
    },
  };
}

vi.mock("../lib/supabase", () => ({
  isSupabaseConfigured: true,
  getSupabase: () => makeClient(),
}));

/**
 * Stand-in for the map's address search: the test says what it finds. Reading
 * its answer (names, areas, positions) is covered in src/lib/geocode.test.ts.
 */
type FoundPlace = { id: string; title: string; detail: string; lat: number; lng: number; source: "map" | "used" };
let findPlaces: (query: string) => Promise<FoundPlace[]> = async () => [];
let placeSearches: string[] = [];
vi.mock("../lib/geocode", async (importOriginal) => {
  const real = await importOriginal<typeof import("../lib/geocode")>();
  return {
    ...real,
    GEOCODING_ON: true,
    searchPlaces: (query: string) => {
      placeSearches.push(query);
      return findPlaces(query);
    },
  };
});

const NOWROJEE: FoundPlace = {
  id: "address.14312679", title: "Pheroze Nowrojee Road", detail: "Kilimani, Westlands, Nairobi",
  lat: -1.2897466037336243, lng: 36.78305368870497, source: "map",
};
const PHEROZE_NJIRU: FoundPlace = {
  id: "place.3345913", title: "Pheroze", detail: "Mowlem, Njiru, Nairobi",
  lat: -1.2623660302808166, lng: 36.90540298819542, source: "map",
};

/**
 * Stand-in for Leaflet, so a pin can be tapped. It only remembers the markers
 * that are on the map and their click handlers.
 */
type FakeMarker = { title: string; click: () => void };
let pins: FakeMarker[] = [];
/** Tap handlers of the maps on screen, newest last: the edit dialog's pin map is opened after the board's. */
let mapTaps: Array<(e: { latlng: { lat: number; lng: number } }) => void> = [];
/** Every time a map was told to centre somewhere: where, and how close in. */
let mapViews: Array<{ at: [number, number]; zoom: number }> = [];

const fakeLeaflet = () => {
  const chain = () => {
    const o: Record<string, unknown> = {};
    o.addTo = () => o;
    o.bindTooltip = () => o;
    return o;
  };
  return {
    map: () => ({
      panTo: () => undefined,
      setView: (at: [number, number], zoom: number) => {
        mapViews.push({ at, zoom });
      },
      getZoom: () => 12,
      remove: () => undefined,
      invalidateSize: () => undefined,
      getBounds: () => ({ contains: () => true }),
      on: (_evt: string, fn: (e: { latlng: { lat: number; lng: number } }) => void) => {
        mapTaps.push(fn);
      },
    }),
    tileLayer: chain,
    polyline: chain,
    divIcon: (opts: unknown) => opts,
    layerGroup: () => {
      const group: Record<string, unknown> = {};
      group.addTo = () => group;
      group.clearLayers = () => {
        pins = [];
        redraws += 1;
      };
      return group;
    },
    marker: (_at: unknown, opts: { title: string }) => {
      const m: Record<string, unknown> = {};
      let handler: () => void = () => undefined;
      m.bindTooltip = () => m;
      m.remove = () => undefined;
      m.on = (_evt: string, fn: () => void) => {
        handler = fn;
        return m;
      };
      m.addTo = () => {
        pins.push({ title: opts.title, click: () => handler() });
        return m;
      };
      return m;
    },
  };
};

// Monday 30 Nov 2026, 12:00 in Nairobi.
const NOW = new Date("2026-11-30T09:00:00Z");

const order = (o: Row): Row => ({
  customer_id: "c1",
  status: "ready",
  total_ksh: 1000,
  is_paid: false,
  drop_note: null,
  drop_lat: -1.2664,
  drop_lng: 36.8031,
  route_id: "r2",
  receiver_phone: "+254712000000",
  created_at: "2026-11-29T10:00:00Z",
  fulfilment: "delivery",
  cook_status: "ready",
  delivery_status: "unassigned",
  drop_address: null,
  kitchen_note: null,
  delivery_fee_ksh: 200,
  kitchen_return_reason: null,
  ...o,
});

const seed = (): Record<string, Row[]> => ({
  orders: [
    order({ id: "o1", receiver: "Njoroge", status: "assigned", is_paid: true, drop_note: "Gate 2",
      drop_lat: -1.3191, drop_lng: 36.7073, route_id: "r1", drop_address: "Karen Rd 1",
      delivery_status: "assigned", due_from: "2026-11-30T09:30:00Z", due_by: "2026-11-30T11:00:00Z" }),
    order({ id: "o2", receiver: "Wanjiru", total_ksh: 950, cook_status: "preparing", drop_address: "Westlands Rd 2",
      due_from: "2026-11-30T07:00:00Z", due_by: "2026-11-30T08:30:00Z" }),
    // A counter pickup: must never reach the dispatch board.
    order({ id: "o3", receiver: "Pickup Otieno", fulfilment: "pickup", drop_lat: null, drop_lng: null,
      route_id: null, due_from: "2026-11-30T09:05:00Z", due_by: "2026-11-30T09:50:00Z" }),
    // Booked for tomorrow: planned today, delivered tomorrow.
    order({ id: "o4", receiver: "Achieng", status: "pending", cook_status: "pending", total_ksh: 2500,
      drop_address: "Parklands Ave 9", due_from: "2026-12-01T07:00:00Z", due_by: "2026-12-01T09:00:00Z" }),
    order({ id: "o5", receiver: "Mwangi", status: "pending", cook_status: "pending", total_ksh: 1200,
      drop_lat: null, drop_lng: null, route_id: null, drop_address: "Ngong Rd 14",
      due_from: "2026-12-01T10:00:00Z", due_by: "2026-12-01T12:00:00Z" }),
  ],
  routes: [
    { id: "r1", name: "Karen / Langata", color: "#e11d48" },
    { id: "r2", name: "Westlands / Parklands", color: "#2563eb" },
  ],
  deliveries: [{ id: "dl1", order_id: "o1", rider_id: "d1", status: "assigned" }],
  order_items: [
    { id: "li1", order_id: "o1", menu_item_id: "m2", name_snapshot: "Beef Premium", unit: "kg", qty: 1, unit_price_ksh: 800 },
    { id: "li2", order_id: "o2", menu_item_id: "m1", name_snapshot: "Goat Choma Cut", unit: "kg", qty: 1, unit_price_ksh: 750 },
  ],
  menu_items: [
    { id: "m1", name: "Goat Choma Cut", price_ksh: 750, unit: "kg", is_available: true, sort_order: 1 },
    { id: "m2", name: "Beef Premium", price_ksh: 800, unit: "kg", is_available: true, sort_order: 2 },
    { id: "m3", name: "Chicken Whole", price_ksh: 600, unit: "each", is_available: true, sort_order: 3 },
    // Off the menu: cannot be added to an order.
    { id: "m4", name: "Pork Ribs", price_ksh: 900, unit: "kg", is_available: false, sort_order: 4 },
  ],
  profiles: [
    { id: "c1", full_name: "Jane Wanjiku", phone: "+254700000000", drop_address: "Karen, Hardy Shops" },
    { id: "d1", full_name: "Kimani", phone: "0711000111", role: "rider", is_active: true, max_stops: 5 },
    { id: "d2", full_name: "Atieno", phone: "0722000222", role: "rider", is_active: true, max_stops: 1 },
    // Switched off: must not be offered a delivery.
    { id: "d3", full_name: "Old Rider", phone: null, role: "rider", is_active: false, max_stops: 5 },
  ],
});

import DispatchBoard from "./DispatchBoard";
import { AUTO_REFRESH_MS } from "../lib/autoRefresh";
import { shopTime } from "../lib/checkout";
import { installFakeAudio, removeFakeAudio, type FakeAudio } from "../lib/orderSound.testkit";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  tables = seed();
  failNextWrite = null;
  failNextRpc = null;
  rpcCalls = [];
  reads = {};
  offline = false;
  redraws = 0;
  mapTaps = [];
  mapViews = [];
  pins = [];
  findPlaces = async () => [];
  placeSearches = [];
  (window as unknown as { L: unknown }).L = fakeLeaflet();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const renderBoard = async () => {
  render(
    <MemoryRouter>
      <DispatchBoard />
    </MemoryRouter>
  );
  await screen.findByRole("combobox", { name: "Rider for Wanjiru" });
};

const tab = (name: RegExp) => screen.getByRole("tab", { name });
const showTomorrow = async () => {
  fireEvent.click(tab(/^Tomorrow/));
  await screen.findByRole("combobox", { name: "Rider for Achieng" });
};
const deliveries = () => tables.deliveries ?? [];
const tapPin = async (title: string) => {
  await waitFor(() => expect(pins.some((p) => p.title === title)).toBe(true));
  await act(async () => {
    pins.find((p) => p.title === title)?.click();
  });
};

const search = (text: string) =>
  fireEvent.change(screen.getByRole("searchbox", { name: "Search customers and riders" }), { target: { value: text } });
const riderBox = (customer: string) => screen.queryByRole("combobox", { name: `Rider for ${customer}` });
const calls = (name: string) => rpcCalls.filter((c) => c.name === name);
const openEdit = async (customer: string) => {
  fireEvent.click(screen.getByRole("button", { name: `Edit order for ${customer}` }));
  const dialog = screen.getByRole("dialog", { name: `Edit order for ${customer}` });
  await within(dialog).findByLabelText("Receiver");
  return dialog;
};
const saveBtn = (dialog: HTMLElement) =>
  within(dialog).getByRole("button", { name: /Save changes|No changes yet|Saving/ }) as HTMLButtonElement;

describe("DispatchBoard: what it shows", () => {
  it("states that it is not live tracking", async () => {
    await renderBoard();
    expect(screen.getAllByText(/No live tracking/i).length).toBeGreaterThan(0);
  });

  it("lists every direction in the legend", async () => {
    await renderBoard();
    expect(screen.getAllByText("Karen / Langata").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Westlands / Parklands").length).toBeGreaterThan(0);
  });

  it("lists every delivery customer of the day, with or without a rider", async () => {
    await renderBoard();
    expect((screen.getByRole("combobox", { name: "Rider for Njoroge" }) as HTMLSelectElement).value).toBe("d1");
    expect((screen.getByRole("combobox", { name: "Rider for Wanjiru" }) as HTMLSelectElement).value).toBe("");
    expect(screen.getByRole("button", { name: "Unassigned · 1" })).toBeTruthy();
  });

  it("can narrow the list to customers who still need a rider", async () => {
    await renderBoard();
    fireEvent.click(screen.getByRole("button", { name: "Unassigned · 1" }));
    expect(screen.queryByRole("combobox", { name: "Rider for Njoroge" })).toBeNull();
    expect(screen.getByRole("combobox", { name: "Rider for Wanjiru" })).toBeTruthy();
  });

  it("shows the kitchen's progress and the deadline", async () => {
    await renderBoard();
    expect(screen.getByText("Cooking")).toBeTruthy();
    expect(screen.getByText(/^Late by/)).toBeTruthy();
  });

  it("never lists a counter pickup: it needs no rider", async () => {
    await renderBoard();
    expect(screen.queryByText("Pickup Otieno")).toBeNull();
    fireEvent.click(tab(/^Tomorrow/));
    expect(screen.queryByText("Pickup Otieno")).toBeNull();
  });

  it("offers only riders who are switched on", async () => {
    await renderBoard();
    const options = within(screen.getByRole("combobox", { name: "Rider for Wanjiru" }))
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(options).toEqual(["No rider yet", "Kimani (1/5)", "Atieno (0/1)"]);
  });
});

describe("DispatchBoard: planning tomorrow today", () => {
  it("opens on today and counts each day's deliveries on the tabs", async () => {
    await renderBoard();
    expect(tab(/^Today/).getAttribute("aria-selected")).toBe("true");
    expect(tab(/^Today/).textContent).toBe("Today2");
    expect(tab(/^Tomorrow/).textContent).toBe("Tomorrow2");
  });

  it("keeps tomorrow's orders off today's list and shows them under Tomorrow", async () => {
    await renderBoard();
    expect(screen.queryByText("Achieng")).toBeNull();
    await showTomorrow();
    expect(screen.getByRole("combobox", { name: "Rider for Mwangi" })).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Rider for Wanjiru" })).toBeNull();
  });

  it("assigns tomorrow's order today, straight from the customers list", async () => {
    await renderBoard();
    await showTomorrow();
    fireEvent.change(screen.getByRole("combobox", { name: "Rider for Achieng" }), { target: { value: "d1" } });

    await waitFor(() =>
      expect(deliveries()).toContainEqual(
        expect.objectContaining({ order_id: "o4", rider_id: "d1", status: "assigned" })
      )
    );
    // Still on tomorrow, and the rider now appears in tomorrow's list.
    await waitFor(() =>
      expect((screen.getByRole("combobox", { name: "Rider for Achieng" }) as HTMLSelectElement).value).toBe("d1")
    );
    expect(tab(/^Tomorrow/).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("Riders going out · Tomorrow · 1")).toBeTruthy();
  });

  it("counts a rider's load per day: today's stop does not fill tomorrow", async () => {
    await renderBoard();
    await showTomorrow();
    const options = within(screen.getByRole("combobox", { name: "Rider for Achieng" }))
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(options).toEqual(["No rider yet", "Kimani (0/5)", "Atieno (0/1)"]);
  });
});

describe("DispatchBoard: assigning from a pin", () => {
  it("puts a pin on the map for each customer with a location, for the chosen day only", async () => {
    await renderBoard();
    await waitFor(() => expect(pins.map((p) => p.title)).toContain("Wanjiru"));
    expect(pins.map((p) => p.title)).toContain("Njoroge");
    expect(pins.map((p) => p.title)).not.toContain("Achieng");

    await showTomorrow();
    await waitFor(() => expect(pins.map((p) => p.title)).toContain("Achieng"));
    expect(pins.map((p) => p.title)).not.toContain("Wanjiru");
    // Mwangi gave no pin: he is assigned from the list instead.
    expect(pins.map((p) => p.title)).not.toContain("Mwangi");
  });

  it("opens the customer on a pin tap and assigns with one more tap on a rider", async () => {
    await renderBoard();
    await tapPin("Wanjiru");

    const sheet = screen.getByRole("dialog", { name: "Assign Wanjiru" });
    expect(within(sheet).getByText(/Westlands Rd 2/)).toBeTruthy();
    expect(within(sheet).getByText(/KSh 950 to collect/)).toBeTruthy();

    fireEvent.click(within(sheet).getByRole("button", { name: /^Kimani/ }));

    await waitFor(() =>
      expect(deliveries()).toContainEqual(
        expect.objectContaining({ order_id: "o2", rider_id: "d1", status: "assigned" })
      )
    );
    // The sheet closes so the next pin can be tapped.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("button", { name: "Unassigned · 0" })).toBeTruthy();
  });

  it("moves a delivery to another rider instead of creating a second one", async () => {
    await renderBoard();
    await tapPin("Njoroge");
    const sheet = screen.getByRole("dialog", { name: "Assign Njoroge" });
    // The current rider is marked and cannot be tapped again.
    expect((within(sheet).getByRole("button", { name: /^Kimani/ }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(within(sheet).getByRole("button", { name: /^Atieno/ }));

    await waitFor(() => expect(deliveries()[0]).toMatchObject({ id: "dl1", order_id: "o1", rider_id: "d2" }));
    expect(deliveries()).toHaveLength(1);
  });

  it("takes a delivery off a run", async () => {
    await renderBoard();
    await tapPin("Njoroge");
    fireEvent.click(screen.getByRole("button", { name: "Remove this order" }));
    await waitFor(() => expect(deliveries()).toHaveLength(0));
    await waitFor(() => expect(screen.getByRole("button", { name: "Unassigned · 2" })).toBeTruthy());
  });

  it("asks before overloading a rider, and assigns nothing when the manager says no", async () => {
    tables.deliveries?.push({ id: "dl2", order_id: "o2", rider_id: "d2", status: "assigned" });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await renderBoard();
    await tapPin("Njoroge");

    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /^Atieno/ }));

    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(String(confirm.mock.calls[0]?.[0])).toContain("Atieno already has 1 of 1 stops today");
    expect(deliveries().find((d) => d.id === "dl1")?.rider_id).toBe("d1");
  });

  it("shows the database's reason when an assignment is refused", async () => {
    await renderBoard();
    failNextWrite = "this order was cancelled";
    fireEvent.change(screen.getByRole("combobox", { name: "Rider for Wanjiru" }), { target: { value: "d1" } });
    expect(await screen.findByText("this order was cancelled")).toBeTruthy();
    expect(deliveries()).toHaveLength(1);
  });
});

describe("DispatchBoard: riders going out", () => {
  it("lists each rider with deliveries on the chosen day, their stops and times", async () => {
    await renderBoard();
    expect(screen.getByText("Riders going out · Today · 1")).toBeTruthy();
    expect(screen.getAllByText(/1 of 5/).length).toBeGreaterThan(0);
    // 09:30–11:00 UTC is 12:30–14:00 in Nairobi.
    expect(screen.getByText("12:30–14:00")).toBeTruthy();
    expect(screen.getByText(/Free today:/).parentElement?.textContent).toBe("Free today: Atieno");
  });

  it("shows nobody going out tomorrow until someone is assigned", async () => {
    await renderBoard();
    await showTomorrow();
    expect(screen.getByText("Riders going out · Tomorrow · 0")).toBeTruthy();
    expect(screen.getByText("No rider has a delivery tomorrow yet.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Copy list" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("gives the list as text to send to riders when the clipboard is not available", async () => {
    tables.deliveries?.push(
      { id: "dl4", order_id: "o4", rider_id: "d1", status: "assigned" },
      { id: "dl5", order_id: "o5", rider_id: "d2", status: "assigned" }
    );
    await renderBoard();
    await showTomorrow();
    expect(screen.getByText("Riders going out · Tomorrow · 2")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Copy list" }));
    const text = ((await screen.findByLabelText("Rider list as text")) as HTMLTextAreaElement).value;

    expect(text.split("\n")).toEqual([
      "Deliveries · Tomorrow",
      "",
      "Kimani (0711000111) · 1 stop",
      "1. 10:00–12:00 Achieng, Parklands Ave 9, +254712000000 · collect KSh 2,500",
      "",
      "Atieno (0722000222) · 1 stop",
      "1. 13:00–15:00 Mwangi, Ngong Rd 14, +254712000000 · collect KSh 1,200",
    ]);
  });
});

describe("DispatchBoard: search", () => {
  it("finds a customer by part of the name and puts the list back when cleared", async () => {
    await renderBoard();
    search("wanjir");
    expect(riderBox("Wanjiru")).toBeTruthy();
    expect(riderBox("Njoroge")).toBeNull();
    expect(screen.getByText("1 of 2 deliveries today match.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(riderBox("Njoroge")).toBeTruthy();
    expect(riderBox("Wanjiru")).toBeTruthy();
  });

  it("finds the customers a rider is carrying, and that rider's run, by the rider's name", async () => {
    tables.deliveries?.push({ id: "dl2", order_id: "o2", rider_id: "d2", status: "assigned" });
    await renderBoard();
    expect(screen.getByText(/Riders going out · Today · 2$/)).toBeTruthy();

    search("kimani");
    // Njoroge is on Kimani's run; Wanjiru is with Atieno.
    expect(riderBox("Njoroge")).toBeTruthy();
    expect(riderBox("Wanjiru")).toBeNull();
    expect(screen.getByText(/Riders going out · Today · 1 of 2/)).toBeTruthy();
    expect(screen.queryByText("0722000222")).toBeNull();
    expect(screen.getByText("0711000111")).toBeTruthy();
  });

  it("finds a rider with nothing to carry among the free riders", async () => {
    await renderBoard();
    search("atieno");
    expect(riderBox("Njoroge")).toBeNull();
    expect(screen.getByText(/No rider going out today matches/)).toBeTruthy();
    expect(screen.getByText(/Free today:/).parentElement?.textContent).toContain("Atieno");
  });

  it("finds a customer by phone number however it is typed", async () => {
    tables.orders!.find((o) => o.id === "o2")!.receiver_phone = "+254733555111";
    await renderBoard();
    search("0733 555");
    expect(riderBox("Wanjiru")).toBeTruthy();
    expect(riderBox("Njoroge")).toBeNull();
  });

  it("finds an order by the account that placed it, when someone else receives it", async () => {
    // Both of today's orders were placed from Jane Wanjiku's account.
    await renderBoard();
    search("jane");
    expect(riderBox("Njoroge")).toBeTruthy();
    expect(riderBox("Wanjiru")).toBeTruthy();
    search("nobody");
    expect(riderBox("Njoroge")).toBeNull();
  });

  it("finds a customer by address", async () => {
    await renderBoard();
    search("karen");
    expect(riderBox("Njoroge")).toBeTruthy();
    expect(riderBox("Wanjiru")).toBeNull();
  });

  it("says when the match is on another day and goes there in one tap", async () => {
    await renderBoard();
    search("achieng");
    expect(screen.getByText("Nothing today matches “achieng”.")).toBeTruthy();
    expect(riderBox("Wanjiru")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Tomorrow: 1 more" }));
    expect(await screen.findByRole("combobox", { name: "Rider for Achieng" })).toBeTruthy();
    // The search stays on, so tomorrow's other customer is still out of the way.
    expect(riderBox("Mwangi")).toBeNull();
  });

  it("still narrows to unassigned customers while searching", async () => {
    await renderBoard();
    fireEvent.click(screen.getByRole("button", { name: "Unassigned · 1" }));
    search("njoroge");
    expect(riderBox("Njoroge")).toBeNull();
    expect(screen.getByText(/No customer or rider today matches/)).toBeTruthy();
  });
});

describe("DispatchBoard: editing an order", () => {
  it("opens the order with what it holds now and saves nothing until something changes", async () => {
    await renderBoard();
    const dialog = await openEdit("Wanjiru");

    expect((within(dialog).getByLabelText("Receiver") as HTMLInputElement).value).toBe("Wanjiru");
    expect((within(dialog).getByLabelText("Phone") as HTMLInputElement).value).toBe("+254712000000");
    expect((within(dialog).getByLabelText("Address") as HTMLInputElement).value).toBe("Westlands Rd 2");
    expect(within(dialog).getByText("Goat Choma Cut")).toBeTruthy();
    expect(saveBtn(dialog).disabled).toBe(true);
    expect(saveBtn(dialog).textContent).toBe("No changes yet");
  });

  it("saves a new address and receiver, sending only what changed", async () => {
    await renderBoard();
    const dialog = await openEdit("Wanjiru");
    fireEvent.change(within(dialog).getByLabelText("Address"), { target: { value: "Gate B, Ngong Rd" } });
    fireEvent.change(within(dialog).getByLabelText("Note for the rider"), { target: { value: "Call at the gate" } });
    fireEvent.click(saveBtn(dialog));

    await waitFor(() => expect(calls("order_edit")).toHaveLength(1));
    expect(calls("order_edit")[0]?.args).toEqual({
      p_order: "o2",
      p: { drop_address: "Gate B, Ngong Rd", drop_note: "Call at the gate" },
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("Saved Wanjiru's order: address, rider note.")).toBeTruthy();
    expect(await screen.findByText("Gate B, Ngong Rd")).toBeTruthy();
  });

  it("changes the items: more of one, another added, and shows the new total before saving", async () => {
    await renderBoard();
    const dialog = await openEdit("Wanjiru");
    expect(within(dialog).getByText("KSh 950", { selector: "span.font-bold" })).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: "Add one Goat Choma Cut" }));
    fireEvent.change(within(dialog).getByLabelText("Add an item"), { target: { value: "m3" } });
    // 2 x 750 + 600 + 200 delivery
    expect(within(dialog).getByText("KSh 2,300", { selector: "span.font-bold" })).toBeTruthy();
    expect(within(dialog).getByText(/was KSh 950/)).toBeTruthy();

    fireEvent.click(saveBtn(dialog));
    await waitFor(() => expect(calls("order_edit")).toHaveLength(1));
    expect(calls("order_edit")[0]?.args).toEqual({
      p_order: "o2",
      p: { items: [{ id: "li2", qty: 2 }, { menu_item_id: "m3", qty: 1 }] },
    });
    expect(
      await screen.findByText("Saved Wanjiru's order: items. New total KSh 2,300 (was KSh 950).")
    ).toBeTruthy();
  });

  it("offers only what is on the menu, and not what the order already has", async () => {
    await renderBoard();
    const dialog = await openEdit("Wanjiru");
    const options = Array.from((within(dialog).getByLabelText("Add an item") as HTMLSelectElement).options).map(
      (o) => o.textContent
    );
    expect(options).toEqual(["Add an item…", "Beef Premium · KSh 800", "Chicken Whole · KSh 600"]);
  });

  it("will not save an order with every item removed", async () => {
    await renderBoard();
    const dialog = await openEdit("Wanjiru");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove one Goat Choma Cut" }));
    expect(within(dialog).getByText(/will be removed/)).toBeTruthy();
    fireEvent.click(saveBtn(dialog));
    expect(await within(dialog).findByText("An order needs at least one item.")).toBeTruthy();
    expect(calls("order_edit")).toHaveLength(0);
  });

  it("refuses a phone number that is not Kenyan before asking the database", async () => {
    await renderBoard();
    const dialog = await openEdit("Wanjiru");
    fireEvent.change(within(dialog).getByLabelText("Phone"), { target: { value: "12345" } });
    fireEvent.click(saveBtn(dialog));
    expect(await within(dialog).findByText(/Enter a Kenyan mobile number/)).toBeTruthy();
    expect(calls("order_edit")).toHaveLength(0);
  });

  it("keeps the total of a paid order: the items cannot make it cost more", async () => {
    await renderBoard();
    const dialog = await openEdit("Njoroge");
    expect(within(dialog).getByText(/This order is paid, so the total has to stay KSh 1,000/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Add one Beef Premium" }));
    fireEvent.click(saveBtn(dialog));
    expect((await within(dialog).findByRole("alert")).textContent).toMatch(
      /This order is paid \(KSh 1,000\)\. Keep the total the same/
    );
    expect(calls("order_edit")).toHaveLength(0);
  });

  it("moves the delivery to another time slot, offering only open ones", async () => {
    await renderBoard();
    const dialog = await openEdit("Wanjiru");
    const when = within(dialog).getByLabelText("Delivery time") as HTMLSelectElement;
    expect(Array.from(when.options).map((o) => o.textContent)).toEqual([
      "Keep Today 10:00 – 11:30",
      "Today 15:00 – 17:00",
      "Tomorrow 13:00 – 15:00",
    ]);
    fireEvent.change(when, { target: { value: "2026-12-01|w1300" } });
    fireEvent.click(saveBtn(dialog));

    await waitFor(() => expect(calls("order_edit")).toHaveLength(1));
    expect(calls("order_edit")[0]?.args).toEqual({ p_order: "o2", p: { slot_date: "2026-12-01", window_code: "w1300" } });
    // It left today's list and is under Tomorrow now.
    await waitFor(() => expect(riderBox("Wanjiru")).toBeNull());
    expect(tab(/^Tomorrow/).textContent).toContain("3");
  });

  it("moves the pin with a tap on the map", async () => {
    await renderBoard();
    const dialog = await openEdit("Wanjiru");
    fireEvent.click(within(dialog).getByRole("button", { name: "Move the pin" }));
    await waitFor(() => expect(mapTaps.length).toBe(1));
    await act(async () => {
      mapTaps[mapTaps.length - 1]!({ latlng: { lat: -1.3, lng: 36.78 } });
    });
    fireEvent.click(saveBtn(dialog));

    await waitFor(() => expect(calls("order_edit")).toHaveLength(1));
    expect(calls("order_edit")[0]?.args).toEqual({ p_order: "o2", p: { drop_lat: -1.3, drop_lng: 36.78 } });
    expect(await screen.findByText("Saved Wanjiru's order: pin.")).toBeTruthy();
  });

  it("adds a pin to an order that had none, so it appears on the map", async () => {
    await renderBoard();
    await showTomorrow();
    const dialog = await openEdit("Mwangi");
    expect(within(dialog).getByText("No pin on the map yet.")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Add a pin" }));
    await waitFor(() => expect(mapTaps.length).toBe(1));
    await act(async () => {
      mapTaps[0]!({ latlng: { lat: -1.3, lng: 36.76 } });
    });
    fireEvent.click(saveBtn(dialog));
    await waitFor(() => expect(pins.map((p) => p.title)).toContain("Mwangi"));
  });

  it("fixes the time and the items once the rider has picked the order up", async () => {
    Object.assign(tables.orders!.find((o) => o.id === "o1")!, { status: "picked_up", delivery_status: "picked_up" });
    tables.deliveries![0]!.status = "picked_up";
    await renderBoard();
    const dialog = await openEdit("Njoroge");
    expect(within(dialog).getByText(/The rider already has this order/)).toBeTruthy();
    expect((within(dialog).getByLabelText("Delivery time") as HTMLSelectElement).disabled).toBe(true);
    expect(within(dialog).queryByRole("button", { name: "Add one Beef Premium" })).toBeNull();
    expect(within(dialog).queryByLabelText("Add an item")).toBeNull();

    // The address can still be corrected for the rider on the road.
    fireEvent.change(within(dialog).getByLabelText("Address"), { target: { value: "Karen Rd 11" } });
    fireEvent.click(saveBtn(dialog));
    await waitFor(() => expect(calls("order_edit")[0]?.args).toEqual({ p_order: "o1", p: { drop_address: "Karen Rd 11" } }));
  });

  it("says a ready order went back to the kitchen when its items change", async () => {
    Object.assign(tables.orders!.find((o) => o.id === "o2")!, { cook_status: "ready" });
    await renderBoard();
    const dialog = await openEdit("Wanjiru");
    expect(within(dialog).getByText(/If you change the items it goes back to the kitchen/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Add one Goat Choma Cut" }));
    fireEvent.click(saveBtn(dialog));
    expect(await screen.findByText(/It was ready, so it went back to the kitchen\.$/)).toBeTruthy();
    expect(await screen.findByText("Sent back")).toBeTruthy();
  });

  it("shows the database's reason and keeps the form open when the save is refused", async () => {
    await renderBoard();
    const dialog = await openEdit("Wanjiru");
    fireEvent.change(within(dialog).getByLabelText("Receiver"), { target: { value: "Mary Wambui" } });
    failNextRpc = "This order is closed and cannot be changed.";
    fireEvent.click(saveBtn(dialog));

    expect(await within(dialog).findByText("This order is closed and cannot be changed.")).toBeTruthy();
    expect((within(dialog).getByLabelText("Receiver") as HTMLInputElement).value).toBe("Mary Wambui");
    expect(saveBtn(dialog).disabled).toBe(false);
  });

  it("closes without saving on Cancel", async () => {
    await renderBoard();
    const dialog = await openEdit("Wanjiru");
    fireEvent.change(within(dialog).getByLabelText("Receiver"), { target: { value: "Mary Wambui" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls("order_edit")).toHaveLength(0);
    expect(riderBox("Wanjiru")).toBeTruthy();
  });

  it("can be opened from a tapped pin as well", async () => {
    await renderBoard();
    await tapPin("Wanjiru");
    fireEvent.click(within(screen.getByRole("dialog", { name: "Assign Wanjiru" })).getByRole("button", { name: "Edit order" }));
    expect(await within(screen.getByRole("dialog", { name: "Edit order for Wanjiru" })).findByLabelText("Receiver")).toBeTruthy();
  });
});

describe("DispatchBoard: suggesting an address while editing", () => {
  const addressBox = (dialog: HTMLElement) => within(dialog).getByLabelText("Address") as HTMLInputElement;
  /** What a manager does: click into the box, then type. */
  const typeAddress = (dialog: HTMLElement, text: string) => {
    fireEvent.focus(addressBox(dialog));
    fireEvent.change(addressBox(dialog), { target: { value: text } });
  };
  /** The suggestion list only: the dialog's drop-downs have options of their own. */
  const suggestions = (dialog: HTMLElement) => {
    const list = within(dialog).queryByRole("listbox", { name: "Suggested addresses" });
    return list ? within(list).queryAllByRole("option").map((o) => o.textContent) : [];
  };

  it("suggests places for what is typed, nearest details and distance shown", async () => {
    findPlaces = async () => [NOWROJEE, PHEROZE_NJIRU];
    await renderBoard();
    const dialog = await openEdit("Wanjiru");
    typeAddress(dialog, "Pheroze");

    await within(dialog).findByRole("option", { name: /Pheroze Nowrojee Road/ });
    expect(placeSearches).toEqual(["Pheroze"]);
    expect(suggestions(dialog)).toEqual([
      "Pheroze Nowrojee RoadKilimani, Westlands, Nairobi · 4.3 km from the butchery",
      "PherozeMowlem, Njiru, Nairobi · 9.9 km from the butchery",
    ]);
  });

  it("writes the picked address in, moves the pin there and opens the map close in", async () => {
    findPlaces = async () => [NOWROJEE, PHEROZE_NJIRU];
    await renderBoard();
    const dialog = await openEdit("Wanjiru");
    typeAddress(dialog, "Pheroze");
    fireEvent.click(await within(dialog).findByRole("option", { name: /Pheroze Nowrojee Road/ }));

    expect(addressBox(dialog).value).toBe("Pheroze Nowrojee Road, Kilimani");
    expect(within(dialog).queryByRole("listbox")).toBeNull();
    expect(within(dialog).getByRole("status").textContent).toContain(
      "Pin moved to Pheroze Nowrojee Road, 4.3 km from the butchery. The map knows the street or landmark, not the house: check the pin below and tap the exact spot."
    );
    // The map opens by itself, centred on the new pin and close enough to check it.
    await waitFor(() =>
      expect(mapViews[mapViews.length - 1]).toEqual({ at: [NOWROJEE.lat, NOWROJEE.lng], zoom: 16 })
    );
    // Picking does not search again for the text it wrote.
    expect(placeSearches).toEqual(["Pheroze"]);

    fireEvent.click(saveBtn(dialog));
    await waitFor(() => expect(calls("order_edit")).toHaveLength(1));
    expect(calls("order_edit")[0]?.args).toEqual({
      p_order: "o2",
      p: { drop_address: "Pheroze Nowrojee Road, Kilimani", drop_lat: NOWROJEE.lat, drop_lng: NOWROJEE.lng },
    });
  });

  it("lets the manager nudge the suggested pin: the tapped spot is what is saved", async () => {
    findPlaces = async () => [NOWROJEE];
    await renderBoard();
    const dialog = await openEdit("Wanjiru");
    typeAddress(dialog, "Pheroze");
    fireEvent.click(await within(dialog).findByRole("option", { name: /Pheroze Nowrojee Road/ }));
    await waitFor(() => expect(mapTaps.length).toBe(1));
    const viewsBefore = mapViews.length;
    await act(async () => {
      mapTaps[0]!({ latlng: { lat: -1.2901, lng: 36.7836 } });
    });
    // A tap moves the pin, not the view: the map must not jump under the finger.
    expect(mapViews.length).toBe(viewsBefore);

    fireEvent.click(saveBtn(dialog));
    await waitFor(() => expect(calls("order_edit")).toHaveLength(1));
    expect(calls("order_edit")[0]?.args).toEqual({
      p_order: "o2",
      p: { drop_address: "Pheroze Nowrojee Road, Kilimani", drop_lat: -1.2901, drop_lng: 36.7836 },
    });
  });

  it("undoes a pick: the address and the pin go back to what the order had", async () => {
    findPlaces = async () => [NOWROJEE];
    await renderBoard();
    const dialog = await openEdit("Wanjiru");
    typeAddress(dialog, "Pheroze");
    fireEvent.click(await within(dialog).findByRole("option", { name: /Pheroze Nowrojee Road/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Undo" }));

    expect(addressBox(dialog).value).toBe("Pheroze");
    expect(within(dialog).queryByRole("status")).toBeNull();
    // Only the typed word is left as a change: the pin is the order's own again.
    fireEvent.click(saveBtn(dialog));
    await waitFor(() => expect(calls("order_edit")).toHaveLength(1));
    expect(calls("order_edit")[0]?.args).toEqual({ p_order: "o2", p: { drop_address: "Pheroze" } });
  });

  it("suggests places for the address the customer wrote as soon as the manager clicks into the box", async () => {
    findPlaces = async () => [NOWROJEE];
    await renderBoard();
    const dialog = await openEdit("Wanjiru");
    // Opening the order asks nothing: only orders whose address is being worked on are looked up.
    expect(placeSearches).toEqual([]);

    fireEvent.focus(addressBox(dialog));
    await within(dialog).findByRole("option", { name: /Pheroze Nowrojee Road/ });
    expect(placeSearches).toEqual(["Westlands Rd 2"]);

    // Leaving the box and coming back shows the same answers without asking again.
    fireEvent.blur(addressBox(dialog));
    expect(within(dialog).queryByRole("listbox")).toBeNull();
    fireEvent.focus(addressBox(dialog));
    expect(suggestions(dialog)).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 450));
    expect(placeSearches).toEqual(["Westlands Rd 2"]);
  });

  it("offers the places this customer was delivered to before, with the pin used then", async () => {
    await renderBoard();
    const dialog = await openEdit("Wanjiru");
    typeAddress(dialog, "Kar");

    const earlier = await within(dialog).findByRole("option", { name: /Karen Rd 1/ });
    expect(earlier.textContent).toBe("Karen Rd 1Pin from an earlier order · 13.1 km from the butchery");
    fireEvent.click(earlier);

    expect(addressBox(dialog).value).toBe("Karen Rd 1");
    expect(within(dialog).getByRole("status").textContent).toContain("It is the pin from an earlier order to this address.");
    fireEvent.click(saveBtn(dialog));
    await waitFor(() => expect(calls("order_edit")).toHaveLength(1));
    expect(calls("order_edit")[0]?.args).toEqual({
      p_order: "o2",
      p: { drop_address: "Karen Rd 1", drop_lat: -1.3191, drop_lng: 36.7073 },
    });
  });

  it("does not offer the order's own address back, or another customer's places", async () => {
    tables.orders!.push(
      order({ id: "o9", customer_id: "c2", receiver: "Kiprop", drop_address: "Karura Close 3",
        due_from: "2026-11-30T07:00:00Z", due_by: "2026-11-30T08:30:00Z" })
    );
    await renderBoard();
    const dialog = await openEdit("Wanjiru");
    typeAddress(dialog, "");
    await within(dialog).findByRole("option", { name: /Karen Rd 1/ });
    expect(suggestions(dialog).join(" | ")).not.toContain("Westlands Rd 2");
    expect(suggestions(dialog).join(" | ")).not.toContain("Karura Close 3");
  });

  it("says so when the map has nothing by that name", async () => {
    await renderBoard();
    const dialog = await openEdit("Wanjiru");
    typeAddress(dialog, "Zzyzx");
    expect(await within(dialog).findByText(/^Nothing on the map by that name\. Try the street, estate or a landmark nearby/)).toBeTruthy();
    expect(placeSearches).toEqual(["Zzyzx"]);
    expect(suggestions(dialog)).toEqual([]);
  });

  it("says so when the search cannot be reached, and the address can still be saved as typed", async () => {
    findPlaces = async () => {
      throw new Error("Address search answered 403.");
    };
    await renderBoard();
    const dialog = await openEdit("Wanjiru");
    typeAddress(dialog, "Gate B, Ngong Rd");
    expect(
      await within(dialog).findByText("Address search is not answering. Place the pin on the map by hand.")
    ).toBeTruthy();

    fireEvent.click(saveBtn(dialog));
    await waitFor(() => expect(calls("order_edit")).toHaveLength(1));
    expect(calls("order_edit")[0]?.args).toEqual({ p_order: "o2", p: { drop_address: "Gate B, Ngong Rd" } });
  });

  it("waits for a pause in typing: one search for the finished word, none for two letters", async () => {
    findPlaces = async () => [NOWROJEE];
    await renderBoard();
    const dialog = await openEdit("Wanjiru");
    typeAddress(dialog, "Ph");
    typeAddress(dialog, "Phe");
    typeAddress(dialog, "Pher");
    typeAddress(dialog, "Pheroze");
    await within(dialog).findByRole("option", { name: /Pheroze Nowrojee Road/ });
    expect(placeSearches).toEqual(["Pheroze"]);
  });

  it("picks with the keyboard, and Escape closes the suggestions without closing the order", async () => {
    findPlaces = async () => [NOWROJEE, PHEROZE_NJIRU];
    await renderBoard();
    const dialog = await openEdit("Wanjiru");
    typeAddress(dialog, "Pheroze");
    await within(dialog).findByRole("option", { name: /Pheroze Nowrojee Road/ });

    fireEvent.keyDown(addressBox(dialog), { key: "Escape" });
    expect(within(dialog).queryByRole("listbox")).toBeNull();
    expect(screen.getByRole("dialog", { name: "Edit order for Wanjiru" })).toBeTruthy();

    // Typing again brings the suggestions back.
    typeAddress(dialog, "Pheroze ");
    typeAddress(dialog, "Pheroze");
    await within(dialog).findByRole("option", { name: /Pheroze Nowrojee Road/ });
    fireEvent.keyDown(addressBox(dialog), { key: "ArrowDown" });
    fireEvent.keyDown(addressBox(dialog), { key: "ArrowDown" });
    fireEvent.keyDown(addressBox(dialog), { key: "Enter" });
    expect(addressBox(dialog).value).toBe("Pheroze, Mowlem");
  });
});

describe("DispatchBoard: recording an M-Pesa payment for an order on its way", () => {
  const board = async (canTakePayment: boolean) => {
    render(
      <MemoryRouter>
        <DispatchBoard canTakePayment={canTakePayment} />
      </MemoryRouter>
    );
    await screen.findByRole("combobox", { name: "Rider for Wanjiru" });
    await tapPin("Wanjiru");
    return screen.getByRole("dialog", { name: "Assign Wanjiru" });
  };

  it("is offered to a manager on an unpaid order, and records the code typed from the till", async () => {
    const prompt = vi.spyOn(window, "prompt").mockReturnValue(" sgr7xy12ab ");
    const sheet = await board(true);
    fireEvent.click(within(sheet).getByRole("button", { name: "Paid by M-Pesa" }));
    expect(prompt.mock.calls[0]?.[0]).toBe("M-Pesa code on the till for Wanjiru, KSh 950");
    await waitFor(() =>
      expect(calls("order_set_paid")[0]?.args).toEqual({ p_order: "o2", p_paid: true, p_method: "mpesa", p_ref: "SGR7XY12AB" })
    );
    expect(await screen.findByText("Wanjiru's order is recorded as paid by M-Pesa, code SGR7XY12AB.")).toBeTruthy();
    await waitFor(() => expect(within(sheet).getByText(/KSh 950 paid by M-Pesa/)).toBeTruthy());
    expect(within(sheet).queryByRole("button", { name: "Paid by M-Pesa" })).toBeNull();
  });

  it("records nothing when the prompt is cancelled or the code is not an M-Pesa code", async () => {
    const prompt = vi.spyOn(window, "prompt").mockReturnValue(null);
    const sheet = await board(true);
    fireEvent.click(within(sheet).getByRole("button", { name: "Paid by M-Pesa" }));
    prompt.mockReturnValue("950");
    fireEvent.click(within(sheet).getByRole("button", { name: "Paid by M-Pesa" }));
    expect(await screen.findByText("An M-Pesa code is 10 letters and numbers, like SGR7XY12AB. Nothing was recorded.")).toBeTruthy();
    expect(calls("order_set_paid")).toHaveLength(0);
  });

  it("shows the database's reason when the code is already on another order", async () => {
    vi.spyOn(window, "prompt").mockReturnValue("SGR7XY12AB");
    const sheet = await board(true);
    failNextRpc = "This M-Pesa code is already recorded on order #aaaaaa. One payment pays one order.";
    fireEvent.click(within(sheet).getByRole("button", { name: "Paid by M-Pesa" }));
    expect(await screen.findByText("This M-Pesa code is already recorded on order #aaaaaa. One payment pays one order.")).toBeTruthy();
    expect(within(sheet).getByText(/KSh 950 to collect/)).toBeTruthy();
  });

  it("is not offered to an assistant manager", async () => {
    const sheet = await board(false);
    expect(within(sheet).queryByRole("button", { name: "Paid by M-Pesa" })).toBeNull();
  });

  it("says when a rider's M-Pesa code is waiting, and offers that code in the prompt", async () => {
    const o2 = (tables.orders ?? []).find((o) => o.id === "o2") as Row;
    o2.pay_claim_ref = "QWE4RTY5UI";
    const prompt = vi.spyOn(window, "prompt").mockReturnValue(null);
    const sheet = await board(true);
    expect(within(sheet).getByText(/to collect \(M-Pesa code QWE4RTY5UI is waiting to be checked\)/)).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: "Paid by M-Pesa" }));
    expect(prompt.mock.calls[0]?.[1]).toBe("QWE4RTY5UI");
  });
});

describe("DispatchBoard: returning an order to the kitchen", () => {
  const openSheet = async (customer: string) => {
    await tapPin(customer);
    return screen.getByRole("dialog", { name: `Assign ${customer}` });
  };

  it("offers it only for an order the kitchen has finished", async () => {
    await renderBoard();
    // Wanjiru's order is still cooking.
    const cooking = await openSheet("Wanjiru");
    expect(within(cooking).queryByRole("button", { name: "Return to kitchen" })).toBeNull();
    expect(within(cooking).getByText(/it can be returned once the kitchen marks it ready/)).toBeTruthy();

    const ready = await openSheet("Njoroge");
    expect(within(ready).getByRole("button", { name: "Return to kitchen" })).toBeTruthy();
  });

  it("sends a ready order back with a reason and keeps its rider", async () => {
    await renderBoard();
    const sheet = await openSheet("Njoroge");
    fireEvent.click(within(sheet).getByRole("button", { name: "Return to kitchen" }));
    expect(within(sheet).getByText("Kimani keeps the delivery.")).toBeTruthy();

    // No reason yet: nothing can be sent.
    const send = within(sheet).getByRole("button", { name: "Send back" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.click(within(sheet).getByRole("button", { name: "Item missing" }));
    expect(send.disabled).toBe(false);
    fireEvent.click(send);

    await waitFor(() => expect(calls("order_return_to_kitchen")).toHaveLength(1));
    expect(calls("order_return_to_kitchen")[0]?.args).toEqual({ p_order: "o1", p_reason: "Item missing" });
    expect(
      await screen.findByText(
        "Njoroge's order is back with the kitchen: \"Item missing\". Kimani keeps the delivery and goes once it is ready again."
      )
    ).toBeTruthy();
    // Still on Kimani's run, and marked on the list.
    expect(deliveries()[0]).toMatchObject({ order_id: "o1", rider_id: "d1", status: "assigned" });
    expect(await screen.findByText("Sent back")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("takes a typed reason, trimmed", async () => {
    await renderBoard();
    const sheet = await openSheet("Njoroge");
    fireEvent.click(within(sheet).getByRole("button", { name: "Return to kitchen" }));
    fireEvent.change(within(sheet).getByLabelText(/What should the kitchen fix/), {
      target: { value: "  Ribs missing from the pack " },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "Send back" }));
    await waitFor(() =>
      expect(calls("order_return_to_kitchen")[0]?.args).toEqual({ p_order: "o1", p_reason: "Ribs missing from the pack" })
    );
  });

  it("says the rider has to bring it back when it was already picked up", async () => {
    Object.assign(tables.orders!.find((o) => o.id === "o1")!, { status: "picked_up", delivery_status: "picked_up" });
    tables.deliveries![0]!.status = "picked_up";
    await renderBoard();
    const sheet = await openSheet("Njoroge");
    fireEvent.click(within(sheet).getByRole("button", { name: "Return to kitchen" }));
    expect(within(sheet).getByText(/Kimani has already picked this up and will have to bring it back/)).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: "Wrong item" }));
    fireEvent.click(within(sheet).getByRole("button", { name: "Send back" }));
    expect(await screen.findByText(/Kimani had already picked it up and has to bring it back\.$/)).toBeTruthy();
  });

  it("shows why the kitchen was asked when the customer is opened again", async () => {
    Object.assign(tables.orders!.find((o) => o.id === "o1")!, {
      cook_status: "preparing",
      kitchen_return_reason: "Not packed properly",
    });
    await renderBoard();
    const sheet = await openSheet("Njoroge");
    expect(within(sheet).getByText("Kitchen was asked to fix: Not packed properly")).toBeTruthy();
    expect(within(sheet).getByText("The kitchen is redoing this order.")).toBeTruthy();
    expect(within(sheet).queryByRole("button", { name: "Return to kitchen" })).toBeNull();
  });

  it("shows the database's reason when the return is refused, and leaves the order alone", async () => {
    await renderBoard();
    const sheet = await openSheet("Njoroge");
    fireEvent.click(within(sheet).getByRole("button", { name: "Return to kitchen" }));
    fireEvent.click(within(sheet).getByRole("button", { name: "Gone cold" }));
    failNextRpc = "This order is still in the kitchen.";
    fireEvent.click(within(sheet).getByRole("button", { name: "Send back" }));
    expect(await screen.findByText("This order is still in the kitchen.")).toBeTruthy();
    expect(tables.orders!.find((o) => o.id === "o1")!.cook_status).toBe("ready");
  });

  it("does not carry a half-written reason over to the next customer", async () => {
    Object.assign(tables.orders!.find((o) => o.id === "o2")!, { cook_status: "ready" });
    await renderBoard();
    const first = await openSheet("Njoroge");
    fireEvent.click(within(first).getByRole("button", { name: "Return to kitchen" }));
    fireEvent.click(within(first).getByRole("button", { name: "Wrong item" }));

    const second = await openSheet("Wanjiru");
    expect(within(second).queryByLabelText(/What should the kitchen fix/)).toBeNull();
    fireEvent.click(within(second).getByRole("button", { name: "Return to kitchen" }));
    expect((within(second).getByLabelText(/What should the kitchen fix/) as HTMLInputElement).value).toBe("");
  });

  it("names the choice of rider for what it is: give, or move to another", async () => {
    await renderBoard();
    expect(within(await openSheet("Wanjiru")).getByText("Give to a rider")).toBeTruthy();
    expect(within(await openSheet("Njoroge")).getByText("Move to another rider")).toBeTruthy();
  });
});

describe("DispatchBoard: keeping itself up to date", () => {
  /** Opens the board and hands back its repeating check, to run as the clock would. */
  const openWithClock = async () => {
    const timers = vi.spyOn(window, "setInterval");
    await renderBoard();
    await waitFor(() => expect(pins.length).toBeGreaterThan(0));
    const tick = timers.mock.calls.find(([, ms]) => ms === AUTO_REFRESH_MS)?.[0] as () => void;
    expect(tick).toBeTypeOf("function");
    return async () => {
      await act(async () => tick());
    };
  };

  it("shows a delivery that was just ordered, without anyone pressing Refresh", async () => {
    const tick = await openWithClock();
    expect(riderBox("Kamau")).toBeNull();

    tables.orders!.push(order({ id: "o9", receiver: "Kamau", drop_address: "Kilimani Rd 9",
      // An order always has its window. Without one here the day came from the machine's real clock.
      due_from: "2026-11-30T09:10:00Z", due_by: "2026-11-30T10:40:00Z" }));
    await tick();

    await waitFor(() => expect(riderBox("Kamau")).not.toBeNull());
    expect(reads.orders).toBe(2);
  });

  it("shows that the kitchen finished an order", async () => {
    const tick = await openWithClock();
    const wanjiru = tables.orders!.find((o) => o.id === "o2")!;
    expect(wanjiru.cook_status).toBe("preparing");

    Object.assign(wanjiru, { cook_status: "ready" });
    const before = redraws;
    await tick();

    // The board drew itself again from the new answer.
    await waitFor(() => expect(redraws).toBeGreaterThan(before));
  });

  it("does not redraw the map or say Refreshing when nothing changed", async () => {
    const tick = await openWithClock();
    const before = redraws;

    await tick();
    await tick();

    expect(reads.orders).toBe(3);
    expect(redraws).toBe(before);
    expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy();
    expect(screen.queryByText("Refreshing…")).toBeNull();
  });

  it("leaves an open customer open", async () => {
    const tick = await openWithClock();
    await tapPin("Wanjiru");
    expect(await screen.findByRole("button", { name: "Edit order for Wanjiru" })).toBeTruthy();

    tables.orders!.push(order({ id: "o9", receiver: "Kamau", drop_address: "Kilimani Rd 9",
      // An order always has its window. Without one here the day came from the machine's real clock.
      due_from: "2026-11-30T09:10:00Z", due_by: "2026-11-30T10:40:00Z" }));
    await tick();

    await waitFor(() => expect(riderBox("Kamau")).not.toBeNull());
    expect(screen.getByRole("button", { name: "Edit order for Wanjiru" })).toBeTruthy();
  });

  it("waits while an order is being edited", async () => {
    const tick = await openWithClock();
    await tapPin("Wanjiru");
    const dialog = await openEdit("Wanjiru");
    fireEvent.change(within(dialog).getByLabelText("Receiver"), { target: { value: "Wanjiru M." } });
    const before = reads.orders;

    await tick();

    expect(reads.orders).toBe(before);
    expect((within(dialog).getByLabelText("Receiver") as HTMLInputElement).value).toBe("Wanjiru M.");
  });

  it("says when it last updated", async () => {
    await openWithClock();
    expect(screen.getByText(`Updates by itself · last at ${shopTime(NOW)}`)).toBeTruthy();
  });

  it("says so when the connection is lost, keeps the board, and recovers", async () => {
    const tick = await openWithClock();

    offline = true;
    await tick();
    expect(await screen.findByText(`Not updated since ${shopTime(NOW)}. Check the connection. Still trying.`)).toBeTruthy();
    expect(riderBox("Wanjiru")).not.toBeNull();
    expect(screen.queryByText("Failed to fetch")).toBeNull();

    offline = false;
    await tick();
    await waitFor(() => expect(screen.queryByText(/Not updated since/)).toBeNull());
  });
});

describe("DispatchBoard: a sound for a new delivery", () => {
  let audio: FakeAudio;

  beforeEach(() => {
    audio = installFakeAudio();
    audio.tapped = true;
  });

  afterEach(() => {
    removeFakeAudio();
  });

  const openWithClock = async () => {
    const timers = vi.spyOn(window, "setInterval");
    await renderBoard();
    await waitFor(() => expect(pins.length).toBeGreaterThan(0));
    const tick = timers.mock.calls.find(([, ms]) => ms === AUTO_REFRESH_MS)?.[0] as () => void;
    return async () => {
      await act(async () => tick());
      await act(async () => undefined);
    };
  };

  const kamau = () =>
    order({ id: "o9", receiver: "Kamau", drop_address: "Kilimani Rd 9",
      due_from: "2026-11-30T09:10:00Z", due_by: "2026-11-30T10:40:00Z" });

  it("is silent about the deliveries already on the board when it opens", async () => {
    await openWithClock();
    await act(async () => undefined);
    expect(screen.getByRole("button", { name: "Sound on" })).toBeTruthy();
    expect(audio.rings()).toBe(0);
  });

  it("plays when a delivery is ordered, once", async () => {
    const tick = await openWithClock();
    tables.orders!.push(kamau());
    await tick();
    await waitFor(() => expect(riderBox("Kamau")).not.toBeNull());
    expect(audio.rings()).toBe(1);
    await tick();
    expect(audio.rings()).toBe(1);
  });

  it("is silent for a counter pickup, which never reaches this board", async () => {
    const tick = await openWithClock();
    tables.orders!.push(order({ id: "o8", receiver: "Pickup Mwangi", fulfilment: "pickup", drop_lat: null,
      drop_lng: null, route_id: null, due_from: "2026-11-30T09:05:00Z", due_by: "2026-11-30T09:50:00Z" }));
    await tick();
    expect(audio.rings()).toBe(0);
  });

  it("is silent when the kitchen or a rider moves an order on", async () => {
    const tick = await openWithClock();
    Object.assign(tables.orders!.find((o) => o.id === "o2")!, { cook_status: "ready" });
    await tick();
    expect(audio.rings()).toBe(0);
  });

  it("is silent once it is turned off, and the delivery still appears", async () => {
    const tick = await openWithClock();
    await act(async () => undefined);
    fireEvent.click(screen.getByRole("button", { name: "Sound on" }));
    tables.orders!.push(kamau());
    await tick();
    await waitFor(() => expect(riderBox("Kamau")).not.toBeNull());
    expect(audio.rings()).toBe(0);
  });
});
