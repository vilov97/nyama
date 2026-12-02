// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

type Row = Record<string, unknown>;

let queue: Row[] = [];
let selected: string[] = [];
let rpcCalls: Array<{ name: string; args: Row }> = [];
let failNextRpc: string | null = null;
let reads = 0;
/** When true, the queue cannot be read: the connection is down. */
let offline = false;
/** When set, the next read waits until the test lets it answer, with the rows as they were when it was sent. */
let holdNextRead = false;
let releaseHeld: () => void = () => undefined;

const client = {
  from(table: string) {
    if (table !== "kitchen_queue") throw new Error(`the kitchen must not read ${table}`);
    const q: Row = {};
    q.select = (columns: string) => {
      selected.push(columns);
      return q;
    };
    q.order = () => {
      reads += 1;
      if (offline) return Promise.resolve({ data: null, error: { message: "Failed to fetch" } });
      const data = queue.map((r) => ({ ...r }));
      if (holdNextRead) {
        holdNextRead = false;
        return new Promise((resolve) => {
          releaseHeld = () => resolve({ data, error: null });
        });
      }
      return Promise.resolve({ data, error: null });
    };
    return q;
  },
  rpc(name: string, args: Row) {
    rpcCalls.push({ name, args });
    if (failNextRpc) {
      const message = failNextRpc;
      failNextRpc = null;
      // The shape supabase-js returns: a plain object, not an Error.
      return Promise.resolve({ data: null, error: { message } });
    }
    const row = queue.find((r) => r.order_id === args.p_order_id);
    if (row) Object.assign(row, { cook_status: args.p_next, returned_reason: args.p_next === "ready" ? null : row.returned_reason });
    return Promise.resolve({ data: null, error: null });
  },
};

vi.mock("../lib/supabase", () => ({ isSupabaseConfigured: true, getSupabase: () => client }));
vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({
    user: { id: "k1", email: "kitchen@example.com" },
    role: "kitchen",
    loading: false,
    roleError: null,
    signOutEverywhere: async () => undefined,
  }),
}));

import KitchenApp from "./KitchenApp";
import { AUTO_REFRESH_MS } from "../lib/autoRefresh";
import { shopTime } from "../lib/checkout";
import { installFakeAudio, removeFakeAudio, type FakeAudio } from "../lib/orderSound.testkit";

// Monday 30 Nov 2026, 12:00 in Nairobi.
const NOW = new Date("2026-11-30T09:00:00Z");

const row = (o: Row): Row => ({
  cook_status: "preparing",
  delivery_status: "unassigned",
  fulfilment: "delivery",
  created_at: "2026-11-30T07:00:00Z",
  due_from: "2026-11-30T09:30:00Z",
  due_by: "2026-11-30T11:00:00Z",
  is_scheduled: false,
  is_today: true,
  substitution: "call_me",
  kitchen_note: null,
  items: [{ name: "Goat Choma Cut", qty: 2, unit: "kg", note: null }],
  returned_reason: null,
  returned_at: null,
  ...o,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  queue = [
    row({ order_id: "aaaaaa-1", receiver: "Njoroge" }),
    row({
      order_id: "bbbbbb-2",
      receiver: "Wanjiru",
      returned_reason: "Ribs missing from the pack",
      returned_at: "2026-11-30T08:40:00Z",
    }),
  ];
  selected = [];
  rpcCalls = [];
  failNextRpc = null;
  reads = 0;
  offline = false;
  holdNextRead = false;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const renderKitchen = async () => {
  render(
    <MemoryRouter>
      <KitchenApp />
    </MemoryRouter>
  );
  await screen.findByText("for Njoroge");
};

describe("KitchenApp: orders sent back by the manager", () => {
  it("asks the queue for the return reason along with the rest", async () => {
    await renderKitchen();
    expect(selected[0]).toBe(
      "order_id, cook_status, delivery_status, fulfilment, created_at, due_from, due_by, is_scheduled, is_today, receiver, substitution, kitchen_note, items, returned_reason, returned_at"
    );
  });

  it("shows the manager's reason and when it was sent, on that order only", async () => {
    await renderKitchen();
    const notes = screen.getAllByRole("note");
    expect(notes).toHaveLength(1);
    expect(notes[0]?.textContent).toContain("From the manager · 11:40");
    expect(notes[0]?.textContent).toContain("Ribs missing from the pack");
  });

  it("puts a returned order under Cook now even when it is booked for a later day", async () => {
    queue[1] = { ...queue[1], is_today: false, due_from: "2026-12-01T07:00:00Z", due_by: "2026-12-01T09:00:00Z" };
    queue.push(row({ order_id: "cccccc-3", receiver: "Achieng", is_today: false }));
    await renderKitchen();
    expect(screen.getByText("for Wanjiru")).toBeTruthy();
    expect(screen.queryByText("for Achieng")).toBeNull();
    expect(screen.getByRole("button", { name: /^Cook now/ }).textContent).toContain("2");
    expect(screen.getByRole("button", { name: /^Booked ahead/ }).textContent).toContain("1");
  });

  it("lets the kitchen mark the returned order ready again, which takes it off the cook list", async () => {
    queue = [queue[1]!];
    render(
      <MemoryRouter>
        <KitchenApp />
      </MemoryRouter>
    );
    await screen.findByText("for Wanjiru");
    fireEvent.click(screen.getByRole("button", { name: "Mark ready" }));
    await waitFor(() => expect(rpcCalls).toEqual([{ name: "kitchen_advance", args: { p_order_id: "bbbbbb-2", p_next: "ready" } }]));
    await waitFor(() => expect(screen.queryByRole("note")).toBeNull());
    expect(screen.getByRole("button", { name: /^Ready/ }).textContent).toContain("1");
  });

  it("shows the database's reason when an update is refused", async () => {
    await renderKitchen();
    failNextRpc = "This order was cancelled.";
    fireEvent.click(screen.getAllByRole("button", { name: "Mark ready" })[0]!);
    expect(await screen.findByText("This order was cancelled.")).toBeTruthy();
  });
});

describe("KitchenApp: keeping itself up to date", () => {
  /** Opens the kitchen and hands back its repeating check, to run as the clock would. */
  const openWithClock = async () => {
    const timers = vi.spyOn(window, "setInterval");
    await renderKitchen();
    const tick = timers.mock.calls.find(([, ms]) => ms === AUTO_REFRESH_MS)?.[0] as () => void;
    expect(tick).toBeTypeOf("function");
    return async () => {
      await act(async () => tick());
    };
  };

  it("shows a new order without anyone pressing Refresh", async () => {
    const tick = await openWithClock();
    expect(reads).toBe(1);

    queue.push(row({ order_id: "dddddd-4", receiver: "Kamau", cook_status: "pending" }));
    await tick();

    expect(await screen.findByText("for Kamau")).toBeTruthy();
    expect(reads).toBe(2);
    expect(screen.getByRole("button", { name: /^Cook now/ }).textContent).toContain("3");
  });

  it("does not blank the queue while it checks", async () => {
    const tick = await openWithClock();
    holdNextRead = true;
    await tick();

    // The check is out and unanswered: the cook still sees the orders.
    expect(screen.queryByText("Loading…")).toBeNull();
    expect(screen.getByText("for Njoroge")).toBeTruthy();
    await act(async () => releaseHeld());
  });

  it("takes an order off the list when the manager cancelled it elsewhere", async () => {
    const tick = await openWithClock();
    queue = queue.filter((r) => r.order_id !== "aaaaaa-1");
    await tick();

    await waitFor(() => expect(screen.queryByText("for Njoroge")).toBeNull());
    expect(screen.getByText("for Wanjiru")).toBeTruthy();
  });

  it("says when it last updated", async () => {
    await openWithClock();
    expect(screen.getByText(`Updates by itself · last at ${shopTime(NOW)}`)).toBeTruthy();
  });

  it("says so when the connection is lost, keeps the orders, and recovers", async () => {
    const tick = await openWithClock();

    offline = true;
    vi.setSystemTime(new Date(NOW.getTime() + 20_000));
    await tick();
    const warning = await screen.findByRole("status");
    expect(warning.textContent).toBe(`Not updated since ${shopTime(NOW)}. Check the connection. Still trying.`);
    expect(screen.getByText("for Njoroge")).toBeTruthy();
    // A failed background check is not an error the cook has to act on.
    expect(screen.queryByText("Could not load the kitchen queue.")).toBeNull();

    offline = false;
    const later = new Date(NOW.getTime() + 60_000);
    vi.setSystemTime(later);
    await tick();
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(screen.getByText(`Updates by itself · last at ${shopTime(later)}`)).toBeTruthy();
  });

  it("removes a failed first load's message once a later check succeeds", async () => {
    offline = true;
    const timers = vi.spyOn(window, "setInterval");
    render(
      <MemoryRouter>
        <KitchenApp />
      </MemoryRouter>
    );
    expect(await screen.findByText("Failed to fetch")).toBeTruthy();
    const tick = timers.mock.calls.find(([, ms]) => ms === AUTO_REFRESH_MS)?.[0] as () => void;

    offline = false;
    await act(async () => tick());

    expect(await screen.findByText("for Njoroge")).toBeTruthy();
    expect(screen.queryByText("Failed to fetch")).toBeNull();
  });

  it("keeps a refused update on screen through the next check", async () => {
    const tick = await openWithClock();
    failNextRpc = "This order was cancelled.";
    fireEvent.click(screen.getAllByRole("button", { name: "Mark ready" })[0]!);
    expect(await screen.findByText("This order was cancelled.")).toBeTruthy();

    await tick();
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("This order was cancelled.")).toBeTruthy();
  });

  it("does not let a slow old answer undo what the cook just did", async () => {
    queue = [queue[0]!];
    const tick = await openWithClock();

    // A background check goes out and is slow to answer…
    holdNextRead = true;
    await tick();
    // …meanwhile the cook marks the order ready, and the queue is read again.
    fireEvent.click(screen.getByRole("button", { name: "Mark ready" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /^Ready/ }).textContent).toContain("1"));

    // The slow answer, from before the change, arrives last. It must be ignored.
    await act(async () => releaseHeld());
    expect(screen.getByRole("button", { name: /^Ready/ }).textContent).toContain("1");
    expect(screen.getByRole("button", { name: /^Cook now/ }).textContent).toContain("0");
  });
});

describe("KitchenApp: a sound for a new order", () => {
  let audio: FakeAudio;

  beforeEach(() => {
    audio = installFakeAudio();
    // Signing in was a tap, so the browser allows sound.
    audio.tapped = true;
  });

  afterEach(() => {
    removeFakeAudio();
  });

  const openWithClock = async () => {
    const timers = vi.spyOn(window, "setInterval");
    await renderKitchen();
    const tick = timers.mock.calls.find(([, ms]) => ms === AUTO_REFRESH_MS)?.[0] as () => void;
    return async () => {
      await act(async () => tick());
      await act(async () => undefined);
    };
  };

  it("is silent about the orders already in the queue when the screen opens", async () => {
    await openWithClock();
    await act(async () => undefined);
    expect(screen.getByRole("button", { name: "Sound on" })).toBeTruthy();
    expect(audio.rings()).toBe(0);
  });

  it("plays when an order arrives", async () => {
    const tick = await openWithClock();
    queue.push(row({ order_id: "dddddd-4", receiver: "Kamau", cook_status: "pending" }));
    await tick();
    expect(await screen.findByText("for Kamau")).toBeTruthy();
    expect(audio.rings()).toBe(1);
  });

  it("plays once when two arrive together, and not again while nothing changes", async () => {
    const tick = await openWithClock();
    queue.push(row({ order_id: "dddddd-4", receiver: "Kamau" }), row({ order_id: "eeeeee-5", receiver: "Atieno" }));
    await tick();
    expect(audio.rings()).toBe(1);
    await tick();
    await tick();
    expect(audio.rings()).toBe(1);
  });

  it("plays when the manager sends an order back", async () => {
    const tick = await openWithClock();
    Object.assign(queue[0]!, { returned_reason: "Wrong cut", returned_at: "2026-11-30T08:59:00Z", cook_status: "preparing" });
    await tick();
    expect(await screen.findByText(/Wrong cut/)).toBeTruthy();
    expect(audio.rings()).toBe(1);
  });

  it("is silent when the cook moves an order on", async () => {
    await openWithClock();
    fireEvent.click(screen.getAllByRole("button", { name: "Mark ready" })[0]!);
    await waitFor(() => expect(rpcCalls).toHaveLength(1));
    await waitFor(() => expect(reads).toBe(2));
    await act(async () => undefined);
    expect(audio.rings()).toBe(0);
  });

  it("is silent when an order leaves the queue", async () => {
    const tick = await openWithClock();
    queue.pop();
    await tick();
    expect(audio.rings()).toBe(0);
  });

  it("is silent once it is turned off, and the order still appears", async () => {
    const tick = await openWithClock();
    await act(async () => undefined);
    fireEvent.click(screen.getByRole("button", { name: "Sound on" }));
    expect(screen.getByRole("button", { name: "Sound off" })).toBeTruthy();

    queue.push(row({ order_id: "dddddd-4", receiver: "Kamau" }));
    await tick();
    expect(await screen.findByText("for Kamau")).toBeTruthy();
    expect(audio.rings()).toBe(0);
  });

  it("does not play for a check that failed, and plays when the order gets through", async () => {
    const tick = await openWithClock();
    queue.push(row({ order_id: "dddddd-4", receiver: "Kamau" }));
    offline = true;
    await tick();
    expect(audio.rings()).toBe(0);
    offline = false;
    await tick();
    expect(audio.rings()).toBe(1);
  });

  it("keeps checking with the tab in the background while the sound is on, and stops when it is off", async () => {
    const tick = await openWithClock();
    await act(async () => undefined);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");

    queue.push(row({ order_id: "dddddd-4", receiver: "Kamau" }));
    await tick();
    expect(reads).toBe(2);
    expect(audio.rings()).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: "Sound on" }));
    await tick();
    expect(reads).toBe(2);
  });

  it("has no sound button on a browser that cannot make sound", async () => {
    removeFakeAudio();
    await renderKitchen();
    expect(screen.queryByRole("button", { name: /^Sound/ })).toBeNull();
  });
});
