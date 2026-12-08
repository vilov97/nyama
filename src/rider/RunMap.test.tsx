// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type * as LeafletNs from "leaflet";
import type { MapStop } from "../lib/riderRuns";

/**
 * The rider's map against a stand-in for Leaflet that records what it was
 * asked to draw. The real library is loaded from /vendor/ on our own site in the browser.
 */
type Marker = { at: [number, number]; title: string; z: number; tooltip: string; click?: () => void; icon: { html: HTMLElement; iconSize: [number, number] } };

const drawn = {
  center: null as [number, number] | null,
  zoom: 0,
  markers: [] as Marker[],
  cleared: 0,
  views: [] as Array<{ at: [number, number]; zoom: number }>,
  fits: [] as Array<Array<[number, number]>>,
  removed: 0,
};

const fakeLeaflet = () => {
  const layer = {
    addTo: () => layer,
    clearLayers: () => {
      drawn.cleared += 1;
      drawn.markers = [];
    },
  };
  const map = {
    remove: () => {
      drawn.removed += 1;
    },
    setView: (at: [number, number], zoom: number) => drawn.views.push({ at, zoom }),
    fitBounds: (points: Array<[number, number]>) => drawn.fits.push(points),
  };
  return {
    map: (_el: HTMLElement, o: { center: [number, number]; zoom: number }) => {
      drawn.center = o.center;
      drawn.zoom = o.zoom;
      return map;
    },
    tileLayer: () => ({ addTo: () => undefined }),
    layerGroup: () => layer,
    divIcon: (o: unknown) => o,
    latLngBounds: (points: Array<[number, number]>) => points,
    marker: (at: [number, number], o: { title: string; zIndexOffset?: number; icon: Marker["icon"] }) => {
      const m: Marker = { at, title: o.title, z: o.zIndexOffset ?? 0, tooltip: "", icon: o.icon };
      const api = {
        bindTooltip: (text: string) => {
          m.tooltip = text;
          return api;
        },
        on: (what: string, fn: () => void) => {
          if (what === "click") m.click = fn;
          return api;
        },
        addTo: () => {
          drawn.markers.push(m);
          return api;
        },
      };
      return api;
    },
  } as unknown as typeof LeafletNs;
};

import RunMap from "./RunMap";

const STOPS: MapStop[] = [
  { id: "d-1", label: "1", name: "Wanjiru", lat: -1.288, lng: 36.8295 },
  { id: "d-3", label: "3", name: "Otieno", lat: -1.3, lng: 36.8 },
];
const DEPOT_AT: [number, number] = [-1.2921, 36.8219];
const pins = () => drawn.markers.filter((m) => m.title !== "Butchery");

beforeEach(() => {
  Object.assign(drawn, { center: null, zoom: 0, markers: [], cleared: 0, views: [], fits: [], removed: 0 });
  window.L = fakeLeaflet();
});

afterEach(() => {
  cleanup();
  (window as { L?: unknown }).L = undefined;
  vi.restoreAllMocks();
});

describe("the rider's map", () => {
  it("opens on the chosen customer, close in", async () => {
    render(<RunMap stops={STOPS} selectedId="d-3" />);
    await waitFor(() => expect(drawn.markers.length).toBe(3));
    expect(drawn.center).toEqual([-1.3, 36.8]);
    expect(drawn.zoom).toBe(15);
    expect(screen.getByRole("application", { name: "Map: Otieno" })).toBeTruthy();
  });

  it("draws the chosen customer as a larger red pin on top, the other stops grey, and the butchery", async () => {
    render(<RunMap stops={STOPS} selectedId="d-3" />);
    await waitFor(() => expect(drawn.markers.length).toBe(3));
    const [first, chosen] = pins();
    expect(chosen.at).toEqual([-1.3, 36.8]);
    expect(chosen.tooltip).toBe("3. Otieno");
    expect(chosen.icon.html.style.background).toBe("rgb(220, 38, 38)");
    expect(chosen.icon.html.textContent).toBe("3");
    expect(chosen.icon.iconSize).toEqual([34, 34]);
    expect(chosen.z).toBe(1000);
    expect(first.tooltip).toBe("1. Wanjiru");
    expect(first.icon.html.style.background).toBe("rgb(115, 115, 115)");
    expect(first.icon.iconSize).toEqual([28, 28]);
    expect(first.z).toBe(0);
    const depot = drawn.markers.find((m) => m.title === "Butchery");
    expect(depot?.at).toEqual(DEPOT_AT);
    expect(depot?.tooltip).toBe("Butchery: collect here");
  });

  it("zooms out to every stop and the butchery, and back to the customer", async () => {
    render(<RunMap stops={STOPS} selectedId="d-1" />);
    await waitFor(() => expect(drawn.markers.length).toBe(3));
    fireEvent.click(screen.getByRole("button", { name: "All 2 stops" }));
    expect(drawn.fits).toEqual([[DEPOT_AT, [-1.288, 36.8295], [-1.3, 36.8]]]);
    fireEvent.click(screen.getByRole("button", { name: "1. Wanjiru" }));
    expect(drawn.views).toEqual([{ at: [-1.288, 36.8295], zoom: 15 }]);
  });

  it("with one stop, offers the customer and the butchery together", async () => {
    render(<RunMap stops={[STOPS[0]]} selectedId="d-1" />);
    await waitFor(() => expect(drawn.markers.length).toBe(2));
    fireEvent.click(screen.getByRole("button", { name: "Customer and butchery" }));
    expect(drawn.fits).toEqual([[DEPOT_AT, [-1.288, 36.8295]]]);
    expect(screen.queryByText(/Grey pins/)).toBeNull();
  });

  it("redraws the pins when the stops change, without moving the view", async () => {
    const { rerender } = render(<RunMap stops={STOPS} selectedId="d-1" />);
    await waitFor(() => expect(drawn.markers.length).toBe(3));
    rerender(<RunMap stops={[STOPS[0]]} selectedId="d-1" />);
    await waitFor(() => expect(drawn.markers.length).toBe(2));
    expect(drawn.views).toEqual([]);
    expect(drawn.fits).toEqual([]);
    expect(drawn.removed).toBe(0);
  });

  it("with no order open, shows every stop and the butchery, all pins grey", async () => {
    render(<RunMap stops={STOPS} selectedId={null} />);
    await waitFor(() => expect(drawn.markers.length).toBe(3));
    expect(drawn.center).toEqual(DEPOT_AT);
    expect(drawn.fits).toEqual([[DEPOT_AT, [-1.288, 36.8295], [-1.3, 36.8]]]);
    expect(pins().map((m) => m.icon.html.style.background)).toEqual(["rgb(115, 115, 115)", "rgb(115, 115, 115)"]);
    expect(screen.getByRole("application", { name: "Map of your stops" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Wanjiru|Otieno/ })).toBeNull();
  });

  it("tells the page which order a tapped pin belongs to", async () => {
    const chosen: string[] = [];
    render(<RunMap stops={STOPS} selectedId={null} onSelect={(id) => chosen.push(id)} />);
    await waitFor(() => expect(drawn.markers.length).toBe(3));
    pins()[1].click?.();
    expect(chosen).toEqual(["d-3"]);
    expect(drawn.markers.find((m) => m.title === "Butchery")?.click).toBeUndefined();
  });

  it("goes to the pin of an order opened in the list while the map is up", async () => {
    const { rerender } = render(<RunMap stops={STOPS} selectedId={null} />);
    await waitFor(() => expect(drawn.markers.length).toBe(3));
    rerender(<RunMap stops={STOPS} selectedId="d-3" />);
    await waitFor(() => expect(drawn.views).toEqual([{ at: [-1.3, 36.8], zoom: 15 }]));
    expect(pins()[1].icon.html.style.background).toBe("rgb(220, 38, 38)");
    expect(drawn.removed).toBe(0);
    // Closing the order leaves the view where it is.
    rerender(<RunMap stops={STOPS} selectedId={null} />);
    await waitFor(() => expect(pins()[1].icon.html.style.background).toBe("rgb(115, 115, 115)"));
    expect(drawn.views).toHaveLength(1);
  });

  it("says the rider's own position is not tracked", async () => {
    render(<RunMap stops={STOPS} selectedId="d-1" />);
    expect(screen.getByText(/your own position is not tracked/)).toBeTruthy();
  });

  it("removes the map when it is closed", async () => {
    const { unmount } = render(<RunMap stops={STOPS} selectedId="d-1" />);
    await waitFor(() => expect(drawn.markers.length).toBe(3));
    unmount();
    expect(drawn.removed).toBe(1);
  });
});
