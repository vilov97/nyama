import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { getSupabase } from "../lib/supabase";
import { errorText } from "../lib/errors";
import { ROLE_LABEL } from "../auth/roles";
import { cardCls, cardTitleCls, fieldCls, fieldLabelCls, portalErrorCls, smallBtnCls } from "../auth/PortalShell";
import { addDays, shopDate, shopTime } from "../lib/checkout";
import {
  NO_FILTERS,
  SEARCH_CAP,
  SEARCH_PAGE,
  TRAIL_PAGE,
  actionLabel,
  actionOptions,
  actorText,
  countText,
  entryText,
  filtersProblem,
  groupByDay,
  hasFilters,
  parseTrail,
  searchCountText,
  searchRows,
  trailArgs,
  type TrailFilters,
  type TrailPerson,
  type TrailRow,
} from "../lib/auditTrail";

const personLabel = (p: TrailPerson): string => (p.role ? `${p.name} · ${ROLE_LABEL[p.role] ?? p.role}` : p.name);

const primaryBtnCls =
  "cursor-pointer rounded border border-neutral-900 bg-neutral-900 px-4 py-2 text-xs font-bold uppercase tracking-widest text-white transition-colors hover:bg-neutral-700 disabled:cursor-not-allowed disabled:opacity-50";

/**
 * The audit trail, readable: who did what in plain words, newest first, under
 * the day it happened, with a search and filters by person, action and day.
 *
 * It asks the database function audit_trail(), which fills in the names and
 * does the filtering, and loads by itself so a problem elsewhere on the admin
 * page does not hide it. `refreshKey` changes when the admin has just changed
 * something on the page, so the new entry shows without a reload.
 *
 * Search looks in the words on screen (the sentence, the names, the day),
 * which only exist here, not in the database. So a search reads the entries
 * the filters match, newest first up to SEARCH_CAP, and keeps those that hold
 * every word typed.
 */
export default function AuditTrail({ refreshKey = 0 }: { refreshKey?: number }) {
  const [filters, setFilters] = useState<TrailFilters>(NO_FILTERS);
  /** What is typed in the search box, and what was last searched for. */
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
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
  const searchId = useId();

  const problem = filtersProblem(filters);
  const today = shopDate(new Date());
  const searching = query !== "";

  const load = useCallback(async (f: TrailFilters, before: number | null, all: boolean) => {
    const mine = ++requestNo.current;
    if (before === null) setLoading(true);
    else setLoadingMore(true);
    setError(null);
    try {
      const sb = getSupabase();
      const got: TrailRow[] = [];
      let cursor = before;
      let last = parseTrail(null);
      // One page normally. For a search, page after page until the end or the limit.
      do {
        const limit = all ? Math.min(SEARCH_PAGE, SEARCH_CAP - got.length) : TRAIL_PAGE;
        const { data, error: rpcError } = await sb.rpc("audit_trail", trailArgs(f, cursor, limit));
        if (rpcError) throw rpcError;
        if (mine !== requestNo.current) return;
        last = parseTrail(data);
        got.push(...last.rows);
        cursor = last.rows.length > 0 ? last.rows[last.rows.length - 1]!.id : cursor;
      } while (all && last.more && last.rows.length > 0 && got.length < SEARCH_CAP);
      setPeople(last.people);
      setActions(last.actions);
      setRows((prev) => (before === null ? got : [...prev, ...got]));
      setMore(last.more);
      setTotal(last.total);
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
    void load(filters, null, searching);
  }, [filters, refreshKey, problem, searching, load]);

  const set = (patch: Partial<TrailFilters>) => setFilters((f) => ({ ...f, ...patch }));
  const submitSearch = (e: FormEvent) => {
    e.preventDefault();
    setQuery(typed.trim());
  };
  const clearAll = () => {
    setFilters(NO_FILTERS);
    setTyped("");
    setQuery("");
  };

  const shown = useMemo(() => (searching ? searchRows(rows, query, today) : rows), [rows, query, searching, today]);
  const days = useMemo(() => groupByDay(shown, today), [shown, today]);
  const here = people.filter((p) => !p.gone);
  const gone = people.filter((p) => p.gone);
  const filtered = hasFilters(filters);

  const status = problem || error
    ? ""
    : loading
      ? searching
        ? "Searching…"
        : "Loading…"
      : searching
        ? searchCountText(shown.length, rows.length, total, query)
        : countText(rows.length, total, filtered);

  return (
    <section aria-labelledby={headingId} className={cardCls}>
      <h2 id={headingId} className={`${cardTitleCls} mb-1.5`}>
        Audit trail
      </h2>
      <p className="mb-5 text-sm leading-relaxed text-neutral-600">
        Who changed what, newest first. Times are Nairobi time. Entries cannot be edited or removed here.
      </p>

      <form role="search" onSubmit={submitSearch} className="mb-4">
        <label htmlFor={searchId} className={fieldLabelCls}>
          Search the audit trail
        </label>
        <div className="mt-1.5 flex flex-wrap gap-2">
          <input
            id={searchId}
            type="search"
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
              // Emptying the box ends the search; typing does not start one until Search is pressed.
              if (e.target.value.trim() === "") setQuery("");
            }}
            placeholder="A name, a cut, an order number, a word such as price or password"
            autoComplete="off"
            className={`${fieldCls} min-w-0 flex-1 basis-56`}
          />
          <button type="submit" className={primaryBtnCls} disabled={typed.trim() === "" || Boolean(problem)}>
            Search
          </button>
        </div>
      </form>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <label className={fieldLabelCls}>
          Person
          <select value={filters.person} onChange={(e) => set({ person: e.target.value })} className={`${fieldCls} mt-1.5`}>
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
        <label className={fieldLabelCls}>
          Action
          <select value={filters.action} onChange={(e) => set({ action: e.target.value })} className={`${fieldCls} mt-1.5`}>
            <option value="">Every action</option>
            {actionOptions(actions).map((a) => (
              <option key={a.value} value={a.value}>
                {a.label}
              </option>
            ))}
          </select>
        </label>
        <label className={fieldLabelCls}>
          From day
          <input
            type="date"
            value={filters.from}
            max={filters.to || undefined}
            onChange={(e) => set({ from: e.target.value })}
            className={`${fieldCls} mt-1.5`}
          />
        </label>
        <label className={fieldLabelCls}>
          To day
          <input
            type="date"
            value={filters.to}
            min={filters.from || undefined}
            onChange={(e) => set({ to: e.target.value })}
            className={`${fieldCls} mt-1.5`}
          />
        </label>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-3 border-b border-neutral-200 pb-4">
        <button type="button" className={smallBtnCls} onClick={() => set({ from: today, to: today })}>
          Today
        </button>
        <button type="button" className={smallBtnCls} onClick={() => set({ from: addDays(today, -6), to: today })}>
          Last 7 days
        </button>
        <button type="button" className={smallBtnCls} disabled={!filtered && !searching && typed === ""} onClick={clearAll}>
          Clear all
        </button>
        <span className="ml-auto text-sm font-semibold tabular-nums text-neutral-800" role="status">
          {status}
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
            onClick={() => void load(filters, !searching && rows.length > 0 ? rows[rows.length - 1]!.id : null, searching)}
          >
            Try again
          </button>
        </div>
      )}

      {!problem && (
        <div className={`mt-5 ${loading ? "opacity-50" : ""}`} aria-busy={loading}>
          {days.map((day) => (
            <div key={day.date} className="mb-6 last:mb-0">
              <h3 className="border-b-2 border-neutral-900 pb-1.5 text-xs font-bold uppercase tracking-widest text-neutral-900">
                <span>{day.label}</span>
                <span className="ml-2 font-semibold tabular-nums text-neutral-500" title="Entries shown for this day">
                  {day.rows.length}
                </span>
              </h3>
              <ol>
                {day.rows.map((row) => {
                  const who = actorText(row);
                  const what = entryText(row, today);
                  return (
                    <li
                      key={row.id}
                      className="grid gap-x-5 gap-y-1.5 border-b border-neutral-200 py-4 last:border-b-0 sm:grid-cols-[4rem_1fr]"
                    >
                      <time dateTime={row.at} className="text-sm font-bold tabular-nums text-neutral-900">
                        {row.at ? shopTime(row.at) : "—"}
                      </time>
                      <div className="min-w-0">
                        <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1.5 text-sm">
                          <span className="font-bold text-neutral-900">{who.name}</span>
                          {who.note && <span className="text-neutral-600">{who.note}</span>}
                          <span className="ml-auto rounded border border-neutral-300 bg-neutral-50 px-2 py-0.5 text-[0.7rem] font-bold uppercase tracking-wider text-neutral-700">
                            {actionLabel(row.action)}
                          </span>
                        </p>
                        <p className="mt-1.5 break-words text-base leading-snug text-neutral-900">{what.text}</p>
                        {what.lines.length > 0 && (
                          <ul className="mt-1.5 space-y-1">
                            {what.lines.map((line, i) => (
                              <li key={i} className="break-words text-sm leading-relaxed text-neutral-600">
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
          {more && !searching && (
            <div className="pt-2 text-center">
              <button
                type="button"
                className={smallBtnCls}
                disabled={loadingMore || loading}
                onClick={() => void load(filters, rows[rows.length - 1]!.id, false)}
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
