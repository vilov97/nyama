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
 * The rider's map: where one customer is, with the butchery and the rider's
 * other stops around it. The pins are the ones the customer or the manager
 * placed on the order; the rider's own position is neither read nor shown.
 *
 * The map opens on the chosen customer. Later refreshes of the run list move
 * the pins if they changed but leave the view where the rider put it.
 */
export default function RunMap({ stops, selectedId }: { stops: MapStop[]; selectedId: string }) {
  const LRef = useRef<typeof LeafletNs | null>(null);
  const layerRef = useRef<LeafletNs.LayerGroup | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  const selected = stops.find((s) => s.id === selectedId) ?? null;
  const start: [number, number] = selected ? [selected.lat, selected.lng] : [DEPOT.lat, DEPOT.lng];

  const { containerRef, mapRef } = useLeafletMap(start, STOP_ZOOM, (L, map) => {
    LRef.current = L;
    layerRef.current = L.layerGroup().addTo(map);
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
        .addTo(layer);
    });
  }, [ready, stops, selectedId]);

  const showAll = () => {
    const L = LRef.current;
    const map = mapRef.current;
    if (!L || !map) return;
    const points: Array<[number, number]> = [[DEPOT.lat, DEPOT.lng], ...stops.map((s) => [s.lat, s.lng] as [number, number])];
    map.fitBounds(L.latLngBounds(points), { padding: [30, 30], maxZoom: STOP_ZOOM });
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
          aria-label={selected ? `Map: ${selected.name}` : "Map"}
          className="h-[260px] w-full bg-neutral-100"
        />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" onClick={showCustomer} disabled={!ready} className={mapBtnCls}>
          This customer
        </button>
        <button type="button" onClick={showAll} disabled={!ready} className={mapBtnCls}>
          {stops.length > 1 ? `All ${stops.length} stops` : "Customer and butchery"}
        </button>
      </div>
      <p className="mt-2 text-[0.65rem] leading-relaxed text-neutral-500">
        Red pin: this customer. {stops.length > 1 ? "Grey pins: your other stops. " : ""}K: the butchery. The
        pin is where the order should arrive; your own position is not tracked.
      </p>
    </div>
  );
}

const mapBtnCls =
  "cursor-pointer border border-neutral-300 px-2 py-1 text-[0.6rem] font-bold uppercase tracking-widest text-neutral-600 transition-colors hover:border-neutral-900 hover:text-neutral-900 disabled:cursor-not-allowed disabled:opacity-50";
