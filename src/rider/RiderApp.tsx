import { useCallback, useEffect, useId, useRef, useState } from "react";
import { getSupabase } from "../lib/supabase";
import { errorText } from "../lib/errors";
import { useAuth } from "../auth/AuthProvider";
import PortalShell, { Card, Empty, fieldCls, fieldLabelCls, portalErrorCls, smallBtnCls } from "../auth/PortalShell";
import { sameData, useAutoRefresh } from "../lib/autoRefresh";
import { dueLabel, isDueToday } from "../lib/checkout";
import {
  amountParts,
  arrivedIds,
  arrivedText,
  canHandOver,
  feeText,
  hasPin,
  kshText,
  mapStops,
  mpesaCode,
  mpesaCodeProblem,
  payNews,
  payState,
  paymentText,
  receiverName,
  runStage,
  shortPlace,
  toCollect,
  type PayNews,
  type PayState,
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
  later: "bg-neutral-100 text-neutral-600",
};

const factLabelCls = "text-[0.7rem] font-bold uppercase tracking-[0.15em] text-neutral-500";

const PAY_CLS: Record<PayState, string> = {
  paid: "text-green-700",
  nothing: "text-green-700",
  waiting: "text-amber-700",
  not_found: "text-red-600",
  unpaid: "text-amber-700",
};

const RUN_COLUMNS =
  "delivery_id, order_id, delivery_status, created_at, receiver, receiver_phone, drop_address, drop_lat, drop_lng, drop_note, total_ksh, is_paid, cook_status, due_from, due_by, items, subtotal_ksh, delivery_fee_ksh, pay_method, pay_claim_ref, pay_claim_at, pay_claim_rejected_at";

/** Cash the rider has recorded and not yet handed in at the butchery. */
type CashHeld = { orders: number; total_ksh: number };

/** The cash figure changes rarely: it is read again after every twelfth background check, about once a minute. */
const CASH_EVERY = 12;

const primaryBtnCls = `${smallBtnCls} border-neutral-900 bg-[#ffe500] text-neutral-900`;

/**
 * Rider portal (audit P-11/12): assigned ACTIVE runs only. RLS hides every
 * other delivery (T-RBAC-03) and forbids reassignment (T-RBAC-04).
 *
 * Reads public.rider_runs — a definer view scoped to rider_id = auth.uid().
 * Riders have no SELECT policy on `orders`, so this view is how they learn
 * where to go without being handed the whole order table. Status changes go
 * through the rider_advance() RPC.
 *
 * The runs are a list, one line each: who, where, paid or not, the delivery
 * fee and the time. Tapping a line opens the order. Once it is picked up the
 * payment box appears, and "Delivered" stays locked until the order is paid:
 * cash the rider records, or M-Pesa the office confirms. The database refuses
 * a delivered-while-unpaid too. "Show map" under the list puts every stop on
 * one map.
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
  /** Why the last button press was refused. Stays until the next press: a background check must not wipe it. */
  const [refusal, setRefusal] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  /** The order the rider opened. `undefined`: nothing chosen yet, so a lone order is shown open. */
  const [openId, setOpenId] = useState<string | null | undefined>(undefined);
  /** One map for all stops, under the list. Loaded only when asked for: a map costs tile requests. */
  const [mapOpen, setMapOpen] = useState(false);
  /** Deliveries that arrived while the rider had the page open. */
  const [fresh, setFresh] = useState<string[]>([]);
  /** What the office decided about a payment while the rider waited. */
  const [news, setNews] = useState<PayNews[]>([]);
  const [cash, setCash] = useState<CashHeld | null>(null);

  /** What the last successful read held; null until the first one. */
  const lastRead = useRef<Run[] | null>(null);
  const quietReads = useRef(0);

  const loadCash = useCallback(async () => {
    try {
      const { data, error: cErr } = await getSupabase().rpc("rider_cash");
      if (cErr || !data) return;
      const held = data as Partial<CashHeld>;
      setCash({ orders: Number(held.orders ?? 0), total_ksh: Number(held.total_ksh ?? 0) });
    } catch {
      /* The run list matters more; the figure is read again later. */
    }
  }, []);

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
        const { data, error: qErr } = await getSupabase().from("rider_runs").select(RUN_COLUMNS).order("due_by");
        if (qErr) throw qErr;
        const next = (data as Run[]) ?? [];
        const before = lastRead.current;
        lastRead.current = next;
        // Nothing new: leave the list, and the open map, exactly as they are.
        if (before === null || !sameData(before, next)) setRuns(next);
        if (before !== null) {
          const arrived = arrivedIds(before, next);
          const decided = payNews(before, next);
          if (arrived.length > 0) setFresh((f) => [...f.filter((id) => !arrived.includes(id)), ...arrived]);
          if (decided.length > 0) {
            setNews((n) => [...n.filter((x) => !decided.some((d) => d.id === x.id)), ...decided]);
          }
          if (arrived.length > 0 || decided.length > 0) playOrderSound();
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
    void loadCash();
  }, [load, loadCash]);

  // Keep looking for new assignments and payment answers: on a timer while
  // the page is in view, and at once when the rider comes back to it. Not
  // while a button is saving. With the sound on, also while the page is in
  // the background, for as long as the phone lets it run.
  useAutoRefresh(
    async () => {
      await load(true);
      quietReads.current += 1;
      if (quietReads.current % CASH_EVERY === 0) await loadCash();
    },
    busyId !== null,
    RIDER_REFRESH_MS,
    soundAudible
  );

  const advance = async (id: string, next: "picked_up" | "delivered" | "failed") => {
    setBusyId(id);
    setError(null);
    setRefusal(null);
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
      if (next !== "picked_up") setNews((n) => n.filter((x) => x.id !== id));
      // Quietly: the list stays on screen, and an open map is not torn down.
      await load(true);
    } catch (e) {
      setRefusal(errorText(e, "Update rejected."));
      // The refusal may be about a payment that changed: show what the database holds now.
      await load(true);
    } finally {
      setBusyId(null);
    }
  };

  /** Cash in the rider's hand. The amount goes along so a total that changed meanwhile is refused. */
  const collectCash = async (run: Run): Promise<string | null> => {
    setBusyId(run.delivery_id);
    setRefusal(null);
    try {
      const { error: cErr } = await getSupabase().rpc("rider_collect_cash", {
        p_delivery_id: run.delivery_id,
        p_amount: run.total_ksh,
      });
      if (cErr) throw cErr;
      await Promise.all([load(true), loadCash()]);
      return null;
    } catch (e) {
      await load(true);
      return errorText(e, "Could not record the cash. Do not hand over yet.");
    } finally {
      setBusyId(null);
    }
  };

  /** An M-Pesa code goes to the office. It pays nothing by itself. */
  const reportMpesa = async (run: Run, code: string): Promise<string | null> => {
    setBusyId(run.delivery_id);
    setRefusal(null);
    try {
      const { data, error: mErr } = await getSupabase().rpc("rider_report_mpesa", {
        p_delivery_id: run.delivery_id,
        p_ref: code,
      });
      if (mErr) throw mErr;
      const answer = data as { accepted?: boolean; message?: string } | null;
      await load(true);
      if (answer && answer.accepted === false) {
        return answer.message || "This M-Pesa code was not accepted. Do not hand over. Call the office.";
      }
      return null;
    } catch (e) {
      return errorText(e, "Could not send the code. Do not hand over yet.");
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
  const newsHere = news.filter((n) => runs.some((r) => r.delivery_id === n.id));
  const shownId = openId === undefined ? (runs.length === 1 ? runs[0].delivery_id : null) : openId;
  const shownRun = runs.find((r) => r.delivery_id === shownId) ?? null;
  const owed = toCollect(runs);
  const cashLine =
    cash && cash.total_ksh > 0
      ? `Cash with you: ${kshText(cash.total_ksh)} from ${cash.orders} ${cash.orders === 1 ? "order" : "orders"}. Hand it in at the butchery.`
      : null;

  const openRun = (id: string | null) => {
    setOpenId(id);
    if (id) {
      setFresh((f) => f.filter((x) => x !== id));
      // After the list has redrawn: bring the opened order into view (a pin on the map may be far below it).
      window.setTimeout(() => document.getElementById(`run-${id}`)?.scrollIntoView?.({ block: "nearest" }), 0);
    }
  };

  // Nothing assigned: the usual home page, with one line saying why.
  if (!loading && !error && !refusal && runs.length === 0) {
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
                void Promise.all([load(true), loadCash()]).finally(() => setChecking(false));
              }}
              className="cursor-pointer bg-transparent p-0 font-bold text-white underline disabled:opacity-60"
            >
              {checking ? "Checking…" : "Check now"}
            </button>
            <span className="ml-3 inline-block align-middle">
              <SoundToggle onDark />
            </span>
            {cashLine && <span className="mt-1.5 block font-bold text-[#ffe500]">{cashLine}</span>}
          </div>
        }
      />
    );
  }

  return (
    <PortalShell kicker="Rider · Field interface" title="My runs">
      {error && (
        <div role="alert" className={portalErrorCls}>
          {error}
        </div>
      )}
      {refusal && (
        <div role="alert" className={`${portalErrorCls} flex flex-wrap items-start justify-between gap-2`}>
          <span>{refusal}</span>
          <button type="button" onClick={() => setRefusal(null)} className="cursor-pointer bg-transparent p-0 font-bold underline">
            OK
          </button>
        </div>
      )}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-neutral-500">Checks for new deliveries and payments by itself.</p>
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
      {newsHere.map((n) => (
        <div
          key={n.id}
          role="status"
          className={`mb-4 flex flex-wrap items-center justify-between gap-2 rounded border px-3 py-2.5 text-xs font-bold ${
            n.kind === "paid" ? "border-green-200 bg-green-50 text-green-800" : "border-red-200 bg-red-50 text-red-700"
          }`}
        >
          <span>
            {n.kind === "paid"
              ? `Payment confirmed for ${n.name}. You can hand over the order.`
              : `The office did not find the M-Pesa payment for ${n.name}. Do not hand over.`}
          </span>
          <button
            type="button"
            aria-label={`OK: ${n.name}`}
            onClick={() => setNews((all) => all.filter((x) => x.id !== n.id))}
            className="cursor-pointer bg-transparent p-0 underline"
          >
            OK
          </button>
        </div>
      ))}
      {cashLine && (
        <p role="note" className="mb-4 rounded border border-neutral-200 bg-white px-3 py-2.5 text-xs font-semibold text-neutral-900">
          {cashLine}
        </p>
      )}
      {loading ? (
        <p className="py-8 text-center text-xs uppercase tracking-widest text-neutral-500">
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
            <>
              <p className="mb-3 text-xs font-semibold text-neutral-700" data-testid="to-collect">
                {owed > 0 ? `Still to collect: ${kshText(owed)}` : "Nothing left to collect on these orders."}
              </p>
              <ul className="space-y-2">
                {runs.map((r, index) => {
                  const name = receiverName(r);
                  const dueToday = isDueToday(r.due_from, now);
                  const stage = runStage(r, dueToday);
                  const due = dueLabel(r, now);
                  const pinned = hasPin(r);
                  const isOpen = shownId === r.delivery_id;
                  const isNew = freshHere.includes(r.delivery_id);
                  const busy = busyId === r.delivery_id;
                  const pay = payState(r);
                  const fee = feeText(r);
                  const place = shortPlace(r.drop_address);
                  const pickedUp = r.delivery_status === "picked_up";
                  const unlocked = canHandOver(r);
                  const dueCls =
                    due.tone === "late" ? "text-red-600" : due.tone === "soon" ? "text-amber-700" : "text-neutral-700";
                  return (
                    <li
                      key={r.delivery_id}
                      id={`run-${r.delivery_id}`}
                      aria-label={`Delivery ${index + 1}: ${name}`}
                      className={`rounded border bg-white ${isNew || isOpen ? "border-neutral-900" : "border-neutral-200"}`}
                    >
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        aria-controls={`run-body-${r.delivery_id}`}
                        onClick={() => openRun(isOpen ? null : r.delivery_id)}
                        className="flex w-full cursor-pointer items-start gap-2.5 bg-transparent p-3 text-left"
                      >
                        <span
                          aria-hidden
                          className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center bg-neutral-900 text-[0.7rem] font-bold text-white"
                        >
                          {index + 1}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
                            <span className="text-sm font-bold text-neutral-900">
                              {name}
                              {isNew && (
                                <span className="ml-2 bg-[#ffe500] px-1.5 py-0.5 text-[0.7rem] font-bold uppercase tracking-widest text-neutral-900">
                                  New
                                </span>
                              )}
                            </span>
                            <span
                              className={`px-2 py-0.5 text-[0.7rem] font-bold uppercase tracking-widest ${STAGE_CLS[stage.tone]}`}
                            >
                              {stage.label}
                            </span>
                          </span>
                          <span className="mt-0.5 block text-xs text-neutral-600">
                            {place ? `${place} · ` : ""}
                            <span className="font-mono">#{r.order_id.slice(0, 6)}</span>
                          </span>
                          <span className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
                            <span className={`font-bold ${PAY_CLS[pay]}`}>{paymentText(r)}</span>
                            {fee && <span className="font-semibold text-neutral-700">{fee}</span>}
                            <span className={`font-semibold ${dueCls}`}>{due.text}</span>
                          </span>
                        </span>
                      </button>

                      {isOpen && (
                        <div id={`run-body-${r.delivery_id}`} className="border-t border-neutral-200 p-3">
                          <dl className="grid grid-cols-[5.5rem_1fr] gap-x-3 gap-y-1.5 text-xs">
                            <dt className={factLabelCls}>Status</dt>
                            <dd className="font-semibold text-neutral-900">{stage.detail}</dd>
                            <dt className={factLabelCls}>Payment</dt>
                            <dd className={`font-bold ${PAY_CLS[pay]}`}>{paymentText(r)}</dd>
                            {fee && (
                              <>
                                <dt className={factLabelCls}>Delivery</dt>
                                <dd className="font-semibold text-neutral-900">
                                  {fee.replace(/^Delivery /, "")}
                                  <span className="font-normal text-neutral-600"> · already in the amount</span>
                                </dd>
                              </>
                            )}
                            <dt className={factLabelCls}>Time</dt>
                            <dd className={`font-bold ${dueCls}`}>{due.text}</dd>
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

                          {!pinned && (
                            <p className="mt-2 text-xs font-bold uppercase leading-relaxed tracking-wider text-red-600">
                              No pin on this order.{" "}
                              <span className="font-normal normal-case tracking-normal text-neutral-600">
                                {r.drop_address ? "Use the address above" : "There is no address either"}
                                {r.receiver_phone ? ", or call the customer." : "; ask the manager."}
                              </span>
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
                                className={primaryBtnCls}
                              >
                                Picked up
                              </button>
                            )}
                          </div>

                          {!pickedUp && pay !== "paid" && pay !== "nothing" && (
                            <p className="mt-3 text-xs leading-relaxed text-neutral-600">
                              Payment is taken at the customer's door. The payment buttons appear once you mark the
                              order picked up.
                            </p>
                          )}

                          {pickedUp && (
                            <>
                              <PaymentBox
                                key={`${r.delivery_id}:${pay}:${r.pay_claim_ref ?? ""}`}
                                run={r}
                                busy={busy}
                                onCash={() => collectCash(r)}
                                onMpesa={(code) => reportMpesa(r, code)}
                              />
                              <div className="mt-3 flex flex-wrap items-center gap-2">
                                <button
                                  disabled={busy || !unlocked}
                                  aria-describedby={unlocked ? undefined : `locked-${r.delivery_id}`}
                                  onClick={() => void advance(r.delivery_id, "delivered")}
                                  className={`${primaryBtnCls} disabled:cursor-not-allowed disabled:border-neutral-300 disabled:bg-neutral-100 disabled:text-neutral-500`}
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
                              </div>
                              {!unlocked && (
                                <p id={`locked-${r.delivery_id}`} className="mt-1.5 text-xs text-neutral-600">
                                  Delivered unlocks when the payment shows Paid. Keep the order until then.
                                </p>
                              )}
                            </>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>

              <div className="mt-4 border-t border-neutral-200 pt-4">
                {stops.length > 0 ? (
                  <>
                    <button
                      type="button"
                      aria-expanded={mapOpen}
                      onClick={() => setMapOpen((open) => !open)}
                      className="w-full cursor-pointer rounded border border-neutral-900 bg-white px-3 py-2.5 text-xs font-bold uppercase tracking-widest text-neutral-900 transition-colors hover:bg-neutral-900 hover:text-white"
                    >
                      {mapOpen ? "Hide map" : "Show map"}
                    </button>
                    {mapOpen && (
                      <div className="mt-3">
                        <RunMap
                          stops={stops}
                          selectedId={shownRun && hasPin(shownRun) ? shownRun.delivery_id : null}
                          onSelect={(id) => openRun(id)}
                        />
                      </div>
                    )}
                  </>
                ) : (
                  <p className="text-xs text-neutral-600">
                    None of these orders has a pin, so there is no map. Use the address in each order, or call the
                    customer.
                  </p>
                )}
              </div>

              <p className="pt-4 text-xs leading-relaxed text-neutral-500">
                Tap an order to open it. The numbers match the pins on the map. An order is handed over only after
                its payment shows Paid; delivered runs leave this list by themselves.
              </p>
            </>
          )}
        </Card>
      )}
    </PortalShell>
  );
}

/**
 * The payment box of a picked-up order: what to collect, and the two ways to
 * settle it. Cash is the rider's word, so it asks twice. M-Pesa is never the
 * rider's word, or the customer's: the code goes to the office, and the box
 * shows the office's answer when the page next checks.
 */
function PaymentBox({
  run,
  busy,
  onCash,
  onMpesa,
}: {
  run: Run;
  busy: boolean;
  onCash: () => Promise<string | null>;
  onMpesa: (code: string) => Promise<string | null>;
}) {
  const state = payState(run);
  const [mode, setMode] = useState<"idle" | "cash" | "mpesa">("idle");
  const [code, setCode] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const codeId = useId();
  const amount = kshText(run.total_ksh);
  const parts = amountParts(run);

  if (state === "nothing") {
    return (
      <div className="mt-3 rounded border border-green-200 bg-green-50 px-3 py-2.5 text-xs font-bold text-green-800">
        Nothing to pay on this order. You can hand it over.
      </div>
    );
  }

  if (state === "paid") {
    return (
      <div role="status" className="mt-3 rounded border border-green-200 bg-green-50 px-3 py-2.5 text-xs text-green-800">
        <p className="font-bold">
          Paid: {amount}
          {run.pay_method === "cash" ? " in cash" : run.pay_method === "mpesa" ? " by M-Pesa, confirmed by the office" : ""}.
        </p>
        <p className="mt-0.5">You can hand over the order and mark it delivered.</p>
      </div>
    );
  }

  const sendCode = async () => {
    const wrong = mpesaCodeProblem(code);
    if (wrong) {
      setProblem(wrong);
      return;
    }
    setProblem(null);
    const failed = await onMpesa(mpesaCode(code));
    if (failed) setProblem(failed);
    else setMode("idle");
  };

  const takeCash = async () => {
    setProblem(null);
    const failed = await onCash();
    if (failed) setProblem(failed);
  };

  return (
    <section
      aria-label={`Payment: ${receiverName(run)}`}
      className="mt-3 rounded border border-amber-200 bg-amber-50 px-3 py-3 text-xs text-neutral-900"
    >
      <p className="text-[0.7rem] font-bold uppercase tracking-[0.15em] text-neutral-600">Payment</p>
      <p className="mt-1 text-base font-bold tabular-nums text-neutral-900">Collect {amount}</p>
      {parts && <p className="text-neutral-700">{parts}</p>}

      {state === "waiting" && (
        <p role="status" className="mt-2 font-bold text-amber-800">
          M-Pesa code {run.pay_claim_ref} is with the office. Do not hand over yet. The answer shows here by itself.
        </p>
      )}
      {state === "not_found" && (
        <p role="alert" className="mt-2 font-bold text-red-700">
          The office did not find a payment with code {run.pay_claim_ref}. Do not hand over. Ask the customer to pay
          again, or take cash.
        </p>
      )}
      {problem && (
        <p role="alert" className="mt-2 font-bold text-red-700">
          {problem}
        </p>
      )}

      {mode === "idle" && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" disabled={busy} onClick={() => { setProblem(null); setMode("cash"); }} className={smallBtnCls}>
            {state === "unpaid" ? "Cash collected" : "Take cash instead"}
          </button>
          <button type="button" disabled={busy} onClick={() => { setProblem(null); setMode("mpesa"); }} className={smallBtnCls}>
            {state === "unpaid" ? "Paid by M-Pesa" : "Send another M-Pesa code"}
          </button>
        </div>
      )}

      {mode === "cash" && (
        <div className="mt-3">
          <p className="font-semibold">Count it first. Do you have {amount} in cash from this customer?</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => void takeCash()} className={primaryBtnCls}>
              {busy ? "Saving…" : `Yes, I have ${amount}`}
            </button>
            <button type="button" disabled={busy} onClick={() => setMode("idle")} className={smallBtnCls}>
              Cancel
            </button>
          </div>
          <p className="mt-2 text-neutral-700">This cash is then counted as with you until you hand it in at the butchery.</p>
        </div>
      )}

      {mode === "mpesa" && (
        <form
          className="mt-3"
          onSubmit={(e) => {
            e.preventDefault();
            void sendCode();
          }}
        >
          <label htmlFor={codeId} className={fieldLabelCls}>
            M-Pesa code
          </label>
          <input
            id={codeId}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="SGR7XY12AB"
            autoCapitalize="characters"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            maxLength={16}
            className={`${fieldCls} mt-1.5 font-mono uppercase`}
          />
          <p className="mt-1.5 leading-relaxed text-neutral-700">
            Copy the code from the customer's M-Pesa message. The office checks it against the money on the till. A
            message on a phone can be faked, so wait for the answer here before you hand over.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="submit" disabled={busy} className={primaryBtnCls}>
              {busy ? "Sending…" : "Send to the office"}
            </button>
            <button type="button" disabled={busy} onClick={() => setMode("idle")} className={smallBtnCls}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
