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

function makeClient() {
  return {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      let action: "select" | "insert" | "update" | "delete" = "select";
      let payload: Row = {};
      const q: Row = {};
      const matching = () => (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
      q.select = () => q;
      q.order = () => q;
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
        return Promise.resolve({ data: action === "select" ? matching() : null, error: null }).then(resolve);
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
 * Stand-in for Leaflet, so a pin can be tapped. It only remembers the markers
 * that are on the map and their click handlers.
 */
type FakeMarker = { title: string; click: () => void };
let pins: FakeMarker[] = [];

const fakeLeaflet = () => {
  const chain = () => {
    const o: Record<string, unknown> = {};
    o.addTo = () => o;
    o.bindTooltip = () => o;
    return o;
  };
  return {
    map: () => ({ panTo: () => undefined, setView: () => undefined, remove: () => undefined, invalidateSize: () => undefined }),
    tileLayer: chain,
    polyline: chain,
    divIcon: (opts: unknown) => opts,
    layerGroup: () => {
      const group: Record<string, unknown> = {};
      group.addTo = () => group;
      group.clearLayers = () => {
        pins = [];
      };
      return group;
    },
    marker: (_at: unknown, opts: { title: string }) => {
      const m: Record<string, unknown> = {};
      let handler: () => void = () => undefined;
      m.bindTooltip = () => m;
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
  profiles: [
    { id: "c1", full_name: "Jane Wanjiku", phone: "+254700000000", drop_address: "Karen, Hardy Shops" },
    { id: "d1", full_name: "Kimani", phone: "0711000111", role: "rider", is_active: true, max_stops: 5 },
    { id: "d2", full_name: "Atieno", phone: "0722000222", role: "rider", is_active: true, max_stops: 1 },
    // Switched off: must not be offered a delivery.
    { id: "d3", full_name: "Old Rider", phone: null, role: "rider", is_active: false, max_stops: 5 },
  ],
});

import DispatchBoard from "./DispatchBoard";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  tables = seed();
  failNextWrite = null;
  pins = [];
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
    fireEvent.click(screen.getByRole("button", { name: "Take off the run" }));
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
