import { describe, expect, it } from "vitest";
import {
  NO_FILTERS,
  actionLabel,
  actionOptions,
  actorText,
  countText,
  entryText,
  filtersProblem,
  groupByDay,
  hasFilters,
  parseTrail,
  searchCountText,
  searchRows,
  searchText,
  searchWords,
  trailArgs,
  trailDay,
  type TrailRow,
} from "./auditTrail";

/** Wednesday 2 December 2026 in Nairobi. */
const TODAY = "2026-12-02";

const row = (o: Partial<TrailRow>): TrailRow => ({
  id: 1,
  at: "2026-12-02T16:05:58Z",
  actor: { id: "a-1", name: "Wairimu", email: "wairimu@example.com", role: "manager" },
  action: "order.edited",
  object_type: "orders",
  object_id: "1e746b46-fe85-4b28-b611-e8b4d9eab940",
  subject: "Demo Customer",
  subject_role: null,
  subject_gone: false,
  rider_name: null,
  staff_name: null,
  details: {},
  ...o,
});

const said = (o: Partial<TrailRow>) => entryText(row(o), TODAY);

/** No sentence or line may carry an id, a code or raw data. */
const readable = (o: Partial<TrailRow>) => {
  const { text, lines } = said(o);
  for (const s of [text, ...lines]) {
    expect(s, s).not.toMatch(/[{}[\]"]/);
    expect(s, s).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    expect(s, s).not.toMatch(/\b[a-z]+_[a-z_]+\b/);
    expect(s, s).not.toMatch(/undefined|null|NaN|\[object/);
  }
};

describe("who did it", () => {
  it("is the person's name, with the role they held then", () => {
    expect(actorText(row({ details: { by_role: "assistant_manager" } }))).toEqual({ name: "Wairimu", note: "Assistant manager" });
  });

  it("falls back to the role they hold now, and to the email when there is no name", () => {
    expect(actorText(row({}))).toEqual({ name: "Wairimu", note: "Manager" });
    expect(actorText(row({ actor: { id: "a", name: null, email: "x@example.com", role: "rider" } })).name).toBe("x@example.com");
  });

  it("names a removed account by the email the log kept", () => {
    expect(actorText(row({ actor: null, details: { actor_email: "old@example.com", actor_removed: "account deleted 2026-11-24" } })))
      .toEqual({ name: "old@example.com", note: "account since removed" });
  });

  it("says maintenance when the change was made in the database for the owner", () => {
    expect(actorText(row({ actor: null, details: { by: "maintenance, at the owner's request" } })))
      .toEqual({ name: "Maintenance", note: "at the owner's request" });
  });

  it("says system when nobody was signed in", () => {
    expect(actorText(row({ actor: null, details: { source: "system" } }))).toEqual({ name: "System", note: "no person signed in" });
  });
});

describe("what happened, in words", () => {
  it("an order's time was moved", () => {
    const o = {
      details: {
        changed: ["time"],
        by_role: "admin",
        before: { phone: "+254757004423", due_by: "2026-12-03T09:00:00+00:00", address: "Spring valley 52", due_from: "2026-12-03T07:00:00+00:00", receiver: "Demo Customer", total_ksh: 5800 },
        after: { phone: "+254757004423", due_by: "2026-12-02T18:00:00+00:00", address: "Spring valley 52", due_from: "2026-12-02T16:00:00+00:00", receiver: "Demo Customer", total_ksh: 5800 },
      },
    };
    expect(said(o)).toEqual({
      text: "Edited order #1e746b for Demo Customer.",
      lines: ["Time: Thu 3 Dec, 10:00–12:00 → Wed 2 Dec, 19:00–21:00"],
    });
    readable(o);
  });

  it("an order's name, phone, address, pin, notes and items were changed", () => {
    const o = {
      details: {
        changed: ["receiver", "phone", "address", "pin", "rider note", "kitchen note", "items"],
        before: { receiver: "Otieno", phone: "+254712000003", address: null, total_ksh: 2400 },
        after: { receiver: "Otieno K.", phone: "+254712000004", address: "Kilimani Rd 9", total_ksh: 3050 },
      },
    };
    expect(said(o).lines).toEqual([
      "Name: Otieno → Otieno K.",
      "Phone: +254712000003 → +254712000004",
      "Address: none → Kilimani Rd 9",
      "Map pin moved",
      "Note for the rider changed",
      "Note for the kitchen changed",
      "Items changed",
      "Total: KSh 2,400 → KSh 3,050",
    ]);
    readable(o);
  });

  it("an order that has since been removed still names the receiver, and says it is gone", () => {
    const o = { subject: "Otieno", subject_gone: true, details: { changed: ["pin"], before: {}, after: {} } };
    expect(said(o)).toEqual({ text: "Edited order #1e746b for Otieno.", lines: ["Map pin moved", "This order has since been removed"] });
  });

  it("a payment was recorded, and taken back", () => {
    const paid = { action: "order.payment", details: { paid: true, was_paid: false, method: "mpesa", ref: "QK12AB34", total_ksh: 1570 } };
    expect(said(paid)).toEqual({ text: "Marked order #1e746b for Demo Customer as paid: KSh 1,570 by M-Pesa.", lines: ["Reference: QK12AB34"] });
    readable(paid);
    const undone = { action: "order.payment", details: { paid: false, was_paid: true, method: null, ref: null, total_ksh: 1570 } };
    expect(said(undone)).toEqual({ text: "Marked order #1e746b for Demo Customer as not paid (KSh 1,570).", lines: [] });
    readable(undone);
  });

  it("a rider collected cash at the door", () => {
    const o = { action: "order.payment", details: { paid: true, was_paid: false, method: "cash", ref: null, total_ksh: 1570, collected_by: "rider" } };
    expect(said(o)).toEqual({
      text: "Collected KSh 1,570 in cash at the door for order #1e746b for Demo Customer.",
      lines: ["Recorded by the rider. The cash is with the rider until the office receives it"],
    });
    readable(o);
  });

  it("a rider sent an M-Pesa code, which is not a payment", () => {
    const o = { action: "order.payment_reported", details: { method: "mpesa", ref: "SGR7XY12AB", total_ksh: 1570 } };
    expect(said(o)).toEqual({
      text: "Sent M-Pesa code SGR7XY12AB for order #1e746b for Demo Customer (KSh 1,570) to the office to check.",
      lines: ["A report from the rider, not a payment: the order stays unpaid until the office confirms"],
    });
    readable(o);
  });

  it("the office confirmed the code a rider sent", () => {
    const o = {
      action: "order.payment",
      rider_name: "Kip",
      details: { paid: true, was_paid: false, method: "mpesa", ref: "SGR7XY12AB", total_ksh: 1570, reported_ref: "SGR7XY12AB", rider_id: "cf0884a3-aeaa-487c-98f6-ef8f5ed978f9" },
    };
    expect(said(o)).toEqual({
      text: "Marked order #1e746b for Demo Customer as paid: KSh 1,570 by M-Pesa.",
      lines: ["Reference: SGR7XY12AB", "The code was sent by Kip and found on the till"],
    });
    readable(o);
    const other = { ...o, details: { ...o.details, ref: "QWE4RTY5UI" } };
    expect(said(other).lines).toEqual(["Reference: QWE4RTY5UI", "Kip had sent code SGR7XY12AB"]);
  });

  it("the office did not find the money for a code", () => {
    const o = {
      action: "order.payment_not_found",
      rider_name: "Kip",
      details: { ref: "SGR7XY12AB", total_ksh: 1570, rider_id: "cf0884a3-aeaa-487c-98f6-ef8f5ed978f9" },
    };
    expect(said(o)).toEqual({
      text: "Did not find an M-Pesa payment with code SGR7XY12AB for order #1e746b for Demo Customer (KSh 1,570).",
      lines: ["Kip was told not to hand over"],
    });
    readable(o);
  });

  it("a code that is already on another order was tried", () => {
    const o = {
      action: "order.payment_code_reused",
      details: { ref: "SGR7XY12AB", total_ksh: 1570, other_order: "5a11ce00-0000-4000-8000-000000000001" },
    };
    expect(said(o)).toEqual({
      text: "Tried M-Pesa code SGR7XY12AB for order #1e746b for Demo Customer, but it is already on order #5a11ce.",
      lines: ["Refused: one payment pays one order. Worth a look"],
    });
    readable(o);
  });

  it("the office received a rider's cash", () => {
    const o = {
      action: "rider.cash_received",
      object_type: "profiles",
      object_id: "cf0884a3-aeaa-487c-98f6-ef8f5ed978f9",
      subject: "Kip",
      details: { orders: 2, total_ksh: 4140, order_ids: ["5a11ce00-0000-4000-8000-000000000001", "1e746b46-fe85-4b28-b611-e8b4d9eab940"] },
    };
    expect(said(o)).toEqual({ text: "Received KSh 4,140 in cash from Kip, for 2 orders.", lines: ["Orders: #5a11ce, #1e746b"] });
    readable(o);
  });

  it("an order was sent back to the kitchen", () => {
    const o = {
      action: "order.returned_to_kitchen",
      rider_name: "Kip",
      details: { reason: "Ribs missing from the pack", by_role: "manager", was_picked_up: true, rider_id: "cf0884a3-aeaa-487c-98f6-ef8f5ed978f9" },
    };
    expect(said(o)).toEqual({
      text: "Sent order #1e746b for Demo Customer back to the kitchen.",
      lines: ["Reason: Ribs missing from the pack", "Rider: Kip, who had already picked it up"],
    });
    readable(o);
  });

  it("an order was placed for a staff member", () => {
    const o = {
      action: "order.placed_for_staff",
      subject: "Kip",
      staff_name: "Kip",
      details: { staff_id: "cf0884a3-aeaa-487c-98f6-ef8f5ed978f9", staff_role: "rider", placed_by_role: "manager", total_ksh: 1200 },
    };
    expect(said(o)).toEqual({ text: "Placed order #1e746b for Kip (Rider): KSh 1,200.", lines: [] });
    readable(o);
  });

  it("a price was changed", () => {
    const o = { action: "menu.price_changed", object_type: "menu_items", subject: "Beef Premium", details: { name: "Beef Premium", to_ksh: 900, by_role: "manager", from_ksh: 720 } };
    expect(said(o)).toEqual({ text: "Changed the price of Beef Premium from KSh 720 to KSh 900.", lines: [] });
    readable(o);
  });

  it("one shop setting was changed", () => {
    const o = { action: "shop.settings_changed", object_type: "shop_settings", object_id: "shop", subject: null, details: { by_role: "admin", changes: { delivery_fee_ksh: { from: 200, to: 250 } } } };
    expect(said(o)).toEqual({ text: "Changed the delivery fee from KSh 200 to KSh 250.", lines: [] });
    readable(o);
  });

  it("several shop settings were changed at once", () => {
    const o = {
      action: "shop.settings_changed", object_type: "shop_settings", object_id: "shop", subject: null,
      details: { by_role: "admin", changes: { delivery_fee_ksh: { from: 200, to: 0 }, asap_minutes: { from: 90, to: 60 }, pickup_minutes: { from: 45, to: 30 }, days_ahead: { from: 6, to: 7 } } },
    };
    expect(said(o)).toEqual({
      text: "Changed the shop settings.",
      lines: [
        "Delivery fee from KSh 200 to KSh 0",
        "Delivery time for orders wanted now from 90 to 60 minutes",
        "Pickup time for orders wanted now from 45 to 30 minutes",
        "How far ahead customers can book from 6 to 7 days",
      ],
    });
    readable(o);
  });

  it("a time slot was added, changed and removed", () => {
    const slot = { object_type: "delivery_windows", object_id: "m1" };
    const added = { ...slot, action: "delivery_window.created", subject: "08:00–10:00", details: { start_time: "08:00", end_time: "10:00", capacity: 12, is_active: true, shift_code: "morning", by_role: "manager" } };
    expect(said(added)).toEqual({ text: "Added a time slot, 08:00–10:00, for up to 12 orders.", lines: [] });
    readable(added);

    const changed = { ...slot, action: "delivery_window.changed", subject: "09:00–10:00", details: { by_role: "manager", changes: { start_time: { from: "08:00", to: "09:00" }, capacity: { from: 12, to: 10 }, is_active: { from: true, to: false } } } };
    expect(said(changed)).toEqual({
      text: "Changed the time slot 09:00–10:00.",
      lines: ["Starts: 08:00 → 09:00", "Orders per slot: 12 → 10", "Switched off: customers can no longer pick it"],
    });
    readable(changed);

    const removed = { ...slot, action: "delivery_window.removed", subject: null, subject_gone: true, details: { start_time: "08:00", end_time: "10:00", capacity: 12, is_active: false, by_role: "admin" } };
    expect(said(removed)).toEqual({ text: "Removed the time slot 08:00–10:00, which took up to 12 orders.", lines: [] });
    readable(removed);

    const changedThenRemoved = { ...slot, action: "delivery_window.changed", subject: null, subject_gone: true, details: { changes: { capacity: { from: 12, to: 10 } } } };
    expect(said(changedThenRemoved).text).toBe("Changed a time slot that has since been removed.");
  });

  const person = { object_type: "profiles", object_id: "cf0884a3-aeaa-487c-98f6-ef8f5ed978f9", subject: "Kip", subject_role: "rider" as const };

  it("a role was changed", () => {
    const o = { ...person, action: "profile.privilege_change", details: { source: "system", new_role: "rider", old_role: "customer", new_active: true, old_active: true } };
    expect(said(o)).toEqual({ text: "Changed the role of Kip from Customer to Rider.", lines: [] });
    readable(o);
  });

  it("an account was switched off, and back on", () => {
    const off = { ...person, action: "profile.privilege_change", details: { new_role: "rider", old_role: "rider", new_active: false, old_active: true } };
    expect(said(off).text).toBe("Switched the account of Kip off.");
    const on = { ...person, action: "profile.privilege_change", details: { new_role: "rider", old_role: "rider", new_active: true, old_active: false } };
    expect(said(on).text).toBe("Switched the account of Kip back on.");
  });

  it("someone changed their own role", () => {
    const o = {
      ...person, action: "profile.privilege_change",
      actor: { id: person.object_id, name: "Kip", email: null, role: "rider" as const },
      details: { new_role: "rider", old_role: "admin", new_active: true, old_active: true },
    };
    expect(said(o).text).toBe("Changed the role of their own account from Admin to Rider.");
  });

  it("staff were registered, made staff, given a new password, switched off and removed", () => {
    expect(said({ ...person, action: "staff.register", details: { role: "rider", email: "kip@example.com" } }))
      .toEqual({ text: "Registered Kip as Rider.", lines: ["Email: kip@example.com"] });
    expect(said({ ...person, action: "staff.promote", details: { role: "kitchen", email: "kip@example.com" } }).text)
      .toBe("Made Kip, who had a customer account, Kitchen.");
    expect(said({ ...person, action: "staff.password_reset", details: { role: "rider" } }))
      .toEqual({ text: "Reset the password of Kip.", lines: [] });
    expect(said({ ...person, action: "staff.retired", details: { by: "maintenance, at the owner's request", email: "kip@example.com", reason: "Seed account replaced", reversible: "Admin > Switch on" } }))
      .toEqual({ text: "Switched off the staff account of Kip.", lines: ["Can be undone: Admin > Switch on", "Email: kip@example.com", "Reason: Seed account replaced"] });
    const removed = { ...person, subject: "demo-admin@kwamaiko.test", subject_gone: true, action: "staff.removed", details: { by: "maintenance, at the owner's request", role: "admin", email: "demo-admin@kwamaiko.test", reason: "Owner account is to be the only admin" } };
    expect(said(removed)).toEqual({
      text: "Removed the staff account of demo-admin@kwamaiko.test (Admin).",
      lines: ["Reason: Owner account is to be the only admin"],
    });
    readable(removed);
  });

  it("a customer account was created, and removed with its orders", () => {
    expect(said({ ...person, subject: "Demo Customer", action: "customer.created", details: { by: "maintenance, at the owner's request", role: "customer", email: "demo-customer@kwamaiko.test", reason: "Demo login for testing" } }))
      .toEqual({ text: "Created a customer account for Demo Customer.", lines: ["Email: demo-customer@kwamaiko.test", "Reason: Demo login for testing"] });
    const removed = {
      ...person, subject: "rbac-customer-a@kwamaiko.test", subject_gone: true, action: "customer.removed",
      details: { by: "maintenance, at the owner's request", email: "rbac-customer-a@kwamaiko.test", reason: "Test customer account removed with its test orders", kept_in: "archive.removed_records, batch test-customers-2026-11-24", orders_removed: 9 },
    };
    expect(said(removed)).toEqual({
      text: "Removed the customer account of rbac-customer-a@kwamaiko.test.",
      lines: [
        "9 orders were removed with it",
        "A copy is kept in archive.removed_records, batch test-customers-2026-11-24",
        "Reason: Test customer account removed with its test orders",
      ],
    });
  });

  it("says an account is gone when the row is about one that was removed later", () => {
    const o = { ...person, subject: "rbac-rider@kwamaiko.test", subject_gone: true, action: "profile.privilege_change", details: { new_role: "rider", old_role: "customer", new_active: true, old_active: true } };
    expect(said(o)).toEqual({
      text: "Changed the role of rbac-rider@kwamaiko.test from Customer to Rider.",
      lines: ["This account has since been removed"],
    });
  });

  it("spells out an action it has never heard of, with every detail, and no raw data", () => {
    const o = {
      action: "stock.count_fixed", object_type: "menu_items", subject: "Goat Ribs",
      details: { by_role: "manager", qty_kg: { from: 3, to: 5.5 }, checked: true, note: "", shelf: { row: 2, side: "left" }, tags: ["cold", "front"] },
    };
    expect(said(o)).toEqual({
      text: "Stock count fixed: Goat Ribs.",
      lines: ["Qty kg: 3 → 5.5", "Checked: yes", "Note: none", "Shelf: row 2, side left", "Tags: cold, front"],
    });
    readable(o);
  });

  it("shows a detail a known action did not have before, rather than dropping it", () => {
    expect(said({ action: "menu.price_changed", object_type: "menu_items", subject: "Chicken", details: { from_ksh: 700, to_ksh: 750, approved_by: "Owner" } }).lines)
      .toEqual(["Approved by: Owner"]);
  });
});

describe("labels for the action filter", () => {
  it("names the known actions in plain words", () => {
    expect(actionLabel("order.edited")).toBe("Order edited");
    expect(actionLabel("profile.privilege_change")).toBe("Role or access changed");
    expect(actionLabel("delivery_window.created")).toBe("Time slot added");
  });

  it("turns an unknown code into words", () => {
    expect(actionLabel("stock.count_fixed")).toBe("Stock count fixed");
  });

  it("lists each action once, by label", () => {
    expect(actionOptions(["staff.removed", "order.edited", "order.edited", "menu.price_changed"])).toEqual([
      { value: "order.edited", label: "Order edited" },
      { value: "menu.price_changed", label: "Price changed" },
      { value: "staff.removed", label: "Staff account removed" },
    ]);
  });
});

describe("days", () => {
  it("heads a day as Today, Yesterday or its date", () => {
    expect(trailDay("2026-12-02", TODAY)).toBe("Today");
    expect(trailDay("2026-12-01", TODAY)).toBe("Yesterday");
    expect(trailDay("2026-11-30", TODAY)).toBe("Mon 30 Nov");
    expect(trailDay("2025-12-31", TODAY)).toBe("Wed 31 Dec 2025");
  });

  it("puts rows under the shop day they happened on, not the UTC day", () => {
    const days = groupByDay(
      [
        row({ id: 3, at: "2026-12-02T05:00:00Z" }),
        // 23:30 UTC on the 1st is 02:30 on the 2nd in Nairobi.
        row({ id: 2, at: "2026-12-01T23:30:00Z" }),
        row({ id: 1, at: "2026-12-01T20:59:00Z" }),
      ],
      TODAY
    );
    expect(days.map((d) => [d.label, d.rows.map((r) => r.id)])).toEqual([["Today", [3, 2]], ["Yesterday", [1]]]);
  });
});

describe("filters", () => {
  it("asks for everything when nothing is chosen", () => {
    expect(hasFilters(NO_FILTERS)).toBe(false);
    expect(trailArgs(NO_FILTERS)).toEqual({ p_person: null, p_action: null, p_from: null, p_to: null, p_before: null, p_limit: 50 });
  });

  it("passes the person, action and days, and where to carry on from", () => {
    const f = { person: "p-1", action: "order.edited", from: "2026-11-30", to: "2026-12-02" };
    expect(hasFilters(f)).toBe(true);
    expect(trailArgs(f, 120)).toEqual({ p_person: "p-1", p_action: "order.edited", p_from: "2026-11-30", p_to: "2026-12-02", p_before: 120, p_limit: 50 });
  });

  it("refuses a first day after the last day, and accepts one day or an open end", () => {
    expect(filtersProblem({ ...NO_FILTERS, from: "2026-12-02", to: "2026-12-01" })).toBe("The first day is after the last day.");
    expect(filtersProblem({ ...NO_FILTERS, from: "2026-12-02", to: "2026-12-02" })).toBeNull();
    expect(filtersProblem({ ...NO_FILTERS, from: "2026-12-02" })).toBeNull();
    expect(filtersProblem({ ...NO_FILTERS, to: "2026-12-02" })).toBeNull();
  });

  it("says how many entries there are", () => {
    expect(countText(43, 43, false)).toBe("43 entries");
    expect(countText(1, 1, true)).toBe("1 entry");
    expect(countText(50, 132, false)).toBe("Showing 50 of 132 entries");
    expect(countText(0, 0, true)).toBe("Nothing matches these filters.");
    expect(countText(0, 0, false)).toBe("Nothing has been logged yet.");
  });
});

describe("reading the database's answer", () => {
  it("takes a full answer as it is", () => {
    const page = parseTrail({
      rows: [{ id: 139, at: "2026-12-02T16:05:58Z", actor: { id: "a", name: "Nyama Admin", email: "o@example.com", role: "admin" }, action: "order.edited", object_type: "orders", object_id: "1e746b46", subject: "Demo Customer", subject_role: null, subject_gone: false, rider_name: null, staff_name: null, details: { changed: ["time"] } }],
      more: true, total: 77,
      people: [{ id: "a", name: "Nyama Admin", role: "admin", gone: false }],
      actions: ["order.edited"],
    });
    expect(page.rows[0]!.actor!.name).toBe("Nyama Admin");
    expect(page.rows[0]!.details).toEqual({ changed: ["time"] });
    expect([page.more, page.total]).toEqual([true, 77]);
    expect(page.people).toEqual([{ id: "a", name: "Nyama Admin", role: "admin", gone: false }]);
    expect(page.actions).toEqual(["order.edited"]);
  });

  it("makes an empty page of an answer that is not one, instead of failing", () => {
    for (const bad of [null, undefined, "x", 3, [], { rows: "no" }]) {
      expect(parseTrail(bad)).toEqual({ rows: [], more: false, total: 0, people: [], actions: [] });
    }
  });

  it("survives a row with parts missing", () => {
    const page = parseTrail({ rows: [{ id: 5, action: "order.edited" }, null, "x"], people: [{ name: "No id" }, { id: "p", name: "" }], actions: ["a.b", 4, ""] });
    expect(page.rows).toHaveLength(1);
    expect(page.rows[0]).toMatchObject({ id: 5, actor: null, subject: null, details: {}, at: "" });
    expect(entryText(page.rows[0]!, TODAY).text).toBe("Edited order #.");
    expect(page.people).toEqual([{ id: "p", name: "Unnamed account", role: null, gone: false }]);
    expect(page.actions).toEqual(["a.b"]);
  });
});

describe("search", () => {
  const price = row({ id: 2, at: "2026-11-30T17:35:31Z", action: "menu.price_changed", object_type: "menu_items", subject: "Beef Premium", details: { from_ksh: 720, to_ksh: 900, by_role: "manager" } });
  const edit = row({ id: 3, details: { changed: ["address"], before: { address: "Spring valley 52" }, after: { address: "Kilimani Rd 9" } } });
  const named = row({ id: 4, action: "staff.register", object_type: "profiles", object_id: "p", subject: "Wanjikũ Njoroge", details: { role: "kitchen", email: "w@example.com" } });
  const all = [edit, price, named];
  const ids = (q: string) => searchRows(all, q, TODAY).map((r) => r.id);

  it("splits what was typed into words", () => {
    expect(searchWords("  Beef   PRICE ")).toEqual(["beef", "price"]);
    expect(searchWords("   ")).toEqual([]);
  });

  it("returns everything when nothing was typed", () => {
    expect(ids("")).toEqual([3, 2, 4]);
    expect(ids("   ")).toEqual([3, 2, 4]);
  });

  it("finds by sentence, name, label, role, detail line, amount, order number, day and time", () => {
    expect(ids("price of beef")).toEqual([2]);
    expect(ids("wairimu")).toEqual([3, 2, 4]);
    expect(ids("price changed")).toEqual([2]);
    expect(ids("kitchen")).toEqual([4]);
    expect(ids("kilimani")).toEqual([3]);
    expect(ids("720")).toEqual([2]);
    expect(ids("#1e746b")).toEqual([3]);
    expect(ids("mon 30 nov")).toEqual([2]);
    expect(ids("today")).toEqual([3, 4]);
    expect(ids("20:35")).toEqual([2]);
    expect(ids("2026-11-30")).toEqual([2]);
  });

  it("needs every word, in any order and any letter case", () => {
    expect(ids("BEEF manager")).toEqual([2]);
    expect(ids("manager beef")).toEqual([2]);
    expect(ids("beef kitchen")).toEqual([]);
  });

  it("finds a name typed without its accents", () => {
    expect(ids("wanjiku")).toEqual([4]);
    expect(ids("Wanjikũ")).toEqual([4]);
  });

  it("searches only what is shown, never ids or codes", () => {
    const text = searchText(price, TODAY);
    expect(text).not.toContain("menu.price_changed");
    expect(text).not.toContain("by_role");
    expect(ids("menu.price_changed")).toEqual([]);
    expect(ids("fe85-4b28")).toEqual([]);
  });

  it("says how many were found, and when it did not read them all", () => {
    expect(searchCountText(3, 43, 43, " beef ")).toBe("3 entries found for “beef”.");
    expect(searchCountText(1, 43, 43, "beef")).toBe("1 entry found for “beef”.");
    expect(searchCountText(0, 43, 43, "beef")).toBe("Nothing found for “beef”.");
    expect(searchCountText(2, 1000, 2600, "beef")).toBe(
      "2 entries found for “beef” in the newest 1,000 of 2,600 entries. Set the days to search older ones."
    );
  });
});
