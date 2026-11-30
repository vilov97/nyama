import { describe, expect, it } from "vitest";
import {
  buildOrderEdit,
  editBlocker,
  editSavedText,
  editTotal,
  initialEditForm,
  itemsChanged,
  type EditLine,
  type EditableOrder,
  type OrderEditResult,
} from "./orderEdit";

const order: EditableOrder = {
  id: "o1",
  receiver: "Wanjiru",
  receiver_phone: "+254712000000",
  drop_address: "Westlands Rd 2",
  drop_note: null,
  kitchen_note: null,
  drop_lat: -1.26,
  drop_lng: 36.8,
  delivery_fee_ksh: 200,
  total_ksh: 950,
  is_paid: false,
  cook_status: "pending",
  delivery_status: "unassigned",
  due_from: "2026-11-30T07:00:00Z",
  due_by: "2026-11-30T08:30:00Z",
};

const lines = (): EditLine[] => [
  { id: "l1", menu_item_id: "m1", name: "Goat Choma Cut", unit: "kg", unit_price_ksh: 750, qty: 1, was_qty: 1 },
];
const form = () => initialEditForm(order, lines());

describe("buildOrderEdit", () => {
  it("sends nothing when nothing was touched", () => {
    expect(buildOrderEdit(order, form())).toEqual({});
  });

  it("sends only the fields that differ, trimmed", () => {
    const f = { ...form(), receiver: "  Mary Wambui ", dropNote: "Blue gate" };
    expect(buildOrderEdit(order, f)).toEqual({ receiver: "Mary Wambui", drop_note: "Blue gate" });
  });

  it("does not call the same phone number written another way a change", () => {
    expect(buildOrderEdit(order, { ...form(), phone: "0712 000 000" })).toEqual({});
    expect(buildOrderEdit(order, { ...form(), phone: "0722 111 222" })).toEqual({ receiver_phone: "0722 111 222" });
  });

  it("sends an emptied note so it can be cleared", () => {
    const noted = { ...order, drop_note: "Gate 2" };
    expect(buildOrderEdit(noted, { ...initialEditForm(noted, lines()), dropNote: " " })).toEqual({ drop_note: "" });
  });

  it("sends both halves of a moved pin, and nothing for the same pin", () => {
    expect(buildOrderEdit(order, { ...form(), pin: { lat: -1.3, lng: 36.7 } })).toEqual({ drop_lat: -1.3, drop_lng: 36.7 });
    expect(buildOrderEdit(order, { ...form(), pin: { lat: -1.26, lng: 36.8 } })).toEqual({});
  });

  it("sends a chosen time slot as date and window", () => {
    expect(buildOrderEdit(order, { ...form(), slot: "2026-12-01|w1200" })).toEqual({
      slot_date: "2026-12-01",
      window_code: "w1200",
    });
  });

  it("sends changed lines by id and new lines by menu item, and leaves untouched lines out", () => {
    const f = form();
    f.lines = [
      { ...f.lines[0]!, qty: 3 },
      { id: "l2", menu_item_id: "m2", name: "Beef", unit: "kg", unit_price_ksh: 600, qty: 2, was_qty: 2 },
      { id: "l3", menu_item_id: "m3", name: "Ribs", unit: "kg", unit_price_ksh: 900, qty: 0, was_qty: 1 },
      { id: null, menu_item_id: "m4", name: "Chicken", unit: "each", unit_price_ksh: 500, qty: 1, was_qty: 0 },
      { id: null, menu_item_id: "m5", name: "Added then removed", unit: "each", unit_price_ksh: 500, qty: 0, was_qty: 0 },
    ];
    expect(buildOrderEdit(order, f)).toEqual({
      items: [
        { id: "l1", qty: 3 },
        { id: "l3", qty: 0 },
        { menu_item_id: "m4", qty: 1 },
      ],
    });
  });
});

describe("totals", () => {
  it("adds the delivery fee to the goods", () => {
    expect(editTotal(lines(), 200)).toBe(950);
    expect(editTotal([{ ...lines()[0]!, qty: 3 }], 200)).toBe(2450);
  });

  it("knows whether the items were touched", () => {
    expect(itemsChanged(lines())).toBe(false);
    expect(itemsChanged([{ ...lines()[0]!, qty: 2 }])).toBe(true);
    expect(itemsChanged([...lines(), { ...lines()[0]!, id: null, qty: 0, was_qty: 0 }])).toBe(false);
  });
});

describe("editBlocker", () => {
  it("lets an untouched or valid form through", () => {
    expect(editBlocker(order, form())).toBeNull();
    expect(editBlocker(order, { ...form(), receiver: "Mary", phone: "0722111222" })).toBeNull();
  });

  it("names what is wrong with the receiver, phone and address", () => {
    expect(editBlocker(order, { ...form(), receiver: "M" })).toMatch(/name of the person/);
    expect(editBlocker(order, { ...form(), phone: "12345" })).toMatch(/Kenyan mobile number/);
    expect(editBlocker(order, { ...form(), address: "x" })).toMatch(/street, building or house/);
  });

  it("does not complain about a blank that was already blank", () => {
    const bare = { ...order, receiver: null, receiver_phone: null, drop_address: null };
    expect(editBlocker(bare, { ...initialEditForm(bare, lines()), dropNote: "Gate" })).toBeNull();
  });

  it("refuses an order with every line removed", () => {
    expect(editBlocker(order, { ...form(), lines: [{ ...lines()[0]!, qty: 0 }] })).toBe("An order needs at least one item.");
  });

  it("refuses a new total on a paid order but allows other changes to it", () => {
    const paid = { ...order, is_paid: true };
    expect(editBlocker(paid, { ...initialEditForm(paid, lines()), lines: [{ ...lines()[0]!, qty: 2 }] })).toMatch(
      /paid \(KSh 950\).*undo the payment under Money/
    );
    expect(editBlocker(paid, { ...initialEditForm(paid, lines()), dropNote: "Blue gate" })).toBeNull();
  });
});

describe("editSavedText", () => {
  const result: OrderEditResult = {
    order_id: "o1",
    changed: ["address", "items"],
    total_ksh: 1700,
    was_total_ksh: 950,
    back_to_kitchen: false,
    kitchen_told: false,
    due_from: order.due_from,
    due_by: order.due_by,
  };

  it("says what changed and the new total", () => {
    expect(editSavedText("Wanjiru", result)).toBe(
      "Saved Wanjiru's order: address, items. New total KSh 1,700 (was KSh 950)."
    );
  });

  it("leaves the total out when it did not move", () => {
    expect(editSavedText("Wanjiru", { ...result, changed: ["phone"], total_ksh: 950 })).toBe(
      "Saved Wanjiru's order: phone."
    );
  });

  it("says when the kitchen was told or the order went back", () => {
    expect(editSavedText("Wanjiru", { ...result, kitchen_told: true })).toMatch(/The kitchen has been told\.$/);
    expect(editSavedText("Wanjiru", { ...result, kitchen_told: true, back_to_kitchen: true })).toMatch(
      /It was ready, so it went back to the kitchen\.$/
    );
  });
});
