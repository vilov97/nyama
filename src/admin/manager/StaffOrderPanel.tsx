import { useCallback, useEffect, useMemo, useState } from "react";
import { getSupabase, type AppRole } from "../../lib/supabase";
import { Card, Empty, portalErrorCls } from "../../auth/PortalShell";
import { ROLE_LABEL } from "../../auth/roles";
import { errorText } from "../../lib/errors";
import {
  addToBasket,
  itemCount,
  removeOneFromBasket,
  type BasketLine,
  type MenuItem,
} from "../../lib/basket";
import {
  buildOrderPayload,
  checkoutBlocker,
  dayLabel,
  firstAvailableSlot,
  orderTotals,
  shopDate,
  slotLabel,
  type CheckoutField,
  type CheckoutForm,
  type CheckoutOptions,
} from "../../lib/checkout";
import { KSH, QtyStepper } from "../../components/CartDrawer";
import PinMap from "../../components/PinMap";
import { fieldCls, fieldLabelCls, noticeCls, primarySmallBtnCls } from "./ui";

type StaffMember = { id: string; full_name: string | null; role: AppRole; phone: string | null };

type Placed = {
  order_id: string;
  total_ksh: number;
  due_from: string;
  due_by: string;
  for_name: string | null;
};

type Field = CheckoutField | "staff";

const EMPTY: CheckoutForm = {
  fulfilment: "pickup",
  when: "asap",
  slotDate: null,
  windowCode: null,
  receiver: "",
  phone: "",
  address: "",
  dropNote: "",
  kitchenNote: "",
  pin: null,
  substitution: "call_me",
};

const choiceCls = (on: boolean) =>
  `flex-1 cursor-pointer border px-3 py-2 text-[0.65rem] font-bold uppercase tracking-widest transition-colors ${
    on ? "border-neutral-900 bg-neutral-900 text-[#ffe500]" : "border-neutral-300 bg-white text-neutral-600 hover:text-neutral-900"
  }`;

/**
 * An order placed for a member of staff.
 *
 * Staff accounts cannot order from the shop, so this is the one way a rider,
 * a kitchen hand or a manager gets an order: the manager or the assistant
 * manager enters it here. The database function place_order_for_staff() checks
 * who is asking, prices the order from the menu and records who entered it.
 * From there it is an ordinary order: the kitchen sees it, a delivery shows on
 * the dispatch board, and it counts in the money report.
 */
export default function StaffOrderPanel({ onPlaced }: { onPlaced?: () => void }) {
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [menu, setMenu] = useState<MenuItem[]>([]);
  const [options, setOptions] = useState<CheckoutOptions | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [staffId, setStaffId] = useState("");
  const [lines, setLines] = useState<BasketLine[]>([]);
  const [form, setForm] = useState<CheckoutForm>(EMPTY);
  const [tried, setTried] = useState(false);
  const [placing, setPlacing] = useState(false);
  const [placed, setPlaced] = useState<Placed | null>(null);

  const set = useCallback(
    <K extends keyof CheckoutForm>(key: K, value: CheckoutForm[K]) => setForm((f) => ({ ...f, [key]: value })),
    []
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const sb = getSupabase();
      const [staffRes, optRes, menuRes] = await Promise.all([
        sb.rpc("staff_for_orders"),
        sb.rpc("checkout_options"),
        sb
          .from("menu_items")
          .select("id, name, description, price_ksh, unit, is_available, category, image_url, sort_order")
          .order("sort_order"),
      ]);
      const firstErr = [staffRes, optRes, menuRes].map((r) => r.error).find(Boolean);
      if (firstErr) throw firstErr;
      setStaff((staffRes.data as StaffMember[]) ?? []);
      setOptions(optRes.data as CheckoutOptions);
      setMenu((menuRes.data as MenuItem[]) ?? []);
    } catch (e) {
      setError(errorText(e, "Could not load the staff order form."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Keep "when" bookable as the choice moves between collect and deliver.
  useEffect(() => {
    if (!options) return;
    const slots = options.slots[form.fulfilment];
    const chosen = slots.find((s) => s.slot_date === form.slotDate && s.window_code === form.windowCode);
    if (form.when === "asap" && !options.asap[form.fulfilment]) {
      const first = firstAvailableSlot(slots);
      setForm((f) => ({ ...f, when: "scheduled", slotDate: first?.slot_date ?? null, windowCode: first?.window_code ?? null }));
    } else if (form.when === "scheduled" && !chosen?.available) {
      const first = firstAvailableSlot(slots);
      if (first?.slot_date !== form.slotDate || first?.window_code !== form.windowCode) {
        setForm((f) => ({ ...f, slotDate: first?.slot_date ?? null, windowCode: first?.window_code ?? null }));
      }
    }
  }, [options, form.fulfilment, form.when, form.slotDate, form.windowCode]);

  const chooseStaff = (id: string) => {
    setStaffId(id);
    setPlaced(null);
    const member = staff.find((s) => s.id === id);
    // The order is for this person, so start from their name and number.
    setForm((f) => ({
      ...f,
      receiver: member ? member.full_name?.trim() || ROLE_LABEL[member.role] : "",
      phone: member?.phone ?? "",
    }));
  };

  const selling = useMemo(() => menu.filter((m) => m.is_available !== false), [menu]);
  const openSlots = useMemo(
    () => (options ? options.slots[form.fulfilment].filter((s) => s.available) : []),
    [options, form.fulfilment]
  );
  const totals = orderTotals(lines, form.fulfilment, options?.delivery_fee_ksh ?? 0);

  const blocker: { field: Field; message: string } | null = !staffId
    ? { field: "staff", message: "Choose who the order is for." }
    : lines.length === 0
      ? { field: "cart", message: "Add at least one cut." }
      : checkoutBlocker(form, lines, options);

  const fieldError = (field: Field) =>
    tried && blocker?.field === field ? (
      <p className="mt-1 text-xs font-semibold text-red-600">{blocker.message}</p>
    ) : null;

  const place = async () => {
    setTried(true);
    setError(null);
    setPlaced(null);
    if (blocker) return;
    setPlacing(true);
    try {
      const { data, error: rpcErr } = await getSupabase().rpc("place_order_for_staff", {
        p_staff: staffId,
        p: buildOrderPayload(form, lines),
      });
      if (rpcErr) throw rpcErr;
      setPlaced(data as Placed);
      setLines([]);
      setStaffId("");
      setForm(EMPTY);
      setTried(false);
      onPlaced?.();
    } catch (e) {
      // The database words these for the person at the screen.
      setError(errorText(e, "Could not place the order."));
      // A slot may have filled or a cut sold out while the form was open.
      void load();
    } finally {
      setPlacing(false);
    }
  };

  if (loading && !options) {
    return (
      <Card title="New order for a member of staff">
        <Empty text="Loading…" />
      </Card>
    );
  }

  const today = options?.today ?? shopDate(new Date());

  return (
    <Card title="New order for a member of staff">
      <p className="mb-4 text-xs leading-relaxed text-neutral-500">
        Staff accounts cannot order from the shop. Enter the order here and it goes to the kitchen like any other:
        priced from the menu, counted in stock and in the money report, with your name kept as the person who
        entered it.
      </p>

      {error && <div className={portalErrorCls}>{error}</div>}

      {placed && (
        <div role="status" className={noticeCls}>
          <strong>
            Order #{placed.order_id.slice(0, 6)} placed{placed.for_name ? ` for ${placed.for_name}` : ""}.
          </strong>{" "}
          {KSH(placed.total_ksh)}, due {dayLabel(shopDate(placed.due_by), today).toLowerCase()}{" "}
          {slotLabel({ starts_at: placed.due_from, ends_at: placed.due_by })}. It is in the kitchen queue now and is
          unpaid until it is marked paid.
        </div>
      )}

      {staff.length === 0 ? (
        <Empty text="There are no active staff accounts to order for. Register staff in the Staff tab." />
      ) : (
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void place();
          }}
          className="space-y-5"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="so-staff" className={fieldLabelCls}>
                Who is it for
              </label>
              <select id="so-staff" value={staffId} onChange={(e) => chooseStaff(e.target.value)} className={fieldCls}>
                <option value="">Choose a member of staff…</option>
                {staff.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.full_name || "No name"} · {ROLE_LABEL[s.role] ?? s.role}
                  </option>
                ))}
              </select>
              {fieldError("staff")}
            </div>
            <div>
              <label htmlFor="so-phone" className={fieldLabelCls}>
                Their phone
              </label>
              <input
                id="so-phone"
                type="tel"
                inputMode="tel"
                value={form.phone}
                onChange={(e) => set("phone", e.target.value)}
                placeholder="0712 345 678"
                className={fieldCls}
              />
              {fieldError("phone")}
              {fieldError("receiver")}
            </div>
          </div>

          <div>
            <p className={fieldLabelCls}>Cuts</p>
            {selling.length === 0 ? (
              <Empty text="Nothing is on sale right now." />
            ) : (
              <ul className="divide-y divide-neutral-100 border border-neutral-200">
                {selling.map((item) => {
                  const qty = lines.find((l) => l.menu_item_id === item.id)?.qty ?? 0;
                  return (
                    <li key={item.id} className="flex items-center justify-between gap-3 px-3 py-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-neutral-900">{item.name}</p>
                        <p className="text-[0.7rem] text-neutral-500">
                          {KSH(item.price_ksh)} /{item.unit}
                        </p>
                      </div>
                      <QtyStepper
                        size="sm"
                        qty={qty}
                        name={item.name}
                        onMinus={() => setLines((l) => removeOneFromBasket(l, item.id))}
                        onPlus={() => setLines((l) => addToBasket(l, item))}
                      />
                    </li>
                  );
                })}
              </ul>
            )}
            {fieldError("cart")}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <p className={fieldLabelCls}>How they get it</p>
              <div className="flex gap-2">
                <button
                  type="button"
                  aria-pressed={form.fulfilment === "pickup"}
                  onClick={() => set("fulfilment", "pickup")}
                  className={choiceCls(form.fulfilment === "pickup")}
                >
                  Collect at the shop
                </button>
                <button
                  type="button"
                  aria-pressed={form.fulfilment === "delivery"}
                  onClick={() => set("fulfilment", "delivery")}
                  className={choiceCls(form.fulfilment === "delivery")}
                >
                  Deliver
                </button>
              </div>
            </div>
            <div>
              <label htmlFor="so-when" className={fieldLabelCls}>
                When
              </label>
              <select
                id="so-when"
                value={form.when === "asap" ? "asap" : `${form.slotDate}|${form.windowCode}`}
                onChange={(e) => {
                  if (e.target.value === "asap") {
                    setForm((f) => ({ ...f, when: "asap", slotDate: null, windowCode: null }));
                  } else {
                    const [slotDate, windowCode] = e.target.value.split("|");
                    setForm((f) => ({ ...f, when: "scheduled", slotDate, windowCode }));
                  }
                }}
                className={fieldCls}
              >
                {options?.asap[form.fulfilment] && <option value="asap">As soon as possible</option>}
                {openSlots.map((s) => (
                  <option key={`${s.slot_date}|${s.window_code}`} value={`${s.slot_date}|${s.window_code}`}>
                    {dayLabel(s.slot_date, today)} {slotLabel(s)}
                  </option>
                ))}
                {!options?.asap[form.fulfilment] && openSlots.length === 0 && (
                  <option value="null|null">No time slots are open</option>
                )}
              </select>
              {fieldError("when")}
            </div>
          </div>

          {form.fulfilment === "delivery" && (
            <div className="space-y-3 border border-neutral-200 p-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="so-address" className={fieldLabelCls}>
                    Street, building or house
                  </label>
                  <input
                    id="so-address"
                    value={form.address}
                    onChange={(e) => set("address", e.target.value)}
                    maxLength={200}
                    className={fieldCls}
                  />
                  {fieldError("address")}
                </div>
                <div>
                  <label htmlFor="so-drop-note" className={fieldLabelCls}>
                    Note for the rider
                  </label>
                  <input
                    id="so-drop-note"
                    value={form.dropNote}
                    onChange={(e) => set("dropNote", e.target.value)}
                    maxLength={300}
                    className={fieldCls}
                  />
                </div>
              </div>
              <PinMap pin={form.pin} onChange={(p) => set("pin", p)} invalid={tried && blocker?.field === "pin"} />
              {fieldError("pin")}
            </div>
          )}

          <div>
            <label htmlFor="so-note" className={fieldLabelCls}>
              Note for the kitchen
            </label>
            <input
              id="so-note"
              value={form.kitchenNote}
              onChange={(e) => set("kitchenNote", e.target.value)}
              maxLength={300}
              placeholder="For example: cut small, no fat"
              className={fieldCls}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-neutral-200 pt-4">
            <p className="text-sm text-neutral-700">
              {itemCount(lines)} {itemCount(lines) === 1 ? "item" : "items"}
              {totals.fee > 0 ? ` · delivery ${KSH(totals.fee)}` : ""} ·{" "}
              <strong className="tabular-nums text-neutral-900">{KSH(totals.total)}</strong>
            </p>
            <button type="submit" disabled={placing} className={primarySmallBtnCls}>
              {placing ? "Placing…" : "Place staff order"}
            </button>
          </div>
        </form>
      )}
    </Card>
  );
}
