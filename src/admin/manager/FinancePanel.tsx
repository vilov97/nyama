import { useCallback, useEffect, useState } from "react";
import { getSupabase } from "../../lib/supabase";
import { Card, Empty, portalErrorCls, smallBtnCls, tdCls, thCls } from "../../auth/PortalShell";
import { errorText } from "../../lib/errors";
import { dayLabel, shopDate } from "../../lib/checkout";
import {
  REPORT_PRESETS,
  ksh,
  reportRange,
  type ReportPreset,
  type ReportRange,
} from "../../lib/staff";
import { fieldCls, fieldLabelCls, noticeCls } from "./ui";

type Totals = {
  orders: number;
  completed: number;
  open: number;
  cancelled: number;
  failed: number;
  sales_ksh: number;
  items_ksh: number;
  delivery_fees_ksh: number;
  open_ksh: number;
  lost_ksh: number;
  collected_ksh: number;
  outstanding_ksh: number;
};

type Report = {
  from: string;
  to: string;
  totals: Totals;
  days: Array<{
    day: string;
    orders: number;
    sales_ksh: number;
    open_ksh: number;
    collected_ksh: number;
    outstanding_ksh: number;
    lost: number;
  }>;
  fulfilment: Array<{ fulfilment: "delivery" | "pickup"; orders: number; sales_ksh: number }>;
  methods: Array<{ method: string; orders: number; ksh: number }>;
  items: Array<{ name: string; unit: string; qty: number; revenue_ksh: number }>;
  riders: Array<{ rider: string; delivered: number; delivered_ksh: number; to_hand_in_ksh: number }>;
  unpaid: Array<{
    id: string;
    receiver: string | null;
    total_ksh: number;
    fulfilment: "delivery" | "pickup";
    status: string;
    day: string;
    rider: string | null;
  }>;
  /** Cash riders recorded at the door and have not handed in yet. Not limited to the report's days. */
  cash_held?: Array<{ rider_id: string; rider: string; orders: number; ksh: number; since: string | null }>;
};

const METHOD_LABEL: Record<string, string> = {
  cash: "Cash",
  mpesa: "M-Pesa",
  "not recorded": "Method not recorded",
};

/**
 * Financial report for a range of shop days, plus the one money action a
 * pay-on-delivery shop needs: recording that an order's money came in.
 *
 * Numbers come from the finance_report() database function; a day is the day
 * an order is for, so an order booked on Monday for Tuesday counts on Tuesday.
 */
export default function FinancePanel({ reloadKey = 0 }: { reloadKey?: number }) {
  const today = shopDate(new Date());
  const [preset, setPreset] = useState<ReportPreset | "custom">("today");
  const [range, setRange] = useState<ReportRange>(() => reportRange("today", today));
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [lastPaid, setLastPaid] = useState<{ id: string; who: string; amount: number } | null>(null);
  const [cashNote, setCashNote] = useState<string | null>(null);

  const load = useCallback(async (r: ReportRange) => {
    setLoading(true);
    setError(null);
    try {
      if (!r.from || !r.to || r.to < r.from) throw new Error("Choose a start date that is not after the end date.");
      const { data, error: rErr } = await getSupabase().rpc("finance_report", {
        p_from: r.from,
        p_to: r.to,
      });
      if (rErr) throw rErr;
      setReport(data as Report);
    } catch (e) {
      setError(errorText(e, "Could not load the report."));
    } finally {
      setLoading(false);
    }
  }, []);

  // Also read again when a payment is answered in the bar above the tabs.
  useEffect(() => {
    void load(range);
  }, [load, range, reloadKey]);

  /** The rider put the cash on the counter. The counted amount goes along, so a figure that changed meanwhile is refused. */
  const receiveCash = async (held: { rider_id: string; rider: string; orders: number; ksh: number }) => {
    const ok = window.confirm(
      `Have you counted ${ksh(held.ksh)} in cash from ${held.rider}?\n\n` +
        `It covers ${held.orders} ${held.orders === 1 ? "order" : "orders"}. Press OK only with the money in your hand.`
    );
    if (!ok) return;
    setBusy(`cash:${held.rider_id}`);
    setError(null);
    setLastPaid(null);
    setCashNote(null);
    try {
      const { error: rErr } = await getSupabase().rpc("rider_cash_received", {
        p_rider: held.rider_id,
        p_amount: held.ksh,
      });
      if (rErr) throw rErr;
      setCashNote(`Received ${ksh(held.ksh)} in cash from ${held.rider}.`);
      await load(range);
    } catch (e) {
      // Read the figure again first: reading clears the error line, and the reason must stay on screen.
      await load(range);
      setError(errorText(e, "Could not record the cash."));
    } finally {
      setBusy(null);
    }
  };

  const choose = (id: ReportPreset) => {
    setPreset(id);
    setRange(reportRange(id, today));
  };

  const setPaid = async (
    order: { id: string; receiver: string | null; total_ksh: number },
    paid: boolean,
    method: "cash" | "mpesa" = "cash"
  ) => {
    let ref: string | null = null;
    if (paid && method === "mpesa") {
      ref = window.prompt("M-Pesa confirmation code (optional)", "");
      if (ref === null) return; // cancelled
    }
    setBusy(order.id);
    setError(null);
    try {
      const { error: rErr } = await getSupabase().rpc("order_set_paid", {
        p_order: order.id,
        p_paid: paid,
        p_method: method,
        p_ref: ref && ref.trim() !== "" ? ref.trim() : null,
      });
      if (rErr) throw rErr;
      setLastPaid(paid ? { id: order.id, who: order.receiver || "Customer", amount: order.total_ksh } : null);
      await load(range);
    } catch (e) {
      setError(errorText(e, "Could not record the payment."));
    } finally {
      setBusy(null);
    }
  };

  const t = report?.totals;
  const held = report?.cash_held ?? [];
  const rangeText =
    range.from === range.to
      ? dayLabel(range.from, today)
      : `${dayLabel(range.from, today)} to ${dayLabel(range.to, today)}`;

  return (
    <>
      {error && <div className={portalErrorCls}>{error}</div>}

      {lastPaid && (
        <div role="status" className={`${noticeCls} flex flex-wrap items-center justify-between gap-2`}>
          <span>
            Recorded {ksh(lastPaid.amount)} from {lastPaid.who}.
          </span>
          <button
            onClick={() =>
              void setPaid({ id: lastPaid.id, receiver: lastPaid.who, total_ksh: lastPaid.amount }, false)
            }
            disabled={busy === lastPaid.id}
            className={smallBtnCls}
          >
            Undo
          </button>
        </div>
      )}

      {cashNote && (
        <div role="status" className={noticeCls}>
          {cashNote}
        </div>
      )}

      <div className="mb-6 border border-neutral-200 bg-white p-4">
        <div className="flex flex-wrap items-end gap-2">
          {REPORT_PRESETS.map((p) => (
            <button
              key={p.id}
              aria-pressed={preset === p.id}
              onClick={() => choose(p.id)}
              className={`cursor-pointer border px-3 py-2 text-xs font-bold uppercase tracking-widest transition-colors ${
                preset === p.id
                  ? "border-neutral-900 bg-neutral-900 text-white"
                  : "border-neutral-300 bg-white text-neutral-600 hover:border-neutral-900 hover:text-neutral-900"
              }`}
            >
              {p.label}
            </button>
          ))}
          <div className="ml-auto flex flex-wrap items-end gap-2">
            <div>
              <label htmlFor="fin-from" className={fieldLabelCls}>
                From
              </label>
              <input
                id="fin-from"
                type="date"
                value={range.from}
                max={range.to}
                onChange={(e) => {
                  setPreset("custom");
                  setRange((r) => ({ ...r, from: e.target.value }));
                }}
                className={fieldCls}
              />
            </div>
            <div>
              <label htmlFor="fin-to" className={fieldLabelCls}>
                To
              </label>
              <input
                id="fin-to"
                type="date"
                value={range.to}
                min={range.from}
                onChange={(e) => {
                  setPreset("custom");
                  setRange((r) => ({ ...r, to: e.target.value }));
                }}
                className={fieldCls}
              />
            </div>
          </div>
        </div>
      </div>

      {loading && !report ? (
        <p className="py-8 text-center text-xs uppercase tracking-widest text-neutral-500">Loading…</p>
      ) : !report || !t ? null : (
        <div className={loading ? "opacity-60" : ""}>
          <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[
              {
                label: "Sales",
                value: ksh(t.sales_ksh),
                sub: `${t.completed} ${t.completed === 1 ? "order" : "orders"} delivered or collected`,
                tone: "text-neutral-900",
              },
              {
                label: "Money received",
                value: ksh(t.collected_ksh),
                sub: "Recorded as paid",
                tone: "text-green-700",
              },
              {
                label: "Not paid in yet",
                value: ksh(t.outstanding_ksh),
                sub: "Delivered or collected, money not recorded",
                tone: t.outstanding_ksh > 0 ? "text-red-600" : "text-neutral-900",
              },
              {
                label: "Still to fulfil",
                value: ksh(t.open_ksh),
                sub: `${t.open} ${t.open === 1 ? "order" : "orders"} in progress`,
                tone: "text-neutral-900",
              },
            ].map((tile) => (
              <div key={tile.label} className="border border-neutral-200 bg-white p-4">
                <p className="text-[0.7rem] font-semibold uppercase tracking-[0.15em] text-neutral-500">
                  {tile.label}
                </p>
                <p className={`mt-1 text-xl font-bold tracking-tighter ${tile.tone}`}>{tile.value}</p>
                <p className="mt-0.5 text-xs text-neutral-500">{tile.sub}</p>
              </div>
            ))}
          </div>

          <Card title={`Where the sales came from · ${rangeText}`}>
            {t.completed === 0 ? (
              <Empty text="No completed orders in this period yet." />
            ) : (
              <dl className="grid gap-x-8 gap-y-1.5 text-xs sm:grid-cols-2">
                {[
                  ["Meat and food", ksh(t.items_ksh)],
                  ["Delivery fees", ksh(t.delivery_fees_ksh)],
                  ...report.fulfilment.map((f) => [
                    f.fulfilment === "pickup" ? "Collected at the counter" : "Delivered",
                    `${ksh(f.sales_ksh)} · ${f.orders} ${f.orders === 1 ? "order" : "orders"}`,
                  ]),
                  ...report.methods.map((m) => [
                    `Paid by ${(METHOD_LABEL[m.method] ?? m.method).toLowerCase()}`,
                    `${ksh(m.ksh)} · ${m.orders} ${m.orders === 1 ? "order" : "orders"}`,
                  ]),
                  [
                    "Average order",
                    ksh(t.completed > 0 ? t.sales_ksh / t.completed : 0),
                  ],
                  [
                    "Cancelled or failed",
                    `${ksh(t.lost_ksh)} · ${t.cancelled + t.failed} ${t.cancelled + t.failed === 1 ? "order" : "orders"}`,
                  ],
                ].map(([label, value]) => (
                  <div key={label} className="flex justify-between gap-3 border-b border-neutral-100 py-1">
                    <dt className="text-neutral-500">{label}</dt>
                    <dd className="text-right font-semibold text-neutral-900">{value}</dd>
                  </div>
                ))}
              </dl>
            )}
          </Card>

          {held.length > 0 && (
            <Card title="Cash with riders now">
              <p className="mb-3 text-xs leading-relaxed text-neutral-600">
                Cash each rider recorded at a customer's door and has not handed in. It already counts as money
                received; this is where it is. All days, not only the period above.
              </p>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse">
                  <thead>
                    <tr>
                      <th className={thCls}>Rider</th>
                      <th className={thCls}>Orders</th>
                      <th className={thCls}>Cash</th>
                      <th className={thCls}>Since</th>
                      <th className={thCls}>Hand in</th>
                    </tr>
                  </thead>
                  <tbody>
                    {held.map((h) => (
                      <tr key={h.rider_id}>
                        <td className={tdCls}>{h.rider}</td>
                        <td className={tdCls}>{h.orders}</td>
                        <td className={`${tdCls} whitespace-nowrap font-semibold`}>{ksh(h.ksh)}</td>
                        <td className={`${tdCls} whitespace-nowrap`}>{h.since ? dayLabel(shopDate(new Date(h.since)), today) : ""}</td>
                        <td className={tdCls}>
                          <button
                            disabled={busy !== null}
                            onClick={() => void receiveCash(h)}
                            className={smallBtnCls}
                            aria-label={`Cash received from ${h.rider}: ${ksh(h.ksh)}`}
                          >
                            Cash received
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          <Card title={`Money to bring in (${report.unpaid.length})`}>
            {report.unpaid.length === 0 ? (
              <Empty text="Nothing outstanding. Every completed order in this period is recorded as paid." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse">
                  <thead>
                    <tr>
                      <th className={thCls}>Day</th>
                      <th className={thCls}>Customer</th>
                      <th className={thCls}>How</th>
                      <th className={thCls}>Amount</th>
                      <th className={thCls}>Mark paid</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.unpaid.map((u) => (
                      <tr key={u.id}>
                        <td className={`${tdCls} whitespace-nowrap`}>{dayLabel(u.day, today)}</td>
                        <td className={tdCls}>
                          {u.receiver || "Customer"}
                          <span className="block font-mono text-[0.7rem] text-neutral-500">
                            #{u.id.slice(0, 6)}
                          </span>
                        </td>
                        <td className={tdCls}>
                          {u.fulfilment === "pickup" ? "Counter" : `Rider: ${u.rider || "not recorded"}`}
                        </td>
                        <td className={`${tdCls} whitespace-nowrap font-semibold`}>{ksh(u.total_ksh)}</td>
                        <td className={tdCls}>
                          <div className="flex flex-wrap gap-1">
                            <button
                              disabled={busy === u.id}
                              onClick={() => void setPaid(u, true, "cash")}
                              className={smallBtnCls}
                              aria-label={`Paid in cash: ${u.receiver || "order"} ${ksh(u.total_ksh)}`}
                            >
                              Cash
                            </button>
                            <button
                              disabled={busy === u.id}
                              onClick={() => void setPaid(u, true, "mpesa")}
                              className={smallBtnCls}
                              aria-label={`Paid by M-Pesa: ${u.receiver || "order"} ${ksh(u.total_ksh)}`}
                            >
                              M-Pesa
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          {report.riders.length > 0 && (
            <Card title="Riders: deliveries in this period">
              <div className="overflow-x-auto">
                <table className="w-full border-collapse">
                  <thead>
                    <tr>
                      <th className={thCls}>Rider</th>
                      <th className={thCls}>Delivered</th>
                      <th className={thCls}>Value delivered</th>
                      <th className={thCls}>Delivered, not paid</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.riders.map((r) => (
                      <tr key={r.rider}>
                        <td className={tdCls}>{r.rider}</td>
                        <td className={tdCls}>{r.delivered}</td>
                        <td className={tdCls}>{ksh(r.delivered_ksh)}</td>
                        <td
                          className={`${tdCls} font-semibold ${r.to_hand_in_ksh > 0 ? "text-red-600" : ""}`}
                        >
                          {ksh(r.to_hand_in_ksh)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          <Card title="Day by day">
            {report.days.length === 0 ? (
              <Empty text="No orders in this period." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse">
                  <thead>
                    <tr>
                      <th className={thCls}>Day</th>
                      <th className={thCls}>Orders</th>
                      <th className={thCls}>Sales</th>
                      <th className={thCls}>Received</th>
                      <th className={thCls}>Not paid in</th>
                      <th className={thCls}>In progress</th>
                      <th className={thCls}>Lost</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.days.map((d) => (
                      <tr key={d.day}>
                        <td className={`${tdCls} whitespace-nowrap`}>{dayLabel(d.day, today)}</td>
                        <td className={tdCls}>{d.orders}</td>
                        <td className={`${tdCls} whitespace-nowrap font-semibold`}>{ksh(d.sales_ksh)}</td>
                        <td className={`${tdCls} whitespace-nowrap`}>{ksh(d.collected_ksh)}</td>
                        <td
                          className={`${tdCls} whitespace-nowrap ${d.outstanding_ksh > 0 ? "text-red-600" : ""}`}
                        >
                          {ksh(d.outstanding_ksh)}
                        </td>
                        <td className={`${tdCls} whitespace-nowrap`}>{ksh(d.open_ksh)}</td>
                        <td className={tdCls}>{d.lost}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card title="What sold">
            {report.items.length === 0 ? (
              <Empty text="No completed orders in this period yet." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse">
                  <thead>
                    <tr>
                      <th className={thCls}>Item</th>
                      <th className={thCls}>Quantity</th>
                      <th className={thCls}>Sales</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.items.map((i) => (
                      <tr key={`${i.name}-${i.unit}`}>
                        <td className={tdCls}>{i.name}</td>
                        <td className={`${tdCls} whitespace-nowrap`}>
                          {i.qty} {i.unit}
                        </td>
                        <td className={`${tdCls} whitespace-nowrap font-semibold`}>{ksh(i.revenue_ksh)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <p className="mb-6 text-xs leading-relaxed text-neutral-500">
            Sales count orders that were delivered or collected. An order belongs to the day it was
            for, in Nairobi time. Money received counts orders recorded as paid, including ones paid
            before delivery. Marking an order paid is written to the audit trail.
          </p>
        </div>
      )}
    </>
  );
}
