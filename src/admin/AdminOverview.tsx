import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { getSupabase } from "../lib/supabase";
import { Card, portalErrorCls } from "../auth/PortalShell";
import UpdatedNote from "../components/UpdatedNote";
import { sameData, useAutoRefresh } from "../lib/autoRefresh";
import { shopDate } from "../lib/checkout";
import { errorText } from "../lib/errors";
import { ksh } from "../lib/staff";
import {
  OPEN_STATUSES,
  UNPAID_DAYS,
  countOf,
  moneyRange,
  moneySummary,
  orderSummary,
  shiftSummary,
  stockSummary,
  type LevelRow,
  type MenuRow,
  type MoneyReport,
  type MoneySummary,
  type OpenOrder,
  type OrderSummary,
  type ShiftRow,
  type ShiftSummary,
  type StockSummary,
} from "../lib/overview";

/** One entry per tile group. Null: that part did not load. */
type Sections = {
  orders: OrderSummary | null;
  money: MoneySummary | null;
  shift: ShiftSummary | null;
  stock: StockSummary | null;
};

const NOTHING: Sections = { orders: null, money: null, shift: null, stock: null };

/** Where each working screen lives. The admin may open all of them. */
export const ADMIN_SHORTCUTS: ReadonlyArray<{ to: string; label: string; note: string }> = [
  { to: "/manager?tab=dispatch", label: "Dispatch", note: "Map, riders and runs" },
  { to: "/manager?tab=orders", label: "Orders", note: "Latest orders, edit an order" },
  { to: "/manager?tab=staff-order", label: "Staff order", note: "Enter an order for a member of staff" },
  { to: "/manager?tab=inventory", label: "Inventory", note: "Stock, prices, on and off sale" },
  { to: "/manager?tab=money", label: "Money", note: "Sales report, record payments" },
  { to: "/manager?tab=staff", label: "Staff and roster", note: "Weekly roster, reset a password" },
  { to: "/manager?tab=setup", label: "Shop setup", note: "Delivery fee, order times, time slots" },
  { to: "/kitchen", label: "Kitchen", note: "The prep queue as the cooks see it" },
  { to: "/shop", label: "Shop", note: "The menu as customers see it" },
];

const linkCls = "text-sm font-semibold text-neutral-900 underline underline-offset-4 hover:text-neutral-600";

function Tile({
  label,
  failed,
  to,
  linkText,
  children,
}: {
  label: string;
  failed: boolean;
  to: string;
  linkText: string;
  children: ReactNode;
}) {
  return (
    <section aria-label={label} className="flex flex-col rounded-md border border-neutral-200 bg-neutral-50 p-4 sm:p-5">
      <h3 className="mb-2 text-xs font-bold uppercase tracking-[0.14em] text-neutral-600">{label}</h3>
      <div className="flex-1">
        {failed ? <p className="text-sm text-red-700">Could not load.</p> : children}
      </div>
      <p className="mt-4">
        <Link to={to} className={linkCls}>
          {linkText}
        </Link>
      </p>
    </section>
  );
}

const bigCls = "text-3xl font-bold tabular-nums tracking-tight text-neutral-900";
const captionCls = "mt-1.5 text-sm leading-relaxed text-neutral-600";
const warnCls = "mt-1.5 text-sm font-semibold leading-relaxed text-red-700";

/**
 * The top of the admin page: what is happening in the shop right now, and the
 * way to the screen where each thing is dealt with.
 *
 * It reads; it changes nothing. Each group of tiles loads on its own, so one
 * refused or failed request leaves the others on screen. It keeps itself up
 * to date like the kitchen and dispatch screens do.
 */
export default function AdminOverview() {
  const [data, setData] = useState<Sections>(NOTHING);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  /** The last background check missed something: part of the screen may be old. */
  const [stale, setStale] = useState(false);
  /** Only the newest request may change the screen. */
  const requestNo = useRef(0);

  const load = useCallback(async (quiet = false) => {
    const mine = ++requestNo.current;
    if (!quiet) {
      setLoading(true);
      setError(null);
    }
    const sb = getSupabase();
    const now = new Date();
    const today = shopDate(now);
    const failures: Array<{ part: string; message: string }> = [];
    const attempt = async <T,>(part: string, run: () => Promise<T>): Promise<T | null> => {
      try {
        return await run();
      } catch (e) {
        failures.push({ part, message: errorText(e, "no answer") });
        return null;
      }
    };

    const [orders, money, shift, stock] = await Promise.all([
      attempt("orders", async () => {
        const { data: rows, error: qErr } = await sb
          .from("orders")
          .select("id, status, due_by")
          .in("status", [...OPEN_STATUSES])
          .limit(1000);
        if (qErr) throw qErr;
        return orderSummary((rows ?? []) as OpenOrder[], now);
      }),
      attempt("money", async () => {
        const range = moneyRange(today);
        const { data: report, error: rErr } = await sb.rpc("finance_report", { p_from: range.from, p_to: range.to });
        if (rErr) throw rErr;
        return moneySummary(report as MoneyReport, today);
      }),
      attempt("shift", async () => {
        const { data: rows, error: qErr } = await sb
          .from("shift_board")
          .select("shift_code, label, is_current, managers_rostered, kitchen_rostered, riders_rostered");
        if (qErr) throw qErr;
        return shiftSummary((rows ?? []) as ShiftRow[]);
      }),
      attempt("stock", async () => {
        const [menuRes, levelRes] = await Promise.all([
          sb.from("menu_items").select("id, name, unit, is_available").order("sort_order").order("name"),
          sb.from("stock_levels").select("menu_item_id, qty, low_at, is_tracked"),
        ]);
        if (menuRes.error) throw menuRes.error;
        if (levelRes.error) throw levelRes.error;
        return stockSummary((menuRes.data ?? []) as MenuRow[], (levelRes.data ?? []) as LevelRow[]);
      }),
    ]);
    if (mine !== requestNo.current) return;

    setData((prev) => {
      // A background check that missed a part keeps that part's last numbers;
      // the note below says they may be old.
      const next: Sections = {
        orders: orders ?? (quiet ? prev.orders : null),
        money: money ?? (quiet ? prev.money : null),
        shift: shift ?? (quiet ? prev.shift : null),
        stock: stock ?? (quiet ? prev.stock : null),
      };
      return sameData(prev, next) ? prev : next;
    });
    if (failures.length === 0) {
      setUpdatedAt(now);
      setStale(false);
      setError(null);
    } else if (quiet) {
      setStale(true);
    } else {
      setError(
        `Could not load ${failures.map((f) => f.part).join(", ")}: ${failures[0]!.message}. The rest of this page still works.`
      );
    }
    if (!quiet) setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useAutoRefresh(() => load(true), loading);

  const { orders, money, shift, stock } = data;
  const needStock = stock ? stock.out.length + stock.low.length : 0;

  return (
    <>
      <Card title="Today at a glance">
        {error && <div className={portalErrorCls}>{error}</div>}
        {loading ? (
          <p className="py-6 text-center text-xs uppercase tracking-widest text-neutral-500">Loading…</p>
        ) : (
          <>
            <div className="mb-4">
              <Tile label="Open orders" failed={!orders} to="/manager?tab=orders" linkText="See the orders">
                {orders && (
                  <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
                    <div>
                      <p className={bigCls}>{orders.open}</p>
                      {orders.open === 0 ? (
                        <p className={captionCls}>Nothing is waiting.</p>
                      ) : orders.late > 0 ? (
                        <p className={warnCls}>{orders.late} late</p>
                      ) : (
                        <p className={captionCls}>None late.</p>
                      )}
                    </div>
                    <dl className="flex flex-wrap gap-x-7 gap-y-3">
                      {orders.stages.map((s) => (
                        <div key={s.id}>
                          <dd className="text-xl font-bold tabular-nums tracking-tight text-neutral-900">{s.count}</dd>
                          <dt className="text-xs uppercase tracking-wider text-neutral-600">{s.label}</dt>
                        </div>
                      ))}
                    </dl>
                  </div>
                )}
              </Tile>
            </div>

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Tile label="Money in today" failed={!money} to="/manager?tab=money" linkText="See the money report">
                {money && (
                  <>
                    <p className={bigCls}>{ksh(money.receivedToday)}</p>
                    <p className={captionCls}>
                      Recorded as paid on today&rsquo;s orders. Completed today: {ksh(money.soldToday)}. Still open:{" "}
                      {ksh(money.openToday)}.
                    </p>
                  </>
                )}
              </Tile>

              <Tile label="Not yet paid" failed={!money} to="/manager?tab=money" linkText="Record a payment">
                {money && (
                  <>
                    <p className={bigCls}>{ksh(money.unpaid)}</p>
                    <p className={money.unpaidOrders > 0 ? warnCls : captionCls}>
                      {money.unpaidOrders === 0
                        ? `Every order completed in the last ${UNPAID_DAYS} days is paid.`
                        : `${money.unpaidOrdersCapped ? "100 or more orders" : countOf(money.unpaidOrders, "order")} completed in the last ${UNPAID_DAYS} days without a payment recorded.`}
                    </p>
                  </>
                )}
              </Tile>

              <Tile label="On shift now" failed={!shift} to="/manager?tab=staff" linkText="See the roster">
                {shift &&
                  (shift.running ? (
                    <>
                      <p className={bigCls}>{shift.label}</p>
                      {shift.nobody ? (
                        <p className={warnCls}>Nobody is rostered on this shift.</p>
                      ) : (
                        <>
                          <p className={captionCls}>{shift.cover}</p>
                          {shift.gaps.length > 0 && (
                            <p className={warnCls}>Needs cover: {shift.gaps.join(", ")}.</p>
                          )}
                        </>
                      )}
                      <p className="mt-1.5 text-xs leading-relaxed text-neutral-500">
                        From the weekly roster, not who has clocked in.
                      </p>
                    </>
                  ) : (
                    <>
                      <p className={bigCls}>Closed</p>
                      <p className={captionCls}>No shift is running now.</p>
                    </>
                  ))}
              </Tile>

              <Tile label="Stock" failed={!stock} to="/manager?tab=inventory" linkText="See the inventory">
                {stock && (
                  <>
                    <p className={bigCls}>{stock.notCounted === stock.onSale && stock.onSale > 0 ? "—" : needStock}</p>
                    {stock.onSale === 0 ? (
                      <p className={warnCls}>Nothing is on sale.</p>
                    ) : stock.notCounted === stock.onSale ? (
                      <p className={captionCls}>No stock take yet, so nothing can be flagged.</p>
                    ) : (
                      <>
                        <p className={captionCls}>
                          {needStock === 0
                            ? "No counted item is out or below its reorder level."
                            : `${countOf(needStock, "item")} on sale ${needStock === 1 ? "needs" : "need"} restocking.`}
                        </p>
                        {stock.out.length > 0 && <p className={warnCls}>Out: {stock.out.join(", ")}</p>}
                        {stock.low.length > 0 && (
                          <p className="mt-1.5 text-sm font-semibold leading-relaxed text-amber-700">
                            Low: {stock.low.join(", ")}
                          </p>
                        )}
                        {stock.notCounted > 0 && (
                          <p className={captionCls}>{countOf(stock.notCounted, "item")} not counted yet.</p>
                        )}
                      </>
                    )}
                  </>
                )}
              </Tile>
            </div>

            <div className="mt-3">
              <UpdatedNote at={updatedAt} stale={stale} />
            </div>
          </>
        )}
      </Card>

      <Card title="Go to">
        <nav aria-label="Working screens">
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {ADMIN_SHORTCUTS.map((s) => (
              <li key={s.to}>
                <Link
                  to={s.to}
                  className="block h-full rounded-md border border-neutral-300 px-3.5 py-3 no-underline transition-colors hover:border-neutral-900"
                >
                  <span className="block text-xs font-bold uppercase tracking-widest text-neutral-900">
                    {s.label}
                  </span>
                  <span className="mt-1 block text-sm leading-relaxed text-neutral-600">{s.note}</span>
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </Card>
    </>
  );
}
