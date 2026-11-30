// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

type Row = Record<string, unknown>;

let queue: Row[] = [];
let selected: string[] = [];
let rpcCalls: Array<{ name: string; args: Row }> = [];
let failNextRpc: string | null = null;

const client = {
  from(table: string) {
    if (table !== "kitchen_queue") throw new Error(`the kitchen must not read ${table}`);
    const q: Row = {};
    q.select = (columns: string) => {
      selected.push(columns);
      return q;
    };
    q.order = () => Promise.resolve({ data: queue.map((r) => ({ ...r })), error: null });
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
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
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
