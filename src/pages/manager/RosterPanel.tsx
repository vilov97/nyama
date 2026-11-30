import { useCallback, useEffect, useMemo, useState } from "react";
import { getSupabase } from "../../lib/supabase";
import { Card, Empty, portalErrorCls, smallBtnCls, tdCls, thCls } from "../../auth/PortalShell";
import { ROLE_LABEL } from "../../auth/roles";
import { errorText } from "../../lib/errors";
import {
  DAY_STATUS_TEXT,
  WEEK,
  coverGaps,
  coverText,
  dayName,
  dayStatus,
  shiftCover,
  tickKey,
  tickSet,
  timeRange,
  type DayStatus,
  type RosterData,
  type RosterStaff,
} from "../../lib/roster";
import { noticeCls } from "./ui";

const DOT_CLS: Record<DayStatus, string> = {
  empty: "border border-neutral-400 bg-transparent",
  gaps: "bg-amber-500",
  covered: "bg-green-600",
};

/**
 * The weekly roster. The manager ticks the shifts each person works on each
 * weekday; it repeats every week. The "Rostered today" bar at the top of the
 * portal counts from these ticks, so it shows what was planned here and
 * nothing else.
 *
 * Each tick is saved as it is made (roster_set). The database checks the
 * caller's role itself.
 */
export default function RosterPanel({ onChanged }: { onChanged?: () => void }) {
  const [data, setData] = useState<RosterData | null>(null);
  const [ticks, setTicks] = useState<Set<string>>(new Set());
  const [day, setDay] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState<Set<string>>(new Set());
  const [copying, setCopying] = useState(false);

  const load = useCallback(async () => {
    try {
      const { data: res, error: qErr } = await getSupabase().rpc("roster_overview");
      if (qErr) throw qErr;
      const roster = res as RosterData;
      setData(roster);
      setTicks(tickSet(roster.on ?? []));
      setDay((d) => d ?? roster.today);
    } catch (e) {
      setError(errorText(e, "Could not load the roster."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const statuses = useMemo(() => {
    const map: Record<number, DayStatus> = {};
    if (data) WEEK.forEach((d) => (map[d.dow] = dayStatus(data.staff, ticks, d.dow, data.shifts)));
    return map;
  }, [data, ticks]);

  if (loading) {
    return (
      <Card title="Weekly roster">
        <Empty text="Loading…" />
      </Card>
    );
  }
  if (!data || day === null) {
    return (
      <Card title="Weekly roster">
        <div className={portalErrorCls}>{error ?? "Could not load the roster."}</div>
      </Card>
    );
  }

  const selected = day;
  const name = (s: RosterStaff) => s.full_name?.trim() || "No name";

  const toggle = async (person: RosterStaff, shiftCode: string) => {
    const key = tickKey(person.id, selected, shiftCode);
    if (saving.has(key)) return;
    const turnOn = !ticks.has(key);
    const apply = (on: boolean) =>
      setTicks((prev) => {
        const next = new Set(prev);
        if (on) next.add(key);
        else next.delete(key);
        return next;
      });
    const mark = (busy: boolean) =>
      setSaving((prev) => {
        const next = new Set(prev);
        if (busy) next.add(key);
        else next.delete(key);
        return next;
      });

    setError(null);
    setNotice(null);
    apply(turnOn);
    mark(true);
    try {
      const { error: rErr } = await getSupabase().rpc("roster_set", {
        p_staff: person.id,
        p_weekday: selected,
        p_shift: shiftCode,
        p_on: turnOn,
      });
      if (rErr) throw rErr;
      if (selected === data.today) onChanged?.();
    } catch (e) {
      apply(!turnOn); // put the box back as it was: nothing was saved
      setError(errorText(e, "Could not save that change."));
    } finally {
      mark(false);
    }
  };

  const copyDay = async () => {
    const others = WEEK.filter((d) => d.dow !== selected).map((d) => d.dow);
    if (
      !window.confirm(
        `Copy ${dayName(selected)} to the other six days? Whatever is ticked on those days now is replaced.`
      )
    ) {
      return;
    }
    setCopying(true);
    setError(null);
    setNotice(null);
    try {
      const { error: rErr } = await getSupabase().rpc("roster_copy_day", { p_from: selected, p_to: others });
      if (rErr) throw rErr;
      await load();
      setNotice(`${dayName(selected)} copied to the other six days.`);
      onChanged?.();
    } catch (e) {
      setError(errorText(e, "Could not copy the day. Nothing was changed."));
    } finally {
      setCopying(false);
    }
  };

  const dayIsEmpty = statuses[selected] === "empty";

  return (
    <Card title="Weekly roster">
      <p className="mb-3 text-xs leading-relaxed text-neutral-600">
        Tick the shifts each person works. The roster repeats every week, each tick is saved as you
        make it, and the Rostered today bar at the top of this page counts from it.
      </p>

      {error && <div className={portalErrorCls}>{error}</div>}
      {notice && (
        <div role="status" className={noticeCls}>
          {notice}
        </div>
      )}

      {data.staff.length === 0 ? (
        <Empty text="No staff to roster yet. Register staff above first." />
      ) : (
        <>
          <div role="group" aria-label="Day" className="mb-2 flex flex-wrap gap-1.5">
            {WEEK.map((d) => {
              const on = d.dow === selected;
              const isToday = d.dow === data.today;
              const status = statuses[d.dow];
              return (
                <button
                  key={d.dow}
                  type="button"
                  aria-pressed={on}
                  aria-label={`${d.name}${isToday ? ", today" : ""}: ${DAY_STATUS_TEXT[status]}`}
                  onClick={() => {
                    setDay(d.dow);
                    setNotice(null);
                  }}
                  className={`flex cursor-pointer items-center gap-1.5 border px-2.5 py-1.5 text-[0.65rem] font-bold uppercase tracking-wider transition-colors ${
                    on
                      ? "border-neutral-900 bg-neutral-900 text-white"
                      : "border-neutral-300 bg-white text-neutral-600 hover:border-neutral-900 hover:text-neutral-900"
                  }`}
                >
                  <span aria-hidden className={`inline-block h-2 w-2 rounded-full ${DOT_CLS[status]}`} />
                  {d.short}
                  {isToday && (
                    <span className={`font-normal normal-case tracking-normal ${on ? "text-[#ffe500]" : "text-neutral-400"}`}>
                      today
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          <p className="mb-4 flex flex-wrap gap-x-4 gap-y-1 text-[0.65rem] text-neutral-500">
            {(["covered", "gaps", "empty"] as DayStatus[]).map((s) => (
              <span key={s} className="inline-flex items-center gap-1.5">
                <span aria-hidden className={`inline-block h-2 w-2 rounded-full ${DOT_CLS[s]}`} />
                {s === "covered" ? "Every shift covered" : s === "gaps" ? "A shift needs cover" : "Not set"}
              </span>
            ))}
          </p>

          {dayIsEmpty && (
            <p className="mb-3 border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900">
              Nobody is rostered on {dayName(selected)} yet. Tick who works each shift below.
            </p>
          )}

          <div className="overflow-x-auto">
            <table className="w-full border-collapse">
              <caption className="sr-only">Roster for {dayName(selected)}</caption>
              <thead>
                <tr>
                  <th className={thCls}>{dayName(selected)}</th>
                  {data.shifts.map((sh) => (
                    <th key={sh.code} className={`${thCls} text-center`}>
                      {sh.label}
                      <span className="block font-normal normal-case tracking-normal text-neutral-400">
                        {timeRange(sh.start_time, sh.end_time)}
                        {sh.is_current && selected === data.today ? " · on now" : ""}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.staff.map((person) => (
                  <tr key={person.id}>
                    <td className={tdCls}>
                      <span className="font-bold text-neutral-900">{name(person)}</span>
                      <span className="block text-[0.6rem] text-neutral-400">{ROLE_LABEL[person.role]}</span>
                    </td>
                    {data.shifts.map((sh) => {
                      const key = tickKey(person.id, selected, sh.code);
                      return (
                        <td key={sh.code} className={`${tdCls} p-0 text-center`}>
                          <label className="flex cursor-pointer items-center justify-center px-3 py-3 hover:bg-neutral-50">
                            <input
                              type="checkbox"
                              checked={ticks.has(key)}
                              disabled={copying}
                              aria-busy={saving.has(key) || undefined}
                              aria-label={`${name(person)}: ${sh.label}, ${dayName(selected)}`}
                              onChange={() => void toggle(person, sh.code)}
                              className="h-5 w-5 cursor-pointer accent-neutral-900"
                            />
                          </label>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row" className={`${tdCls} text-left text-[0.6rem] font-bold uppercase tracking-[0.15em] text-neutral-500`}>
                    On this shift
                  </th>
                  {data.shifts.map((sh) => {
                    const cover = shiftCover(data.staff, ticks, selected, sh.code);
                    const gaps = coverGaps(cover);
                    return (
                      <td key={sh.code} className={`${tdCls} text-center text-[0.65rem]`} data-shift={sh.code}>
                        <span className="block text-neutral-700">{coverText(cover)}</span>
                        {gaps.length > 0 && (
                          <span className="block font-bold text-red-600">{gaps.join(" · ")}</span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              </tfoot>
            </table>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={copying || dayIsEmpty}
              onClick={() => void copyDay()}
              className={smallBtnCls}
            >
              {copying ? "Copying…" : `Copy ${dayName(selected)} to every other day`}
            </button>
            {dayIsEmpty && (
              <span className="text-[0.65rem] text-neutral-500">Tick someone first: there is nothing to copy.</span>
            )}
          </div>
          <p className="pt-3 text-[0.65rem] leading-relaxed text-neutral-400">
            The manager, an assistant manager and the admin each count as the manager on a shift. Accounts
            that are switched off are not listed and not counted. The roster is the plan: it does not
            record who actually came in.
          </p>
        </>
      )}
    </Card>
  );
}
