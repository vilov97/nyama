import { useCallback, useEffect, useRef, useState } from "react";
import { getSupabase } from "../../lib/supabase";
import { smallBtnCls } from "../../auth/PortalShell";
import { errorText } from "../../lib/errors";
import { sameData, useAutoRefresh } from "../../lib/autoRefresh";
import { arrivals, playOrderSound, soundAudible } from "../../lib/orderSound";
import { ksh } from "../../lib/staff";

/** An M-Pesa code a rider sent from a customer's door, waiting for the office. */
export type PaymentCheck = {
  order_id: string;
  receiver: string | null;
  receiver_phone: string | null;
  total_ksh: number;
  ref: string;
  reported_at: string;
  rider: string | null;
  rider_phone: string | null;
};

/** A rider is standing at a door while this waits, so it is looked for more often than the rest. */
export const PAYMENT_CHECK_MS = 10_000;

/** "just now", "3 min ago", "1 h 5 min ago". */
export function waitedText(since: string, now: Date): string {
  const mins = Math.floor((now.getTime() - new Date(since).getTime()) / 60_000);
  if (!Number.isFinite(mins) || mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m === 0 ? `${h} h ago` : `${h} h ${m} min ago`;
}

/**
 * M-Pesa payments to check, on every tab of the manager's screen.
 *
 * A rider types the code from the customer's message; that is only a report.
 * The manager looks for the money on the till or the M-Pesa statement and
 * answers here. "Money is there" marks the order paid, and the rider's
 * Delivered button unlocks. "Not there" tells the rider to keep the order.
 *
 * An assistant manager sees the list, to call the manager, and cannot answer
 * (the database refuses too). Nothing is shown while no code is waiting.
 */
export default function PaymentChecks({ canConfirm, onChanged }: { canConfirm: boolean; onChanged?: () => void }) {
  const [checks, setChecks] = useState<PaymentCheck[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const last = useRef<PaymentCheck[] | null>(null);
  const seen = useRef<Set<string> | null>(null);

  const load = useCallback(async () => {
    try {
      const { data, error: rErr } = await getSupabase().rpc("payment_checks");
      if (rErr) throw rErr;
      const next = Array.isArray(data) ? (data as PaymentCheck[]) : [];
      // A code that was already waiting when the page opened makes no sound; one that comes in later does.
      if (arrivals(seen, next.map((c) => `${c.order_id}:${c.ref}`)) > 0) playOrderSound();
      if (last.current === null || !sameData(last.current, next)) setChecks(next);
      last.current = next;
    } catch {
      // The list keeps what it had; the rest of the screen reports its own errors.
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useAutoRefresh(load, busy !== null, PAYMENT_CHECK_MS, soundAudible);

  const answer = async (check: PaymentCheck, found: boolean) => {
    const who = check.receiver || "the customer";
    setBusy(check.order_id);
    setError(null);
    setDone(null);
    try {
      const { error: rErr } = found
        ? await getSupabase().rpc("order_set_paid", {
            p_order: check.order_id,
            p_paid: true,
            p_method: "mpesa",
            p_ref: check.ref,
          })
        : await getSupabase().rpc("order_payment_not_found", { p_order: check.order_id });
      if (rErr) throw rErr;
      setDone(
        found
          ? `Recorded: ${ksh(check.total_ksh)} from ${who} by M-Pesa, code ${check.ref}. The rider can hand over.`
          : `Told ${check.rider || "the rider"}: no payment with code ${check.ref}. The order stays unpaid.`
      );
      await load();
      onChanged?.();
    } catch (e) {
      setError(errorText(e, "Could not save the answer."));
      await load();
    } finally {
      setBusy(null);
    }
  };

  if (checks.length === 0 && !error && !done) return null;
  const now = new Date();

  return (
    <section
      aria-label="M-Pesa payments to check"
      className="mb-4 rounded border border-amber-300 bg-amber-50 px-3 py-3 text-xs text-neutral-900"
    >
      {checks.length > 0 && (
        <>
          <h2 className="text-[0.7rem] font-bold uppercase tracking-[0.15em] text-amber-900">
            M-Pesa to check ({checks.length})
          </h2>
          <p className="mt-1 leading-relaxed text-neutral-700">
            A rider is waiting at the customer's door. Look for the code on the till or the M-Pesa statement, not on
            a photo of a message. Check the amount too.
          </p>
          <ul className="mt-2 space-y-2">
            {checks.map((c) => (
              <li key={c.order_id} className="rounded border border-amber-200 bg-white px-3 py-2.5">
                <p className="text-sm font-bold tabular-nums">
                  <span className="font-mono">{c.ref}</span> · {ksh(c.total_ksh)}
                </p>
                <p className="mt-0.5 text-neutral-700">
                  {c.receiver || "Customer"}
                  {c.receiver_phone ? `, ${c.receiver_phone}` : ""} · order{" "}
                  <span className="font-mono">#{c.order_id.slice(0, 6)}</span> · sent by {c.rider || "the rider"}{" "}
                  {waitedText(c.reported_at, now)}
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {canConfirm ? (
                    <>
                      <button
                        type="button"
                        disabled={busy !== null}
                        aria-label={`Money is there: ${c.ref}`}
                        onClick={() => void answer(c, true)}
                        className={`${smallBtnCls} border-neutral-900 bg-[#ffe500] text-neutral-900`}
                      >
                        Money is there
                      </button>
                      <button
                        type="button"
                        disabled={busy !== null}
                        aria-label={`Not there: ${c.ref}`}
                        onClick={() => void answer(c, false)}
                        className={smallBtnCls}
                      >
                        Not there
                      </button>
                    </>
                  ) : (
                    <span className="font-semibold text-neutral-700">Only the manager can answer. Tell the manager now.</span>
                  )}
                  {c.rider_phone && (
                    <a href={`tel:${c.rider_phone}`} className={smallBtnCls}>
                      Call rider
                    </a>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {error && (
        <p role="alert" className={`font-bold text-red-700 ${checks.length > 0 ? "mt-2" : ""}`}>
          {error}
        </p>
      )}
      {done && (
        <p role="status" className={`flex flex-wrap items-center justify-between gap-2 font-semibold ${checks.length > 0 ? "mt-2" : ""}`}>
          <span>{done}</span>
          <button type="button" onClick={() => setDone(null)} className="cursor-pointer bg-transparent p-0 font-bold underline">
            OK
          </button>
        </p>
      )}
    </section>
  );
}
