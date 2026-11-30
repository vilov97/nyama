import { useCallback, useEffect, useRef, useState } from "react";
import { getSupabase } from "../lib/supabase";
import { errorText } from "../lib/errors";
import { useAuth } from "../auth/AuthProvider";
import PortalShell, { Card, Empty, portalErrorCls, smallBtnCls } from "../auth/PortalShell";
import { dueLabel, isDueToday } from "../lib/checkout";
import { HomeContent } from "../shop/HomePage";

type Run = {
  delivery_id: string;
  order_id: string;
  delivery_status: "assigned" | "picked_up" | string;
  created_at: string;
  receiver: string | null;
  receiver_phone: string | null;
  drop_address: string | null;
  due_from: string;
  due_by: string;
  drop_lat: number | null;
  drop_lng: number | null;
  drop_note: string | null;
  total_ksh: number;
  is_paid: boolean;
  cook_status: string;
  items: Array<{ name: string; qty: number; unit: string }>;
};

/** How often the page asks whether the manager has assigned something. */
export const RIDER_REFRESH_MS = 20_000;

/**
 * Rider portal (audit P-11/12): assigned ACTIVE runs only. RLS hides every
 * other delivery (T-RBAC-03) and forbids reassignment (T-RBAC-04).
 *
 * Reads public.rider_runs — a definer view scoped to rider_id = auth.uid().
 * Riders have no SELECT policy on `orders`, so this view is how they learn
 * where to go without being handed the whole order table. Runs are listed by
 * deadline, and status changes go through the rider_advance() RPC.
 *
 * With nothing assigned there is no dashboard to show, so the rider gets the
 * usual home page. The page keeps checking in the background and turns into
 * the run list as soon as the manager assigns a delivery.
 */
export default function RiderApp() {
  // Only the id matters here: the user object is replaced on every token
  // refresh, and that must not restart the loading.
  const userId = useAuth().user?.id;
  const [runs, setRuns] = useState<Run[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  // `quiet` is the background check: it must not blank the page to "Loading…"
  // or replace what the rider is reading with a passing network error.
  const load = useCallback(
    async (quiet = false) => {
      if (!userId) return;
      if (!quiet) {
        setLoading(true);
        setError(null);
      }
      try {
        const { data, error: qErr } = await getSupabase()
          .from("rider_runs")
          .select("delivery_id, order_id, delivery_status, created_at, receiver, receiver_phone, drop_address, drop_lat, drop_lng, drop_note, total_ksh, is_paid, cook_status, due_from, due_by, items")
          .order("due_by");
        if (qErr) throw qErr;
        setRuns((data as Run[]) ?? []);
        if (quiet) setError(null);
      } catch (e) {
        if (!quiet) setError(errorText(e, "Could not load your runs."));
      } finally {
        if (!quiet) setLoading(false);
      }
    },
    [userId]
  );

  useEffect(() => {
    void load();
  }, [load]);

  // Keep looking for new assignments: on a timer while the page is in view,
  // and at once when the rider comes back to it.
  const busyRef = useRef(false);
  busyRef.current = busyId !== null;
  useEffect(() => {
    const check = () => {
      if (document.visibilityState === "visible" && !busyRef.current) void load(true);
    };
    const timer = window.setInterval(check, RIDER_REFRESH_MS);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, [load]);

  const advance = async (id: string, next: "picked_up" | "delivered" | "failed") => {
    setBusyId(id);
    setError(null);
    try {
      // RPC, not a table update. A rider's SELECT policy only admits active
      // runs, and Postgres applies SELECT policies to the row *after* an
      // update, so a direct UPDATE to "delivered" is rejected with 42501.
      const { error: uErr } = await getSupabase().rpc("rider_advance", {
        p_delivery_id: id,
        p_next: next,
      });
      if (uErr) throw uErr;
      await load();
    } catch (e) {
      setError(errorText(e, "Update rejected."));
    } finally {
      setBusyId(null);
    }
  };

  // A manager can hand out tomorrow's deliveries today. The rider sees them
  // early, but they are picked up on their own day (the database refuses too).
  const now = new Date();
  const upcoming = runs.filter((r) => !isDueToday(r.due_from, now)).length;

  // Nothing assigned: the usual home page, with one line saying why.
  if (!loading && !error && runs.length === 0) {
    return (
      <HomeContent
        notice={
          <div
            role="status"
            className="border-b border-neutral-200 bg-neutral-900 px-4 py-2.5 text-center text-xs text-white"
          >
            <span className="font-bold uppercase tracking-widest text-[#ffe500]">No deliveries assigned to you yet.</span>{" "}
            This page becomes your run list as soon as the manager assigns one.{" "}
            <button
              type="button"
              disabled={checking}
              onClick={() => {
                setChecking(true);
                void load(true).finally(() => setChecking(false));
              }}
              className="cursor-pointer bg-transparent p-0 font-bold text-white underline disabled:opacity-60"
            >
              {checking ? "Checking…" : "Check now"}
            </button>
          </div>
        }
      />
    );
  }

  return (
    <PortalShell kicker="Rider · Field interface" title="My runs">
      {error && <div className={portalErrorCls}>{error}</div>}
      {loading ? (
        <p className="py-8 text-center text-xs uppercase tracking-widest text-neutral-400">
          Loading…
        </p>
      ) : (
        <Card
          title={
            upcoming > 0
              ? `Active runs (${runs.length - upcoming} today · ${upcoming} later)`
              : `Active runs (${runs.length})`
          }
        >
          {runs.length === 0 ? (
            <Empty text="No active runs. New dispatches from your manager will appear here." />
          ) : (
            <div className="space-y-3">
              {runs.map((r) => (
                <div
                  key={r.delivery_id}
                  className="border border-neutral-200 p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-neutral-900">
                        {r.receiver ?? "Customer"}
                      </p>
                      <p className="mt-0.5 font-mono text-[0.65rem] text-neutral-400">
                        Order #{r.order_id.slice(0, 6)}
                      </p>
                      {(() => {
                        const due = dueLabel(r, new Date());
                        return (
                          <p
                            className={`mt-1 text-[0.7rem] font-bold ${
                              due.tone === "late"
                                ? "text-red-600"
                                : due.tone === "soon"
                                  ? "text-amber-700"
                                  : "text-neutral-700"
                            }`}
                          >
                            {due.text}
                          </p>
                        );
                      })()}
                    </div>
                    <div className="text-right">
                      <p
                        className={`inline-block px-2 py-0.5 text-[0.6rem] font-bold uppercase tracking-widest ${
                          r.cook_status === "ready"
                            ? "bg-green-100 text-green-800"
                            : "bg-neutral-100 text-neutral-600"
                        }`}
                      >
                        {r.cook_status === "ready" ? "Ready" : r.cook_status.replace("_", " ")}
                      </p>
                      <p
                        className={`mt-1 text-[0.6rem] font-bold uppercase tracking-widest ${
                          r.is_paid ? "text-green-700" : "text-amber-700"
                        }`}
                      >
                        {r.is_paid ? "Paid" : `Collect KSh ${r.total_ksh.toLocaleString()}`}
                      </p>
                    </div>
                  </div>

                  {r.items.length > 0 && (
                    <p className="mt-2 text-xs text-neutral-700">
                      {r.items.map((i) => `${i.qty}× ${i.name}`).join(" · ")}
                    </p>
                  )}

                  {(r.drop_address || r.drop_note) && (
                    <p className="mt-2 border-l-2 border-[#ffe500] pl-2 text-xs text-neutral-700">
                      {r.drop_address && <span className="font-semibold">{r.drop_address}</span>}
                      {r.drop_address && r.drop_note ? " — " : ""}
                      {r.drop_note}
                    </p>
                  )}

                  <div className="mt-3 flex flex-wrap gap-2">
                    {r.drop_lat != null && r.drop_lng != null && (
                      <a
                        href={`https://www.google.com/maps/dir/?api=1&destination=${r.drop_lat},${r.drop_lng}`}
                        target="_blank"
                        rel="noreferrer"
                        className={smallBtnCls}
                      >
                        Navigate
                      </a>
                    )}
                    {r.receiver_phone && (
                      <a href={`tel:${r.receiver_phone}`} className={smallBtnCls}>
                        Call
                      </a>
                    )}
                    {r.delivery_status === "assigned" && !isDueToday(r.due_from, now) && (
                      <span className="self-center text-[0.6rem] font-bold uppercase tracking-widest text-neutral-400">
                        Booked for a later day
                      </span>
                    )}
                    {r.delivery_status === "assigned" && isDueToday(r.due_from, now) && (
                      <button
                        disabled={busyId === r.delivery_id}
                        onClick={() => void advance(r.delivery_id, "picked_up")}
                        className={smallBtnCls}
                      >
                        Picked up
                      </button>
                    )}
                    {r.delivery_status === "picked_up" && (
                      <>
                        <button
                          disabled={busyId === r.delivery_id}
                          onClick={() => void advance(r.delivery_id, "delivered")}
                          className={`${smallBtnCls} border-neutral-900 bg-[#ffe500] text-neutral-900`}
                        >
                          Delivered
                        </button>
                        <button
                          disabled={busyId === r.delivery_id}
                          onClick={() => void advance(r.delivery_id, "failed")}
                          className={smallBtnCls}
                        >
                          Failed
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
              <p className="pt-2 text-[0.65rem] leading-relaxed text-neutral-400">
                Navigate opens the drop pin in Maps. Delivered runs disappear from
                this list automatically, and a run is only yours while you hold it.
              </p>
            </div>
          )}
        </Card>
      )}
    </PortalShell>
  );
}
