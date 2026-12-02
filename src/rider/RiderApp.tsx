import { useCallback, useEffect, useRef, useState } from "react";
import { getSupabase } from "../lib/supabase";
import { errorText } from "../lib/errors";
import { useAuth } from "../auth/AuthProvider";
import PortalShell, { Card, Empty, portalErrorCls, smallBtnCls } from "../auth/PortalShell";
import { sameData, useAutoRefresh } from "../lib/autoRefresh";
import { dueLabel, isDueToday } from "../lib/checkout";
import {
  arrivedIds,
  arrivedText,
  hasPin,
  mapStops,
  paymentText,
  receiverName,
  runStage,
  type Run,
  type StageTone,
} from "../lib/riderRuns";
import { HomeContent } from "../shop/HomePage";
import RunMap from "./RunMap";
import SoundToggle from "../components/SoundToggle";
import { playOrderSound, soundAudible } from "../lib/orderSound";

/**
 * How often the page asks whether the manager has assigned something. Short,
 * because a rider should see a new delivery within seconds of it being
 * assigned; the list is one small read and a hidden page asks nothing.
 */
export const RIDER_REFRESH_MS = 5_000;

const STAGE_CLS: Record<StageTone, string> = {
  wait: "bg-neutral-100 text-neutral-700",
  go: "bg-green-100 text-green-800",
  moving: "bg-neutral-900 text-[#ffe500]",
  later: "bg-neutral-100 text-neutral-500",
};

const factLabelCls = "text-[0.6rem] font-bold uppercase tracking-[0.15em] text-neutral-400";

/**
 * Rider portal (audit P-11/12): assigned ACTIVE runs only. RLS hides every
 * other delivery (T-RBAC-03) and forbids reassignment (T-RBAC-04).
 *
 * Reads public.rider_runs — a definer view scoped to rider_id = auth.uid().
 * Riders have no SELECT policy on `orders`, so this view is how they learn
 * where to go without being handed the whole order table. Runs are listed by
 * deadline, and status changes go through the rider_advance() RPC.
 *
 * Each run is a card: who it is for, where the delivery stands, paid or not,
 * and when it is due. "Show map" at the foot of a card opens the customer's
 * pin on a map, with the butchery and the rider's other stops.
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
  /** The delivery whose map is open. One at a time: a map costs tile requests. */
  const [mapFor, setMapFor] = useState<string | null>(null);
  /** Deliveries that arrived while the rider had the page open. */
  const [fresh, setFresh] = useState<string[]>([]);

  /** What the last successful read held; null until the first one. */
  const lastRead = useRef<Run[] | null>(null);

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
        const next = (data as Run[]) ?? [];
        const before = lastRead.current;
        lastRead.current = next;
        // Nothing new: leave the list, and the open map, exactly as they are.
        if (before === null || !sameData(before, next)) setRuns(next);
        if (before !== null) {
          const arrived = arrivedIds(before, next);
          if (arrived.length > 0) {
            setFresh((f) => [...f.filter((id) => !arrived.includes(id)), ...arrived]);
            playOrderSound();
          }
        }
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
  // and at once when the rider comes back to it. Not while a button is saving.
  // With the sound on, also while the page is in the background, for as long
  // as the phone lets it run.
  useAutoRefresh(() => load(true), busyId !== null, RIDER_REFRESH_MS, soundAudible);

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
      setFresh((f) => f.filter((x) => x !== id));
      // Quietly: the list stays on screen, and an open map is not torn down.
      await load(true);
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
  const stops = mapStops(runs);
  const freshHere = fresh.filter((id) => runs.some((r) => r.delivery_id === id));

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
            <span className="ml-3 inline-block align-middle">
              <SoundToggle onDark />
            </span>
          </div>
        }
      />
    );
  }

  return (
    <PortalShell kicker="Rider · Field interface" title="My runs">
      {error && <div className={portalErrorCls}>{error}</div>}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <p className="text-[0.65rem] text-neutral-500">Checks for new deliveries by itself.</p>
        <SoundToggle />
      </div>
      {freshHere.length > 0 && (
        <div
          role="status"
          className="mb-4 flex flex-wrap items-center justify-between gap-2 border border-neutral-900 bg-[#ffe500] px-3 py-2.5 text-xs font-bold text-neutral-900"
        >
          <span>{arrivedText(freshHere.length)}</span>
          <button type="button" onClick={() => setFresh([])} className="cursor-pointer bg-transparent p-0 underline">
            OK
          </button>
        </div>
      )}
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
            <ul className="space-y-3">
              {runs.map((r, index) => {
                const name = receiverName(r);
                const dueToday = isDueToday(r.due_from, now);
                const stage = runStage(r, dueToday);
                const due = dueLabel(r, now);
                const pinned = hasPin(r);
                const mapOpen = mapFor === r.delivery_id && pinned;
                const isNew = freshHere.includes(r.delivery_id);
                const busy = busyId === r.delivery_id;
                return (
                  <li
                    key={r.delivery_id}
                    aria-label={`Delivery ${index + 1}: ${name}`}
                    className={`border bg-white ${isNew ? "border-neutral-900" : "border-neutral-200"}`}
                  >
                    <div className="p-4">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex min-w-0 items-start gap-2.5">
                          <span
                            aria-hidden
                            className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center bg-neutral-900 text-[0.7rem] font-bold text-white"
                          >
                            {index + 1}
                          </span>
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-neutral-900">
                              {name}
                              {isNew && (
                                <span className="ml-2 bg-[#ffe500] px-1.5 py-0.5 text-[0.55rem] font-bold uppercase tracking-widest text-neutral-900">
                                  New
                                </span>
                              )}
                            </p>
                            <p className="mt-0.5 font-mono text-[0.65rem] text-neutral-400">
                              Order #{r.order_id.slice(0, 6)}
                            </p>
                          </div>
                        </div>
                        <p
                          className={`px-2 py-0.5 text-[0.6rem] font-bold uppercase tracking-widest ${STAGE_CLS[stage.tone]}`}
                        >
                          {stage.label}
                        </p>
                      </div>

                      <dl className="mt-3 grid grid-cols-[5.5rem_1fr] gap-x-3 gap-y-1.5 text-xs">
                        <dt className={factLabelCls}>Status</dt>
                        <dd className="font-semibold text-neutral-900">{stage.detail}</dd>
                        <dt className={factLabelCls}>Payment</dt>
                        <dd className={`font-bold ${r.is_paid ? "text-green-700" : "text-amber-700"}`}>{paymentText(r)}</dd>
                        <dt className={factLabelCls}>Time</dt>
                        <dd
                          className={`font-bold ${
                            due.tone === "late"
                              ? "text-red-600"
                              : due.tone === "soon"
                                ? "text-amber-700"
                                : "text-neutral-700"
                          }`}
                        >
                          {due.text}
                        </dd>
                      </dl>

                      {r.items.length > 0 && (
                        <p className="mt-3 text-xs text-neutral-700">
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
                        {r.receiver_phone && (
                          <a href={`tel:${r.receiver_phone}`} className={smallBtnCls}>
                            Call
                          </a>
                        )}
                        {pinned && (
                          <a
                            href={`https://www.google.com/maps/dir/?api=1&destination=${r.drop_lat},${r.drop_lng}`}
                            target="_blank"
                            rel="noreferrer"
                            className={smallBtnCls}
                          >
                            Navigate
                          </a>
                        )}
                        {r.delivery_status === "assigned" && dueToday && (
                          <button
                            disabled={busy}
                            onClick={() => void advance(r.delivery_id, "picked_up")}
                            className={smallBtnCls}
                          >
                            Picked up
                          </button>
                        )}
                        {r.delivery_status === "picked_up" && (
                          <>
                            <button
                              disabled={busy}
                              onClick={() => void advance(r.delivery_id, "delivered")}
                              className={`${smallBtnCls} border-neutral-900 bg-[#ffe500] text-neutral-900`}
                            >
                              Delivered
                            </button>
                            <button
                              disabled={busy}
                              onClick={() => void advance(r.delivery_id, "failed")}
                              className={smallBtnCls}
                            >
                              Failed
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="border-t border-neutral-200 bg-neutral-50 p-3">
                      {pinned ? (
                        <>
                          <button
                            type="button"
                            aria-expanded={mapOpen}
                            aria-label={`${mapOpen ? "Hide map" : "Show map"}: ${name}`}
                            onClick={() => {
                              setMapFor(mapOpen ? null : r.delivery_id);
                              setFresh((f) => f.filter((x) => x !== r.delivery_id));
                            }}
                            className="w-full cursor-pointer border border-neutral-900 bg-white px-3 py-2.5 text-[0.65rem] font-bold uppercase tracking-widest text-neutral-900 transition-colors hover:bg-neutral-900 hover:text-white"
                          >
                            {mapOpen ? "Hide map" : "Show map"}
                          </button>
                          {mapOpen && (
                            <div className="mt-3">
                              <RunMap stops={stops} selectedId={r.delivery_id} />
                            </div>
                          )}
                        </>
                      ) : (
                        <p className="text-[0.65rem] font-bold uppercase leading-relaxed tracking-wider text-red-600">
                          No pin on this order.{" "}
                          <span className="font-normal normal-case tracking-normal text-neutral-600">
                            {r.drop_address ? "Use the address above" : "There is no address either"}
                            {r.receiver_phone ? ", or call the customer." : "; ask the manager."}
                          </span>
                        </p>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {runs.length > 0 && (
            <p className="pt-4 text-[0.65rem] leading-relaxed text-neutral-400">
              The numbers match the pins on the map. Navigate opens the pin in your maps app.
              Delivered runs disappear from this list automatically, and a run is only yours
              while you hold it.
            </p>
          )}
        </Card>
      )}
    </PortalShell>
  );
}
