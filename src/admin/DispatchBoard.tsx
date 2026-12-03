import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type * as LeafletNs from "leaflet";
import { getSupabase } from "../lib/supabase";
import { errorText } from "../lib/errors";
import { AUTO_REFRESH_MS, sameData, useAutoRefresh } from "../lib/autoRefresh";
import UpdatedNote from "../components/UpdatedNote";
import SoundToggle from "../components/SoundToggle";
import { arrivals, playOrderSound, soundAudible } from "../lib/orderSound";
import {
  DEPOT,
  capacityLabel,
  capacityState,
  dispatchDays,
  formatKm,
  matchesSearch,
  pinColor,
  planningDay,
  routeDistanceKm,
  runSheetText,
  sequenceStops,
} from "../lib/dispatch";
import { depotIcon, pinIcon, useLeafletMap, withAlpha } from "../lib/leaflet";
import { dueLabel, shopDate, shopTime, type DueTone } from "../lib/checkout";
import { editSavedText, type OrderEditResult } from "../lib/orderEdit";
import OrderEditDialog from "./manager/OrderEditDialog";
import { noticeCls } from "./manager/ui";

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
  kitchen_note: string | null;
  delivery_fee_ksh: number;
  kitchen_return_reason: string | null;
  pay_method?: string | null;
  /** An M-Pesa code the rider sent, waiting for the manager's answer. */
  pay_claim_ref?: string | null;
  pay_claim_rejected_at?: string | null;
};

/** Ready-made reasons for sending an order back, one tap each. */
const RETURN_REASONS = ["Item missing", "Wrong item", "Not packed properly", "Gone cold"];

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

/** Where the money stands, for the line under the customer's name. */
function payWords(o: Pick<DeliveryOrder, "is_paid" | "pay_method" | "pay_claim_ref" | "pay_claim_rejected_at">): string {
  if (o.is_paid) return o.pay_method === "mpesa" ? "paid by M-Pesa" : o.pay_method === "cash" ? "paid in cash" : "paid";
  if (o.pay_claim_ref) {
    return o.pay_claim_rejected_at
      ? `to collect (M-Pesa code ${o.pay_claim_ref} was not found)`
      : `to collect (M-Pesa code ${o.pay_claim_ref} is waiting to be checked)`;
  }
  return "to collect";
}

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

/** Sent back by a manager and not yet finished again by the kitchen. */
const isSentBack = (o: Pick<DeliveryOrder, "cook_status" | "kitchen_return_reason">) =>
  !!o.kitchen_return_reason && (o.cook_status === "accepted" || o.cook_status === "preparing");

/** Orders that still need (or already have) a rider — delivered/cancelled are history. */
const LIVE_STATUSES = ["pending", "accepted", "preparing", "ready", "assigned", "picked_up"];

const kickerCls = "text-[0.7rem] font-bold uppercase tracking-[0.15em] text-neutral-500";

/**
 * Dispatch: the manager hands the day's deliveries to riders.
 *
 * Two ways to assign, both one step: tap a customer's pin and tap a rider, or
 * pick the rider straight from the customers list. The day switch lets
 * tomorrow's booked orders be planned today, and "Riders going out" is the
 * resulting list of who delivers what.
 *
 * The search box narrows both lists by customer (name, phone, address) or by
 * rider. An open customer can also be edited, moved to another rider, or sent
 * back to the kitchen.
 */
export default function DispatchBoard({ canTakePayment = false }: { canTakePayment?: boolean }) {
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
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [returning, setReturning] = useState(false);
  const [returnReason, setReturnReason] = useState("");

  const layerRef = useRef<LeafletNs.LayerGroup | null>(null);
  const LRef = useRef<typeof LeafletNs | null>(null);

  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  /** The last background check got no answer: what is on screen may be old. */
  const [stale, setStale] = useState(false);
  /** Only the newest request may change the board; an older answer arriving late is dropped. */
  const requestNo = useRef(0);
  /** The message on screen is about a failed load, so the next good load may remove it. */
  const loadFailed = useRef(false);
  /** The orders on the board at the last look, to tell a new one from one already there. */
  const seen = useRef<Set<string> | null>(null);

  // `quiet` is the background check: no "Refreshing…", no passing network
  // error on screen, and nothing redrawn when the answer is what is already shown.
  const load = useCallback(async (quiet = false) => {
    const mine = ++requestNo.current;
    if (!quiet) {
      setLoading(true);
      setError(null);
      loadFailed.current = false;
    }
    try {
      const sb = getSupabase();
      const [ordersRes, routesRes, staffRes, assignRes] = await Promise.all([
        sb
          .from("orders")
          .select(
            "id, customer_id, status, total_ksh, is_paid, drop_note, drop_lat, drop_lng, route_id, receiver, receiver_phone, cook_status, delivery_status, created_at, drop_address, due_from, due_by, kitchen_note, delivery_fee_ksh, kitchen_return_reason, pay_method, pay_claim_ref, pay_claim_rejected_at"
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
      if (mine !== requestNo.current) return;

      const nextOrders = (ordersRes.data as DeliveryOrder[]) ?? [];
      const nextRoutes = (routesRes.data as Route[]) ?? [];
      const nextStaff = (staffRes.data as Staff[]) ?? [];
      const nextAssignments = (assignRes.data as Assignment[]) ?? [];
      setOrders((prev) => (sameData(prev, nextOrders) ? prev : nextOrders));
      // A sound for a delivery that was not on the board a moment ago.
      if (arrivals(seen, nextOrders.map((o) => o.id)) > 0) playOrderSound();
      setRoutes((prev) => (sameData(prev, nextRoutes) ? prev : nextRoutes));
      setStaff((prev) => (sameData(prev, nextStaff) ? prev : nextStaff));
      setAssignments((prev) => (sameData(prev, nextAssignments) ? prev : nextAssignments));
      setUpdatedAt(new Date());
      setStale(false);
      if (loadFailed.current) {
        loadFailed.current = false;
        setError(null);
      }

      const customerIds = [...new Set(nextOrders.map((o) => o.customer_id))];
      if (customerIds.length > 0) {
        const { data: profs } = await sb
          .from("profiles")
          .select("id, full_name, phone, drop_address")
          .in("id", customerIds);
        if (mine !== requestNo.current) return;
        const map: Record<string, CustomerProfile> = {};
        ((profs as CustomerProfile[]) ?? []).forEach((p) => {
          map[p.id] = p;
        });
        setProfiles((prev) => (sameData(prev, map) ? prev : map));
      }
    } catch (e) {
      if (mine !== requestNo.current) return;
      if (quiet) {
        setStale(true);
      } else {
        loadFailed.current = true;
        setError(errorText(e, "Could not load the dispatch board."));
      }
    } finally {
      if (!quiet) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // New deliveries, and what the kitchen and the riders do, appear by
  // themselves. Not while an order is being edited or sent back: the manager
  // is typing, and the board must not move under them.
  // With the sound on, also while the tab is in the background.
  useAutoRefresh(() => load(true), loading || busy || editingId !== null || returning, AUTO_REFRESH_MS, soundAudible);

  const now = new Date();
  const today = shopDate(now);

  // Today and tomorrow are always there; later days appear once they have orders.
  const days = useMemo(() => dispatchDays(orders.map((o) => o.due_from), new Date()), [orders]);
  const day = pickedDay && days.some((d) => d.date === pickedDay) ? pickedDay : today;
  const dayName = days.find((d) => d.date === day)?.label ?? "Today";
  /** "today", "tomorrow" or "on Thu 3 Dec", for use inside a sentence. */
  const dayPhrase =
    dayName === "Today" ? "today" : dayName === "Tomorrow" ? "tomorrow" : `on ${dayName}`;

  /** Every live delivery, whatever its day: the search looks across days. */
  const allRows: OrderRow[] = useMemo(
    () =>
      orders.map((o) => {
        const route = routes.find((r) => r.id === o.route_id) ?? null;
        const assignment = assignments.find((a) => a.order_id === o.id) ?? null;
        const rider = staff.find((s) => s.id === assignment?.rider_id) ?? null;
        const coord =
          o.drop_lat != null && o.drop_lng != null ? { lat: o.drop_lat, lng: o.drop_lng } : null;
        return { ...o, route, assignment, rider, coord };
      }),
    [orders, routes, assignments, staff]
  );

  const rows: OrderRow[] = useMemo(
    () => allRows.filter((o) => planningDay(o.due_from, today) === day),
    [allRows, day, today]
  );

  const customerName = (row: OrderRow) =>
    row.receiver || profiles[row.customer_id]?.full_name || `Order ${row.id.slice(0, 6)}`;
  const customerAddress = (row: OrderRow) =>
    row.drop_address || profiles[row.customer_id]?.drop_address || null;

  const searching = query.trim() !== "";
  /** A delivery answers the search by its customer or by the rider carrying it. */
  const rowMatches = (row: OrderRow) =>
    matchesSearch(query, [
      customerName(row),
      profiles[row.customer_id]?.full_name,
      row.receiver_phone,
      profiles[row.customer_id]?.phone,
      customerAddress(row),
      row.drop_note,
      row.rider?.full_name,
      row.rider?.phone,
    ]);
  const riderMatches = (rider: Staff) => matchesSearch(query, [rider.full_name, rider.phone]);

  const unassigned = rows.filter((r) => !r.rider);
  const listed = (onlyUnassigned ? unassigned : rows).filter(rowMatches);
  const selected = rows.find((r) => r.id === selectedId) ?? null;
  const editing = allRows.find((r) => r.id === editingId) ?? null;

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
  // While searching: a rider's run shows when the rider or one of the stops matches.
  const goingShown = searching
    ? going.filter((run) => riderMatches(run.rider) || run.stops.some(rowMatches))
    : going;
  const freeShown = searching ? free.filter((run) => riderMatches(run.rider)) : free;
  /** Matches on the days that are not on screen, so a search never looks empty by mistake. */
  const otherDayHits = searching
    ? days
        .filter((d) => d.date !== day)
        .map((d) => ({
          ...d,
          hits: allRows.filter((r) => planningDay(r.due_from, today) === d.date && rowMatches(r)).length,
        }))
        .filter((d) => d.hits > 0)
    : [];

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
    // While searching, the pins that answer the search stand out.
    if (searching) rows.filter(rowMatches).forEach((r) => focused.add(r.id));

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
        openCustomer(row.id);
        if (!row.coord) return;
        mapRef.current?.panTo([row.coord.lat, row.coord.lng]);
      });
      marker.addTo(layer);
    });
    // rowMatches is rebuilt each render; query and profiles are what it depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapReady, rows, riderRuns, selectedId, focusRider, showRoute, mapRef, query, profiles]);

  /** Open a customer's sheet; the send-back form never carries over from another customer. */
  const openCustomer = (id: string | null) => {
    setSelectedId(id);
    setReturning(false);
    setReturnReason("");
  };

  const assign = async (orderRow: OrderRow, riderId: string | null) => {
    if (riderId === (orderRow.rider?.id ?? null) && !(riderId === null && orderRow.assignment)) return;
    setBusy(true);
    setError(null);
    setNotice(null);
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
      openCustomer(null);
      await load();
    } catch (e) {
      setError(errorText(e, "Could not update the run."));
    } finally {
      setBusy(false);
    }
  };

  /** Send a finished order back to the kitchen with the reason the cooks will read. */
  const returnToKitchen = async (orderRow: OrderRow) => {
    const reason = returnReason.trim();
    if (reason.length < 3) {
      setError("Say what the kitchen needs to fix.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const { data, error: rpcErr } = await getSupabase().rpc("order_return_to_kitchen", {
        p_order: orderRow.id,
        p_reason: reason,
      });
      if (rpcErr) throw rpcErr;
      const res = data as { was_picked_up: boolean; rider_kept: boolean };
      const riderName = orderRow.rider?.full_name || "The rider";
      setNotice(
        `${customerName(orderRow)}'s order is back with the kitchen: "${reason}".` +
          (res.was_picked_up
            ? ` ${riderName} had already picked it up and has to bring it back.`
            : res.rider_kept
              ? ` ${riderName} keeps the delivery and goes once it is ready again.`
              : "")
      );
      openCustomer(null);
      await load();
    } catch (e) {
      setError(errorText(e, "Could not send the order back to the kitchen."));
    } finally {
      setBusy(false);
    }
  };

  /**
   * The customer paid the till by M-Pesa while the order is still on its way
   * (the rider may have no signal to send the code). Manager and admin only;
   * the database refuses a code that is already on another order.
   */
  const recordMpesa = async (orderRow: OrderRow) => {
    const typed = window.prompt(
      `M-Pesa code on the till for ${customerName(orderRow)}, KSh ${orderRow.total_ksh.toLocaleString()}`,
      orderRow.pay_claim_ref ?? ""
    );
    if (typed === null) return; // cancelled
    const code = typed.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
    if (code.length !== 10) {
      setError("An M-Pesa code is 10 letters and numbers, like SGR7XY12AB. Nothing was recorded.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const { error: rpcErr } = await getSupabase().rpc("order_set_paid", {
        p_order: orderRow.id,
        p_paid: true,
        p_method: "mpesa",
        p_ref: code,
      });
      if (rpcErr) throw rpcErr;
      setNotice(
        `${customerName(orderRow)}'s order is recorded as paid by M-Pesa, code ${code}.` +
          (orderRow.rider ? ` ${orderRow.rider.full_name || "The rider"} can hand it over.` : "")
      );
      await load();
    } catch (e) {
      setError(errorText(e, "Could not record the payment."));
    } finally {
      setBusy(false);
    }
  };

  const onEdited = async (name: string, result: OrderEditResult) => {
    setEditingId(null);
    setError(null);
    setNotice(editSavedText(name, result));
    await load();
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
    openCustomer(null);
    setFocusRider(null);
    setCopyState("idle");
  };

  const riderLoad = (riderId: string) => rows.filter((r) => r.rider?.id === riderId).length;

  return (
    <div className="mb-6 border border-neutral-200 bg-white">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-neutral-200 px-4 py-3">
        <div>
          <p className="text-[0.7rem] font-bold uppercase tracking-[0.15em] text-neutral-500">
            Dispatch · {dayName}
          </p>
          <h2 className="text-lg font-light tracking-tighter text-neutral-900">
            Give deliveries to riders
          </h2>
          <p className="mt-0.5 text-[0.7rem] text-neutral-500">
            Tap a customer&apos;s pin, or use the customers list, and choose a rider. Open a
            customer to edit the order, move it to another rider or send it back to the kitchen.
            Pins show where to deliver. No live tracking.
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <UpdatedNote at={updatedAt} stale={stale} />
            <SoundToggle />
          </div>
        </div>
        <button
          onClick={() => void load()}
          disabled={loading || busy}
          className="cursor-pointer border border-neutral-900 bg-white px-3 py-1.5 text-[0.7rem] font-bold uppercase tracking-widest text-neutral-900 transition-colors hover:bg-neutral-900 hover:text-white disabled:opacity-50"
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
              className={`flex shrink-0 cursor-pointer items-center gap-2 px-4 py-2.5 text-xs font-bold uppercase tracking-widest transition-colors ${
                active ? "bg-neutral-900 text-white" : "bg-white text-neutral-600 hover:text-neutral-900"
              }`}
            >
              {d.label}
              <span
                className={`px-1.5 py-0.5 font-mono tabular-nums ${
                  active ? "bg-[#ffe500] text-neutral-900" : "bg-neutral-100 text-neutral-600"
                }`}
              >
                {d.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* ---------------- Search ---------------- */}
      <div className="border-b border-neutral-200 px-4 py-2.5">
        <div className="flex items-center gap-2">
          <input
            type="search"
            aria-label="Search customers and riders"
            placeholder="Search a customer, phone, address or rider"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 outline-none transition-colors focus:border-neutral-900"
          />
          {searching && (
            <button
              type="button"
              onClick={() => setQuery("")}
              className="shrink-0 cursor-pointer border border-neutral-300 px-2.5 py-2 text-[0.7rem] font-bold uppercase tracking-widest text-neutral-600 hover:border-neutral-900 hover:text-neutral-900"
            >
              Clear
            </button>
          )}
        </div>
        {searching && (
          <p role="status" className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.7rem] text-neutral-600">
            <span>
              {listed.length === 0
                ? `Nothing ${dayPhrase} matches “${query.trim()}”.`
                : `${listed.length} of ${rows.length} ${rows.length === 1 ? "delivery" : "deliveries"} ${dayPhrase} match.`}
            </span>
            {otherDayHits.map((d) => (
              <button
                key={d.date}
                type="button"
                onClick={() => pickDay(d.date)}
                className="cursor-pointer border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[0.7rem] font-bold uppercase tracking-wider text-amber-900 hover:border-amber-500"
              >
                {d.label}: {d.hits} more
              </button>
            ))}
          </p>
        )}
      </div>

      {error && (
        <div role="alert" className="mx-4 mt-3 border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>
      )}
      {notice && (
        <div role="status" className={`${noticeCls} mx-4 mb-0 mt-3 flex items-start justify-between gap-3`}>
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="Dismiss"
            className="shrink-0 cursor-pointer font-bold text-green-900"
          >
            ×
          </button>
        </div>
      )}

      <div className="grid gap-0 lg:grid-cols-[1fr_340px]">
        {/* ---------------- Map ---------------- */}
        <div className="relative min-h-[420px] border-b border-neutral-200 lg:border-b-0 lg:border-r">
          <div ref={containerRef} className="h-[420px] w-full bg-neutral-100 lg:h-[680px]" />
          <div className="pointer-events-none absolute right-3 top-3 z-[500] max-h-[45%] overflow-auto border border-neutral-200 bg-white/95 px-2.5 py-2 shadow-sm">
            <p className={`mb-1.5 ${kickerCls}`}>Directions</p>
            {routes.length === 0 ? (
              <p className="text-xs text-neutral-500">No routes defined.</p>
            ) : (
              routes.map((r) => {
                const count = rows.filter((row) => row.route?.id === r.id).length;
                return (
                  <p key={r.id} className="flex items-center gap-1.5 text-xs text-neutral-700">
                    <span
                      className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ background: pinColor(r.color) }}
                    />
                    <span className="truncate">{r.name}</span>
                    <span className="ml-auto pl-2 font-mono text-[0.7rem] text-neutral-500">{count}</span>
                  </p>
                );
              })
            )}
            <p className="mt-1.5 flex items-center gap-1.5 border-t border-neutral-200 pt-1.5 text-[0.7rem] text-neutral-500">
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
                    {isSentBack(selected) ? "Sent back to the kitchen" : COOK_LABEL[selected.cook_status] ?? selected.cook_status}
                    {" · "}
                    KSh {selected.total_ksh.toLocaleString()} {payWords(selected)}
                    {(selected.receiver_phone || profiles[selected.customer_id]?.phone) &&
                      ` · ${selected.receiver_phone || profiles[selected.customer_id]?.phone}`}
                    {!selected.coord && " · no pin on the map"}
                  </p>
                  {isSentBack(selected) && (
                    <p className="mt-0.5 text-[0.7rem] font-semibold text-amber-800">
                      Kitchen was asked to fix: {selected.kitchen_return_reason}
                    </p>
                  )}
                </div>
                <button
                  onClick={() => openCustomer(null)}
                  className="shrink-0 cursor-pointer border border-neutral-300 px-2 py-1 text-[0.7rem] font-bold uppercase tracking-widest text-neutral-500 hover:border-neutral-900 hover:text-neutral-900"
                >
                  Close
                </button>
              </div>

              {/* ---------------- Order actions ---------------- */}
              <div className="mt-3 flex flex-wrap gap-1.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setEditingId(selected.id)}
                  className="cursor-pointer border border-neutral-900 bg-white px-3 py-2 text-xs font-bold uppercase tracking-widest text-neutral-900 transition-colors hover:bg-neutral-900 hover:text-white disabled:opacity-50"
                >
                  Edit order
                </button>
                {selected.cook_status === "ready" && (
                  <button
                    type="button"
                    disabled={busy}
                    aria-expanded={returning}
                    onClick={() => {
                      setReturning((v) => !v);
                      setError(null);
                    }}
                    className={`cursor-pointer border px-3 py-2 text-xs font-bold uppercase tracking-widest transition-colors disabled:opacity-50 ${
                      returning
                        ? "border-amber-600 bg-amber-100 text-amber-900"
                        : "border-amber-300 bg-amber-50 text-amber-900 hover:border-amber-600"
                    }`}
                  >
                    Return to kitchen
                  </button>
                )}
                {canTakePayment && !selected.is_paid && selected.total_ksh > 0 && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void recordMpesa(selected)}
                    className="cursor-pointer border border-neutral-300 bg-white px-3 py-2 text-xs font-bold uppercase tracking-widest text-neutral-900 transition-colors hover:border-neutral-900 disabled:opacity-50"
                  >
                    Paid by M-Pesa
                  </button>
                )}
              </div>
              {selected.cook_status !== "ready" && (
                <p className="mt-1.5 text-xs text-neutral-500">
                  {isSentBack(selected)
                    ? "The kitchen is redoing this order."
                    : "Still with the kitchen: it can be returned once the kitchen marks it ready."}
                </p>
              )}

              {returning && selected.cook_status === "ready" && (
                <div className="mt-2 border border-amber-200 bg-amber-50 p-2.5">
                  <label htmlFor="dispatch-return-reason" className="block text-xs font-semibold text-amber-900">
                    What should the kitchen fix? The cooks see this on the order.
                  </label>
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {RETURN_REASONS.map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setReturnReason(r)}
                        className="cursor-pointer border border-amber-300 bg-white px-2 py-1 text-xs text-amber-900 hover:border-amber-600"
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    <input
                      id="dispatch-return-reason"
                      value={returnReason}
                      maxLength={200}
                      onChange={(e) => setReturnReason(e.target.value)}
                      placeholder="For example: ribs missing from the pack"
                      className="min-w-0 flex-1 border border-amber-300 bg-white px-2 py-1.5 text-xs text-neutral-900 outline-none focus:border-amber-700"
                    />
                    <button
                      type="button"
                      disabled={busy || returnReason.trim().length < 3}
                      onClick={() => void returnToKitchen(selected)}
                      className="cursor-pointer border border-neutral-900 bg-neutral-900 px-3 py-1.5 text-xs font-bold uppercase tracking-widest text-white transition-colors hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {busy ? "Sending…" : "Send back"}
                    </button>
                  </div>
                  <p className="mt-1.5 text-xs text-amber-900">
                    {selected.assignment?.status === "picked_up"
                      ? `${selected.rider?.full_name || "The rider"} has already picked this up and will have to bring it back.`
                      : selected.rider
                        ? `${selected.rider.full_name || "The rider"} keeps the delivery.`
                        : "It comes back to this list when the kitchen marks it ready again."}
                  </p>
                </div>
              )}

              <p className={`mt-3 ${kickerCls}`}>
                {selected.rider ? "Move to another rider" : "Give to a rider"}
              </p>
              {staff.length === 0 ? (
                <p className="mt-1.5 text-[0.7rem] text-neutral-500">
                  No active riders. Register a rider under Staff first.
                </p>
              ) : (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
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
                          className={`font-mono text-[0.7rem] font-normal ${
                            over ? "text-red-600" : isCurrent ? "text-[#ffe500]" : "text-neutral-500"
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
                      className="cursor-pointer border border-red-200 bg-red-50 px-3 py-2 text-xs font-bold uppercase tracking-widest text-red-700 transition-colors hover:bg-red-100 disabled:opacity-50"
                    >
                      Remove this order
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
                Customers · {dayName} · {searching ? `${listed.length} of ${rows.length}` : rows.length}
              </p>
              <button
                type="button"
                aria-pressed={onlyUnassigned}
                onClick={() => setOnlyUnassigned((v) => !v)}
                className={`cursor-pointer border px-2 py-1 text-[0.7rem] font-bold uppercase tracking-[0.15em] transition-colors ${
                  onlyUnassigned
                    ? "border-neutral-900 bg-neutral-900 text-white"
                    : unassigned.length > 0
                      ? "border-amber-300 bg-amber-50 text-amber-800 hover:border-amber-500"
                      : "border-neutral-200 text-neutral-500"
                }`}
              >
                Unassigned · {unassigned.length}
              </button>
            </div>

            {rows.length === 0 ? (
              <p className="mt-2 text-[0.7rem] text-neutral-500">
                {loading ? "Loading…" : `No deliveries booked ${dayPhrase === "today" || dayPhrase === "tomorrow" ? "for " : ""}${dayPhrase}.`}
              </p>
            ) : listed.length === 0 ? (
              <p className="mt-2 text-[0.7rem] text-neutral-500">
                {searching
                  ? `No customer or rider ${dayPhrase} matches “${query.trim()}”.`
                  : `Every delivery ${dayPhrase} has a rider.`}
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
                          openCustomer(row.id);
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
                          <span className="block truncate text-[0.7rem] text-neutral-500">
                            {customerAddress(row) || (row.coord ? "Pinned on the map" : "No address, no pin")}
                          </span>
                          <span className={`block truncate text-[0.7rem] ${DUE_CLS[due.tone]}`}>{due.text}</span>
                        </span>
                        <span
                          className={`shrink-0 text-[0.7rem] font-bold uppercase tracking-wider ${
                            isSentBack(row)
                              ? "text-amber-700"
                              : row.cook_status === "ready" || row.cook_status === "done"
                                ? "text-green-700"
                                : "text-neutral-500"
                          }`}
                        >
                          {isSentBack(row) ? "Sent back" : COOK_LABEL[row.cook_status] ?? row.cook_status}
                        </span>
                      </button>
                      <div className="mt-1.5 flex items-center gap-1.5">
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
                        <button
                          type="button"
                          disabled={busy}
                          aria-label={`Edit order for ${customerName(row)}`}
                          onClick={() => setEditingId(row.id)}
                          className="shrink-0 cursor-pointer border border-neutral-300 px-2.5 py-1.5 text-[0.7rem] font-bold uppercase tracking-widest text-neutral-700 transition-colors hover:border-neutral-900 hover:text-neutral-900 disabled:opacity-50"
                        >
                          Edit
                        </button>
                      </div>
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
                Riders going out · {dayName} · {searching ? `${goingShown.length} of ${going.length}` : going.length}
              </p>
              <button
                type="button"
                onClick={() => void copySheet()}
                disabled={going.length === 0}
                className="cursor-pointer border border-neutral-300 px-2 py-1 text-[0.7rem] font-bold uppercase tracking-[0.15em] text-neutral-600 transition-colors hover:border-neutral-900 hover:text-neutral-900 disabled:cursor-not-allowed disabled:opacity-40"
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
                className="mb-2 w-full border border-neutral-300 bg-neutral-50 p-2 font-mono text-xs text-neutral-800"
              />
            )}

            {staff.length === 0 ? (
              <p className="text-[0.7rem] text-neutral-500">
                No active riders. Register a rider under Staff.
              </p>
            ) : going.length === 0 ? (
              <p className="text-[0.7rem] text-neutral-500">
                No rider has a delivery {dayPhrase} yet.
              </p>
            ) : goingShown.length === 0 ? (
              <p className="text-[0.7rem] text-neutral-500">
                No rider going out {dayPhrase} matches “{query.trim()}”.
              </p>
            ) : (
              <ul className="space-y-2">
                {goingShown.map((run) => {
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
                            <span className="block text-[0.7rem] text-neutral-500">{run.rider.phone}</span>
                          )}
                        </span>
                        <span
                          className={`shrink-0 font-mono text-[0.7rem] ${
                            run.cap === "over"
                              ? "text-red-600"
                              : run.cap === "near"
                                ? "text-amber-600"
                                : "text-neutral-500"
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
                          <li
                            key={stop.id}
                            className={`flex gap-2 text-xs ${
                              searching && !riderMatches(run.rider) && !rowMatches(stop)
                                ? "text-neutral-500"
                                : "text-neutral-700"
                            }`}
                          >
                            <span className="w-3 shrink-0 text-right font-mono text-neutral-500">{i + 1}</span>
                            <button
                              onClick={() => {
                                openCustomer(stop.id);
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
                        <span className="text-[0.7rem] text-neutral-500">
                          ≈ {formatKm(run.distanceKm)} round trip
                        </span>
                        <label className="flex cursor-pointer items-center gap-1 text-[0.7rem] text-neutral-500">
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

            {freeShown.length > 0 && (
              <p className="mt-2 text-xs text-neutral-500">
                <span className="font-semibold text-neutral-700">Free {dayPhrase}:</span>{" "}
                {freeShown.map((run) => run.rider.full_name || "Rider").join(", ")}
              </p>
            )}
          </div>
        </div>
      </div>

      {editing && (
        <OrderEditDialog
          key={editing.id}
          order={editing}
          customerId={editing.customer_id}
          name={customerName(editing)}
          onClose={() => setEditingId(null)}
          onSaved={(result) => void onEdited(customerName(editing), result)}
        />
      )}
    </div>
  );
}
