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
  /** Arguments of every rider_advance call. */
  advanced: [] as Row[],
  /** Every database function called, in order. */
  calls: [] as Array<{ fn: string; args: Row }>,
  /** Cash this rider recorded and has not handed in. */
  cash: { orders: 0, total_ksh: 0 },
  /** M-Pesa codes already on another order. */
  usedCodes: [] as string[],
};

const refuse = (message: string) => ({ data: null, error: { message } });
const run = (id: unknown) => db.runs.find((r) => r.delivery_id === id);
const patch = (id: unknown, change: Row) => {
  db.runs = db.runs.map((r) => (r.delivery_id === id ? { ...r, ...change } : r));
};

/** What the office does between two of the rider's checks. */
const office = {
  confirms: (id: string) => patch(id, { is_paid: true, pay_method: "mpesa", pay_claim_ref: null, pay_claim_at: null }),
  doesNotFind: (id: string) => patch(id, { pay_claim_rejected_at: "2026-11-30T09:05:00Z" }),
};

/** The database functions the rider's page calls, with the rules the real ones keep (docs/rider-payment-schema.sql). */
const rpc = async (fn: string, args: Row = {}) => {
  db.calls.push({ fn, args });
  const r = run(args.p_delivery_id);
  switch (fn) {
    case "rider_cash":
      return { data: { ...db.cash }, error: null };
    case "rider_advance": {
      db.advanced.push(args);
      if (!r) return refuse("run not found");
      if (args.p_next === "delivered" && !r.is_paid && Number(r.total_ksh) > 0) {
        return refuse("This order is not paid. Do not hand it over. Record the cash, or wait for the office to confirm the M-Pesa payment.");
      }
      if (args.p_next === "picked_up") patch(r.delivery_id, { delivery_status: "picked_up" });
      else db.runs = db.runs.filter((x) => x !== r);
      return { data: { delivery_id: args.p_delivery_id, status: args.p_next }, error: null };
    }
    case "rider_collect_cash": {
      if (!r) return refuse("run not found");
      if (r.delivery_status !== "picked_up") return refuse("Pick the order up first.");
      if (r.is_paid) return refuse("This order is already paid.");
      if (args.p_amount !== r.total_ksh) {
        return refuse(`The amount for this order is now KSh ${Number(r.total_ksh).toLocaleString("en-KE")}. Check the order and try again.`);
      }
      patch(r.delivery_id, { is_paid: true, pay_method: "cash", pay_claim_ref: null, pay_claim_rejected_at: null });
      db.cash = { orders: db.cash.orders + 1, total_ksh: db.cash.total_ksh + Number(r.total_ksh) };
      return { data: { order_id: r.order_id, is_paid: true, method: "cash", total_ksh: r.total_ksh }, error: null };
    }
    case "rider_report_mpesa": {
      if (!r) return refuse("run not found");
      if (db.usedCodes.includes(String(args.p_ref))) {
        return {
          data: { order_id: r.order_id, accepted: false, reason: "reused", message: "This M-Pesa code is already on another order. Do not hand over. Call the office." },
          error: null,
        };
      }
      patch(r.delivery_id, { pay_claim_ref: args.p_ref, pay_claim_at: "2026-11-30T09:01:00Z", pay_claim_rejected_at: null });
      return { data: { order_id: r.order_id, accepted: true, ref: args.p_ref }, error: null };
    }
    default:
      throw new Error(`unexpected rpc ${fn}`);
  }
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
  rpc,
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
    default: ({
      stops,
      selectedId,
      onSelect,
    }: {
      stops: Array<{ id: string; label: string; name: string }>;
      selectedId: string | null;
      onSelect?: (id: string) => void;
    }) => {
      useEffect(() => {
        mapMounts.count += 1;
      }, []);
      return (
        <div>
          <p data-testid="run-map">
            map on {selectedId ?? "all stops"}: {stops.map((st) => `${st.label} ${st.name}`).join(", ")}
          </p>
          {stops.map((st) => (
            <button key={st.id} type="button" onClick={() => onSelect?.(st.id)}>
              pin {st.label}
            </button>
          ))}
        </div>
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
  subtotal_ksh: 1440, delivery_fee_ksh: 200, pay_method: null, pay_claim_ref: null, pay_claim_at: null,
  pay_claim_rejected_at: null,
};

beforeEach(() => {
  db.runs = [];
  db.fail = null;
  db.reads = 0;
  db.advanced = [];
  db.calls = [];
  db.cash = { orders: 0, total_ksh: 0 };
  db.usedCodes = [];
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

  it("goes back to the home page once the last run is paid and delivered", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-30T08:30:00Z"));
    db.runs = [{ ...RUN, delivery_status: "picked_up", is_paid: true, pay_method: "mpesa" }];
    open();
    await waitFor(() => expect(screen.getByText("Wanjiru")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "Delivered" }));
    await waitFor(() => expect(homeIsShown()).toBe(true));
    expect(db.advanced).toEqual([{ p_delivery_id: "d-1", p_next: "delivered" }]);
  });
});

const OTIENO: Row = {
  ...RUN, delivery_id: "d-2", order_id: "bbbbbb12-0000-0000-0000-000000000002", receiver: "Otieno",
  drop_address: "Ruiru, Kamakis bypass", drop_lat: -1.3, drop_lng: 36.8, due_by: "2026-11-30T11:00:00Z",
  total_ksh: 3100, subtotal_ksh: 2500, delivery_fee_ksh: 600,
};
const at = (iso: string) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(iso));
};
const row = (name: string, n = 1) => screen.getByRole("listitem", { name: `Delivery ${n}: ${name}` });
const card = async (name: string, n = 1) => within(await screen.findByRole("listitem", { name: `Delivery ${n}: ${name}` }));
/** The button that is the line in the list: it carries aria-expanded. */
const line = (name: string, n = 1) =>
  within(row(name, n)).getAllByRole("button").find((b) => b.hasAttribute("aria-expanded")) as HTMLElement;
const check = async () => {
  fireEvent(window, new Event("focus"));
  await act(async () => undefined);
  await act(async () => undefined);
};

describe("the list of orders on the rider's home page", () => {
  it("shows every assigned order as one line: who, where, paid or not, the delivery fee, the time", async () => {
    at("2026-11-30T09:00:00Z");
    db.runs = [{ ...RUN }, { ...OTIENO, is_paid: true, pay_method: "mpesa" }];
    open();
    await screen.findByText("Otieno");
    expect(screen.getByText("Active runs (2)")).toBeTruthy();

    const first = line("Wanjiru");
    expect(first.getAttribute("aria-expanded")).toBe("false");
    expect(first.textContent).toContain("Wanjiru");
    expect(first.textContent).toContain("Assigned");
    expect(first.textContent).toContain("Gate 4 \u00b7 #abcdef");
    expect(first.textContent).toContain("Unpaid \u00b7 collect KSh 1,640");
    expect(first.textContent).toContain("Delivery KSh 200");
    expect(first.textContent).toContain("Due by 13:00 \u00b7 1 h left");

    const second = line("Otieno", 2);
    expect(second.textContent).toContain("Ruiru \u00b7 #bbbbbb");
    expect(second.textContent).toContain("Paid \u00b7 M-Pesa");
    expect(second.textContent).toContain("Delivery KSh 600");

    // Closed lines show no order details and no buttons to act on.
    expect(screen.queryByText("2\u00d7 Beef Premium")).toBeNull();
    expect(screen.queryByRole("button", { name: "Picked up" })).toBeNull();
  });

  it("adds up what is still to collect, leaving out the orders already paid", async () => {
    at("2026-11-30T09:00:00Z");
    db.runs = [{ ...RUN }, { ...OTIENO, is_paid: true, pay_method: "mpesa" }];
    open();
    await screen.findByText("Otieno");
    expect(screen.getByTestId("to-collect").textContent).toBe("Still to collect: KSh 1,640");
  });

  it("lists eight orders, numbered one to eight", async () => {
    at("2026-11-30T09:00:00Z");
    db.runs = Array.from({ length: 8 }, (_, i) => ({
      ...RUN, delivery_id: `d-${i + 1}`, receiver: `Customer ${i + 1}`, due_by: `2026-11-30T1${i}:00:00Z`,
    }));
    open();
    await screen.findByText("Customer 8");
    expect(screen.getByText("Active runs (8)")).toBeTruthy();
    expect(screen.getAllByRole("listitem")).toHaveLength(8);
    expect(row("Customer 8", 8)).toBeTruthy();
    expect(screen.getByTestId("to-collect").textContent).toBe("Still to collect: KSh 13,120");
    expect(screen.getAllByRole("button", { name: "Show map" })).toHaveLength(1);
  });

  it("opens an order when its line is tapped, one at a time, and closes it on a second tap", async () => {
    at("2026-11-30T09:00:00Z");
    db.runs = [{ ...RUN }, { ...OTIENO }];
    open();
    await screen.findByText("Otieno");

    fireEvent.click(line("Otieno", 2));
    expect(line("Otieno", 2).getAttribute("aria-expanded")).toBe("true");
    const c = within(row("Otieno", 2));
    expect(c.getByText("Ready to collect at the butchery")).toBeTruthy();
    expect(c.getByText("Ruiru, Kamakis bypass")).toBeTruthy();
    expect(c.getByRole("button", { name: "Picked up" })).toBeTruthy();

    fireEvent.click(line("Wanjiru"));
    expect(line("Otieno", 2).getAttribute("aria-expanded")).toBe("false");
    expect(within(row("Wanjiru")).getByText("Gate 4, Kwamaiko")).toBeTruthy();

    fireEvent.click(line("Wanjiru"));
    expect(line("Wanjiru").getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Gate 4, Kwamaiko")).toBeNull();
  });

  it("shows a lone order already open", async () => {
    at("2026-11-30T09:00:00Z");
    db.runs = [{ ...RUN }];
    open();
    await screen.findByText("Wanjiru");
    expect(line("Wanjiru").getAttribute("aria-expanded")).toBe("true");
  });
});

describe("what an open order tells the rider", () => {
  it("shows the status, unpaid with the amount, the delivery fee, the time and the address", async () => {
    at("2026-11-30T09:00:00Z");
    db.runs = [{ ...RUN }];
    open();
    const c = await card("Wanjiru");
    expect(c.getByText("Assigned")).toBeTruthy();
    expect(c.getByText("Ready to collect at the butchery")).toBeTruthy();
    expect(c.getAllByText("Unpaid \u00b7 collect KSh 1,640")).toHaveLength(2);
    expect(c.getByText("KSh 200")).toBeTruthy();
    expect(c.getByText(/already in the amount/)).toBeTruthy();
    expect(c.getAllByText("Due by 13:00 \u00b7 1 h left")).toHaveLength(2);
    expect(c.getByText("Gate 4, Kwamaiko")).toBeTruthy();
    expect(c.getByText("2\u00d7 Beef Premium")).toBeTruthy();
    expect(c.getByRole("button", { name: "Picked up" })).toBeTruthy();
  });

  it("says free delivery when the fee is nothing", async () => {
    at("2026-11-30T09:00:00Z");
    db.runs = [{ ...RUN, delivery_fee_ksh: 0, subtotal_ksh: 1640 }];
    open();
    await screen.findByText("Wanjiru");
    expect(line("Wanjiru").textContent).toContain("Free delivery");
  });

  it("says Paid, and how, for an order that is paid", async () => {
    at("2026-11-30T09:00:00Z");
    db.runs = [{ ...RUN, is_paid: true, pay_method: "mpesa" }];
    open();
    const c = await card("Wanjiru");
    expect(c.getAllByText("Paid \u00b7 M-Pesa")).toHaveLength(2);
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
    expect((await card("Wanjiru")).getAllByText("Late by 30 min")).toHaveLength(2);
  });
});

describe("the payment step", () => {
  const PICKED: Row = { ...RUN, delivery_status: "picked_up" };
  const box = () => within(screen.getByRole("region", { name: "Payment: Wanjiru" }));
  const delivered = () => screen.getByRole("button", { name: "Delivered" }) as HTMLButtonElement;
  const typeCode = (text: string) => fireEvent.change(box().getByLabelText("M-Pesa code"), { target: { value: text } });

  beforeEach(() => at("2026-11-30T09:00:00Z"));

  it("is not offered before the order is picked up", async () => {
    db.runs = [{ ...RUN }];
    open();
    const c = await card("Wanjiru");
    expect(screen.queryByRole("region", { name: "Payment: Wanjiru" })).toBeNull();
    expect(c.queryByRole("button", { name: "Delivered" })).toBeNull();
    expect(c.getByText(/The payment buttons appear once you mark the order picked up/)).toBeTruthy();
  });

  it("appears once the order is picked up, with the amount and what it is made of", async () => {
    db.runs = [{ ...RUN }];
    open();
    await screen.findByText("Wanjiru");
    fireEvent.click(screen.getByRole("button", { name: "Picked up" }));
    await screen.findByRole("region", { name: "Payment: Wanjiru" });
    expect(box().getByText("Collect KSh 1,640")).toBeTruthy();
    expect(box().getByText("Meat KSh 1,440 + delivery KSh 200")).toBeTruthy();
    expect(box().getByRole("button", { name: "Cash collected" })).toBeTruthy();
    expect(box().getByRole("button", { name: "Paid by M-Pesa" })).toBeTruthy();
  });

  it("keeps Delivered locked while the order is unpaid, and says why", async () => {
    db.runs = [{ ...PICKED }];
    open();
    await screen.findByText("Wanjiru");
    expect(delivered().disabled).toBe(true);
    expect(screen.getByText("Delivered unlocks when the payment shows Paid. Keep the order until then.")).toBeTruthy();
    fireEvent.click(delivered());
    expect(db.advanced).toEqual([]);
    // An order that cannot be delivered can still be reported as failed.
    expect((screen.getByRole("button", { name: "Failed" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("records cash only after the rider confirms the amount, then unlocks Delivered", async () => {
    db.runs = [{ ...PICKED }];
    open();
    await screen.findByText("Wanjiru");

    fireEvent.click(box().getByRole("button", { name: "Cash collected" }));
    expect(box().getByText("Count it first. Do you have KSh 1,640 in cash from this customer?")).toBeTruthy();
    expect(db.calls.some((c) => c.fn === "rider_collect_cash")).toBe(false);

    fireEvent.click(box().getByRole("button", { name: "Yes, I have KSh 1,640" }));
    await screen.findByText("Paid: KSh 1,640 in cash.");
    expect(db.calls.find((c) => c.fn === "rider_collect_cash")?.args).toEqual({ p_delivery_id: "d-1", p_amount: 1640 });
    expect(delivered().disabled).toBe(false);
    expect(line("Wanjiru").textContent).toContain("Paid \u00b7 cash");
    expect(screen.getByRole("note").textContent).toBe("Cash with you: KSh 1,640 from 1 order. Hand it in at the butchery.");
    expect(screen.getByTestId("to-collect").textContent).toBe("Nothing left to collect on these orders.");

    fireEvent.click(delivered());
    await waitFor(() => expect(homeIsShown()).toBe(true));
    expect(db.advanced).toEqual([{ p_delivery_id: "d-1", p_next: "delivered" }]);
    // The cash is still with the rider after the last delivery.
    expect(screen.getByRole("status").textContent).toContain("Cash with you: KSh 1,640 from 1 order.");
  });

  it("can back out of the cash question without recording anything", async () => {
    db.runs = [{ ...PICKED }];
    open();
    await screen.findByText("Wanjiru");
    fireEvent.click(box().getByRole("button", { name: "Cash collected" }));
    fireEvent.click(box().getByRole("button", { name: "Cancel" }));
    expect(box().getByRole("button", { name: "Cash collected" })).toBeTruthy();
    expect(db.calls.some((c) => c.fn === "rider_collect_cash")).toBe(false);
  });

  it("says so when the amount changed since the page last looked, and shows the new amount", async () => {
    db.runs = [{ ...PICKED }];
    open();
    await screen.findByText("Wanjiru");
    fireEvent.click(box().getByRole("button", { name: "Cash collected" }));
    // The manager edits the order while the rider is counting.
    db.runs = [{ ...PICKED, total_ksh: 1900, subtotal_ksh: 1700 }];
    fireEvent.click(box().getByRole("button", { name: "Yes, I have KSh 1,640" }));
    await screen.findByText("The amount for this order is now KSh 1,900. Check the order and try again.");
    expect(box().getByText("Collect KSh 1,900")).toBeTruthy();
    expect(delivered().disabled).toBe(true);
  });

  it("sends an M-Pesa code to the office, tidied up, and keeps Delivered locked while it waits", async () => {
    db.runs = [{ ...PICKED }];
    open();
    await screen.findByText("Wanjiru");
    fireEvent.click(box().getByRole("button", { name: "Paid by M-Pesa" }));
    expect(box().getByText(/A message on a phone can be faked/)).toBeTruthy();
    typeCode(" sgr7 xy12ab ");
    fireEvent.click(box().getByRole("button", { name: "Send to the office" }));

    await screen.findByText("M-Pesa code SGR7XY12AB is with the office. Do not hand over yet. The answer shows here by itself.");
    expect(db.calls.find((c) => c.fn === "rider_report_mpesa")?.args).toEqual({ p_delivery_id: "d-1", p_ref: "SGR7XY12AB" });
    expect(delivered().disabled).toBe(true);
    expect(line("Wanjiru").textContent).toContain("M-Pesa being checked \u00b7 KSh 1,640");
  });

  it("does not send a code that cannot be an M-Pesa code", async () => {
    db.runs = [{ ...PICKED }];
    open();
    await screen.findByText("Wanjiru");
    fireEvent.click(box().getByRole("button", { name: "Paid by M-Pesa" }));
    fireEvent.click(box().getByRole("button", { name: "Send to the office" }));
    expect(box().getByRole("alert").textContent).toBe("Type the M-Pesa code from the customer's message.");
    typeCode("SGR7XY");
    fireEvent.click(box().getByRole("button", { name: "Send to the office" }));
    expect(box().getByRole("alert").textContent).toBe(
      "An M-Pesa code is 10 letters and numbers, like SGR7XY12AB. Check it and type it again."
    );
    expect(db.calls.some((c) => c.fn === "rider_report_mpesa")).toBe(false);
  });

  it("unlocks Delivered when the office confirms the payment, and tells the rider", async () => {
    db.runs = [{ ...PICKED, pay_claim_ref: "SGR7XY12AB", pay_claim_at: "2026-11-30T09:01:00Z" }];
    open();
    await screen.findByText("Wanjiru");
    expect(delivered().disabled).toBe(true);

    office.confirms("d-1");
    await check();
    await screen.findByText("Paid: KSh 1,640 by M-Pesa, confirmed by the office.");
    expect(screen.getByText("Payment confirmed for Wanjiru. You can hand over the order.")).toBeTruthy();
    expect(delivered().disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "OK: Wanjiru" }));
    expect(screen.queryByText(/Payment confirmed for Wanjiru/)).toBeNull();
  });

  it("stays locked when the office does not find the money, and offers cash or another code", async () => {
    db.runs = [{ ...PICKED, pay_claim_ref: "SGR7XY12AB", pay_claim_at: "2026-11-30T09:01:00Z" }];
    open();
    await screen.findByText("Wanjiru");

    office.doesNotFind("d-1");
    await check();
    await screen.findByText("The office did not find the M-Pesa payment for Wanjiru. Do not hand over.");
    expect(box().getByText(/The office did not find a payment with code SGR7XY12AB\. Do not hand over\./)).toBeTruthy();
    expect(line("Wanjiru").textContent).toContain("M-Pesa not found \u00b7 collect KSh 1,640");
    expect(delivered().disabled).toBe(true);
    expect(box().getByRole("button", { name: "Take cash instead" })).toBeTruthy();
    expect(box().getByRole("button", { name: "Send another M-Pesa code" })).toBeTruthy();
  });

  it("refuses a code that is already on another order", async () => {
    db.usedCodes = ["SGR7XY12AB"];
    db.runs = [{ ...PICKED }];
    open();
    await screen.findByText("Wanjiru");
    fireEvent.click(box().getByRole("button", { name: "Paid by M-Pesa" }));
    typeCode("SGR7XY12AB");
    fireEvent.click(box().getByRole("button", { name: "Send to the office" }));
    await screen.findByText("This M-Pesa code is already on another order. Do not hand over. Call the office.");
    expect(delivered().disabled).toBe(true);
    expect(line("Wanjiru").textContent).toContain("Unpaid \u00b7 collect KSh 1,640");
  });

  it("shows the database's refusal if a delivered call gets through while the order is unpaid", async () => {
    // The page believes the order is paid; the office has since undone the payment.
    db.runs = [{ ...PICKED, is_paid: true, pay_method: "mpesa" }];
    open();
    await screen.findByText("Wanjiru");
    db.runs = [{ ...PICKED }];
    fireEvent.click(delivered());
    await screen.findByText(/This order is not paid\. Do not hand it over\./);
    expect(screen.getByText("Wanjiru")).toBeTruthy();
    await waitFor(() => expect(delivered().disabled).toBe(true));
    // The reason stays through the next background check, until the rider has read it.
    await check();
    expect(screen.getByText(/This order is not paid\. Do not hand it over\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    expect(screen.queryByText(/This order is not paid/)).toBeNull();
  });

  it("lets an order with nothing to pay be delivered", async () => {
    db.runs = [{ ...PICKED, total_ksh: 0, subtotal_ksh: 0, delivery_fee_ksh: 0 }];
    open();
    await screen.findByText("Wanjiru");
    expect(screen.getByText("Nothing to pay on this order. You can hand it over.")).toBeTruthy();
    expect(delivered().disabled).toBe(false);
  });

  it("shows cash still to hand in from earlier deliveries", async () => {
    db.cash = { orders: 3, total_ksh: 5400 };
    db.runs = [{ ...RUN }];
    open();
    await screen.findByText("Wanjiru");
    expect((await screen.findByRole("note")).textContent).toBe(
      "Cash with you: KSh 5,400 from 3 orders. Hand it in at the butchery."
    );
  });
});

describe("show map", () => {
  const maps = () => screen.queryAllByTestId("run-map").map((m) => m.textContent);
  const mapButton = () => screen.getByRole("button", { name: /^(Show|Hide) map$/ });

  beforeEach(() => at("2026-11-30T09:00:00Z"));

  it("is one button under the list, and no map is open until it is pressed", async () => {
    db.runs = [{ ...RUN }, { ...OTIENO }];
    open();
    await screen.findByText("Otieno");
    expect(screen.getAllByRole("button", { name: "Show map" })).toHaveLength(1);
    expect(mapButton().getAttribute("aria-expanded")).toBe("false");
    // Under the list: after the last order in the page.
    expect(row("Otieno", 2).compareDocumentPosition(mapButton()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(maps()).toEqual([]);
  });

  it("shows every customer's pin, numbered as in the list", async () => {
    db.runs = [{ ...RUN }, { ...OTIENO }];
    open();
    await screen.findByText("Otieno");
    fireEvent.click(mapButton());
    expect(maps()).toEqual(["map on all stops: 1 Wanjiru, 2 Otieno"]);
    expect(mapButton().textContent).toBe("Hide map");
    fireEvent.click(mapButton());
    expect(maps()).toEqual([]);
  });

  it("goes to the customer whose order is open, and follows when another is opened", async () => {
    db.runs = [{ ...RUN }, { ...OTIENO }];
    open();
    await screen.findByText("Otieno");
    fireEvent.click(line("Otieno", 2));
    fireEvent.click(mapButton());
    expect(maps()).toEqual(["map on d-2: 1 Wanjiru, 2 Otieno"]);
    fireEvent.click(line("Wanjiru"));
    expect(maps()).toEqual(["map on d-1: 1 Wanjiru, 2 Otieno"]);
    expect(mapMounts.count).toBe(1);
  });

  it("opens the order of a pin that is tapped", async () => {
    db.runs = [{ ...RUN }, { ...OTIENO }];
    open();
    await screen.findByText("Otieno");
    fireEvent.click(mapButton());
    fireEvent.click(screen.getByRole("button", { name: "pin 2" }));
    expect(line("Otieno", 2).getAttribute("aria-expanded")).toBe("true");
    expect(maps()).toEqual(["map on d-2: 1 Wanjiru, 2 Otieno"]);
  });

  it("leaves an order without a pin off the map, keeps the list numbers, and says what to use instead", async () => {
    db.runs = [{ ...RUN, drop_lat: null, drop_lng: null }, { ...OTIENO }];
    open();
    await screen.findByText("Otieno");
    fireEvent.click(line("Wanjiru"));
    const first = within(row("Wanjiru"));
    expect(first.queryByRole("link", { name: "Navigate" })).toBeNull();
    expect(first.getByText("No pin on this order.")).toBeTruthy();
    expect(first.getByText("Use the address above, or call the customer.")).toBeTruthy();
    fireEvent.click(mapButton());
    expect(maps()).toEqual(["map on all stops: 2 Otieno"]);
  });

  it("offers no map when no order has a pin", async () => {
    db.runs = [{ ...RUN, drop_lat: null, drop_lng: null }];
    open();
    await screen.findByText("Wanjiru");
    expect(screen.queryByRole("button", { name: "Show map" })).toBeNull();
    expect(screen.getByText(/None of these orders has a pin, so there is no map/)).toBeTruthy();
  });

  it("does not rebuild an open map when a background check finds nothing new", async () => {
    db.runs = [{ ...RUN }];
    open();
    await screen.findByText("Wanjiru");
    fireEvent.click(mapButton());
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
    fireEvent.click(mapButton());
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

  it("drops the New mark from an order once it is opened", async () => {
    db.runs = [{ ...RUN }];
    open();
    await screen.findByText("Wanjiru");
    db.runs = [{ ...RUN }, { ...LATER }];
    fireEvent(window, new Event("focus"));
    await screen.findByText("New");
    fireEvent.click(line("Otieno", 2));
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

  it("plays when the office answers about an M-Pesa code, and not for the rider's own cash", async () => {
    db.runs = [{ ...RUN, delivery_status: "picked_up", pay_claim_ref: "SGR7XY12AB" }, { ...LATER, delivery_status: "picked_up" }];
    open();
    await screen.findByText("Otieno");
    office.confirms("d-1");
    await check();
    await screen.findByText("Payment confirmed for Wanjiru. You can hand over the order.");
    expect(audio.rings()).toBe(1);

    fireEvent.click(line("Otieno", 2));
    fireEvent.click(screen.getByRole("button", { name: "Cash collected" }));
    fireEvent.click(screen.getByRole("button", { name: /^Yes, I have/ }));
    await screen.findByText(/^Paid: KSh 1,640 in cash/);
    await check();
    expect(audio.rings()).toBe(1);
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
