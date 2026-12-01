// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

/**
 * The shop setup screen against a stand-in backend. The stand-in keeps the
 * settings and the slots, applies each change the way the database functions
 * do, and records every call, so a test can check what the person sees and
 * what was asked of the database.
 */
type Row = Record<string, unknown>;
type Call = { fn: string; args: Row };
type Win = {
  code: string; start_time: string; end_time: string; capacity: number; is_active: boolean;
  shift_code: string; upcoming: number; busiest_day: number; used: boolean;
};

const state = {
  admin: true,
  calls: [] as Call[],
  settings: { delivery_fee_ksh: 200, asap_minutes: 90, pickup_minutes: 45, days_ahead: 6, updated_at: "2026-11-27T15:17:15Z" },
  windows: [] as Win[],
  /** The next write is refused with this text, as the database would. */
  refuse: null as string | null,
  /** The read is refused with this text. */
  refuseRead: null as string | null,
  nextCode: 1,
};

const win = (code: string, start: string, end: string, over: Partial<Win> = {}): Win => ({
  code, start_time: start, end_time: end, capacity: 12, is_active: true, shift_code: "morning",
  upcoming: 0, busiest_day: 0, used: false, ...over,
});

const rpc = async (fn: string, args: Row = {}) => {
  state.calls.push({ fn, args });
  if (fn === "shop_setup") {
    if (state.refuseRead) return { data: null, error: { message: state.refuseRead } };
    return {
      data: {
        can_edit_settings: state.admin,
        settings: { ...state.settings },
        hours: { opens: "07:00", closes: "21:00" },
        windows: state.windows.map((w) => ({ ...w })),
      },
      error: null,
    };
  }
  if (state.refuse) {
    const message = state.refuse;
    state.refuse = null;
    return { data: null, error: { message } };
  }
  switch (fn) {
    case "shop_settings_set":
      Object.assign(state.settings, {
        delivery_fee_ksh: args.p_delivery_fee_ksh, asap_minutes: args.p_asap_minutes,
        pickup_minutes: args.p_pickup_minutes, days_ahead: args.p_days_ahead,
      });
      return { data: { changed: true }, error: null };
    case "delivery_window_save": {
      const values = {
        start_time: args.p_start as string, end_time: args.p_end as string,
        capacity: args.p_capacity as number, is_active: args.p_active as boolean,
      };
      if (args.p_code === null) {
        const code = `w${state.nextCode++}`;
        state.windows.push(win(code, values.start_time, values.end_time, values));
        return { data: { code, created: true, changed: true }, error: null };
      }
      const found = state.windows.find((w) => w.code === args.p_code);
      if (!found) return { data: null, error: { message: "That slot no longer exists." } };
      Object.assign(found, values);
      return { data: { code: found.code, created: false, changed: true }, error: null };
    }
    case "delivery_window_remove":
      state.windows = state.windows.filter((w) => w.code !== args.p_code);
      return { data: { code: args.p_code, removed: true }, error: null };
    default:
      return { data: null, error: { message: `unknown function ${fn}` } };
  }
};

vi.mock("../../lib/supabase", () => ({
  isSupabaseConfigured: true,
  getSupabase: () => ({ rpc }),
}));

import ShopSetupPanel from "./ShopSetupPanel";

const callsTo = (fn: string) => state.calls.filter((c) => c.fn === fn);
const DASH = "\u2013";
const slot = (label: string) => screen.getByRole("listitem", { name: `Slot ${label}` });
const slotLabels = () =>
  screen.getAllByRole("listitem").filter((li) => li.getAttribute("aria-label")?.startsWith("Slot ")).map((li) => li.getAttribute("aria-label"));
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const confirmSpy = () => vi.spyOn(window, "confirm");

const show = async () => {
  render(<ShopSetupPanel />);
  await screen.findByRole("heading", { name: "Time slots" });
};

beforeEach(() => {
  state.admin = true;
  state.calls = [];
  state.settings = { delivery_fee_ksh: 200, asap_minutes: 90, pickup_minutes: 45, days_ahead: 6, updated_at: "2026-11-27T15:17:15Z" };
  state.windows = [
    win("m1", "08:00", "10:00"),
    win("m2", "10:00", "12:00"),
    win("e2", "19:00", "21:00", { shift_code: "evening" }),
  ];
  state.refuse = null;
  state.refuseRead = null;
  state.nextCode = 1;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("loading", () => {
  it("shows the reason when the setup cannot be read, and no form", async () => {
    state.refuseRead = "Only a manager or the admin can do that.";
    render(<ShopSetupPanel />);
    expect(await screen.findByText("Only a manager or the admin can do that.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save settings" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add slot" })).toBeNull();
  });
});

describe("shop settings, admin", () => {
  const box = (label: string) => screen.getByLabelText(label) as HTMLInputElement;

  it("shows the current values and nothing to save", async () => {
    await show();
    expect(box("Delivery fee (KSh)").value).toBe("200");
    expect(box("Delivery time (minutes)").value).toBe("90");
    expect(box("Pickup time (minutes)").value).toBe("45");
    expect(box("Book ahead (days)").value).toBe("6");
    expect((screen.getByRole("button", { name: "Save settings" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText(/Not saved yet/)).toBeNull();
    expect(screen.getByText(/Opening hours: 07:00 to 21:00/)).toBeTruthy();
  });

  it("previews a change in words, then saves all four values and says what changed", async () => {
    await show();
    type(box("Delivery fee (KSh)"), "250");
    type(box("Book ahead (days)"), "1");
    expect(screen.getByText("Delivery fee: KSh 200 to KSh 250")).toBeTruthy();
    expect(screen.getByText("Book ahead: today and the next 6 days to today and tomorrow")).toBeTruthy();
    expect(callsTo("shop_settings_set")).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    const done = await screen.findByRole("status");
    expect(callsTo("shop_settings_set").map((c) => c.args)).toEqual([
      { p_delivery_fee_ksh: 250, p_asap_minutes: 90, p_pickup_minutes: 45, p_days_ahead: 1 },
    ]);
    expect(done.textContent).toBe(
      "Saved. Delivery fee: KSh 200 to KSh 250. Book ahead: today and the next 6 days to today and tomorrow. Orders already placed keep their fee and times."
    );
    expect(box("Delivery fee (KSh)").value).toBe("250");
    expect(screen.queryByText(/Not saved yet/)).toBeNull();
    expect((screen.getByRole("button", { name: "Save settings" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it.each([
    ["Delivery fee (KSh)", "10001", "Delivery fee: enter a whole number from 0 to 10,000."],
    ["Delivery fee (KSh)", "", "Delivery fee: enter a whole number from 0 to 10,000."],
    ["Delivery time (minutes)", "5", "Delivery time: enter a whole number from 15 to 480."],
    ["Pickup time (minutes)", "45.5", "Pickup time: enter a whole number from 10 to 480."],
    ["Book ahead (days)", "31", "Book ahead: enter a whole number from 0 to 30."],
  ])("refuses %s = %j without asking the database", async (label, value, message) => {
    await show();
    type(box(label), value);
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    expect((await screen.findByRole("alert")).textContent).toBe(message);
    expect(box(label).getAttribute("aria-invalid")).toBe("true");
    expect(callsTo("shop_settings_set")).toHaveLength(0);
  });

  it("puts the boxes back with Undo changes", async () => {
    await show();
    type(box("Delivery fee (KSh)"), "999");
    fireEvent.click(screen.getByRole("button", { name: "Undo changes" }));
    expect(box("Delivery fee (KSh)").value).toBe("200");
    expect(screen.queryByRole("button", { name: "Undo changes" })).toBeNull();
    expect(callsTo("shop_settings_set")).toHaveLength(0);
  });

  it("does not call the database when the typed values equal the saved ones", async () => {
    await show();
    type(box("Delivery fee (KSh)"), "0200");
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    expect((await screen.findByRole("status")).textContent).toBe("Nothing to save: these are the current settings.");
    expect(callsTo("shop_settings_set")).toHaveLength(0);
    expect(box("Delivery fee (KSh)").value).toBe("200");
  });

  it("shows the database's refusal and keeps what was typed", async () => {
    await show();
    state.refuse = "Confirm your authenticator code first.";
    type(box("Delivery fee (KSh)"), "300");
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Confirm your authenticator code first.");
    expect(box("Delivery fee (KSh)").value).toBe("300");
    expect(state.settings.delivery_fee_ksh).toBe(200);
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("shop settings, manager", () => {
  it("shows the values in words with no boxes and no save button", async () => {
    state.admin = false;
    await show();
    expect(screen.getByText("KSh 200")).toBeTruthy();
    expect(screen.getByText("90 min")).toBeTruthy();
    expect(screen.getByText("45 min")).toBeTruthy();
    expect(screen.getByText("today and the next 6 days")).toBeTruthy();
    expect(screen.getByText("Only the admin can change these.")).toBeTruthy();
    expect(screen.queryByLabelText("Delivery fee (KSh)")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save settings" })).toBeNull();
    // The slots are still the manager's to change.
    expect(screen.getByRole("button", { name: `Change 08:00 ${DASH} 10:00` })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add slot" })).toBeTruthy();
  });
});

describe("time slots", () => {
  it("lists the slots in time order with their number and what is booked", async () => {
    state.windows = [
      win("e2", "19:00", "21:00", { upcoming: 5, busiest_day: 2, used: true }),
      win("m1", "08:00", "10:00"),
      win("m2", "10:00", "12:00", { is_active: false, capacity: 20 }),
    ];
    await show();
    expect(slotLabels()).toEqual([`Slot 08:00 ${DASH} 10:00`, `Slot 10:00 ${DASH} 12:00`, `Slot 19:00 ${DASH} 21:00`]);
    expect(screen.getByText("2 of 3 slots on, up to 24 booked orders a day.")).toBeTruthy();
    const evening = within(slot(`19:00 ${DASH} 21:00`));
    expect(evening.getByText("5 orders booked ahead, 2 on the busiest day")).toBeTruthy();
    expect(evening.getByText("On")).toBeTruthy();
    const off = within(slot(`10:00 ${DASH} 12:00`));
    expect(off.getByText("Off")).toBeTruthy();
    expect(off.getByText("None booked")).toBeTruthy();
    expect(off.getByRole("button", { name: `Switch on 10:00 ${DASH} 12:00` })).toBeTruthy();
  });

  it("says so when no slot is on", async () => {
    state.windows = [win("m1", "08:00", "10:00", { is_active: false })];
    await show();
    expect(screen.getByText("No slot is on: customers can only order as soon as possible.")).toBeTruthy();
  });

  it("offers Remove only for a slot that never had an order", async () => {
    state.windows = [win("m1", "08:00", "10:00", { used: true }), win("m2", "10:00", "12:00")];
    await show();
    expect(screen.queryByRole("button", { name: `Remove 08:00 ${DASH} 10:00` })).toBeNull();
    expect(screen.getByRole("button", { name: `Remove 10:00 ${DASH} 12:00` })).toBeTruthy();
  });

  it("switches an empty slot off without asking, keeping its times and number", async () => {
    const ask = confirmSpy();
    await show();
    fireEvent.click(screen.getByRole("button", { name: `Switch off 08:00 ${DASH} 10:00` }));
    expect((await screen.findByRole("status")).textContent).toBe(
      `08:00 ${DASH} 10:00 is off. Customers are no longer offered it.`
    );
    expect(ask).not.toHaveBeenCalled();
    expect(callsTo("delivery_window_save").map((c) => c.args)).toEqual([
      { p_code: "m1", p_start: "08:00", p_end: "10:00", p_capacity: 12, p_active: false },
    ]);
    expect(within(slot(`08:00 ${DASH} 10:00`)).getByText("Off")).toBeTruthy();
    expect(screen.getByText("2 of 3 slots on, up to 24 booked orders a day.")).toBeTruthy();
  });

  it("asks first when the slot has orders booked, and does nothing on No", async () => {
    state.windows = [win("m1", "08:00", "10:00", { upcoming: 3, busiest_day: 3, used: true })];
    const ask = confirmSpy().mockReturnValue(false);
    await show();
    fireEvent.click(screen.getByRole("button", { name: `Switch off 08:00 ${DASH} 10:00` }));
    expect(ask).toHaveBeenCalledWith(
      `Switch off 08:00 ${DASH} 10:00? 3 orders already booked in this slot. They stay booked; no new orders are taken.`
    );
    expect(callsTo("delivery_window_save")).toHaveLength(0);
    ask.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: `Switch off 08:00 ${DASH} 10:00` }));
    await waitFor(() => expect(callsTo("delivery_window_save")).toHaveLength(1));
    expect(callsTo("delivery_window_save")[0].args.p_active).toBe(false);
  });

  it("switches a slot back on", async () => {
    state.windows = [win("m1", "08:00", "10:00", { is_active: false, capacity: 7 })];
    await show();
    fireEvent.click(screen.getByRole("button", { name: `Switch on 08:00 ${DASH} 10:00` }));
    expect((await screen.findByRole("status")).textContent).toBe(`08:00 ${DASH} 10:00 is on. Customers can book it again.`);
    expect(callsTo("delivery_window_save")[0].args).toEqual({
      p_code: "m1", p_start: "08:00", p_end: "10:00", p_capacity: 7, p_active: true,
    });
  });

  it("changes a slot's times and number, keeping it on", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: `Change 08:00 ${DASH} 10:00` }));
    const form = within(screen.getByRole("form", { name: `Change 08:00 ${DASH} 10:00` }));
    expect((form.getByLabelText("Starts") as HTMLInputElement).value).toBe("08:00");
    expect((form.getByLabelText("Orders a day") as HTMLInputElement).value).toBe("12");
    type(form.getByLabelText("Starts"), "07:30");
    type(form.getByLabelText("Ends"), "09:30");
    type(form.getByLabelText("Orders a day"), "20");
    fireEvent.click(form.getByRole("button", { name: "Save slot" }));
    expect((await screen.findByRole("status")).textContent).toBe(`Saved. 07:30 ${DASH} 09:30 takes 20 a day.`);
    expect(callsTo("delivery_window_save").map((c) => c.args)).toEqual([
      { p_code: "m1", p_start: "07:30", p_end: "09:30", p_capacity: 20, p_active: true },
    ]);
    expect(slotLabels()[0]).toBe(`Slot 07:30 ${DASH} 09:30`);
    expect(screen.queryByRole("form", { name: /^Change/ })).toBeNull();
  });

  it("keeps a switched-off slot off when it is changed", async () => {
    state.windows = [win("m1", "08:00", "10:00", { is_active: false })];
    await show();
    fireEvent.click(screen.getByRole("button", { name: `Change 08:00 ${DASH} 10:00` }));
    type(screen.getByLabelText("Orders a day", { selector: "#slot-m1-capacity" }), "30");
    fireEvent.click(screen.getByRole("button", { name: "Save slot" }));
    await waitFor(() => expect(callsTo("delivery_window_save")).toHaveLength(1));
    expect(callsTo("delivery_window_save")[0].args).toMatchObject({ p_capacity: 30, p_active: false });
  });

  it("warns while editing a booked slot that booked orders keep the old time", async () => {
    state.windows = [win("m1", "08:00", "10:00", { upcoming: 2, busiest_day: 2, used: true })];
    await show();
    fireEvent.click(screen.getByRole("button", { name: `Change 08:00 ${DASH} 10:00` }));
    const form = within(screen.getByRole("form", { name: `Change 08:00 ${DASH} 10:00` }));
    expect(form.queryByText(/already booked/)).toBeNull();
    type(form.getByLabelText("Ends"), "11:00");
    expect(form.getByText(`2 orders already booked in this slot. They keep the old time, 08:00 ${DASH} 10:00.`)).toBeTruthy();
    type(form.getByLabelText("Ends"), "10:00");
    type(form.getByLabelText("Orders a day"), "1");
    expect(form.getByText("2 already booked on the busiest day, more than 1. They stay booked; that day takes no more.")).toBeTruthy();
  });

  it.each([
    ["10:00", "09:00", "12", "The slot must end after it starts."],
    ["08:00", "08:20", "12", "A slot must be at least 30 minutes long."],
    ["06:00", "09:00", "12", "The slot must be inside opening hours, 07:00 to 21:00."],
    ["10:00", "12:00", "12", "There is already a slot from 10:00 to 12:00."],
    ["08:00", "10:00", "0", "Orders per slot: enter a whole number from 1 to 500. To stop taking orders, switch the slot off."],
  ])("refuses a change to %s-%s with %s orders without asking the database", async (start, end, capacity, message) => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: `Change 08:00 ${DASH} 10:00` }));
    const form = within(screen.getByRole("form", { name: `Change 08:00 ${DASH} 10:00` }));
    type(form.getByLabelText("Starts"), start);
    type(form.getByLabelText("Ends"), end);
    type(form.getByLabelText("Orders a day"), capacity);
    fireEvent.click(form.getByRole("button", { name: "Save slot" }));
    expect(within(slot(`08:00 ${DASH} 10:00`)).getByRole("alert").textContent).toBe(message);
    expect(callsTo("delivery_window_save")).toHaveLength(0);
  });

  it("closes the form without a call when nothing was changed, or on Cancel", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: `Change 08:00 ${DASH} 10:00` }));
    fireEvent.click(screen.getByRole("button", { name: "Save slot" }));
    expect(screen.queryByRole("form", { name: /^Change/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: `Change 08:00 ${DASH} 10:00` }));
    type(screen.getByLabelText("Orders a day", { selector: "#slot-m1-capacity" }), "99");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("form", { name: /^Change/ })).toBeNull();
    expect(callsTo("delivery_window_save")).toHaveLength(0);
    expect(within(slot(`08:00 ${DASH} 10:00`)).getByText("12")).toBeTruthy();
  });

  it("shows the database's refusal on the slot and leaves the form open", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: `Change 08:00 ${DASH} 10:00` }));
    state.refuse = "Confirm your authenticator code first.";
    type(screen.getByLabelText("Orders a day", { selector: "#slot-m1-capacity" }), "15");
    fireEvent.click(screen.getByRole("button", { name: "Save slot" }));
    expect((await within(slot(`08:00 ${DASH} 10:00`)).findByRole("alert")).textContent).toBe(
      "Confirm your authenticator code first."
    );
    expect(screen.getByRole("form", { name: `Change 08:00 ${DASH} 10:00` })).toBeTruthy();
    expect(state.windows[0].capacity).toBe(12);
  });

  it("adds a slot, switched on, and clears the form", async () => {
    await show();
    const form = within(screen.getByRole("form", { name: "Add a slot" }));
    expect((form.getByLabelText("Orders a day") as HTMLInputElement).value).toBe("12");
    type(form.getByLabelText("Starts"), "13:00");
    type(form.getByLabelText("Ends"), "15:00");
    type(form.getByLabelText("Orders a day"), "8");
    fireEvent.click(form.getByRole("button", { name: "Add slot" }));
    expect((await screen.findByRole("status")).textContent).toBe(
      `Added 13:00 ${DASH} 15:00, 8 a day. Customers can book it now.`
    );
    expect(callsTo("delivery_window_save").map((c) => c.args)).toEqual([
      { p_code: null, p_start: "13:00", p_end: "15:00", p_capacity: 8, p_active: true },
    ]);
    expect(slotLabels()).toEqual([
      `Slot 08:00 ${DASH} 10:00`, `Slot 10:00 ${DASH} 12:00`, `Slot 13:00 ${DASH} 15:00`, `Slot 19:00 ${DASH} 21:00`,
    ]);
    expect((form.getByLabelText("Starts") as HTMLInputElement).value).toBe("");
    expect(screen.getByText("4 of 4 slots on, up to 44 booked orders a day.")).toBeTruthy();
  });

  it("refuses a new slot with no times, or the times of an existing one", async () => {
    await show();
    const form = within(screen.getByRole("form", { name: "Add a slot" }));
    fireEvent.click(form.getByRole("button", { name: "Add slot" }));
    expect(form.getByRole("alert").textContent).toBe("Enter a start and an end time.");
    type(form.getByLabelText("Starts"), "19:00");
    type(form.getByLabelText("Ends"), "21:00");
    fireEvent.click(form.getByRole("button", { name: "Add slot" }));
    expect(form.getByRole("alert").textContent).toBe("There is already a slot from 19:00 to 21:00.");
    expect(callsTo("delivery_window_save")).toHaveLength(0);
  });

  it("mentions an overlap with other slots but allows it", async () => {
    await show();
    const form = within(screen.getByRole("form", { name: "Add a slot" }));
    type(form.getByLabelText("Starts"), "09:00");
    type(form.getByLabelText("Ends"), "11:00");
    expect(
      form.getByText(`Overlaps 08:00 ${DASH} 10:00 and 10:00 ${DASH} 12:00. That is allowed; a customer sees both.`)
    ).toBeTruthy();
    fireEvent.click(form.getByRole("button", { name: "Add slot" }));
    await waitFor(() => expect(callsTo("delivery_window_save")).toHaveLength(1));
  });

  it("removes an unused slot after asking, and not on No", async () => {
    const ask = confirmSpy().mockReturnValue(false);
    await show();
    fireEvent.click(screen.getByRole("button", { name: `Remove 10:00 ${DASH} 12:00` }));
    expect(ask).toHaveBeenCalledWith(`Remove the 10:00 ${DASH} 12:00 slot? This cannot be undone.`);
    expect(callsTo("delivery_window_remove")).toHaveLength(0);
    ask.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: `Remove 10:00 ${DASH} 12:00` }));
    expect((await screen.findByRole("status")).textContent).toBe(`The 10:00 ${DASH} 12:00 slot was removed.`);
    expect(callsTo("delivery_window_remove").map((c) => c.args)).toEqual([{ p_code: "m2" }]);
    expect(slotLabels()).toEqual([`Slot 08:00 ${DASH} 10:00`, `Slot 19:00 ${DASH} 21:00`]);
  });

  it("shows why when the database will not remove a slot", async () => {
    confirmSpy().mockReturnValue(true);
    await show();
    state.refuse = "Orders have been booked in this slot. Switch it off instead.";
    fireEvent.click(screen.getByRole("button", { name: `Remove 10:00 ${DASH} 12:00` }));
    expect((await within(slot(`10:00 ${DASH} 12:00`)).findByRole("alert")).textContent).toBe(
      "Orders have been booked in this slot. Switch it off instead."
    );
    expect(slotLabels()).toHaveLength(3);
  });

  it("does not throw away settings being typed when a slot is saved", async () => {
    await show();
    type(screen.getByLabelText("Delivery fee (KSh)"), "350");
    fireEvent.click(screen.getByRole("button", { name: `Switch off 08:00 ${DASH} 10:00` }));
    await screen.findByRole("status");
    expect((screen.getByLabelText("Delivery fee (KSh)") as HTMLInputElement).value).toBe("350");
    expect(screen.getByText("Delivery fee: KSh 200 to KSh 350")).toBeTruthy();
  });
});
