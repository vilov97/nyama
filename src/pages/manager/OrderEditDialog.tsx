import { useCallback, useEffect, useMemo, useState } from "react";
import { getSupabase } from "../../lib/supabase";
import { errorText } from "../../lib/errors";
import { KSH, QtyStepper } from "../../components/CartDrawer";
import PinMap from "../../components/PinMap";
import AddressSuggest from "../../components/AddressSuggest";
import { DEPOT, formatKm, haversineKm } from "../../lib/dispatch";
import { usedPlaces, type Place } from "../../lib/geocode";
import { dayLabel, shopDate, slotLabel, type CheckoutOptions, type Slot } from "../../lib/checkout";
import {
  buildOrderEdit,
  editBlocker,
  editTotal,
  initialEditForm,
  itemsChanged,
  type EditLine,
  type EditableOrder,
  type OrderEditForm,
  type OrderEditResult,
} from "../../lib/orderEdit";
import { fieldCls, fieldLabelCls, primarySmallBtnCls } from "./ui";

type ItemRow = {
  id: string;
  menu_item_id: string | null;
  name_snapshot: string;
  unit: string | null;
  qty: number;
  unit_price_ksh: number;
};

type MenuRow = { id: string; name: string; price_ksh: number; unit: string; is_available: boolean };

const sectionCls = "border-t border-neutral-200 px-4 py-3";
const warnCls = "border border-amber-200 bg-amber-50 px-3 py-2 text-[0.7rem] leading-relaxed text-amber-900";

/**
 * Edit an order from Dispatch: who receives it and where, when it is due, and
 * what is in it. Everything is saved in one go through public.order_edit(),
 * which checks it again, moves stock, recomputes the total and tells the
 * kitchen when the items changed after cooking started.
 */
export default function OrderEditDialog({
  order,
  customerId,
  name,
  onClose,
  onSaved,
}: {
  order: EditableOrder;
  /** Whose order it is: their earlier delivery places are offered as addresses. */
  customerId?: string | null;
  name: string;
  onClose: () => void;
  onSaved: (result: OrderEditResult) => void;
}) {
  const [form, setForm] = useState<OrderEditForm | null>(null);
  const [menu, setMenu] = useState<MenuRow[]>([]);
  const [slots, setSlots] = useState<Slot[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [showPin, setShowPin] = useState(false);
  const [used, setUsed] = useState<Place[]>([]);
  /** The address picked from the suggestions, and what the form held before it. */
  const [placed, setPlaced] = useState<{
    place: Place;
    before: { address: string; pin: OrderEditForm["pin"]; showPin: boolean };
  } | null>(null);

  const pickedUp = order.delivery_status === "picked_up";
  const cookingStarted = order.cook_status !== "pending";
  const wasReady = order.cook_status === "ready" || order.cook_status === "done";

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const sb = getSupabase();
      const [itemsRes, menuRes, optRes] = await Promise.all([
        sb
          .from("order_items")
          .select("id, menu_item_id, name_snapshot, unit, qty, unit_price_ksh")
          .eq("order_id", order.id)
          .order("created_at"),
        sb.from("menu_items").select("id, name, price_ksh, unit, is_available").order("sort_order"),
        sb.rpc("checkout_options"),
      ]);
      const firstErr = [itemsRes, menuRes, optRes].map((r) => r.error).find(Boolean);
      if (firstErr) throw firstErr;
      const lines: EditLine[] = ((itemsRes.data as ItemRow[]) ?? []).map((i) => ({
        id: i.id,
        menu_item_id: i.menu_item_id,
        name: i.name_snapshot,
        unit: i.unit,
        unit_price_ksh: i.unit_price_ksh,
        qty: i.qty,
        was_qty: i.qty,
      }));
      setMenu((menuRes.data as MenuRow[]) ?? []);
      setSlots((optRes.data as CheckoutOptions | null)?.slots?.delivery ?? []);
      setForm(initialEditForm(order, lines));
    } catch (e) {
      setLoadError(errorText(e, "Could not open this order."));
    }
    // The order is fixed for the life of the dialog: it is opened for one order.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order.id]);

  useEffect(() => {
    void load();
  }, [load]);

  // Where this customer was delivered to before. Only a help for the address
  // box: if it cannot be read, the box simply has fewer suggestions.
  useEffect(() => {
    if (!customerId) return;
    let gone = false;
    void getSupabase()
      .from("orders")
      .select("id, drop_address, drop_lat, drop_lng, created_at")
      .eq("customer_id", customerId)
      .order("created_at", { ascending: false })
      .limit(30)
      .then(({ data, error: readErr }) => {
        if (gone || readErr || !data) return;
        setUsed(usedPlaces(data as Parameters<typeof usedPlaces>[0], order.id));
      });
    return () => {
      gone = true;
    };
  }, [customerId, order.id]);

  /** A suggested address was picked: write it in and move the pin there, with the map open to check it. */
  const pickPlace = (place: Place, text: string) => {
    if (!form) return;
    setError(null);
    setPlaced({ place, before: { address: form.address, pin: form.pin, showPin } });
    setForm({ ...form, address: text.slice(0, 200), pin: { lat: place.lat, lng: place.lng } });
    setShowPin(true);
  };

  const undoPlace = () => {
    if (!form || !placed) return;
    setForm({ ...form, address: placed.before.address, pin: placed.before.pin });
    setShowPin(placed.before.showPin);
    setPlaced(null);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, saving]);

  const set = <K extends keyof OrderEditForm>(key: K, value: OrderEditForm[K]) => {
    setError(null);
    setForm((f) => (f ? { ...f, [key]: value } : f));
  };

  const setQty = (index: number, qty: number) => {
    if (!form) return;
    set(
      "lines",
      form.lines.map((l, i) => (i === index ? { ...l, qty: Math.max(0, Math.min(99, qty)) } : l))
    );
  };

  const addItem = (menuId: string) => {
    if (!form) return;
    const item = menu.find((m) => m.id === menuId);
    if (!item) return;
    const at = form.lines.findIndex((l) => l.menu_item_id === menuId);
    if (at >= 0) {
      setQty(at, form.lines[at]!.qty + 1);
      return;
    }
    set("lines", [
      ...form.lines,
      { id: null, menu_item_id: item.id, name: item.name, unit: item.unit, unit_price_ksh: item.price_ksh, qty: 1, was_qty: 0 },
    ]);
  };

  const today = shopDate(new Date());
  const openSlots = useMemo(
    () => slots.filter((s) => s.available && !(s.starts_at === order.due_from && s.ends_at === order.due_by)),
    [slots, order.due_from, order.due_by]
  );
  const addable = useMemo(
    () => menu.filter((m) => m.is_available && !(form?.lines ?? []).some((l) => l.menu_item_id === m.id && l.qty > 0)),
    [menu, form]
  );

  const patch = form ? buildOrderEdit(order, form) : {};
  const dirty = Object.keys(patch).length > 0;
  const total = form ? editTotal(form.lines, order.delivery_fee_ksh) : order.total_ksh;
  const touchedItems = form ? itemsChanged(form.lines) : false;

  const save = async () => {
    if (!form || !dirty) return;
    const blocker = editBlocker(order, form);
    if (blocker) {
      setError(blocker);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const { data, error: rpcErr } = await getSupabase().rpc("order_edit", { p_order: order.id, p: patch });
      if (rpcErr) throw rpcErr;
      onSaved(data as OrderEditResult);
    } catch (e) {
      setError(errorText(e, "Could not save the changes."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[2000] flex items-end justify-center bg-black/50 sm:items-center sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Edit order for ${name}`}
        className="flex max-h-[94vh] w-full max-w-2xl flex-col border-t-2 border-neutral-900 bg-white shadow-2xl sm:border-2"
      >
        <div className="flex items-start justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <p className="text-[0.55rem] font-bold uppercase tracking-[0.15em] text-neutral-400">
              Edit order · {dayLabel(shopDate(order.due_from), today)} {slotLabel({ starts_at: order.due_from, ends_at: order.due_by })}
            </p>
            <p className="truncate text-base font-bold text-neutral-900">{name}</p>
            <p className="text-[0.7rem] text-neutral-500">
              {KSH(order.total_ksh)} {order.is_paid ? "paid" : "to collect"}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="shrink-0 cursor-pointer border border-neutral-300 px-2 py-1 text-[0.6rem] font-bold uppercase tracking-widest text-neutral-500 hover:border-neutral-900 hover:text-neutral-900 disabled:opacity-50"
          >
            Cancel
          </button>
        </div>

        {loadError ? (
          <div className={sectionCls}>
            <p role="alert" className="border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {loadError}
            </p>
            <button type="button" onClick={() => void load()} className={`${primarySmallBtnCls} mt-3`}>
              Try again
            </button>
          </div>
        ) : !form ? (
          <p className={`${sectionCls} text-xs text-neutral-500`}>Opening the order…</p>
        ) : (
          <>
            <div className="min-h-0 flex-1 overflow-auto">
              {(pickedUp || order.is_paid || cookingStarted) && (
                <div className="space-y-1.5 px-4 pb-3">
                  {pickedUp && (
                    <p className={warnCls}>
                      The rider already has this order. You can still change the receiver, phone, address, pin and
                      notes. The time and the items are fixed.
                    </p>
                  )}
                  {order.is_paid && !pickedUp && (
                    <p className={warnCls}>
                      This order is paid, so the total has to stay {KSH(order.total_ksh)}. To change what it costs, undo
                      the payment under Money first.
                    </p>
                  )}
                  {cookingStarted && !pickedUp && (
                    <p className={warnCls}>
                      {wasReady
                        ? "The kitchen has finished this order. If you change the items it goes back to the kitchen to be redone."
                        : "The kitchen has started on this order. If you change the items, the kitchen is told to check them."}
                    </p>
                  )}
                </div>
              )}

              {/* ---------------- Who and where ---------------- */}
              <div className={`${sectionCls} grid gap-3 sm:grid-cols-2`}>
                <div>
                  <label htmlFor="oe-receiver" className={fieldLabelCls}>
                    Receiver
                  </label>
                  <input
                    id="oe-receiver"
                    value={form.receiver}
                    maxLength={80}
                    onChange={(e) => set("receiver", e.target.value)}
                    className={fieldCls}
                  />
                </div>
                <div>
                  <label htmlFor="oe-phone" className={fieldLabelCls}>
                    Phone
                  </label>
                  <input
                    id="oe-phone"
                    type="tel"
                    inputMode="tel"
                    value={form.phone}
                    onChange={(e) => set("phone", e.target.value)}
                    placeholder="0712 345 678"
                    className={fieldCls}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="oe-address" className={fieldLabelCls}>
                    Address
                  </label>
                  <AddressSuggest
                    id="oe-address"
                    value={form.address}
                    maxLength={200}
                    onChange={(text) => set("address", text)}
                    onPick={pickPlace}
                    used={used}
                    placeholder="Street, building or house"
                    className={fieldCls}
                  />
                  {placed && (
                    <p role="status" className="mt-1.5 border border-green-200 bg-green-50 px-2.5 py-2 text-[0.7rem] leading-relaxed text-green-900">
                      Pin moved to {placed.place.title}, {formatKm(haversineKm(DEPOT, placed.place))} from the butchery.{" "}
                      {placed.place.source === "used"
                        ? "It is the pin from an earlier order to this address."
                        : "The map knows the street or landmark, not the house: check the pin below and tap the exact spot."}{" "}
                      <button
                        type="button"
                        onClick={undoPlace}
                        className="cursor-pointer font-bold underline underline-offset-2 hover:text-green-950"
                      >
                        Undo
                      </button>
                    </p>
                  )}
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="oe-drop-note" className={fieldLabelCls}>
                    Note for the rider
                  </label>
                  <input
                    id="oe-drop-note"
                    value={form.dropNote}
                    maxLength={300}
                    onChange={(e) => set("dropNote", e.target.value)}
                    placeholder="Gate, floor, who to call"
                    className={fieldCls}
                  />
                </div>
                <div className="sm:col-span-2">
                  {showPin ? (
                    <PinMap
                      pin={form.pin}
                      onChange={(p) => set("pin", p)}
                      invalid={false}
                      label="Tap the map where the rider should deliver"
                      canLocate={false}
                      follow
                    />
                  ) : (
                    <div className="flex flex-wrap items-center gap-3">
                      <span className={`text-[0.7rem] ${form.pin ? "text-neutral-600" : "font-semibold text-amber-800"}`}>
                        {form.pin ? "Pin is set on the map." : "No pin on the map yet."}
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowPin(true)}
                        className="cursor-pointer border border-neutral-900 px-3 py-1.5 text-[0.6rem] font-bold uppercase tracking-widest text-neutral-900 transition-colors hover:bg-neutral-900 hover:text-white"
                      >
                        {form.pin ? "Move the pin" : "Add a pin"}
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* ---------------- When ---------------- */}
              <div className={sectionCls}>
                <label htmlFor="oe-when" className={fieldLabelCls}>
                  Delivery time
                </label>
                <select
                  id="oe-when"
                  value={form.slot}
                  disabled={pickedUp}
                  onChange={(e) => set("slot", e.target.value)}
                  className={fieldCls}
                >
                  <option value="">
                    Keep {dayLabel(shopDate(order.due_from), today)} {slotLabel({ starts_at: order.due_from, ends_at: order.due_by })}
                  </option>
                  {openSlots.map((s) => (
                    <option key={`${s.slot_date}|${s.window_code}`} value={`${s.slot_date}|${s.window_code}`}>
                      {dayLabel(s.slot_date, today)} {slotLabel(s)}
                    </option>
                  ))}
                </select>
                {!pickedUp && openSlots.length === 0 && (
                  <p className="mt-1 text-[0.65rem] text-neutral-500">No other time slot is open.</p>
                )}
              </div>

              {/* ---------------- Items ---------------- */}
              <div className={sectionCls}>
                <p className={fieldLabelCls}>Items</p>
                {form.lines.length === 0 ? (
                  <p className="text-xs italic text-amber-700">No items recorded on this order.</p>
                ) : (
                  <ul className="divide-y divide-neutral-100">
                    {form.lines.map((line, i) => (
                      <li key={line.id ?? `new-${line.menu_item_id}`} className="flex items-center gap-3 py-2">
                        <div className="min-w-0 flex-1">
                          <p
                            className={`truncate text-sm font-medium ${
                              line.qty === 0 ? "text-neutral-400 line-through" : "text-neutral-900"
                            }`}
                          >
                            {line.name}
                          </p>
                          <p className="text-[0.65rem] text-neutral-500">
                            {KSH(line.unit_price_ksh)}
                            {line.unit && line.unit !== "each" ? ` / ${line.unit}` : ""}
                            {line.id === null
                              ? " · added"
                              : line.qty === 0
                                ? " · will be removed"
                                : line.qty !== line.was_qty
                                  ? ` · was ${line.was_qty}`
                                  : ""}
                          </p>
                        </div>
                        {pickedUp ? (
                          <span className="font-mono text-sm font-bold tabular-nums text-neutral-900">{line.qty}×</span>
                        ) : (
                          <QtyStepper
                            size="sm"
                            qty={line.qty}
                            name={line.name}
                            onMinus={() => setQty(i, line.qty - 1)}
                            onPlus={() => setQty(i, line.qty + 1)}
                          />
                        )}
                        <span className="w-20 shrink-0 text-right font-mono text-xs tabular-nums text-neutral-700">
                          {KSH(line.qty * line.unit_price_ksh)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {!pickedUp && (
                  <div className="mt-2">
                    <label htmlFor="oe-add" className="sr-only">
                      Add an item
                    </label>
                    <select
                      id="oe-add"
                      value=""
                      disabled={addable.length === 0}
                      onChange={(e) => addItem(e.target.value)}
                      className={fieldCls}
                    >
                      <option value="">{addable.length === 0 ? "Nothing else on the menu to add" : "Add an item…"}</option>
                      {addable.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name} · {KSH(m.price_ksh)}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {/* ---------------- Kitchen note ---------------- */}
              <div className={sectionCls}>
                <label htmlFor="oe-kitchen-note" className={fieldLabelCls}>
                  Note for the kitchen
                </label>
                <input
                  id="oe-kitchen-note"
                  value={form.kitchenNote}
                  maxLength={300}
                  onChange={(e) => set("kitchenNote", e.target.value)}
                  placeholder="Cut, size, how to pack"
                  className={fieldCls}
                />
              </div>
            </div>

            {/* ---------------- Save ---------------- */}
            <div className="border-t-2 border-neutral-900 px-4 py-3">
              {error && (
                <p role="alert" className="mb-2 border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                  {error}
                </p>
              )}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-neutral-900">
                  <span className="text-[0.6rem] font-bold uppercase tracking-[0.15em] text-neutral-500">Total </span>
                  <span className="font-bold tabular-nums">{KSH(total)}</span>
                  {touchedItems && total !== order.total_ksh && (
                    <span className="text-[0.7rem] text-neutral-500"> was {KSH(order.total_ksh)}</span>
                  )}
                </p>
                <button
                  type="button"
                  onClick={() => void save()}
                  disabled={!dirty || saving}
                  className={primarySmallBtnCls}
                >
                  {saving ? "Saving…" : dirty ? "Save changes" : "No changes yet"}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
