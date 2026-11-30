/**
 * What a manager may change on an order from Dispatch, as pure functions:
 * which fields differ, what the new total is, and why a change cannot be
 * saved. The database (public.order_edit) checks all of it again; this is so
 * the form can say what is wrong before a round trip.
 */
import { normalizeKePhone } from "./checkout";

export type EditableOrder = {
  id: string;
  receiver: string | null;
  receiver_phone: string | null;
  drop_address: string | null;
  drop_note: string | null;
  kitchen_note: string | null;
  drop_lat: number | null;
  drop_lng: number | null;
  delivery_fee_ksh: number;
  total_ksh: number;
  is_paid: boolean;
  cook_status: string;
  delivery_status: string;
  due_from: string;
  due_by: string;
};

/** One line in the edit form. `id` is null for a line added in this edit. */
export type EditLine = {
  id: string | null;
  menu_item_id: string | null;
  name: string;
  unit: string | null;
  unit_price_ksh: number;
  qty: number;
  was_qty: number;
};

export type OrderEditForm = {
  receiver: string;
  phone: string;
  address: string;
  dropNote: string;
  kitchenNote: string;
  pin: { lat: number; lng: number } | null;
  /** "" keeps the current time; otherwise "<slot_date>|<window_code>". */
  slot: string;
  lines: EditLine[];
};

/** What public.order_edit() answers. */
export type OrderEditResult = {
  order_id: string;
  changed: string[];
  total_ksh: number;
  was_total_ksh: number;
  back_to_kitchen: boolean;
  kitchen_told: boolean;
  due_from: string;
  due_by: string;
};

export function initialEditForm(order: EditableOrder, lines: EditLine[]): OrderEditForm {
  return {
    receiver: order.receiver ?? "",
    phone: order.receiver_phone ?? "",
    address: order.drop_address ?? "",
    dropNote: order.drop_note ?? "",
    kitchenNote: order.kitchen_note ?? "",
    pin: order.drop_lat != null && order.drop_lng != null ? { lat: order.drop_lat, lng: order.drop_lng } : null,
    slot: "",
    lines,
  };
}

export function itemsChanged(lines: readonly EditLine[]): boolean {
  return lines.some((l) => (l.id ? l.qty !== l.was_qty : l.qty > 0));
}

/** Goods plus the delivery fee, for the lines as they now stand. */
export function editTotal(lines: readonly EditLine[], feeKsh: number): number {
  return lines.reduce((sum, l) => sum + l.qty * l.unit_price_ksh, 0) + feeKsh;
}

/**
 * Only the keys that differ from the order, in the shape order_edit() takes.
 * An empty object means there is nothing to save.
 */
export function buildOrderEdit(order: EditableOrder, form: OrderEditForm): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  const receiver = form.receiver.trim();
  if (receiver !== (order.receiver ?? "")) patch.receiver = receiver;

  const phone = form.phone.trim();
  if (phone !== (order.receiver_phone ?? "") && normalizeKePhone(phone) !== order.receiver_phone) {
    patch.receiver_phone = phone;
  }

  const address = form.address.trim();
  if (address !== (order.drop_address ?? "")) patch.drop_address = address;

  const dropNote = form.dropNote.trim();
  if (dropNote !== (order.drop_note ?? "")) patch.drop_note = dropNote;

  const kitchenNote = form.kitchenNote.trim();
  if (kitchenNote !== (order.kitchen_note ?? "")) patch.kitchen_note = kitchenNote;

  if (form.pin && (form.pin.lat !== order.drop_lat || form.pin.lng !== order.drop_lng)) {
    patch.drop_lat = form.pin.lat;
    patch.drop_lng = form.pin.lng;
  }

  if (form.slot !== "") {
    const [slotDate, windowCode] = form.slot.split("|");
    patch.slot_date = slotDate;
    patch.window_code = windowCode;
  }

  if (itemsChanged(form.lines)) {
    patch.items = form.lines
      .filter((l) => (l.id ? l.qty !== l.was_qty : l.qty > 0))
      .map((l) => (l.id ? { id: l.id, qty: l.qty } : { menu_item_id: l.menu_item_id, qty: l.qty }));
  }
  return patch;
}

/** Why the form cannot be saved as it stands, in the manager's words; null when it can. */
export function editBlocker(order: EditableOrder, form: OrderEditForm): string | null {
  const patch = buildOrderEdit(order, form);
  if ("receiver" in patch && form.receiver.trim().length < 2) {
    return "Enter the name of the person receiving the order.";
  }
  if ("receiver_phone" in patch && normalizeKePhone(form.phone) === null) {
    return "Enter a Kenyan mobile number, for example 0712 345 678.";
  }
  if ("drop_address" in patch && form.address.trim().length < 3) {
    return "Add the street, building or house.";
  }
  if ("items" in patch) {
    if (form.lines.every((l) => l.qty === 0)) return "An order needs at least one item.";
    const total = editTotal(form.lines, order.delivery_fee_ksh);
    if (order.is_paid && total !== order.total_ksh) {
      return `This order is paid (KSh ${order.total_ksh.toLocaleString()}). Keep the total the same, or undo the payment under Money first.`;
    }
  }
  return null;
}

/** The sentence shown on the board once an edit is saved. */
export function editSavedText(name: string, result: OrderEditResult): string {
  if (result.changed.length === 0) return `Nothing changed on ${name}'s order.`;
  const parts = [`Saved ${name}'s order: ${result.changed.join(", ")}.`];
  if (result.total_ksh !== result.was_total_ksh) {
    parts.push(
      `New total KSh ${result.total_ksh.toLocaleString()} (was KSh ${result.was_total_ksh.toLocaleString()}).`
    );
  }
  if (result.back_to_kitchen) parts.push("It was ready, so it went back to the kitchen.");
  else if (result.kitchen_told) parts.push("The kitchen has been told.");
  return parts.join(" ");
}
