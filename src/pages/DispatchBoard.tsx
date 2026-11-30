import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type * as LeafletNs from "leaflet";
import { getSupabase } from "../lib/supabase";
import { errorText } from "../lib/errors";
import {
  DEPOT,
  capacityLabel,
  capacityState,
  dispatchDays,
  formatKm,
  pinColor,
  planningDay,
  routeDistanceKm,
  runSheetText,
  sequenceStops,
} from "../lib/dispatch";
import { depotIcon, pinIcon, useLeafletMap, withAlpha } from "../lib/leaflet";
import { dueLabel, shopDate, shopTime, type DueTone } from "../lib/checkout";

type Route = { id: string; name: string; color: string };

type Staff = {
  id: string;
  full_name: string | null;
  phone: string | null;
  role: string;
  is_active: boolean;
  max_stops: number;
};

type Assignment = {
  id: string;
  order_id: string;
  rider_id: string | null;
  status: string;
};

type DeliveryOrder = {
  id: string;
  customer_id: string;
  status: string;
  total_ksh: number;
  is_paid: boolean;
  drop_note: string | null;
  drop_lat: number | null;
  drop_lng: number | null;
  route_id: string | null;
  receiver: string | null;
  receiver_phone: string | null;
  cook_status: "pending" | "accepted" | "preparing" | "ready" | "done";
  delivery_status: string;
  created_at: string;
  drop_address: string | null;
  due_from: string;
  due_by: string;
};

const DUE_CLS: Record<DueTone, string> = {
  later: "text-neutral-500",
  ok: "text-neutral-600",
  soon: "text-amber-700",
  late: "text-red-600",
};

const COOK_LABEL: Record<string, string> = {
  pending: "Not started",
  accepted: "Accepted",
  preparing: "Cooking",
  ready: "Ready",
  done: "Ready",
};

type CustomerProfile = {
  id: string;
  full_name: string | null;
  phone: string | null;
  drop_address: string | null;
};

type OrderRow = DeliveryOrder & {
  route: Route | null;
  assignment: Assignment | null;
  rider: Staff | null;
  coord: { lat: number; lng: number } | null;
};

/** Orders that still need (or already have) a rider — delivered/cancelled are history. */
const LIVE_STATUSES = ["pending", "accepted", "preparing", "ready", "assigned", "picked_up"];

const kickerCls = "text-[0.55rem] font-bold uppercase tracking-[0.15em] text-neutral-400";

/**
 * Dispatch: the manager hands the day's deliveries to riders.
 *
 * Two ways to assign, both one step: tap a customer's pin and tap a rider, or
 * pick the rider straight from the customers list. The day switch lets
 * tomorrow's booked orders be planned today, and "Riders going out" is the
 * resulting list of who delivers what.
 */
export default function DispatchBoard() {
  const [orders, setOrders] = useState<DeliveryOrder[]>([]);
  const [routes, setRoutes] = useState<Route[]>([]);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [profiles, setProfiles] = useState<Record<string, CustomerProfile>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [focusRider, setFocusRider] = useState<string | null>(null);
  const [pickedDay, setPickedDay] = useState<string | null>(null);
  const [onlyUnassigned, setOnlyUnassigned] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [showRoute, setShowRoute] = useState<Record<string, boolean>>({});
  const [mapReady, setMapReady] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "manual">("idle");

  const layerRef = useRef<LeafletNs.LayerGroup | null>(null);
  const LRef = useRef<typeof LeafletNs | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const sb = getSupabase();
      const [ordersRes, routesRes, staffRes, assignRes] = await Promise.all([
        sb
          .from("orders")
          .select(
            "id, customer_id, status, total_ksh, is_paid, drop_note, drop_lat, drop_lng, route_id, receiver, receiver_phone, cook_status, delivery_status, created_at, drop_address, due_from, due_by"
          )
          .in("status", LIVE_STATUSES)
          // Pickup orders are handed over at the counter and never need a rider.
          .eq("fulfilment", "delivery")
          .order("due_by", { ascending: true }),
        sb.from("routes").select("id, name, color").order("name"),
        sb
          .from("profiles")
          .select("id, full_name, phone, role, is_active, max_stops")
          .eq("role", "rider")
          .eq("is_active", true)
          .order("full_name"),
        sb.from("deliveries").select("id, order_id, rider_id, status").in("status", ["assigned", "picked_up"]),
      ]);
      const firstErr = [ordersRes, routesRes, staffRes, assignRes].map((r) => r.error).find(Boolean);
      if (firstErr) throw firstErr;

      const nextOrders = (ordersRes.data as DeliveryOrder[]) ?? [];
      setOrders(nextOrders);
      setRoutes((routesRes.data as Route[]) ?? []);
      setStaff((staffRes.data as Staff[]) ?? []);
      setAssignments((assignRes.data as Assignment[]) ?? []);

      const customerIds = [...new Set(nextOrders.map((o) => o.customer_id))];
      if (customerIds.length > 0) {
        const { data: profs } = await sb
          .from("profiles")
          .select("id, full_name, phone, drop_address")
          .in("id", customerIds);
        const map: Record<string, CustomerProfile> = {};
        ((profs as CustomerProfile[]) ?? []).forEach((p) => {
          map[p.id] = p;
        });
        setProfiles(map);
      }
    } catch (e) {
      setError(errorText(e, "Could not load the dispatch board."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const now = new Date();
  const today = shopDate(now);

  // Today and tomorrow are always there; later days appear once they have orders.
  const days = useMemo(() => dispatchDays(orders.map((o) => o.due_from), new Date()), [orders]);
  const day = pickedDay && days.some((d) => d.date === pickedDay) ? pickedDay : today;
  const dayName = days.find((d) => d.date === day)?.label ?? "Today";
  /** "today", "tomorrow" or "on Thu 3 Dec", for use inside a sentence. */
  const dayPhrase =
    dayName === "Today" ? "today" : dayName === "Tomorrow" ? "tomorrow" : `on ${dayName}`;

  const rows: OrderRow[] = useMemo(
    () =>
      orders
        .filter((o) => planningDay(o.due_from, today) === day)
        .map((o) => {
          const route = routes.find((r) => r.id === o.route_id) ?? null;
          const assignment = assignments.find((a) => a.order_id === o.id) ?? null;
          const rider = staff.find((s) => s.id === assignment?.rider_id) ?? null;
          const coord =
            o.drop_lat != null && o.drop_lng != null ? { lat: o.drop_lat, lng: o.drop_lng } : null;
          return { ...o, route, assignment, rider, coord };
        }),
    [orders, routes, assignments, staff, day, today]
  );

  const unassigned = rows.filter((r) => !r.rider);
  const listed = onlyUnassigned ? unassigned : rows;
  const selected = rows.find((r) => r.id === selectedId) ?? null;

  const customerName = (row: OrderRow) =>
    row.receiver || profiles[row.customer_id]?.full_name || `Order ${row.id.slice(0, 6)}`;
  const customerAddress = (row: OrderRow) =>
    row.drop_address || profiles[row.customer_id]?.drop_address || null;

  /** Per-rider runs for the chosen day: stops in time order, distance, load. */
  const riderRuns = useMemo(() => {
    return staff.map((rider) => {
      const stops = rows
        .filter((r) => r.rider?.id === rider.id)
        .sort((a, b) => a.due_from.localeCompare(b.due_from) || a.due_by.localeCompare(b.due_by));
      const coords = stops.filter((s) => s.coord).map((s) => ({ id: s.id, ...s.coord! }));
      return {
        rider,
        stops,
        distanceKm: coords.length > 0 ? routeDistanceKm(coords) : 0,
        cap: capacityState(stops.length, rider.max_stops),
      };
    });
  }, [staff, rows]);

  const going = riderRuns.filter((run) => run.stops.length > 0);
  const free = riderRuns.filter((run) => run.stops.length === 0);

  const sheetText = runSheetText(
    dayName,
    going.map((run) => ({
      name: run.rider.full_name || "Rider",
      phone: run.rider.phone,
      stops: run.stops.map((s) => ({
        receiver: customerName(s),
        phone: s.receiver_phone || profiles[s.customer_id]?.phone || null,
        address: customerAddress(s),
        note: s.drop_note,
        due_from: s.due_from,
        due_by: s.due_by,
        total_ksh: s.total_ksh,
        is_paid: s.is_paid,
      })),
    }))
  );

  const { containerRef, mapRef } = useLeafletMap([DEPOT.lat, DEPOT.lng], 11, (L, map) => {
    LRef.current = L;
    layerRef.current = L.layerGroup().addTo(map);
    setMapReady(true);
  });

  // Mirror the React state onto the Leaflet layer.
  useEffect(() => {
    const L = LRef.current;
    const layer = layerRef.current;
    if (!mapReady || !L || !layer) return;

    layer.clearLayers();

    L.marker([DEPOT.lat, DEPOT.lng], { icon: depotIcon(L), title: "Butchery (pickup)" })
      .bindTooltip("Butchery — pickup point", { direction: "top" })
      .addTo(layer);

    // One polyline per run: depot → stops in driving order → back.
    riderRuns.forEach((run) => {
      if (showRoute[run.rider.id] === false) return;
      const coords = run.stops.filter((s) => s.coord).map((s) => ({ id: s.id, ...s.coord! }));
      if (coords.length === 0) return;
      const ordered = sequenceStops(coords);
      const color = pinColor(run.stops[0]?.route?.color);
      L.polyline(
        [[DEPOT.lat, DEPOT.lng], ...ordered.map((c) => [c.lat, c.lng] as [number, number]), [DEPOT.lat, DEPOT.lng]],
        { color, weight: 3, opacity: 0.75, dashArray: "6 6" }
      ).addTo(layer);
    });

    const focused = new Set(
      riderRuns.filter((r) => r.rider.id === focusRider).flatMap((r) => r.stops.map((s) => s.id))
    );

    rows.forEach((row) => {
      if (!row.coord) return;
      const color = pinColor(row.route?.color);
      const isSelected = row.id === selectedId;
      const emphasised = isSelected || focused.has(row.id);
      const marker = L.marker([row.coord.lat, row.coord.lng], {
        icon: pinIcon(L, color, row.rider ? "•" : "+", emphasised),
        zIndexOffset: isSelected ? 1000 : emphasised ? 500 : 0,
        title: row.receiver ?? row.drop_note ?? row.id.slice(0, 8),
      });
      marker.on("click", () => {
        setSelectedId(row.id);
        if (!row.coord) return;
        mapRef.current?.panTo([row.coord.lat, row.coord.lng]);
      });
      marker.addTo(layer);
    });
  }, [mapReady, rows, riderRuns, selectedId, focusRider, showRoute, mapRef]);

  const assign = async (orderRow: OrderRow, riderId: string | null) => {
    if (riderId === (orderRow.rider?.id ?? null) && !(riderId === null && orderRow.assignment)) return;
    setBusy(true);
    setError(null);
    try {
      const sb = getSupabase();
      if (riderId === null) {
        // Remove from the run: drop the delivery row. deliveries.status is the
        // source of truth; sync_delivery_status() moves the order back to unassigned.
        if (orderRow.assignment) {
          const { error: dErr } = await sb.from("deliveries").delete().eq("id", orderRow.assignment.id);
          if (dErr) throw dErr;
        }
        await load();
        return;
      }

      const rider = staff.find((s) => s.id === riderId);
      const current = rows.filter((r) => r.rider?.id === riderId);
      if (rider && current.length >= rider.max_stops) {
        const proceed = window.confirm(
          `${rider.full_name ?? "This rider"} already has ${current.length} of ${rider.max_stops} stops ${dayPhrase}.\n\nAssign anyway?`
        );
        if (!proceed) return;
      }

      if (orderRow.assignment) {
        const { error: uErr } = await sb
          .from("deliveries")
          .update({ rider_id: riderId })
          .eq("id", orderRow.assignment.id);
        if (uErr) throw uErr;
      } else {
        const { error: iErr } = await sb
          .from("deliveries")
          .insert({ order_id: orderRow.id, rider_id: riderId, status: "assigned" });
        if (iErr) throw iErr;
      }
      // Done with this customer: close the sheet so the next pin can be tapped.
      setSelectedId(null);
      await load();
    } catch (e) {
      setError(errorText(e, "Could not update the run."));
    } finally {
      setBusy(false);
    }
  };

  const copySheet = async () => {
    try {
      if (!navigator.clipboard) throw new Error("no clipboard");
      await navigator.clipboard.writeText(sheetText);
      setCopyState("copied");
    } catch {
      // No clipboard access (older phone, embedded preview): show the text to copy by hand.
      setCopyState("manual");
    }
  };

  const pickDay = (date: string) => {
    setPickedDay(date);
    setSelectedId(null);
    setFocusRider(null);
    setCopyState("idle");
  };

  const riderLoad = (riderId: string) => rows.filter((r) => r.rider?.id === riderId).length;

  return (
    <div className="mb-6 border border-neutral-200 bg-white">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-neutral-200 px-4 py-3">
        <div>
          <p className="text-[0.6rem] font-bold uppercase tracking-[0.15em] text-neutral-400">
            Dispatch · {dayName}
          </p>
          <h2 className="text-lg font-light tracking-tighter text-neutral-900">
            Give deliveries to riders
          </h2>
          <p className="mt-0.5 text-[0.7rem] text-neutral-500">
            Tap a customer&apos;s pin, or use the customers list, and choose a rider. Pins show
            where to deliver. No live tracking.
          </p>
        </div>
        <button
          onClick={() => void load()}
          disabled={loading || busy}
          className="cursor-pointer border border-neutral-900 bg-white px-3 py-1.5 text-[0.6rem] font-bold uppercase tracking-widest text-neutral-900 transition-colors hover:bg-neutral-900 hover:text-white disabled:opacity-50"
        >
          {loading ? "Refreshing…" : "Refresh"}
        </button>
      </div>

      {/* ---------------- Day switch ---------------- */}
      <div role="tablist" aria-label="Delivery day" className="flex gap-px overflow-x-auto border-b border-neutral-200 bg-neutral-200">
        {days.map((d) => {
          const active = d.date === day;
          return (
            <button
              key={d.date}
              role="tab"
              aria-selected={active}
              onClick={() => pickDay(d.date)}
              className={`flex shrink-0 cursor-pointer items-center gap-2 px-4 py-2.5 text-[0.65rem] font-bold uppercase tracking-widest transition-colors ${
                active ? "bg-neutral-900 text-white" : "bg-white text-neutral-600 hover:text-neutral-900"
              }`}
            >
              {d.label}
              <span
                className={`px-1.5 py-0.5 font-mono tabular-nums ${
                  active ? "bg-[#ffe500] text-neutral-900" : "bg-neutral-100 text-neutral-500"
                }`}
              >
                {d.count}
              </span>
            </button>
          );
        })}
      </div>

      {error && (
        <div className="mx-4 mt-3 border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>
      )}

      <div className="grid gap-0 lg:grid-cols-[1fr_340px]">
        {/* ---------------- Map ---------------- */}
        <div className="relative min-h-[420px] border-b border-neutral-200 lg:border-b-0 lg:border-r">
          <div ref={containerRef} className="h-[420px] w-full bg-neutral-100 lg:h-[680px]" />
          <div className="pointer-events-none absolute right-3 top-3 z-[500] max-h-[45%] overflow-auto border border-neutral-200 bg-white/95 px-2.5 py-2 shadow-sm">
            <p className={`mb-1.5 ${kickerCls}`}>Directions</p>
            {routes.length === 0 ? (
              <p className="text-[0.65rem] text-neutral-400">No routes defined.</p>
            ) : (
              routes.map((r) => {
                const count = rows.filter((row) => row.route?.id === r.id).length;
                return (
                  <p key={r.id} className="flex items-center gap-1.5 text-[0.65rem] text-neutral-700">
                    <span
                      className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ background: pinColor(r.color) }}
                    />
                    <span className="truncate">{r.name}</span>
                    <span className="ml-auto pl-2 font-mono text-[0.6rem] text-neutral-400">{count}</span>
                  </p>
                );
              })
            )}
            <p className="mt-1.5 flex items-center gap-1.5 border-t border-neutral-200 pt-1.5 text-[0.6rem] text-neutral-500">
              <span className="inline-block h-2.5 w-2.5 shrink-0 bg-neutral-900 ring-2 ring-[#ffe500]" /> Butchery
            </p>
          </div>

          {/* ---------------- Assign sheet: opens when a pin or a customer is tapped ---------------- */}
          {selected && (
            <div
              role="dialog"
              aria-label={`Assign ${customerName(selected)}`}
              className="absolute inset-x-0 bottom-0 z-[900] max-h-[75%] overflow-auto border-t-2 border-neutral-900 bg-white p-3 shadow-[0_-6px_18px_rgba(0,0,0,0.18)]"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className={kickerCls}>
                    {selected.rider ? `With ${selected.rider.full_name || "a rider"}` : "Needs a rider"}
                    {selected.route ? ` · ${selected.route.name}` : ""}
                  </p>
                  <p className="truncate text-sm font-bold text-neutral-900">{customerName(selected)}</p>
                  <p className="text-[0.7rem] text-neutral-600">
                    {customerAddress(selected) || "No address given"}
                    {selected.drop_note ? ` · ${selected.drop_note}` : ""}
                  </p>
                  <p className="mt-0.5 text-[0.7rem] text-neutral-600">
                    <span className={`font-semibold ${DUE_CLS[dueLabel(selected, now).tone]}`}>
                      {dueLabel(selected, now).text}
                    </span>
                    {" · "}
                    {COOK_LABEL[selected.cook_status] ?? selected.cook_status}
                    {" · "}
                    KSh {selected.total_ksh.toLocaleString()} {selected.is_paid ? "paid" : "to collect"}
                    {(selected.receiver_phone || profiles[selected.customer_id]?.phone) &&
                      ` · ${selected.receiver_phone || profiles[selected.customer_id]?.phone}`}
                    {!selected.coord && " · no pin on the map"}
                  </p>
                </div>
                <button
                  onClick={() => setSelectedId(null)}
                  className="shrink-0 cursor-pointer border border-neutral-300 px-2 py-1 text-[0.6rem] font-bold uppercase tracking-widest text-neutral-500 hover:border-neutral-900 hover:text-neutral-900"
                >
                  Close
                </button>
              </div>

              {staff.length === 0 ? (
                <p className="mt-3 text-[0.7rem] text-neutral-500">
                  No active riders. Register a rider under Staff first.
                </p>
              ) : (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {staff.map((rider) => {
                    const count = riderLoad(rider.id);
                    const isCurrent = selected.rider?.id === rider.id;
                    const over = count >= rider.max_stops && !isCurrent;
                    return (
                      <button
                        key={rider.id}
                        disabled={busy || isCurrent}
                        onClick={() => void assign(selected, rider.id)}
                        className={`flex cursor-pointer items-center gap-2 border px-3 py-2 text-left text-xs font-semibold transition-colors disabled:cursor-default ${
                          isCurrent
                            ? "border-neutral-900 bg-neutral-900 text-white"
                            : "border-neutral-300 bg-white text-neutral-800 hover:border-neutral-900 hover:bg-[#ffe500]"
                        }`}
                      >
                        <span>{rider.full_name || "Rider"}</span>
                        <span
                          className={`font-mono text-[0.6rem] font-normal ${
                            over ? "text-red-600" : isCurrent ? "text-[#ffe500]" : "text-neutral-400"
                          }`}
                        >
                          {count}/{rider.max_stops}
                          {over ? " full" : ""}
                        </span>
                      </button>
                    );
                  })}
                  {selected.assignment && (
                    <button
                      disabled={busy}
                      onClick={() => void assign(selected, null)}
                      className="cursor-pointer border border-red-200 bg-red-50 px-3 py-2 text-[0.65rem] font-bold uppercase tracking-widest text-red-700 transition-colors hover:bg-red-100 disabled:opacity-50"
                    >
                      Take off the run
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* ---------------- Side panel ---------------- */}
        <div className="flex flex-col lg:max-h-[680px] lg:overflow-auto">
          {/* Customers list */}
          <div className="border-b border-neutral-200 p-4">
            <div className="flex items-center justify-between gap-2">
              <p className={kickerCls}>
                Customers · {dayName} · {rows.length}
              </p>
              <button
                type="button"
                aria-pressed={onlyUnassigned}
                onClick={() => setOnlyUnassigned((v) => !v)}
                className={`cursor-pointer border px-2 py-1 text-[0.55rem] font-bold uppercase tracking-[0.15em] transition-colors ${
                  onlyUnassigned
                    ? "border-neutral-900 bg-neutral-900 text-white"
                    : unassigned.length > 0
                      ? "border-amber-300 bg-amber-50 text-amber-800 hover:border-amber-500"
                      : "border-neutral-200 text-neutral-400"
                }`}
              >
                Unassigned · {unassigned.length}
              </button>
            </div>

            {rows.length === 0 ? (
              <p className="mt-2 text-[0.7rem] text-neutral-400">
                {loading ? "Loading…" : `No deliveries booked ${dayPhrase === "today" || dayPhrase === "tomorrow" ? "for " : ""}${dayPhrase}.`}
              </p>
            ) : listed.length === 0 ? (
              <p className="mt-2 text-[0.7rem] text-neutral-400">
                Every delivery {dayPhrase} has a rider.
              </p>
            ) : (
              <ul className="mt-2 space-y-1.5">
                {listed.map((row) => {
                  const due = dueLabel(row, now);
                  const isSelected = row.id === selectedId;
                  return (
                    <li
                      key={row.id}
                      className={`border px-2 py-1.5 ${
                        isSelected ? "border-neutral-900 bg-neutral-50" : "border-neutral-200"
                      }`}
                    >
                      <button
                        onClick={() => {
                          setSelectedId(row.id);
                          if (row.coord) mapRef.current?.setView([row.coord.lat, row.coord.lng], 14);
                        }}
                        className="flex w-full cursor-pointer items-start gap-2 text-left text-[0.7rem]"
                      >
                        <span
                          className="mt-1 inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ background: pinColor(row.route?.color) }}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-semibold text-neutral-900">
                            {customerName(row)}
                          </span>
                          <span className="block truncate text-[0.6rem] text-neutral-500">
                            {customerAddress(row) || (row.coord ? "Pinned on the map" : "No address, no pin")}
                          </span>
                          <span className={`block truncate text-[0.6rem] ${DUE_CLS[due.tone]}`}>{due.text}</span>
                        </span>
                        <span
                          className={`shrink-0 text-[0.55rem] font-bold uppercase tracking-wider ${
                            row.cook_status === "ready" || row.cook_status === "done"
                              ? "text-green-700"
                              : "text-neutral-400"
                          }`}
                        >
                          {COOK_LABEL[row.cook_status] ?? row.cook_status}
                        </span>
                      </button>
                      <label className="mt-1.5 flex items-center gap-2">
                        <span className="sr-only">Rider for {customerName(row)}</span>
                        <select
                          aria-label={`Rider for ${customerName(row)}`}
                          disabled={busy || staff.length === 0}
                          value={row.rider?.id ?? ""}
                          onChange={(e) => void assign(row, e.target.value === "" ? null : e.target.value)}
                          className={`w-full cursor-pointer border px-2 py-1.5 text-[0.7rem] ${
                            row.rider
                              ? "border-neutral-300 bg-white text-neutral-800"
                              : "border-amber-300 bg-amber-50 font-semibold text-amber-900"
                          }`}
                        >
                          <option value="">
                            {row.assignment && !row.rider ? "Rider switched off: choose another" : "No rider yet"}
                          </option>
                          {staff.map((rider) => (
                            <option key={rider.id} value={rider.id}>
                              {rider.full_name || "Rider"} ({riderLoad(rider.id)}/{rider.max_stops})
                            </option>
                          ))}
                        </select>
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Riders going out */}
          <div className="p-4">
            <div className="mb-2 flex items-center justify-between gap-2">
              <p className={kickerCls}>
                Riders going out · {dayName} · {going.length}
              </p>
              <button
                type="button"
                onClick={() => void copySheet()}
                disabled={going.length === 0}
                className="cursor-pointer border border-neutral-300 px-2 py-1 text-[0.55rem] font-bold uppercase tracking-[0.15em] text-neutral-600 transition-colors hover:border-neutral-900 hover:text-neutral-900 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {copyState === "copied" ? "Copied" : "Copy list"}
              </button>
            </div>

            {copyState === "manual" && (
              <textarea
                readOnly
                aria-label="Rider list as text"
                value={sheetText}
                onFocus={(e) => e.currentTarget.select()}
                rows={Math.min(12, sheetText.split("\n").length + 1)}
                className="mb-2 w-full border border-neutral-300 bg-neutral-50 p-2 font-mono text-[0.65rem] text-neutral-800"
              />
            )}

            {staff.length === 0 ? (
              <p className="text-[0.7rem] text-neutral-400">
                No active riders. Register a rider under Staff.
              </p>
            ) : going.length === 0 ? (
              <p className="text-[0.7rem] text-neutral-400">
                No rider has a delivery {dayPhrase} yet.
              </p>
            ) : (
              <ul className="space-y-2">
                {going.map((run) => {
                  const color = pinColor(run.stops[0]?.route?.color ?? "#737373");
                  const isFocused = focusRider === run.rider.id;
                  return (
                    <li
                      key={run.rider.id}
                      className={`border p-2 ${isFocused ? "border-neutral-900 bg-neutral-50" : "border-neutral-200"}`}
                    >
                      <button
                        onClick={() => setFocusRider(isFocused ? null : run.rider.id)}
                        className="flex w-full cursor-pointer items-center justify-between gap-2 text-left"
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-[0.75rem] font-semibold text-neutral-900">
                            {run.rider.full_name || "Rider"}
                          </span>
                          {run.rider.phone && (
                            <span className="block text-[0.6rem] text-neutral-500">{run.rider.phone}</span>
                          )}
                        </span>
                        <span
                          className={`shrink-0 font-mono text-[0.6rem] ${
                            run.cap === "over"
                              ? "text-red-600"
                              : run.cap === "near"
                                ? "text-amber-600"
                                : "text-neutral-400"
                          }`}
                        >
                          {capacityLabel(run.stops.length, run.rider.max_stops)}
                        </span>
                      </button>
                      <div className="mt-1.5 h-1 w-full" style={{ background: withAlpha(color, 0.25) }}>
                        <div
                          className="h-1"
                          style={{
                            width: `${Math.min(100, (run.stops.length / Math.max(1, run.rider.max_stops)) * 100)}%`,
                            background: run.cap === "over" ? "#dc2626" : color,
                          }}
                        />
                      </div>
                      <ol className="mt-2 space-y-1">
                        {run.stops.map((stop, i) => (
                          <li key={stop.id} className="flex gap-2 text-[0.65rem] text-neutral-700">
                            <span className="w-3 shrink-0 text-right font-mono text-neutral-400">{i + 1}</span>
                            <button
                              onClick={() => {
                                setSelectedId(stop.id);
                                if (stop.coord) mapRef.current?.setView([stop.coord.lat, stop.coord.lng], 14);
                              }}
                              className="min-w-0 flex-1 cursor-pointer text-left hover:underline"
                            >
                              <span className="font-mono text-neutral-500">
                                {shopTime(stop.due_from)}–{shopTime(stop.due_by)}
                              </span>{" "}
                              {customerName(stop)}
                              {customerAddress(stop) ? `, ${customerAddress(stop)}` : ""}
                            </button>
                          </li>
                        ))}
                      </ol>
                      <div className="mt-1.5 flex items-center justify-between gap-2">
                        <span className="text-[0.6rem] text-neutral-500">
                          ≈ {formatKm(run.distanceKm)} round trip
                        </span>
                        <label className="flex cursor-pointer items-center gap-1 text-[0.6rem] text-neutral-500">
                          <input
                            type="checkbox"
                            checked={showRoute[run.rider.id] !== false}
                            onChange={(e) =>
                              setShowRoute((prev) => ({ ...prev, [run.rider.id]: e.target.checked }))
                            }
                          />
                          line on map
                        </label>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            {free.length > 0 && (
              <p className="mt-2 text-[0.65rem] text-neutral-500">
                <span className="font-semibold text-neutral-700">Free {dayPhrase}:</span>{" "}
                {free.map((run) => run.rider.full_name || "Rider").join(", ")}
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
