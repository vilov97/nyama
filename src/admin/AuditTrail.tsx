import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { getSupabase } from "../lib/supabase";
import { errorText } from "../lib/errors";
import { ROLE_LABEL } from "../auth/roles";
import { portalErrorCls, smallBtnCls } from "../auth/PortalShell";
import { addDays, shopDate, shopTime } from "../lib/checkout";
import {
  NO_FILTERS,
  actionLabel,
  actionOptions,
  actorText,
  countText,
  entryText,
  filtersProblem,
  groupByDay,
  hasFilters,
  parseTrail,
  trailArgs,
  type TrailFilters,
  type TrailPerson,
  type TrailRow,
} from "../lib/auditTrail";

const fieldCls = "mt-1 block w-full border border-neutral-300 bg-white px-2 py-2 text-xs text-neutral-900";
const labelCls = "block text-[0.6rem] font-bold uppercase tracking-widest text-neutral-500";

const personLabel = (p: TrailPerson): string => (p.role ? `${p.name} · ${ROLE_LABEL[p.role] ?? p.role}` : p.name);

/**
 * The audit trail, readable: who did what in plain words, newest first, under
 * the day it happened, with filters by person, action and day.
 *
 * It asks the database function audit_trail(), which fills in the names and
 * does the filtering, and loads by itself so a problem elsewhere on the admin
 * page does not hide it. `refreshKey` changes when the admin has just changed
 * something on the page, so the new entry shows without a reload.
 */
export default function AuditTrail({ refreshKey = 0 }: { refreshKey?: number }) {
  const [filters, setFilters] = useState<TrailFilters>(NO_FILTERS);
  const [rows, setRows] = useState<TrailRow[]>([]);
  const [more, setMore] = useState(false);
  const [total, setTotal] = useState(0);
  const [people, setPeople] = useState<TrailPerson[]>([]);
  const [actions, setActions] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Only the latest request may write to the screen: a slow answer to old filters must not replace new ones. */
  const requestNo = useRef(0);
  const headingId = useId();

  const problem = filtersProblem(filters);
  const today = shopDate(new Date());

  const load = useCallback(async (f: TrailFilters, before: number | null) => {
    const mine = ++requestNo.current;
    if (before === null) setLoading(true);
    else setLoadingMore(true);
    setError(null);
    try {
      const { data, error: rpcError } = await getSupabase().rpc("audit_trail", trailArgs(f, before));
      if (rpcError) throw rpcError;
      if (mine !== requestNo.current) return;
      const next = parseTrail(data);
      setPeople(next.people);
      setActions(next.actions);
      setRows((prev) => (before === null ? next.rows : [...prev, ...next.rows]));
      setMore(next.more);
      setTotal(next.total);
    } catch (e) {
      if (mine !== requestNo.current) return;
      setError(errorText(e, "Could not load the audit trail."));
      // Rows for other filters would be wrong under these ones. Older rows already shown stay.
      if (before === null) {
        setRows([]);
        setMore(false);
        setTotal(0);
      }
    } finally {
      if (mine === requestNo.current) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, []);

  useEffect(() => {
    if (problem) return;
    void load(filters, null);
  }, [filters, refreshKey, problem, load]);

  const set = (patch: Partial<TrailFilters>) => setFilters((f) => ({ ...f, ...patch }));
  const days = useMemo(() => groupByDay(rows, today), [rows, today]);
  const here = people.filter((p) => !p.gone);
  const gone = people.filter((p) => p.gone);
  const filtered = hasFilters(filters);

  return (
    <section aria-labelledby={headingId} className="mb-6 border border-neutral-200 bg-white p-5">
      <h2 id={headingId} className="mb-1 text-[0.65rem] font-bold uppercase tracking-[0.15em] text-neutral-500">
        Audit trail
      </h2>
      <p className="mb-4 text-xs leading-relaxed text-neutral-500">
        Who changed what, newest first. Times are Nairobi time. Entries cannot be edited or removed here.
      </p>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className={labelCls}>
          Person
          <select value={filters.person} onChange={(e) => set({ person: e.target.value })} className={fieldCls}>
            <option value="">Everyone</option>
            {here.map((p) => (
              <option key={p.id} value={p.id}>
                {personLabel(p)}
              </option>
            ))}
            {gone.length > 0 && (
              <optgroup label="Accounts since removed">
                {gone.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
        <label className={labelCls}>
          Action
          <select value={filters.action} onChange={(e) => set({ action: e.target.value })} className={fieldCls}>
            <option value="">Every action</option>
            {actionOptions(actions).map((a) => (
              <option key={a.value} value={a.value}>
                {a.label}
              </option>
            ))}
          </select>
        </label>
        <label className={labelCls}>
          From day
          <input
            type="date"
            value={filters.from}
            max={filters.to || undefined}
            onChange={(e) => set({ from: e.target.value })}
            className={fieldCls}
          />
        </label>
        <label className={labelCls}>
          To day
          <input
            type="date"
            value={filters.to}
            min={filters.from || undefined}
            onChange={(e) => set({ to: e.target.value })}
            className={fieldCls}
          />
        </label>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" className={smallBtnCls} onClick={() => set({ from: today, to: today })}>
          Today
        </button>
        <button type="button" className={smallBtnCls} onClick={() => set({ from: addDays(today, -6), to: today })}>
          Last 7 days
        </button>
        <button type="button" className={smallBtnCls} disabled={!filtered} onClick={() => setFilters(NO_FILTERS)}>
          Clear filters
        </button>
        <span className="ml-auto text-[0.65rem] text-neutral-500" role="status">
          {problem ? "" : loading ? "Loading…" : error ? "" : countText(rows.length, total, filtered)}
        </span>
      </div>

      {problem && (
        <p role="alert" className={`${portalErrorCls} mb-0 mt-4`}>
          {problem} Change one of the two days.
        </p>
      )}
      {!problem && error && (
        <div role="alert" className={`${portalErrorCls} mb-0 mt-4 flex flex-wrap items-center justify-between gap-2`}>
          <span>{error}</span>
          <button
            type="button"
            className={smallBtnCls}
            onClick={() => void load(filters, rows.length > 0 ? rows[rows.length - 1]!.id : null)}
          >
            Try again
          </button>
        </div>
      )}

      {!problem && (
        <div className={`mt-4 ${loading ? "opacity-50" : ""}`} aria-busy={loading}>
          {days.map((day) => (
            <div key={day.date} className="mb-4 last:mb-0">
              <h3 className="border-b border-neutral-900 pb-1 text-[0.65rem] font-bold uppercase tracking-widest text-neutral-900">
                {day.label}
              </h3>
              <ol>
                {day.rows.map((row) => {
                  const who = actorText(row);
                  const what = entryText(row, today);
                  return (
                    <li
                      key={row.id}
                      className="grid gap-x-4 gap-y-1 border-b border-neutral-100 py-3 sm:grid-cols-[3.5rem_1fr]"
                    >
                      <time dateTime={row.at} className="font-mono text-xs text-neutral-500">
                        {row.at ? shopTime(row.at) : "—"}
                      </time>
                      <div className="min-w-0">
                        <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs">
                          <span className="font-bold text-neutral-900">{who.name}</span>
                          {who.note && <span className="text-neutral-500">{who.note}</span>}
                          <span className="ml-auto border border-neutral-200 bg-neutral-50 px-1.5 py-0.5 text-[0.6rem] font-bold uppercase tracking-widest text-neutral-500">
                            {actionLabel(row.action)}
                          </span>
                        </p>
                        <p className="mt-1 break-words text-sm leading-snug text-neutral-800">{what.text}</p>
                        {what.lines.length > 0 && (
                          <ul className="mt-1 space-y-0.5">
                            {what.lines.map((line, i) => (
                              <li key={i} className="break-words text-xs leading-relaxed text-neutral-600">
                                {line}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>
            </div>
          ))}
          {more && (
            <div className="pt-2 text-center">
              <button
                type="button"
                className={smallBtnCls}
                disabled={loadingMore || loading}
                onClick={() => void load(filters, rows[rows.length - 1]!.id)}
              >
                {loadingMore ? "Loading…" : "Show older entries"}
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
