import { useEffect, useRef, useState } from "react";
import type * as LeafletNs from "leaflet";
import { depotIcon, pinIcon, useLeafletMap } from "../lib/leaflet";
import { DEPOT } from "../lib/dispatch";

export type Pin = { lat: number; lng: number };

/** Close enough to tell one gate from the next. */
const FOLLOW_ZOOM = 16;

const labelCls = "mb-1 block text-[0.6rem] font-bold uppercase tracking-[0.15em] text-neutral-500";

/**
 * Drop-pin map. The customer taps where the order should arrive, or shares
 * their position once. This is a single static pin: nothing is tracked.
 */
export default function PinMap({
  pin,
  onChange,
  invalid,
  label = "Drop a pin where we should deliver",
  canLocate = true,
  follow = false,
}: {
  pin: Pin | null;
  onChange: (p: Pin) => void;
  invalid: boolean;
  label?: string;
  /** Off when someone else places the pin (a manager editing an order): their own position is not the customer's. */
  canLocate?: boolean;
  /**
   * Zoom in on a pin that was set from outside the map (an address picked from
   * a list), so it can be checked and nudged. A tap on the map never moves the view.
   */
  follow?: boolean;
}) {
  const LRef = useRef<typeof LeafletNs | null>(null);
  const markerRef = useRef<LeafletNs.Marker | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  /** The last position tapped on this map. */
  const tappedRef = useRef<Pin | null>(null);
  const [ready, setReady] = useState(false);
  const [locating, setLocating] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const { containerRef, mapRef } = useLeafletMap([DEPOT.lat, DEPOT.lng], 12, (L, map) => {
    LRef.current = L;
    L.marker([DEPOT.lat, DEPOT.lng], { icon: depotIcon(L), title: "Butchery" })
      .bindTooltip("Butchery", { direction: "top" })
      .addTo(map);
    map.on("click", (e: LeafletNs.LeafletMouseEvent) => {
      setNote(null);
      tappedRef.current = { lat: e.latlng.lat, lng: e.latlng.lng };
      onChangeRef.current({ lat: e.latlng.lat, lng: e.latlng.lng });
    });
    setReady(true);
  });

  useEffect(() => {
    const L = LRef.current;
    const map = mapRef.current;
    if (!ready || !L || !map) return;
    markerRef.current?.remove();
    markerRef.current = null;
    if (!pin) return;
    markerRef.current = L.marker([pin.lat, pin.lng], {
      icon: pinIcon(L, "#171717", "•", true),
      title: "Deliver here",
    }).addTo(map);
    const tapped = tappedRef.current;
    const fromTap = tapped !== null && tapped.lat === pin.lat && tapped.lng === pin.lng;
    if (follow && !fromTap) map.setView([pin.lat, pin.lng], Math.max(map.getZoom(), FOLLOW_ZOOM));
    else if (!map.getBounds().contains([pin.lat, pin.lng])) map.setView([pin.lat, pin.lng], 15);
  }, [pin, ready, mapRef, follow]);

  const locate = () => {
    if (!("geolocation" in navigator)) {
      setNote("This device cannot share a location. Tap the map instead.");
      return;
    }
    setLocating(true);
    setNote(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        onChangeRef.current({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        mapRef.current?.setView([pos.coords.latitude, pos.coords.longitude], 16);
      },
      () => {
        setLocating(false);
        setNote("Could not get your location. Tap the map where we should deliver.");
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  };

  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className={labelCls}>{label}</span>
        <span
          className={`text-[0.6rem] font-bold uppercase tracking-wider ${pin ? "text-green-700" : "text-neutral-400"}`}
        >
          {pin ? "Pin set" : "Tap the map"}
        </span>
      </div>
      <div className={`border ${invalid ? "border-red-500" : "border-neutral-300"}`}>
        <div ref={containerRef} className="h-[260px] w-full bg-neutral-100" />
      </div>
      {canLocate && (
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={locate}
          disabled={locating}
          className="cursor-pointer border border-neutral-900 px-3 py-1.5 text-[0.6rem] font-bold uppercase tracking-widest text-neutral-900 transition-colors hover:bg-neutral-900 hover:text-white disabled:opacity-50"
        >
          {locating ? "Locating…" : "Use my location"}
        </button>
        <p className="text-[0.7rem] text-neutral-500">
          {note ?? "Used once to place the pin. We do not track your location."}
        </p>
      </div>
      )}
    </div>
  );
}
