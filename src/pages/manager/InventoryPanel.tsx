import { Fragment, useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { getSupabase } from "../../lib/supabase";
import { Card, Empty, portalErrorCls, smallBtnCls, tdCls, thCls } from "../../auth/PortalShell";
import { ROLE_LABEL } from "../../auth/roles";
import { errorText } from "../../lib/errors";
import { ksh, qtyText, stockState, type StockState } from "../../lib/staff";
import { shopDate } from "../../lib/checkout";
import {
  DEFAULT_LOW_AT,
  STOCK_FILTERS,
  filterCounts,
  lastTouched,
  matchesFilter,
  matchesSearch,
  parseQty,
  qtyUnit,
  stockImpact,
  stockValue,
  stockValueText,
  whenText,
  type StockFilter,
  type StockInfo,
  type StockItem,
  type StockLevel,
  type StockStamp,
} from "../../lib/stock";
import { fieldCls, fieldLabelCls, noticeCls, primarySmallBtnCls } from "./ui";

type Move = {
  id: number;
  menu_item_id: string;
  delta: number;
  qty_after: number;
  reason: "received" | "sold" | "returned" | "waste" | "count";
  note: string | null;
  created_at: string;
  order_id: string | null;
  by_name: string | null;
  by_role: string | null;
};

type Kind = "received" | "waste" | "count" | "low" | "price";

const KIND_TITLE: Record<Kind, string> = {
  received: "Stock in (goods received)",
  waste: "Wastage",
  count: "Stock take",
  low: "Reorder level",
  price: "Selling price",
};

const KIND_HELP: Record<Kind, string> = {
  received: "How much did the supplier bring? It is added to the stock in hand.",
  waste:
    "How much was spoilt, trimmed off or thrown away? It is written off the stock in hand. The item stays on the menu.",
  count: "How much is physically there right now? This becomes the new balance and replaces the figure on record.",
  low: "The balance at which it is time to buy more. At this much or less the item shows as below reorder level.",
  price: "What the customer pays. New orders use this price. Orders already placed keep the price they were placed at.",
};

const REASON_LABEL: Record<Move["reason"], string> = {
  received: "Stock in",
  sold: "Sale",
  returned: "Sales return (order cancelled)",
  waste: "Wastage",
  count: "Stock take",
};

const STATE_BADGE: Record<StockState, { text: string; cls: string }> = {
  untracked: { text: "No stock take yet", cls: "bg-neutral-100 text-neutral-500" },
  out: { text: "Out of stock", cls: "bg-red-100 text-red-800" },
  low: { text: "Reorder", cls: "bg-amber-100 text-amber-800" },
  ok: { text: "In stock", cls: "bg-green-100 text-green-800" },
};

const TONE_CLS = { plain: "text-neutral-500", warn: "text-amber-700", bad: "font-bold text-red-600" } as const;

const roleText = (role: string | null) =>
  role ? ((ROLE_LABEL as Record<string, string>)[role] ?? role) : null;

/** "Demo Manager (Manager)", or "someone no longer on staff". */
const person = (name: string | null, role: string | null) =>
  name ? `${name}${roleText(role) ? ` (${roleText(role)})` : ""}` : "someone no longer on staff";

/** A number box with its unit fixed to the right, so kg and pc are never guessed. */
function QtyInput({
  id,
  value,
  onChange,
  unit,
  label,
  invalid = false,
  autoFocus = false,
  placeholder,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  unit: string;
  /** Given when there is no visible <label> for the box. */
  label?: string;
  invalid?: boolean;
  autoFocus?: boolean;
  placeholder?: string;
}) {
  return (
    <div className={`flex items-stretch border bg-white ${invalid ? "border-red-500" : "border-neutral-300"} focus-within:border-neutral-900`}>
      <input
        id={id}
        aria-label={label}
        aria-invalid={invalid || undefined}
        inputMode="decimal"
        autoFocus={autoFocus}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full min-w-0 bg-transparent px-2.5 py-2 text-sm text-neutral-900 outline-none placeholder:text-neutral-300"
      />
      <span
        aria-hidden
        className="flex shrink-0 items-center border-l border-neutral-200 bg-neutral-50 px-2 text-[0.65rem] font-bold uppercase tracking-wider text-neutral-500"
      >
        {unit}
      </span>
    </div>
  );
}

/**
 * Inventory: the stock in hand per menu item, in the unit it is sold in.
 *
 * The words on this screen are the ones a Kenyan shop's stock card uses: stock
 * take, stock in, wastage, reorder level, selling price, balance. Keep to them
 * (and to stock.ts) when adding text here.
 *
 * An item starts being tracked with its first stock in or stock take. From then
 * on every order takes its quantity off automatically and a cancelled order puts
 * it back; the manager records stock in, wastage, and a physical count.
 * Running low never blocks a sale: the manager decides when to take an item
 * off the menu, with the switch on the same row.
 *
 * A row keeps the two everyday actions in view (Stock take, Stock in). The rest
 * (wastage, reorder level, selling price) and the item's history open under the
 * row with More. A full walk-through is done with "Start stock take", which
 * saves every number typed in one go.
 */
export default function InventoryPanel({ canSetPrice = false }: { canSetPrice?: boolean }) {
  const [menu, setMenu] = useState<StockItem[]>([]);
  const [levels, setLevels] = useState<Record<string, StockLevel>>({});
  const [info, setInfo] = useState<Record<string, StockInfo>>({});
  const [moves, setMoves] = useState<Move[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<StockFilter>("all");
  const [openRow, setOpenRow] = useState<string | null>(null);

  const [edit, setEdit] = useState<{ item: StockItem; kind: Kind } | null>(null);
  const [qty, setQty] = useState("");
  const [note, setNote] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const [counting, setCounting] = useState(false);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [countNote, setCountNote] = useState("");
  const [countError, setCountError] = useState<{ id: string | null; message: string } | null>(null);
  const [savingCount, setSavingCount] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const sb = getSupabase();
      const [menuRes, levelRes, overviewRes] = await Promise.all([
        sb.from("menu_items").select("id, name, price_ksh, unit, is_available").order("sort_order").order("name"),
        sb.from("stock_levels").select("menu_item_id, qty, low_at, is_tracked, counted_at, updated_at"),
        sb.rpc("stock_overview"),
      ]);
      const firstErr = [menuRes, levelRes, overviewRes].map((r) => r.error).find(Boolean);
      if (firstErr) throw firstErr;
      setMenu((menuRes.data as StockItem[]) ?? []);

      const levelMap: Record<string, StockLevel> = {};
      ((levelRes.data as StockLevel[]) ?? []).forEach((l) => {
        levelMap[l.menu_item_id] = {
          ...l,
          qty: Number(l.qty),
          low_at: Number(l.low_at),
          is_tracked: l.is_tracked !== false,
        };
      });
      setLevels(levelMap);

      const overview = (overviewRes.data ?? {}) as { items?: StockInfo[]; moves?: Move[] };
      const infoMap: Record<string, StockInfo> = {};
      (overview.items ?? []).forEach((i) => {
        infoMap[i.menu_item_id] = { ...i, prep_orders: Number(i.prep_orders), prep_qty: Number(i.prep_qty) };
      });
      setInfo(infoMap);
      setMoves(
        (overview.moves ?? []).map((m) => ({ ...m, delta: Number(m.delta), qty_after: Number(m.qty_after) }))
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

  /* ------------------------------------------------------ one-item changes */

  const open = (item: StockItem, kind: Kind) => {
    setEdit({ item, kind });
    setFormError(null);
    setNotice(null);
    setNote("");
    const level = levels[item.id];
    setQty(
      kind === "low"
        ? qtyText(level?.low_at ?? DEFAULT_LOW_AT)
        : kind === "price"
          ? String(item.price_ksh)
          : kind === "count" && level?.is_tracked
            ? qtyText(level.qty)
            : ""
    );
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!edit) return;
    const { item, kind } = edit;
    const amount = parseQty(qty);

    if (kind === "price") {
      if (amount === null || !Number.isInteger(amount) || amount < 1) {
        setFormError("Enter a whole number of shillings, 1 or more.");
        return;
      }
    } else {
      const allowZero = kind === "count" || kind === "low";
      if (amount === null || amount < 0 || (!allowZero && amount === 0)) {
        setFormError(allowZero ? "Enter a number, zero or more." : "Enter a quantity above zero.");
        return;
      }
    }

    const inHand = levels[item.id];
    if (kind === "waste" && inHand?.is_tracked && (amount as number) > inHand.qty) {
      setFormError(`Only ${qtyUnit(inHand.qty, item.unit)} in hand. Do a stock take instead.`);
      return;
    }

    const priceBefore = item.price_ksh;
    setBusy(item.id);
    setFormError(null);
    try {
      const sb = getSupabase();
      const { error: rErr } =
        kind === "low"
          ? await sb.rpc("stock_set_low", { p_item: item.id, p_low: amount })
          : kind === "price"
            ? await sb.rpc("menu_set_price", { p_item: item.id, p_price: amount })
            : await sb.rpc("stock_adjust", {
                p_item: item.id,
                p_kind: kind,
                p_qty: amount,
                p_note: note.trim() || null,
              });
      if (rErr) throw rErr;
      setEdit(null);
      if (kind === "price" && amount !== priceBefore) {
        setNotice(
          `${item.name} now sells at ${ksh(amount as number)} per ${item.unit} (was ${ksh(priceBefore)}). Orders already placed keep their price.`
        );
      }
      await load();
    } catch (err) {
      setFormError(errorText(err, "Could not save."));
    } finally {
      setBusy(null);
    }
  };

  const toggleSale = async (item: StockItem) => {
    const takingOff = item.is_available;
    setBusy(item.id);
    setError(null);
    setNotice(null);
    try {
      const { error: uErr } = await getSupabase()
        .from("menu_items")
        .update({ is_available: !takingOff })
        .eq("id", item.id);
      if (uErr) throw uErr;
      const waiting = info[item.id];
      if (takingOff) {
        setNotice(
          waiting && waiting.prep_orders > 0
            ? `${item.name} is off the menu. ${waiting.prep_orders} open ${waiting.prep_orders === 1 ? "order still needs" : "orders still need"} ${qtyUnit(waiting.prep_qty, item.unit)}: they are not cancelled.`
            : `${item.name} is off the menu. No open order needs it.`
        );
      } else {
        setNotice(`${item.name} is back on the menu.`);
      }
      await load();
    } catch (err) {
      setError(errorText(err, "Could not change the menu."));
    } finally {
      setBusy(null);
    }
  };

  /* ------------------------------------------------------- the stock count */

  const startCount = () => {
    setCounting(true);
    setCounts({});
    setCountNote("");
    setCountError(null);
    setNotice(null);
    setEdit(null);
    setOpenRow(null);
  };

  const entered = menu.filter((m) => (counts[m.id] ?? "").trim() !== "");

  const saveCount = async () => {
    setCountError(null);
    if (entered.length === 0) {
      setCountError({ id: null, message: "Enter at least one physical count. Rows left blank are not changed." });
      return;
    }
    const payload: Array<{ menu_item_id: string; qty: number }> = [];
    for (const m of entered) {
      const n = parseQty(counts[m.id] ?? "");
      if (n === null || n < 0) {
        setCountError({ id: m.id, message: `${m.name}: enter a number of ${m.unit}, zero or more.` });
        return;
      }
      payload.push({ menu_item_id: m.id, qty: n });
    }
    setSavingCount(true);
    try {
      const { error: rErr } = await getSupabase().rpc("stock_count_many", {
        p_counts: payload,
        p_note: countNote.trim() || null,
      });
      if (rErr) throw rErr;
      const skipped = menu.length - payload.length;
      setCounting(false);
      setCounts({});
      setNotice(
        `Stock take saved: ${payload.length} ${payload.length === 1 ? "item" : "items"} counted${
          skipped > 0 ? `, ${skipped} left as ${skipped === 1 ? "it was" : "they were"}` : ""
        }.`
      );
      await load();
    } catch (err) {
      // All or nothing: the database saved none of them.
      setCountError({ id: null, message: errorText(err, "Could not save the stock take. Nothing was changed.") });
    } finally {
      setSavingCount(false);
    }
  };

  /* -------------------------------------------------------------- figures */

  const today = shopDate(new Date());
  const pills = useMemo(() => filterCounts(menu, levels), [menu, levels]);
  const worth = useMemo(() => stockValue(menu, levels), [menu, levels]);
  const shown = useMemo(
    () =>
      menu.filter(
        (m) => matchesFilter(filter, stockState(levels[m.id]), m.is_available) && matchesSearch(m.name, query)
      ),
    [menu, levels, filter, query]
  );
  const narrowed = filter !== "all" || query.trim() !== "";
  const nameOf = (id: string) => menu.find((m) => m.id === id)?.name ?? "Item";
  const unitOf = (id: string) => menu.find((m) => m.id === id)?.unit ?? "";

  if (loading) {
    return (
      <p className="py-8 text-center text-xs uppercase tracking-widest text-neutral-400">Loading…</p>
    );
  }

  const stampLine = (label: string, stamp: StockStamp | null, unit: string, none: string, sign = "") =>
    stamp ? (
      <>
        <span className="font-semibold text-neutral-700">{label}:</span> {whenText(stamp.at, today)} ·{" "}
        {sign}
        {qtyUnit(stamp.qty, unit)} · {person(stamp.by, stamp.role)}
      </>
    ) : (
      <>
        <span className="font-semibold text-neutral-700">{label}:</span> {none}
      </>
    );

  return (
    <>
      {error && <div className={portalErrorCls}>{error}</div>}
      {notice && (
        <div role="status" className={noticeCls}>
          {notice}
        </div>
      )}

      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: "Out of stock", value: String(pills.out), warn: pills.out > 0, caption: null },
          { label: "Below reorder level", value: String(pills.low), warn: pills.low > 0, caption: null },
          { label: "No stock take yet", value: String(pills.untracked), warn: false, caption: `of ${menu.length} items` },
          { label: "Stock value at selling price", value: stockValueText(worth), warn: false, caption: worth.caption },
        ].map((t) => (
          <div key={t.label} className="border border-neutral-200 bg-white p-4 text-center">
            <p
              className={`text-xl font-bold tracking-tighter ${
                t.warn ? "text-red-600" : t.value === "—" ? "text-neutral-300" : "text-neutral-900"
              }`}
            >
              {t.value}
            </p>
            <p className="text-[0.6rem] font-semibold uppercase tracking-[0.15em] text-neutral-400">
              {t.label}
            </p>
            {t.caption && <p className="mt-1 text-[0.65rem] text-neutral-500">{t.caption}</p>}
          </div>
        ))}
      </div>

      <Card title={narrowed ? `Stock in hand (${shown.length} of ${menu.length})` : `Stock in hand (${menu.length})`}>
        {menu.length === 0 ? (
          <Empty text="No menu items yet." />
        ) : (
          <>
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <input
                type="search"
                aria-label="Search items"
                placeholder="Search items"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className={`${fieldCls} max-w-[220px] flex-1`}
              />
              {counting ? (
                <span className="ml-auto bg-neutral-900 px-2 py-1 text-[0.6rem] font-bold uppercase tracking-widest text-[#ffe500]">
                  Stock take in progress
                </span>
              ) : (
                <button type="button" onClick={startCount} className={`${primarySmallBtnCls} ml-auto`}>
                  Start stock take
                </button>
              )}
            </div>

            <div role="group" aria-label="Show" className="mb-4 flex flex-wrap gap-1.5">
              {STOCK_FILTERS.map((f) => {
                const on = filter === f.id;
                const alarm = (f.id === "out" || f.id === "low") && pills[f.id] > 0;
                return (
                  <button
                    key={f.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setFilter(f.id)}
                    className={`cursor-pointer border px-2.5 py-1 text-[0.65rem] font-bold uppercase tracking-wider transition-colors ${
                      on
                        ? "border-neutral-900 bg-neutral-900 text-white"
                        : "border-neutral-300 bg-white text-neutral-600 hover:border-neutral-900 hover:text-neutral-900"
                    }`}
                  >
                    {f.label}{" "}
                    <span className={`tabular-nums ${on ? "text-[#ffe500]" : alarm ? "text-red-600" : "text-neutral-400"}`}>
                      {pills[f.id]}
                    </span>
                  </button>
                );
              })}
            </div>

            {counting && (
              <p className="mb-3 border border-neutral-900 bg-[#fffdf0] px-3 py-2 text-xs leading-relaxed text-neutral-800">
                Walk the shelves and type what is physically there for each item, in the unit shown beside
                the box. That figure becomes the new balance. Rows you leave blank are not changed. Nothing is
                saved until you press Save stock take.
              </p>
            )}

            {shown.length === 0 ? (
              <div className="border border-neutral-200 px-4 py-8 text-center text-xs text-neutral-500">
                No items match.{" "}
                <button
                  type="button"
                  onClick={() => {
                    setFilter("all");
                    setQuery("");
                  }}
                  className="cursor-pointer font-bold text-neutral-900 underline"
                >
                  Show all {menu.length}
                </button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse">
                  <thead>
                    <tr>
                      <th className={thCls}>Item</th>
                      <th className={thCls}>In hand</th>
                      <th className={`${thCls} hidden md:table-cell`}>Reorder level</th>
                      <th className={thCls}>On the menu</th>
                      <th className={thCls}>{counting ? "Physical count" : "Record"}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((m) => {
                      const level = levels[m.id];
                      const state = stockState(level);
                      const tracked = state !== "untracked";
                      const badge = STATE_BADGE[state];
                      const facts = info[m.id];
                      const impact = stockImpact({
                        state,
                        qty: tracked && level ? level.qty : null,
                        onSale: m.is_available,
                        unit: m.unit,
                        prepOrders: facts?.prep_orders ?? 0,
                        prepQty: facts?.prep_qty ?? 0,
                      });
                      const touched = lastTouched(facts, today);
                      const lowAt = level?.low_at ?? DEFAULT_LOW_AT;
                      const nothingToWaste = !tracked || !level || level.qty <= 0;
                      const expanded = openRow === m.id && !counting;
                      const editing = edit?.item.id === m.id && !counting;
                      return (
                        <Fragment key={m.id}>
                          <tr>
                            <td className={tdCls}>
                              <span className="font-bold text-neutral-900">{m.name}</span>
                              <span className="block text-[0.6rem] text-neutral-400">
                                Sells at {ksh(m.price_ksh)} per {m.unit}
                              </span>
                            </td>
                            <td className={tdCls}>
                              <span className="whitespace-nowrap">
                                {tracked && level ? (
                                  <span className="font-mono text-sm text-neutral-900">{qtyUnit(level.qty, m.unit)}</span>
                                ) : (
                                  <span className="text-neutral-400">—</span>
                                )}
                                <span
                                  className={`ml-2 inline-block px-1.5 py-0.5 text-[0.55rem] font-bold uppercase tracking-wider ${badge.cls}`}
                                >
                                  {badge.text}
                                </span>
                              </span>
                              {tracked && level && level.qty > 0 && (
                                <span className="block text-[0.6rem] text-neutral-500">
                                  Worth {ksh(level.qty * m.price_ksh)}
                                </span>
                              )}
                              {touched && <span className="block text-[0.6rem] text-neutral-500">{touched}</span>}
                              {impact && (
                                <span className={`block text-[0.6rem] ${TONE_CLS[impact.tone]}`}>{impact.text}</span>
                              )}
                            </td>
                            <td className={`${tdCls} hidden whitespace-nowrap font-mono md:table-cell`}>
                              {qtyUnit(lowAt, m.unit)}
                            </td>
                            <td className={tdCls}>
                              <span
                                className={`mr-2 whitespace-nowrap text-[0.65rem] font-bold uppercase tracking-wider ${
                                  m.is_available ? "text-green-700" : "text-neutral-400"
                                }`}
                              >
                                {m.is_available ? "On sale" : "Off the menu"}
                              </span>
                              {!counting && (
                                <button
                                  disabled={busy === m.id}
                                  onClick={() => void toggleSale(m)}
                                  className={`${smallBtnCls} whitespace-nowrap`}
                                  title={
                                    m.is_available
                                      ? "Stops new orders for this item. Stock on record is not changed."
                                      : "Lets customers order this item again."
                                  }
                                  aria-label={`${m.is_available ? "Take off the menu" : "Put back on the menu"}: ${m.name}`}
                                >
                                  {m.is_available ? "Take off menu" : "Put back"}
                                </button>
                              )}
                            </td>
                            <td className={tdCls}>
                              {counting ? (
                                <div className="w-32">
                                  <QtyInput
                                    id={`count-${m.id}`}
                                    label={`Physical count for ${m.name} (${m.unit})`}
                                    unit={m.unit}
                                    value={counts[m.id] ?? ""}
                                    invalid={countError?.id === m.id}
                                    placeholder={tracked && level ? qtyText(level.qty) : ""}
                                    onChange={(v) => setCounts((c) => ({ ...c, [m.id]: v }))}
                                  />
                                </div>
                              ) : (
                                <div className="flex flex-nowrap gap-1">
                                  <button onClick={() => open(m, "count")} className={smallBtnCls}>
                                    Stock take
                                  </button>
                                  <button onClick={() => open(m, "received")} className={smallBtnCls}>
                                    Stock in
                                  </button>
                                  <button
                                    onClick={() => setOpenRow(expanded ? null : m.id)}
                                    aria-expanded={expanded}
                                    aria-label={`More for ${m.name}`}
                                    className={`${smallBtnCls} ${expanded ? "border-neutral-900 text-neutral-900" : ""}`}
                                  >
                                    More {expanded ? "▴" : "▾"}
                                  </button>
                                </div>
                              )}
                            </td>
                          </tr>

                          {expanded && (
                            <tr>
                              <td colSpan={5} className="border-b border-neutral-200 bg-neutral-50 px-3 py-3">
                                <div className="flex flex-wrap gap-1.5">
                                  <button
                                    onClick={() => open(m, "waste")}
                                    disabled={nothingToWaste}
                                    className={`${smallBtnCls} bg-white`}
                                  >
                                    Wastage
                                  </button>
                                  <button
                                    onClick={() => open(m, "low")}
                                    className={`${smallBtnCls} bg-white`}
                                    aria-label={`Change the reorder level for ${m.name}`}
                                  >
                                    Reorder level {qtyUnit(lowAt, m.unit)}
                                  </button>
                                  {canSetPrice && (
                                    <button
                                      onClick={() => open(m, "price")}
                                      className={`${smallBtnCls} bg-white`}
                                      aria-label={`Change the selling price of ${m.name}`}
                                    >
                                      Selling price {ksh(m.price_ksh)} per {m.unit}
                                    </button>
                                  )}
                                </div>
                                {nothingToWaste && (
                                  <p className="mt-1.5 text-[0.65rem] text-neutral-500">
                                    Wastage is off because there is no {m.unit} on record to write off.
                                    Record a stock take or stock in first.
                                  </p>
                                )}
                                <ul className="mt-2 space-y-0.5 text-[0.7rem] leading-relaxed text-neutral-500">
                                  <li>{stampLine("Last stock take", facts?.last_count ?? null, m.unit, "none yet")}</li>
                                  <li>{stampLine("Last stock in", facts?.last_received ?? null, m.unit, "none recorded", "+")}</li>
                                  <li>
                                    <span className="font-semibold text-neutral-700">Open orders:</span>{" "}
                                    {facts && facts.prep_orders > 0
                                      ? `${facts.prep_orders} still to prepare, ${qtyUnit(facts.prep_qty, m.unit)} in all. ${
                                          tracked
                                            ? "Already taken off the stock in hand."
                                            : "Not taken off anything: this item has had no stock take yet."
                                        }`
                                      : "none waiting on this item."}
                                  </li>
                                </ul>
                              </td>
                            </tr>
                          )}

                          {editing && edit && (
                            <tr>
                              <td colSpan={5} className="border-b border-neutral-200 p-0">
                                <form
                                  onSubmit={(e) => void save(e)}
                                  className="border-2 border-neutral-900 bg-[#fffdf0] p-4"
                                  aria-label={`${KIND_TITLE[edit.kind]}: ${m.name}`}
                                >
                                  <p className="text-[0.6rem] font-bold uppercase tracking-[0.15em] text-neutral-500">
                                    {KIND_TITLE[edit.kind]}
                                  </p>
                                  <p className="text-sm font-bold text-neutral-900">{m.name}</p>
                                  <p className="mt-0.5 text-xs text-neutral-600">{KIND_HELP[edit.kind]}</p>
                                  <div className="mt-3 grid gap-3 sm:grid-cols-[180px_1fr]">
                                    <div>
                                      <label htmlFor="stock-qty" className={fieldLabelCls}>
                                        {edit.kind === "price"
                                          ? `Selling price per ${m.unit} (KSh)`
                                          : edit.kind === "low"
                                            ? `Reorder at or below (${m.unit})`
                                            : `Quantity (${m.unit})`}
                                      </label>
                                      <QtyInput
                                        id="stock-qty"
                                        autoFocus
                                        unit={edit.kind === "price" ? `KSh / ${m.unit}` : m.unit}
                                        value={qty}
                                        onChange={setQty}
                                        invalid={formError !== null}
                                      />
                                    </div>
                                    {edit.kind !== "low" && edit.kind !== "price" && (
                                      <div>
                                        <label htmlFor="stock-note" className={fieldLabelCls}>
                                          Note (optional)
                                        </label>
                                        <input
                                          id="stock-note"
                                          value={note}
                                          maxLength={200}
                                          onChange={(e) => setNote(e.target.value)}
                                          placeholder={
                                            edit.kind === "received"
                                              ? "Supplier, delivery note or invoice no."
                                              : edit.kind === "waste"
                                                ? "Reason: spoilt, bones and trimmings"
                                                : ""
                                          }
                                          className={fieldCls}
                                        />
                                      </div>
                                    )}
                                  </div>
                                  {formError && <p className="mt-2 text-xs font-semibold text-red-600">{formError}</p>}
                                  <div className="mt-3 flex gap-2">
                                    <button type="submit" disabled={busy === m.id} className={primarySmallBtnCls}>
                                      {busy === m.id ? "Saving…" : "Save"}
                                    </button>
                                    <button type="button" onClick={() => setEdit(null)} className={smallBtnCls}>
                                      Cancel
                                    </button>
                                  </div>
                                </form>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {counting && (
              <div className="mt-4 border-t border-neutral-200 pt-4">
                {countError && <p className="mb-2 text-xs font-semibold text-red-600">{countError.message}</p>}
                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-[180px] flex-1">
                    <label htmlFor="count-note" className={fieldLabelCls}>
                      Note for this stock take (optional)
                    </label>
                    <input
                      id="count-note"
                      value={countNote}
                      maxLength={200}
                      onChange={(e) => setCountNote(e.target.value)}
                      placeholder="For example: closing stock, end of day"
                      className={fieldCls}
                    />
                  </div>
                  <button
                    type="button"
                    disabled={savingCount}
                    onClick={() => void saveCount()}
                    className={primarySmallBtnCls}
                  >
                    {savingCount ? "Saving…" : `Save stock take (${entered.length} of ${menu.length})`}
                  </button>
                  <button
                    type="button"
                    disabled={savingCount}
                    onClick={() => {
                      setCounting(false);
                      setCountError(null);
                    }}
                    className={`${smallBtnCls} py-2`}
                  >
                    Cancel stock take
                  </button>
                </div>
                {narrowed && entered.some((m) => !shown.includes(m)) && (
                  <p className="mt-2 text-[0.65rem] text-neutral-500">
                    Some counts you typed are for items hidden by the search or filter. They will be saved too.
                  </p>
                )}
              </div>
            )}
          </>
        )}
        <p className="pt-3 text-[0.65rem] leading-relaxed text-neutral-400">
          Every quantity is in the unit the item is sold in (kg or pc), shown beside each number. An
          item&apos;s stock record starts with its first stock in or stock take; after that every sale
          takes stock off by itself and a cancelled order puts it back as a sales return. Stock value
          is the stock in hand multiplied by the selling price, in Kenya shillings. Take off menu stops
          new orders and leaves the stock alone. Wastage, under More, writes stock off and leaves the
          item on the menu. Falling below the reorder level does not stop customers ordering.
        </p>
      </Card>

      <Card title="Stock card: stock in and stock out (latest 30)">
        {moves.length === 0 ? (
          <Empty text="Nothing recorded yet. Start with a stock take or stock in above." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  <th className={thCls}>Date</th>
                  <th className={thCls}>Item</th>
                  <th className={thCls}>Details</th>
                  <th className={thCls}>In</th>
                  <th className={thCls}>Out</th>
                  <th className={thCls}>Balance</th>
                  <th className={thCls}>By</th>
                  <th className={thCls}>Note</th>
                </tr>
              </thead>
              <tbody>
                {moves.map((mv) => (
                  <tr key={mv.id}>
                    <td className={`${tdCls} whitespace-nowrap`}>{whenText(mv.created_at, today)}</td>
                    <td className={tdCls}>{nameOf(mv.menu_item_id)}</td>
                    <td className={tdCls}>{REASON_LABEL[mv.reason] ?? mv.reason}</td>
                    {/* A stock card has one column for what came in and one for what went out. */}
                    <td className={`${tdCls} whitespace-nowrap font-mono text-green-700`}>
                      {mv.delta > 0 ? qtyUnit(mv.delta, unitOf(mv.menu_item_id)) : ""}
                    </td>
                    <td className={`${tdCls} whitespace-nowrap font-mono text-red-700`}>
                      {mv.delta < 0 ? qtyUnit(-mv.delta, unitOf(mv.menu_item_id)) : ""}
                    </td>
                    <td className={`${tdCls} whitespace-nowrap font-mono`}>
                      {qtyUnit(mv.qty_after, unitOf(mv.menu_item_id))}
                    </td>
                    <td className={`${tdCls} whitespace-nowrap`}>
                      {mv.reason === "sold" || mv.reason === "returned"
                        ? mv.order_id
                          ? `Order #${mv.order_id.slice(0, 6)}`
                          : "An order"
                        : mv.by_name
                          ? person(mv.by_name, mv.by_role)
                          : "—"}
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
