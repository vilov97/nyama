import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { getSupabase } from "../lib/supabase";
import { useAuth } from "../auth/AuthProvider";
import DispatchBoard from "./DispatchBoard";
import StaffPanel from "./manager/StaffPanel";
import RosterPanel from "./manager/RosterPanel";
import InventoryPanel from "./manager/InventoryPanel";
import FinancePanel from "./manager/FinancePanel";
import StaffOrderPanel from "./manager/StaffOrderPanel";
import ShopSetupPanel from "./manager/ShopSetupPanel";
import PaymentChecks from "./manager/PaymentChecks";
import PortalShell, { Card, Empty, portalErrorCls, tdCls, thCls } from "../auth/PortalShell";
import { dueLabel } from "../lib/checkout";
import { errorText } from "../lib/errors";
import { coverText } from "../lib/roster";

type Order = {
  id: string;
  receiver: string | null;
  fulfilment: "delivery" | "pickup";
  status: string;
  total_ksh: number;
  is_paid: boolean;
  created_at: string;
  due_from: string;
  due_by: string;
  /** Set when a manager or assistant manager entered the order for a member of staff. */
  placed_by: string | null;
};

/** Orders that are finished one way or another: no deadline left to show. */
const CLOSED = ["delivered", "collected", "cancelled", "failed"];

type ShiftRow = {
  shift_code: "morning" | "afternoon" | "evening";
  label: string;
  is_current: boolean;
  managers_rostered: number;
  kitchen_rostered: number;
  riders_rostered: number;
};

type TabId = "dispatch" | "orders" | "staff-order" | "inventory" | "money" | "staff" | "setup";

const TABS: Array<{ id: TabId; label: string; managerOnly: boolean }> = [
  { id: "dispatch", label: "Dispatch", managerOnly: false },
  { id: "orders", label: "Orders", managerOnly: false },
  { id: "staff-order", label: "Staff order", managerOnly: false },
  { id: "inventory", label: "Inventory", managerOnly: false },
  { id: "money", label: "Money", managerOnly: true },
  { id: "staff", label: "Staff", managerOnly: true },
  { id: "setup", label: "Shop setup", managerOnly: true },
];

/**
 * Manager portal: dispatch, orders, staff orders, inventory, the financial
 * report, staff and shop setup.
 *
 * An assistant manager gets the first four. Money, Staff and Shop setup are
 * for the manager and the admin; the database refuses those calls from anyone else,
 * so the hidden tabs are not what keeps them out.
 */
export default function ManagerApp() {
  const { role } = useAuth();
  const isManager = role === "manager" || role === "admin";
  const tabs = TABS.filter((t) => isManager || !t.managerOnly);

  const [params, setParams] = useSearchParams();
  const wanted = params.get("tab");
  const tab: TabId = tabs.find((t) => t.id === wanted)?.id ?? "dispatch";

  // On a phone the tab strip scrolls sideways. When a section opens, bring its
  // tab into view by moving the strip only, never the page.
  const tabStrip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const strip = tabStrip.current;
    const on = strip?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!strip || !on) return;
    const left = on.offsetLeft - strip.offsetLeft;
    if (left < strip.scrollLeft) strip.scrollLeft = left;
    else if (left + on.offsetWidth > strip.scrollLeft + strip.clientWidth) {
      strip.scrollLeft = left + on.offsetWidth - strip.clientWidth;
    }
  }, [tab]);

  const [stats, setStats] = useState({ orders: 0, pending: 0, activeRuns: 0 });
  const [orders, setOrders] = useState<Order[]>([]);
  const [shifts, setShifts] = useState<ShiftRow[]>([]);
  const [rosterVersion, setRosterVersion] = useState(0);
  /** Goes up when a payment is answered in the bar above the tabs, so the Money tab reads its numbers again. */
  const [paymentVersion, setPaymentVersion] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const sb = getSupabase();
      const [ordersCount, pendingCount, runsCount, ordersRes, shiftRes] = await Promise.all([
        sb.from("orders").select("id", { count: "exact", head: true }),
        sb.from("orders").select("id", { count: "exact", head: true }).eq("status", "pending"),
        sb.from("deliveries").select("id", { count: "exact", head: true })
          .in("status", ["assigned", "picked_up"]),
        sb.from("orders").select("id, receiver, fulfilment, status, total_ksh, is_paid, created_at, due_from, due_by, placed_by")
          .order("created_at", { ascending: false }).limit(25),
        sb.from("shift_board").select("shift_code, label, is_current, managers_rostered, kitchen_rostered, riders_rostered"),
      ]);
      const firstErr = [ordersCount, pendingCount, runsCount, ordersRes, shiftRes]
        .map((r) => r.error).find(Boolean);
      if (firstErr) throw firstErr;
      setStats({
        orders: ordersCount.count ?? 0,
        pending: pendingCount.count ?? 0,
        activeRuns: runsCount.count ?? 0,
      });
      setOrders((ordersRes.data as Order[]) ?? []);
      setShifts((shiftRes.data as ShiftRow[]) ?? []);
    } catch (e) {
      setError(errorText(e, "Could not load dashboard data."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** Only the roster bar: called after a tick on the roster, without blanking the page. */
  const loadShifts = useCallback(async () => {
    try {
      const { data, error: qErr } = await getSupabase()
        .from("shift_board")
        .select("shift_code, label, is_current, managers_rostered, kitchen_rostered, riders_rostered");
      if (qErr) throw qErr;
      setShifts((data as ShiftRow[]) ?? []);
    } catch {
      // The bar keeps its last numbers; the roster screen reports its own errors.
    }
  }, []);

  const rosterEmpty = shifts.every(
    (sh) => sh.managers_rostered + sh.kitchen_rostered + sh.riders_rostered === 0
  );

  return (
    <PortalShell
      kicker={role === "assistant_manager" ? "Assistant manager · Floor" : "Manager · Command center"}
      title="Today at the butchery"
    >
      {error && <div className={portalErrorCls}>{error}</div>}

      <PaymentChecks canConfirm={isManager} onChanged={() => setPaymentVersion((v) => v + 1)} />

      {shifts.length > 0 && (
        <p className="mb-1 flex flex-wrap items-baseline gap-x-2 text-[0.7rem] font-bold uppercase tracking-[0.15em] text-neutral-500">
          Rostered today
          <span className="font-normal normal-case tracking-normal">
            From the weekly roster. It does not show who has clocked in.
          </span>
          {isManager && tab !== "staff" && (
            <button
              type="button"
              onClick={() => setParams({ tab: "staff" }, { replace: true })}
              className="cursor-pointer font-bold normal-case tracking-normal text-neutral-900 underline"
            >
              Edit roster
            </button>
          )}
        </p>
      )}
      {shifts.length > 0 && rosterEmpty && (
        <div className="mb-4 border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs leading-relaxed text-amber-900">
          <span className="font-bold">No roster set for today.</span>{" "}
          {isManager
            ? "Nobody is ticked on any shift. Set it under Staff, Weekly roster."
            : "Nobody is ticked on any shift. Ask the manager to set the weekly roster."}
        </div>
      )}
      {shifts.length > 0 && !rosterEmpty && (
        <div className="mb-4 flex flex-wrap gap-px border border-neutral-200 bg-neutral-200">
          {shifts.map((sh) => {
            const unsupervised = sh.is_current && sh.managers_rostered === 0;
            return (
              <div
                key={sh.shift_code}
                className={`flex-1 px-3 py-2 ${
                  sh.is_current ? "bg-neutral-900 text-white" : "bg-white text-neutral-800"
                }`}
              >
                <p
                  className={`text-[0.7rem] font-bold uppercase tracking-[0.15em] ${
                    sh.is_current ? "text-[#ffe500]" : "text-neutral-500"
                  }`}
                >
                  {sh.label}
                  {sh.is_current ? " · on now" : ""}
                </p>
                <p
                  className={`mt-1 text-xs ${
                    unsupervised ? "font-bold text-red-600" : sh.is_current ? "text-white" : "text-neutral-600"
                  }`}
                >
                  {coverText({
                    managers: sh.managers_rostered,
                    kitchen: sh.kitchen_rostered,
                    riders: sh.riders_rostered,
                  })}
                </p>
                {unsupervised && (
                  <p className="mt-0.5 text-[0.7rem] font-bold uppercase tracking-wider text-red-500">
                    Needs cover
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div className="mb-4 grid grid-cols-3 gap-3">
        {[
          { label: "Total orders", value: stats.orders },
          { label: "Pending", value: stats.pending },
          { label: "Active runs", value: stats.activeRuns },
        ].map((s) => (
          <div key={s.label} className="border border-neutral-200 bg-white p-4 text-center">
            <p className="text-2xl font-bold tracking-tighter text-neutral-900">
              {loading ? "–" : s.value}
            </p>
            <p className="text-[0.7rem] font-semibold uppercase tracking-[0.15em] text-neutral-500">
              {s.label}
            </p>
          </div>
        ))}
      </div>

      <div
        ref={tabStrip}
        role="tablist"
        aria-label="Manager sections"
        className="mb-6 flex gap-px overflow-x-auto border border-neutral-200 bg-neutral-200"
      >
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setParams(t.id === "dispatch" ? {} : { tab: t.id }, { replace: true })}
            className={`flex-1 shrink-0 cursor-pointer px-4 py-3 text-xs font-bold uppercase tracking-widest transition-colors ${
              tab === t.id
                ? "bg-neutral-900 text-[#ffe500]"
                : "bg-white text-neutral-600 hover:text-neutral-900"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "dispatch" && <DispatchBoard canTakePayment={isManager} />}

      {tab === "orders" && (
        <Card title="Recent orders (latest 25)">
          {loading ? (
            <Empty text="Loading…" />
          ) : orders.length === 0 ? (
            <Empty text="No orders yet." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse">
                <thead>
                  <tr>
                    <th className={thCls}>Order</th>
                    <th className={thCls}>For</th>
                    <th className={thCls}>Type</th>
                    <th className={thCls}>Status</th>
                    <th className={thCls}>Due</th>
                    <th className={thCls}>Total</th>
                    <th className={thCls}>Paid</th>
                  </tr>
                </thead>
                <tbody>
                  {orders.map((o) => {
                    const due = CLOSED.includes(o.status) ? null : dueLabel(o, new Date());
                    return (
                      <tr key={o.id}>
                        <td className={`${tdCls} font-mono`}>#{o.id.slice(0, 6)}</td>
                        <td className={tdCls}>
                          {o.receiver || "—"}
                          {o.placed_by && (
                            <span className="ml-2 bg-neutral-900 px-1.5 py-0.5 text-[0.7rem] font-bold uppercase tracking-widest text-[#ffe500]">
                              Staff
                            </span>
                          )}
                        </td>
                        <td className={tdCls}>{o.fulfilment === "pickup" ? "Pickup" : "Delivery"}</td>
                        <td className={tdCls}>{o.status.replace("_", " ")}</td>
                        <td
                          className={`${tdCls} ${
                            due?.tone === "late"
                              ? "font-bold text-red-600"
                              : due?.tone === "soon"
                                ? "font-bold text-amber-700"
                                : ""
                          }`}
                        >
                          {due ? due.text : "—"}
                        </td>
                        <td className={tdCls}>KSh {o.total_ksh.toLocaleString()}</td>
                        <td className={tdCls}>{o.is_paid ? "Yes" : "No"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {tab === "staff-order" && <StaffOrderPanel onPlaced={() => void load()} />}

      {tab === "inventory" && <InventoryPanel canSetPrice={isManager} />}
      {tab === "money" && isManager && <FinancePanel reloadKey={paymentVersion} />}
      {tab === "staff" && isManager && (
        <>
          <StaffPanel actorRole={role} onChanged={() => setRosterVersion((v) => v + 1)} />
          {/* Remounted when an account is added or switched off, so the list of people is current. */}
          <RosterPanel key={rosterVersion} onChanged={() => void loadShifts()} />
        </>
      )}
      {tab === "setup" && isManager && <ShopSetupPanel />}
    </PortalShell>
  );
}
