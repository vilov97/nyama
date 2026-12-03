import { useEffect, useRef, useState } from "react";
import type * as LeafletNs from "leaflet";
import { depotIcon, loadLeaflet, pinIcon, useLeafletMap } from "../lib/leaflet";
import { DEPOT } from "../lib/dispatch";
import type { MapStop } from "../lib/riderRuns";

/** Close enough to tell one gate from the next. */
const STOP_ZOOM = 15;
/** The customer this map was opened for. */
const SELECTED_COLOR = "#dc2626";
/** The rider's other stops. */
const OTHER_COLOR = "#737373";

/**
 * The rider's map: every stop the rider holds, numbered as in the list, with
 * the butchery. The pins are the ones the customer or the manager placed on
 * the order; the rider's own position is neither read nor shown.
 *
 * With an order open in the list its pin is red and the map goes to it. With
 * none open the map shows all stops. Tapping a pin opens that order. Later
 * refreshes of the run list move the pins if they changed but leave the view
 * where the rider put it.
 */
export default function RunMap({
  stops,
  selectedId,
  onSelect,
}: {
  stops: MapStop[];
  /** The order open in the list, if any. */
  selectedId: string | null;
  /** A pin was tapped. */
  onSelect?: (id: string) => void;
}) {
  const LRef = useRef<typeof LeafletNs | null>(null);
  const layerRef = useRef<LeafletNs.LayerGroup | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  const selected = stops.find((s) => s.id === selectedId) ?? null;
  const start: [number, number] = selected ? [selected.lat, selected.lng] : [DEPOT.lat, DEPOT.lng];
  const stopsRef = useRef(stops);
  stopsRef.current = stops;

  const fitAll = (L: typeof LeafletNs, map: LeafletNs.Map) => {
    const points: Array<[number, number]> = [
      [DEPOT.lat, DEPOT.lng],
      ...stopsRef.current.map((s) => [s.lat, s.lng] as [number, number]),
    ];
    map.fitBounds(L.latLngBounds(points), { padding: [30, 30], maxZoom: STOP_ZOOM });
  };

  /** Whether the map opened with an order chosen: then it starts on that customer, not on all stops. */
  const openedOn = useRef(selectedId);

  const { containerRef, mapRef } = useLeafletMap(start, STOP_ZOOM, (L, map) => {
    LRef.current = L;
    layerRef.current = L.layerGroup().addTo(map);
    if (openedOn.current === null) fitAll(L, map);
    setReady(true);
  });

  // The hook swallows a failed load; this is the same shared attempt, so it costs nothing extra.
  useEffect(() => {
    let gone = false;
    loadLeaflet().catch(() => {
      if (!gone) setFailed(true);
    });
    return () => {
      gone = true;
    };
  }, []);

  useEffect(() => {
    const L = LRef.current;
    const layer = layerRef.current;
    if (!ready || !L || !layer) return;
    layer.clearLayers();
    L.marker([DEPOT.lat, DEPOT.lng], { icon: depotIcon(L), title: "Butchery" })
      .bindTooltip("Butchery: collect here", { direction: "top" })
      .addTo(layer);
    stops.forEach((stop) => {
      const isSelected = stop.id === selectedId;
      L.marker([stop.lat, stop.lng], {
        icon: pinIcon(L, isSelected ? SELECTED_COLOR : OTHER_COLOR, stop.label, isSelected),
        zIndexOffset: isSelected ? 1000 : 0,
        title: `${stop.label}. ${stop.name}`,
      })
        .bindTooltip(`${stop.label}. ${stop.name}`, { direction: "top" })
        .on("click", () => onSelectRef.current?.(stop.id))
        .addTo(layer);
    });
  }, [ready, stops, selectedId]);

  // Another order was opened in the list while the map is up: go to its pin.
  const shownFor = useRef(selectedId);
  useEffect(() => {
    if (!ready || shownFor.current === selectedId) return;
    shownFor.current = selectedId;
    const stop = stopsRef.current.find((s) => s.id === selectedId);
    if (stop) mapRef.current?.setView([stop.lat, stop.lng], STOP_ZOOM);
  }, [ready, selectedId, mapRef]);

  const showAll = () => {
    const L = LRef.current;
    const map = mapRef.current;
    if (L && map) fitAll(L, map);
  };

  const showCustomer = () => {
    if (selected) mapRef.current?.setView([selected.lat, selected.lng], STOP_ZOOM);
  };

  if (failed) {
    return (
      <p role="alert" className="border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900">
        The map could not be loaded. Check your connection, or use Navigate to open the pin in your maps app.
      </p>
    );
  }

  return (
    <div>
      <div className="border border-neutral-300">
        <div
          ref={containerRef}
          role="application"
          aria-label={selected ? `Map: ${selected.name}` : "Map of your stops"}
          className="h-[320px] w-full bg-neutral-100"
        />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {selected && (
          <button type="button" onClick={showCustomer} disabled={!ready} className={mapBtnCls}>
            {selected.label}. {selected.name}
          </button>
        )}
        <button type="button" onClick={showAll} disabled={!ready} className={mapBtnCls}>
          {stops.length > 1 ? `All ${stops.length} stops` : "Customer and butchery"}
        </button>
      </div>
      <p className="mt-2 text-xs leading-relaxed text-neutral-500">
        The numbers are the ones in your list. {selected ? "Red pin: the order you have open. " : ""}Tap a pin to open
        that order. K: the butchery. The pin is where the order should arrive; your own position is not tracked.
      </p>
    </div>
  );
}

const mapBtnCls =
  "cursor-pointer border border-neutral-300 px-2 py-1 text-[0.7rem] font-bold uppercase tracking-widest text-neutral-600 transition-colors hover:border-neutral-900 hover:text-neutral-900 disabled:cursor-not-allowed disabled:opacity-50";
