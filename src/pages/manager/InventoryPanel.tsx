import { useCallback, useEffect, useState, type FormEvent } from "react";
import { getSupabase } from "../../lib/supabase";
import { Card, Empty, portalErrorCls, smallBtnCls, tdCls, thCls } from "../../auth/PortalShell";
import { errorText } from "../../lib/errors";
import { ksh, qtyText, stockState, type StockState } from "../../lib/staff";
import { shopTime, dayLabel, shopDate } from "../../lib/checkout";
import { fieldCls, fieldLabelCls, primarySmallBtnCls } from "./ui";

type MenuItem = {
  id: string;
  name: string;
  price_ksh: number;
  unit: string;
  is_available: boolean;
};

type Level = {
  menu_item_id: string;
  qty: number;
  low_at: number;
  counted_at: string | null;
  updated_at: string;
};

type Move = {
  id: number;
  menu_item_id: string;
  delta: number;
  qty_after: number;
  reason: "received" | "sold" | "returned" | "waste" | "count";
  note: string | null;
  created_at: string;
};

type Kind = "received" | "waste" | "count" | "low";

const KIND_TITLE: Record<Kind, string> = {
  received: "Stock received",
  waste: "Wasted or spoilt",
  count: "Stock count",
  low: "Low-stock warning level",
};

const KIND_HELP: Record<Kind, string> = {
  received: "How much came in? It is added to what you have.",
  waste: "How much was thrown away or trimmed off? It is taken off what you have.",
  count: "How much is physically there right now? This replaces the number on record.",
  low: "Warn me when this item falls to this much or less.",
};

const REASON_LABEL: Record<Move["reason"], string> = {
  received: "Received",
  sold: "Sold",
  returned: "Order cancelled",
  waste: "Wasted",
  count: "Count",
};

const STATE_BADGE: Record<StockState, { text: string; cls: string }> = {
  untracked: { text: "Not counted yet", cls: "bg-neutral-100 text-neutral-500" },
  out: { text: "Out", cls: "bg-red-100 text-red-800" },
  low: { text: "Low", cls: "bg-amber-100 text-amber-800" },
  ok: { text: "In stock", cls: "bg-green-100 text-green-800" },
};

/**
 * Inventory: what is on hand per menu item, in the unit it is sold in.
 *
 * An item starts being tracked with its first delivery or count. From then on
 * every order takes its quantity off automatically and a cancelled order puts
 * it back; the manager records deliveries in, waste, and a physical count.
 * Running low never blocks a sale: the manager decides when to take an item
 * off the menu, with the switch on the same row.
 */
export default function InventoryPanel() {
  const [menu, setMenu] = useState<MenuItem[]>([]);
  const [levels, setLevels] = useState<Record<string, Level>>({});
  const [moves, setMoves] = useState<Move[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [edit, setEdit] = useState<{ item: MenuItem; kind: Kind } | null>(null);
  const [qty, setQty] = useState("");
  const [note, setNote] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const sb = getSupabase();
      const [menuRes, levelRes, moveRes] = await Promise.all([
        sb.from("menu_items").select("id, name, price_ksh, unit, is_available").order("sort_order").order("name"),
        sb.from("stock_levels").select("menu_item_id, qty, low_at, counted_at, updated_at"),
        sb
          .from("stock_moves")
          .select("id, menu_item_id, delta, qty_after, reason, note, created_at")
          .order("id", { ascending: false })
          .limit(30),
      ]);
      const firstErr = [menuRes, levelRes, moveRes].map((r) => r.error).find(Boolean);
      if (firstErr) throw firstErr;
      setMenu((menuRes.data as MenuItem[]) ?? []);
      const map: Record<string, Level> = {};
      ((levelRes.data as Level[]) ?? []).forEach((l) => {
        map[l.menu_item_id] = { ...l, qty: Number(l.qty), low_at: Number(l.low_at) };
      });
      setLevels(map);
      setMoves(
        ((moveRes.data as Move[]) ?? []).map((m) => ({
          ...m,
          delta: Number(m.delta),
          qty_after: Number(m.qty_after),
        }))
      );
    } catch (e) {
      setError(errorText(e, "Could not load the stock."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const open = (item: MenuItem, kind: Kind) => {
    setEdit({ item, kind });
    setFormError(null);
    setNote("");
    const level = levels[item.id];
    setQty(kind === "low" ? qtyText(level?.low_at ?? 5) : kind === "count" && level ? qtyText(level.qty) : "");
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!edit) return;
    const amount = Number(qty.replace(",", "."));
    const allowZero = edit.kind === "count" || edit.kind === "low";
    if (qty.trim() === "" || !Number.isFinite(amount) || amount < 0 || (!allowZero && amount === 0)) {
      setFormError(allowZero ? "Enter a number, zero or more." : "Enter a quantity above zero.");
      return;
    }
    setBusy(edit.item.id);
    setFormError(null);
    try {
      const sb = getSupabase();
      const { error: rErr } =
        edit.kind === "low"
          ? await sb.rpc("stock_set_low", { p_item: edit.item.id, p_low: amount })
          : await sb.rpc("stock_adjust", {
              p_item: edit.item.id,
              p_kind: edit.kind,
              p_qty: amount,
              p_note: note.trim() || null,
            });
      if (rErr) throw rErr;
      setEdit(null);
      await load();
    } catch (err) {
      setFormError(errorText(err, "Could not save."));
    } finally {
      setBusy(null);
    }
  };

  const toggleSale = async (item: MenuItem) => {
    setBusy(item.id);
    setError(null);
    try {
      const { error: uErr } = await getSupabase()
        .from("menu_items")
        .update({ is_available: !item.is_available })
        .eq("id", item.id);
      if (uErr) throw uErr;
      await load();
    } catch (err) {
      setError(errorText(err, "Could not change the menu."));
    } finally {
      setBusy(null);
    }
  };

  const states = menu.map((m) => stockState(levels[m.id]));
  const count = (s: StockState) => states.filter((x) => x === s).length;
  const value = menu.reduce((sum, m) => {
    const level = levels[m.id];
    return level && level.qty > 0 ? sum + level.qty * m.price_ksh : sum;
  }, 0);
  const today = shopDate(new Date());
  const nameOf = (id: string) => menu.find((m) => m.id === id)?.name ?? "Item";
  const unitOf = (id: string) => menu.find((m) => m.id === id)?.unit ?? "";

  if (loading) {
    return (
      <p className="py-8 text-center text-xs uppercase tracking-widest text-neutral-400">Loading…</p>
    );
  }

  return (
    <>
      {error && <div className={portalErrorCls}>{error}</div>}

      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: "Out of stock", value: String(count("out")), warn: count("out") > 0 },
          { label: "Running low", value: String(count("low")), warn: count("low") > 0 },
          { label: "Not counted yet", value: String(count("untracked")), warn: false },
          { label: "Stock value at selling price", value: ksh(value), warn: false },
        ].map((t) => (
          <div key={t.label} className="border border-neutral-200 bg-white p-4 text-center">
            <p
              className={`text-xl font-bold tracking-tighter ${t.warn ? "text-red-600" : "text-neutral-900"}`}
            >
              {t.value}
            </p>
            <p className="text-[0.6rem] font-semibold uppercase tracking-[0.15em] text-neutral-400">
              {t.label}
            </p>
          </div>
        ))}
      </div>

      {edit && (
        <form
          onSubmit={(e) => void save(e)}
          className="mb-6 border-2 border-neutral-900 bg-[#fffdf0] p-4"
          aria-label={`${KIND_TITLE[edit.kind]}: ${edit.item.name}`}
        >
          <p className="text-[0.6rem] font-bold uppercase tracking-[0.15em] text-neutral-500">
            {KIND_TITLE[edit.kind]}
          </p>
          <p className="text-sm font-bold text-neutral-900">{edit.item.name}</p>
          <p className="mt-0.5 text-xs text-neutral-600">{KIND_HELP[edit.kind]}</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-[160px_1fr]">
            <div>
              <label htmlFor="stock-qty" className={fieldLabelCls}>
                Quantity ({edit.item.unit})
              </label>
              <input
                id="stock-qty"
                inputMode="decimal"
                autoFocus
                value={qty}
                onChange={(e) => setQty(e.target.value)}
                className={fieldCls}
              />
            </div>
            {edit.kind !== "low" && (
              <div>
                <label htmlFor="stock-note" className={fieldLabelCls}>
                  Note (optional)
                </label>
                <input
                  id="stock-note"
                  value={note}
                  maxLength={200}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder={edit.kind === "received" ? "Supplier, invoice" : ""}
                  className={fieldCls}
                />
              </div>
            )}
          </div>
          {formError && <p className="mt-2 text-xs font-semibold text-red-600">{formError}</p>}
          <div className="mt-3 flex gap-2">
            <button type="submit" disabled={busy === edit.item.id} className={primarySmallBtnCls}>
              {busy === edit.item.id ? "Saving…" : "Save"}
            </button>
            <button type="button" onClick={() => setEdit(null)} className={smallBtnCls}>
              Cancel
            </button>
          </div>
        </form>
      )}

      <Card title="Stock on hand">
        {menu.length === 0 ? (
          <Empty text="No menu items yet." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  <th className={thCls}>Item</th>
                  <th className={thCls}>On hand</th>
                  <th className={thCls}>Warn at</th>
                  <th className={thCls}>On the menu</th>
                  <th className={thCls}>Record</th>
                </tr>
              </thead>
              <tbody>
                {menu.map((m) => {
                  const level = levels[m.id];
                  const state = stockState(level);
                  const badge = STATE_BADGE[state];
                  return (
                    <tr key={m.id}>
                      <td className={tdCls}>
                        <span className="font-bold text-neutral-900">{m.name}</span>
                        <span className="block text-[0.6rem] text-neutral-400">
                          {ksh(m.price_ksh)} per {m.unit}
                        </span>
                      </td>
                      <td className={`${tdCls} whitespace-nowrap`}>
                        {level ? (
                          <span className="font-mono text-sm text-neutral-900">
                            {qtyText(level.qty)} {m.unit}
                          </span>
                        ) : (
                          <span className="text-neutral-400">—</span>
                        )}
                        <span
                          className={`ml-2 inline-block px-1.5 py-0.5 text-[0.55rem] font-bold uppercase tracking-wider ${badge.cls}`}
                        >
                          {badge.text}
                        </span>
                        {(state === "out" || state === "low") && m.is_available && (
                          <span className="block text-[0.6rem] text-amber-700">Still on sale</span>
                        )}
                      </td>
                      <td className={`${tdCls} whitespace-nowrap`}>
                        <button
                          onClick={() => open(m, "low")}
                          className="cursor-pointer font-mono text-xs text-neutral-700 underline decoration-dotted hover:text-neutral-900"
                          aria-label={`Change the warning level for ${m.name}`}
                        >
                          {qtyText(level?.low_at ?? 5)} {m.unit}
                        </button>
                      </td>
                      <td className={tdCls}>
                        <span
                          className={`mr-2 text-[0.65rem] font-bold uppercase tracking-wider ${
                            m.is_available ? "text-green-700" : "text-neutral-400"
                          }`}
                        >
                          {m.is_available ? "On sale" : "Off the menu"}
                        </span>
                        <button
                          disabled={busy === m.id}
                          onClick={() => void toggleSale(m)}
                          className={smallBtnCls}
                          aria-label={`${m.is_available ? "Take off the menu" : "Put back on the menu"}: ${m.name}`}
                        >
                          {m.is_available ? "Take off" : "Put back"}
                        </button>
                      </td>
                      <td className={tdCls}>
                        <div className="flex flex-wrap gap-1">
                          <button onClick={() => open(m, "received")} className={smallBtnCls}>
                            Received
                          </button>
                          <button
                            onClick={() => open(m, "waste")}
                            disabled={!level || level.qty <= 0}
                            className={smallBtnCls}
                          >
                            Wasted
                          </button>
                          <button onClick={() => open(m, "count")} className={smallBtnCls}>
                            Count
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="pt-3 text-[0.65rem] leading-relaxed text-neutral-400">
          Quantities are in the unit each item is sold in. An item is tracked from its first
          delivery or count; after that every order takes stock off by itself and a cancelled order
          puts it back. Low stock does not stop customers ordering: use Take off to remove an item
          from the menu.
        </p>
      </Card>

      <Card title="Stock movements (latest 30)">
        {moves.length === 0 ? (
          <Empty text="Nothing recorded yet. Start with a count or a delivery above." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  <th className={thCls}>When</th>
                  <th className={thCls}>Item</th>
                  <th className={thCls}>What</th>
                  <th className={thCls}>Change</th>
                  <th className={thCls}>Left</th>
                  <th className={thCls}>Note</th>
                </tr>
              </thead>
              <tbody>
                {moves.map((mv) => (
                  <tr key={mv.id}>
                    <td className={`${tdCls} whitespace-nowrap`}>
                      {dayLabel(shopDate(mv.created_at), today)} {shopTime(mv.created_at)}
                    </td>
                    <td className={tdCls}>{nameOf(mv.menu_item_id)}</td>
                    <td className={tdCls}>{REASON_LABEL[mv.reason] ?? mv.reason}</td>
                    <td
                      className={`${tdCls} whitespace-nowrap font-mono ${
                        mv.delta < 0 ? "text-red-700" : mv.delta > 0 ? "text-green-700" : ""
                      }`}
                    >
                      {mv.delta > 0 ? "+" : ""}
                      {qtyText(mv.delta)} {unitOf(mv.menu_item_id)}
                    </td>
                    <td className={`${tdCls} whitespace-nowrap font-mono`}>
                      {qtyText(mv.qty_after)} {unitOf(mv.menu_item_id)}
                    </td>
                    <td className={tdCls}>{mv.note || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
