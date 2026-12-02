// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

/**
 * The audit trail against a stand-in for the database function audit_trail().
 * The stand-in filters and pages a list of rows the way the real function
 * does, records what it was asked, and can be made to refuse or to answer
 * late. The rows are copies of real ones, so the wording is checked on the
 * shapes the database really holds.
 */
type Row = Record<string, unknown>;

const ADMIN = { id: "1bd3d015-9838-4d77-9cbe-faf17c2f97d0", name: "Nyama Admin", role: "admin", email: "owner@example.com" };
const MANAGER = { id: "66fd3090-95e1-4454-bee4-d7b9afd4235d", name: "Demo Manager", role: "manager", email: "demo-manager@kwamaiko.test" };
const STEVE = "8f9709e2-e7d1-4793-885f-407922edb944";
const GONE = "3ac5b213-2e65-49ab-b7bc-54cf2d20a578";

const base = { rider_name: null, staff_name: null, subject_role: null, subject_gone: false };

const ROWS: Row[] = [
  {
    ...base, id: 139, at: "2026-12-02T16:05:58Z", actor: ADMIN, action: "order.edited", object_type: "orders",
    object_id: "1e746b46-fe85-4b28-b611-e8b4d9eab940", subject: "Demo Customer",
    details: {
      by_role: "admin", changed: ["time"],
      before: { receiver: "Demo Customer", due_from: "2026-12-03T07:00:00+00:00", due_by: "2026-12-03T09:00:00+00:00", total_ksh: 5800 },
      after: { receiver: "Demo Customer", due_from: "2026-12-02T16:00:00+00:00", due_by: "2026-12-02T18:00:00+00:00", total_ksh: 5800 },
    },
  },
  {
    ...base, id: 131, at: "2026-12-02T08:10:00Z", actor: ADMIN, action: "shop.settings_changed", object_type: "shop_settings",
    object_id: "shop", subject: null, details: { by_role: "admin", changes: { delivery_fee_ksh: { from: 200, to: 250 } } },
  },
  {
    ...base, id: 130, at: "2026-11-30T18:03:13Z", actor: null, action: "staff.removed", object_type: "profiles",
    object_id: GONE, subject: "demo-admin@kwamaiko.test", subject_gone: true,
    details: { by: "maintenance, at the owner's request", role: "admin", email: "demo-admin@kwamaiko.test", reason: "Owner account is to be the only admin" },
  },
  {
    ...base, id: 122, at: "2026-11-30T17:35:31Z", actor: MANAGER, action: "menu.price_changed", object_type: "menu_items",
    object_id: "9eacee18-cadb-4f75-9c66-6b58f76f12ac", subject: "Beef Premium",
    details: { name: "Beef Premium", to_ksh: 900, by_role: "manager", from_ksh: 720 },
  },
  {
    ...base, id: 64, at: "2026-11-30T13:22:46Z", actor: MANAGER, action: "staff.register", object_type: "profiles",
    object_id: STEVE, subject: "Mbeche Steve", subject_role: "assistant_manager",
    details: { role: "assistant_manager", email: "usmbeche@gmail.com" },
  },
  {
    ...base, id: 63, at: "2026-11-30T13:22:46Z", actor: MANAGER, action: "profile.privilege_change", object_type: "profiles",
    object_id: STEVE, subject: "Mbeche Steve", subject_role: "assistant_manager",
    details: { source: "system", new_role: "assistant_manager", old_role: "customer", new_active: true, old_active: true },
  },
];

const PEOPLE = [
  { id: MANAGER.id, name: "Demo Manager", role: "manager", gone: false },
  { id: STEVE, name: "Mbeche Steve", role: "assistant_manager", gone: false },
  { id: ADMIN.id, name: "Nyama Admin", role: "admin", gone: false },
  { id: GONE, name: "demo-admin@kwamaiko.test", role: null, gone: true },
];

const state = {
  rows: [] as Row[],
  refuse: null as string | null,
  /** When set, answers wait until release() is called. */
  hold: [] as Array<() => void>,
  holding: false,
  asked: [] as Row[],
};

/** The shop day of a row: Nairobi is three hours ahead of UTC all year. */
const dayOf = (at: string) => new Date(Date.parse(at) + 3 * 3600_000).toISOString().slice(0, 10);

function answer(args: Row) {
  const match = state.rows.filter((r) => {
    const actor = r.actor as { id: string } | null;
    if (args.p_person && actor?.id !== args.p_person && r.object_id !== args.p_person) return false;
    if (args.p_action && r.action !== args.p_action) return false;
    if (args.p_from && dayOf(r.at as string) < (args.p_from as string)) return false;
    if (args.p_to && dayOf(r.at as string) > (args.p_to as string)) return false;
    return true;
  });
  const after = match.filter((r) => args.p_before == null || (r.id as number) < (args.p_before as number));
  const limit = args.p_limit as number;
  return {
    rows: after.slice(0, limit),
    more: after.length > limit,
    total: match.length,
    people: PEOPLE,
    actions: [...new Set(state.rows.map((r) => r.action as string))],
  };
}

const client = {
  rpc: async (fn: string, args: Row) => {
    state.asked.push({ fn, ...args });
    if (state.holding) await new Promise<void>((go) => state.hold.push(go));
    if (fn !== "audit_trail") return { data: null, error: { message: `unknown function ${fn}` } };
    if (state.refuse) return { data: null, error: { message: state.refuse } };
    return { data: answer(args), error: null };
  },
};

vi.mock("../lib/supabase", () => ({ isSupabaseConfigured: true, getSupabase: () => client }));

import AuditTrail from "./AuditTrail";
import * as auditTrail from "../lib/auditTrail";

beforeEach(() => {
  // Wednesday 2 December 2026, 21:00 in Nairobi. Only Date is faked, so waiting still works.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-02T18:00:00Z"));
  state.rows = ROWS.map((r) => ({ ...r }));
  state.refuse = null;
  state.hold = [];
  state.holding = false;
  state.asked = [];
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const trail = () => screen.getByRole("region", { name: "Audit trail" });
const entries = () => within(trail()).getAllByRole("listitem").filter((li) => li.querySelector("time"));
const texts = () => entries().map((li) => li.querySelector("p + p")!.textContent);
const loaded = () => waitFor(() => expect(screen.getByRole("status").textContent).not.toBe("Loading…"));
const lastAsk = () => state.asked[state.asked.length - 1]!;
const choose = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("the audit trail", () => {
  it("says who did what in words, newest first, under the day it happened", async () => {
    render(<AuditTrail />);
    await loaded();
    expect(within(trail()).getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Today", "Mon 30 Nov"]);
    expect(texts()).toEqual([
      "Edited order #1e746b for Demo Customer.",
      "Changed the delivery fee from KSh 200 to KSh 250.",
      "Removed the staff account of demo-admin@kwamaiko.test (Admin).",
      "Changed the price of Beef Premium from KSh 720 to KSh 900.",
      "Registered Mbeche Steve as Assistant manager.",
      "Changed the role of Mbeche Steve from Customer to Assistant manager.",
    ]);
    const first = within(entries()[0]!);
    expect(first.getByText("Nyama Admin")).toBeTruthy();
    expect(first.getByText("Admin")).toBeTruthy();
    expect(first.getByText("19:05")).toBeTruthy();
    expect(first.getByText("Order edited")).toBeTruthy();
    expect(first.getByText("Time: Thu 3 Dec, 10:00–12:00 → Wed 2 Dec, 19:00–21:00")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("6 entries");
  });

  it("shows no ids, codes or raw data anywhere", async () => {
    render(<AuditTrail />);
    await loaded();
    const text = trail().textContent ?? "";
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    expect(text).not.toMatch(/[{}"]/);
    for (const code of ["order.edited", "shop.settings_changed", "staff.removed", "menu.price_changed", "profile.privilege_change", "by_role", "delivery_fee_ksh", "assistant_manager"]) {
      expect(text, code).not.toContain(code);
    }
  });

  it("names maintenance when nobody was signed in", async () => {
    render(<AuditTrail />);
    await loaded();
    const removed = within(entries()[2]!);
    expect(removed.getByText("Maintenance")).toBeTruthy();
    expect(removed.getByText("at the owner's request")).toBeTruthy();
    expect(removed.getByText("Reason: Owner account is to be the only admin")).toBeTruthy();
  });

  it("asks for the newest fifty with no filters to begin with", async () => {
    render(<AuditTrail />);
    await loaded();
    expect(state.asked).toEqual([{ fn: "audit_trail", p_person: null, p_action: null, p_from: null, p_to: null, p_before: null, p_limit: 50 }]);
  });
});

describe("filters", () => {
  it("lists people by name and role, with removed accounts apart", async () => {
    render(<AuditTrail />);
    await loaded();
    const person = screen.getByLabelText("Person") as HTMLSelectElement;
    expect([...person.options].map((o) => o.textContent)).toEqual([
      "Everyone", "Demo Manager · Manager", "Mbeche Steve · Assistant manager", "Nyama Admin · Admin", "demo-admin@kwamaiko.test",
    ]);
    const group = person.querySelector("optgroup")!;
    expect(group.label).toBe("Accounts since removed");
    expect([...group.querySelectorAll("option")].map((o) => o.textContent)).toEqual(["demo-admin@kwamaiko.test"]);
  });

  it("filters by person, whether they did it or it was done to them", async () => {
    render(<AuditTrail />);
    await loaded();
    choose("Person", STEVE);
    await waitFor(() => expect(texts()).toHaveLength(2));
    expect(lastAsk().p_person).toBe(STEVE);
    expect(texts()).toEqual(["Registered Mbeche Steve as Assistant manager.", "Changed the role of Mbeche Steve from Customer to Assistant manager."]);
    expect(screen.getByRole("status").textContent).toBe("2 entries");
  });

  it("filters by action, named in plain words", async () => {
    render(<AuditTrail />);
    await loaded();
    const action = screen.getByLabelText("Action") as HTMLSelectElement;
    expect([...action.options].map((o) => o.textContent)).toEqual([
      "Every action", "Order edited", "Price changed", "Role or access changed", "Shop settings changed", "Staff account removed", "Staff registered",
    ]);
    choose("Action", "menu.price_changed");
    await waitFor(() => expect(texts()).toEqual(["Changed the price of Beef Premium from KSh 720 to KSh 900."]));
    expect(lastAsk().p_action).toBe("menu.price_changed");
  });

  it("filters by day, both days included", async () => {
    render(<AuditTrail />);
    await loaded();
    choose("From day", "2026-11-30");
    choose("To day", "2026-11-30");
    await waitFor(() => expect(texts()).toHaveLength(4));
    expect(lastAsk()).toMatchObject({ p_from: "2026-11-30", p_to: "2026-11-30" });
    expect(within(trail()).getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Mon 30 Nov"]);
  });

  it("has shortcuts for today and the last seven days", async () => {
    render(<AuditTrail />);
    await loaded();
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    await waitFor(() => expect(texts()).toHaveLength(2));
    expect(lastAsk()).toMatchObject({ p_from: "2026-12-02", p_to: "2026-12-02" });
    fireEvent.click(screen.getByRole("button", { name: "Last 7 days" }));
    await waitFor(() => expect(texts()).toHaveLength(6));
    expect(lastAsk()).toMatchObject({ p_from: "2026-11-26", p_to: "2026-12-02" });
  });

  it("combines the filters, and clears them all at once", async () => {
    render(<AuditTrail />);
    await loaded();
    const clear = screen.getByRole("button", { name: "Clear filters" }) as HTMLButtonElement;
    expect(clear.disabled).toBe(true);
    choose("Person", MANAGER.id);
    choose("Action", "staff.register");
    choose("From day", "2026-11-30");
    await waitFor(() => expect(texts()).toEqual(["Registered Mbeche Steve as Assistant manager."]));
    expect(lastAsk()).toMatchObject({ p_person: MANAGER.id, p_action: "staff.register", p_from: "2026-11-30", p_to: null, p_before: null });
    fireEvent.click(clear);
    await waitFor(() => expect(texts()).toHaveLength(6));
    expect(lastAsk()).toMatchObject({ p_person: null, p_action: null, p_from: null, p_to: null });
    expect((screen.getByLabelText("Person") as HTMLSelectElement).value).toBe("");
  });

  it("says so when nothing matches, and when nothing was ever logged", async () => {
    render(<AuditTrail />);
    await loaded();
    choose("From day", "2026-01-01");
    choose("To day", "2026-01-02");
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Nothing matches these filters."));
    expect(within(trail()).queryAllByRole("listitem")).toHaveLength(0);
    cleanup();
    state.rows = [];
    render(<AuditTrail />);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Nothing has been logged yet."));
  });

  it("does not ask the database when the first day is after the last, and says why", async () => {
    render(<AuditTrail />);
    await loaded();
    choose("From day", "2026-12-02");
    await waitFor(() => expect(state.asked).toHaveLength(2));
    choose("To day", "2026-12-01");
    expect((await screen.findByRole("alert")).textContent).toBe("The first day is after the last day. Change one of the two days.");
    expect(state.asked).toHaveLength(2);
    expect(within(trail()).queryAllByRole("listitem")).toHaveLength(0);
    choose("To day", "2026-12-02");
    await waitFor(() => expect(texts()).toHaveLength(2));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("older entries", () => {
  beforeEach(() => {
    vi.spyOn(auditTrail, "trailArgs").mockImplementation((f, before = null) => ({
      p_person: f.person || null, p_action: f.action || null, p_from: f.from || null, p_to: f.to || null, p_before: before, p_limit: 2,
    }));
  });

  it("carries on from the oldest one shown, and counts what is shown", async () => {
    render(<AuditTrail />);
    await loaded();
    expect(texts()).toHaveLength(2);
    expect(screen.getByRole("status").textContent).toBe("Showing 2 of 6 entries");
    fireEvent.click(screen.getByRole("button", { name: "Show older entries" }));
    await waitFor(() => expect(texts()).toHaveLength(4));
    expect(lastAsk().p_before).toBe(131);
    expect(screen.getByRole("status").textContent).toBe("Showing 4 of 6 entries");
    fireEvent.click(screen.getByRole("button", { name: "Show older entries" }));
    await waitFor(() => expect(texts()).toHaveLength(6));
    expect(lastAsk().p_before).toBe(122);
    expect(entries().map((li) => li.querySelector("time")!.getAttribute("datetime"))).toEqual(ROWS.map((r) => r.at));
    expect(screen.queryByRole("button", { name: "Show older entries" })).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("6 entries");
  });

  it("starts again from the newest when a filter changes", async () => {
    render(<AuditTrail />);
    await loaded();
    fireEvent.click(screen.getByRole("button", { name: "Show older entries" }));
    await waitFor(() => expect(texts()).toHaveLength(4));
    choose("Person", MANAGER.id);
    await waitFor(() => expect(lastAsk().p_person).toBe(MANAGER.id));
    expect(lastAsk().p_before).toBeNull();
    await waitFor(() => expect(texts()).toEqual([
      "Changed the price of Beef Premium from KSh 720 to KSh 900.",
      "Registered Mbeche Steve as Assistant manager.",
    ]));
  });

  it("keeps what is shown when older entries cannot be fetched, and tries the same ones again", async () => {
    render(<AuditTrail />);
    await loaded();
    state.refuse = "Failed to fetch";
    fireEvent.click(screen.getByRole("button", { name: "Show older entries" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(texts()).toHaveLength(2);
    state.refuse = null;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(texts()).toHaveLength(4));
    expect(lastAsk().p_before).toBe(131);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("when the database does not answer as hoped", () => {
  it("shows the refusal and lets the admin try again", async () => {
    state.refuse = "Not permitted for role manager.";
    render(<AuditTrail />);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Not permitted for role manager.");
    expect(within(trail()).queryAllByRole("listitem")).toHaveLength(0);
    expect(screen.getByRole("status").textContent).toBe("");
    state.refuse = null;
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(texts()).toHaveLength(6));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not leave rows for other filters on screen when a filtered request fails", async () => {
    render(<AuditTrail />);
    await loaded();
    state.refuse = "Failed to fetch";
    choose("Action", "menu.price_changed");
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(within(trail()).queryAllByRole("listitem")).toHaveLength(0);
  });

  it("ignores a late answer to filters that have since changed", async () => {
    render(<AuditTrail />);
    await loaded();
    state.holding = true;
    choose("Action", "menu.price_changed");
    choose("Action", "staff.removed");
    await waitFor(() => expect(state.hold).toHaveLength(2));
    // The newer request is answered first, the older one after it.
    await act(async () => { state.hold[1]!(); });
    await waitFor(() => expect(texts()).toEqual(["Removed the staff account of demo-admin@kwamaiko.test (Admin)."]));
    await act(async () => { state.hold[0]!(); });
    await new Promise((r) => setTimeout(r, 20));
    expect(texts()).toEqual(["Removed the staff account of demo-admin@kwamaiko.test (Admin)."]);
    expect(screen.getByRole("status").textContent).toBe("1 entry");
  });

  it("copes with an answer that is not a page", async () => {
    vi.spyOn(client, "rpc").mockResolvedValueOnce({ data: null, error: null } as never);
    render(<AuditTrail />);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Nothing has been logged yet."));
  });
});

describe("after a change made on the admin page", () => {
  it("loads again, keeping the filters", async () => {
    const view = render(<AuditTrail refreshKey={0} />);
    await loaded();
    choose("Action", "staff.register");
    await waitFor(() => expect(texts()).toHaveLength(1));
    state.rows.unshift({
      ...base, id: 140, at: "2026-12-02T17:59:00Z", actor: ADMIN, action: "staff.register", object_type: "profiles",
      object_id: "aaaaaaaa-0000-4000-8000-000000000001", subject: "Achieng", subject_role: "kitchen", details: { role: "kitchen", email: "achieng@example.com" },
    });
    view.rerender(<AuditTrail refreshKey={1} />);
    await waitFor(() => expect(texts()).toEqual(["Registered Achieng as Kitchen.", "Registered Mbeche Steve as Assistant manager."]));
    expect(lastAsk()).toMatchObject({ p_action: "staff.register", p_before: null });
  });
});
