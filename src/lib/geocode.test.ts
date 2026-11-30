import { describe, expect, it } from "vitest";
import { addressFor, geocodeUrl, parsePlaces, usedPlaces, type Place } from "./geocode";

/**
 * What MapTiler really answered for "Pheroze Nowrojee" on 30 Nov 2026, cut
 * down to the fields that are read plus enough of the rest to show the noise
 * (postcode, river, timezone, continent) that must not reach the screen.
 */
const ANSWER = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      center: [36.78305368870497, -1.2897466037336243],
      place_name: "Pheroze Nowrojee Road, 00100 Kilimani division, Kenya",
      place_type: ["address"],
      relevance: 1,
      id: "address.14312679",
      text: "Pheroze Nowrojee Road",
      context: [
        { id: "postal_code.2852245", text: "00100" },
        { id: "neighbourhood.48860", text: "Kilimani sublocation" },
        { id: "locality.119646", text: "Kilimani location" },
        { id: "municipal_district.123458", text: "Kilimani ward" },
        { id: "municipality.191037", text: "Kilimani division" },
        { id: "place.5179183", text: "Nairobi" },
        { id: "major_landform.2639369", text: "Kirichwa Kubwa River" },
        { id: "joint_municipality.16041", text: "Westlands" },
        { id: "county.6233", text: "Nairobi" },
        { id: "timezone.43", text: "Africa/Nairobi" },
        { id: "country.48", text: "Kenya" },
        { id: "continental_marine.2", text: "Africa" },
      ],
    },
    {
      type: "Feature",
      center: [36.90540298819542, -1.2623660302808166],
      place_name: "Pheroze, Njiru, Kenya",
      place_type: ["place"],
      relevance: 0.5,
      id: "place.3345913",
      text: "Pheroze",
      context: [
        { id: "municipal_district.119181", text: "Mowlem ward" },
        { id: "joint_municipality.16114", text: "Njiru" },
        { id: "county.6233", text: "Nairobi" },
        { id: "timezone.43", text: "Africa/Nairobi" },
        { id: "country.48", text: "Kenya" },
      ],
    },
  ],
  query: ["pheroze", "nowrojee"],
  attribution: "© MapTiler © OpenStreetMap contributors",
};

const KEY = "abcdEFGH1234";

describe("the address search request", () => {
  it("asks for Kenya only, places near the butchery first, five answers", () => {
    const url = new URL(geocodeUrl("Pheroze Nowrojee", KEY)!);
    expect(url.origin + url.pathname).toBe("https://api.maptiler.com/geocoding/Pheroze%20Nowrojee.json");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      key: KEY,
      country: "ke",
      proximity: "36.8219,-1.2921",
      language: "en",
      limit: "5",
    });
  });

  it("asks nothing for less than three letters, or without a key", () => {
    expect(geocodeUrl("Ph", KEY)).toBeNull();
    expect(geocodeUrl("   a  ", KEY)).toBeNull();
    expect(geocodeUrl("Pheroze", null)).toBeNull();
  });

  it("keeps what was typed inside the one search: no path, no second query", () => {
    const url = geocodeUrl("  Gate 2 / Ngong Rd; Karen?key=x  ", KEY)!;
    expect(url.startsWith("https://api.maptiler.com/geocoding/Gate%202%20%2F%20Ngong%20Rd%20%20Karen%3Fkey%3Dx.json?key=abcdEFGH1234&")).toBe(true);
    expect(new URL(url).searchParams.get("key")).toBe(KEY);
  });
});

describe("reading the address search answer", () => {
  it("gives each place its name, the areas that tell it apart, and its position", () => {
    expect(parsePlaces(ANSWER)).toEqual<Place[]>([
      {
        id: "address.14312679",
        title: "Pheroze Nowrojee Road",
        detail: "Kilimani, Westlands, Nairobi",
        lat: -1.2897466037336243,
        lng: 36.78305368870497,
        source: "map",
      },
      {
        id: "place.3345913",
        title: "Pheroze",
        detail: "Mowlem, Njiru, Nairobi",
        lat: -1.2623660302808166,
        lng: 36.90540298819542,
        source: "map",
      },
    ]);
  });

  it("reads longitude first, as the answer gives it: Nairobi is not put at 36° south", () => {
    const [first] = parsePlaces(ANSWER);
    expect(first!.lat).toBeCloseTo(-1.29, 2);
    expect(first!.lng).toBeCloseTo(36.78, 2);
  });

  it("falls back to the answer's own line when it gives no areas", () => {
    const places = parsePlaces({
      features: [{ id: "poi.1", text: "Yaya Centre", place_name: "Yaya Centre, Argwings Kodhek Road, Nairobi", center: [36.7877, -1.2932] }],
    });
    expect(places[0]).toMatchObject({ title: "Yaya Centre", detail: "Argwings Kodhek Road, Nairobi" });
  });

  it("drops anything without a name or a real position", () => {
    expect(
      parsePlaces({
        features: [
          { id: "a", text: "No position" },
          { id: "b", text: "Words", center: ["36.8", "-1.3"] },
          { id: "c", text: "Off the earth", center: [36.8, -91] },
          { id: "d", text: "", place_name: "", center: [36.8, -1.3] },
          { id: "e", text: "Not a number", center: [Number.NaN, -1.3] },
          null,
        ],
      })
    ).toEqual([]);
  });

  it("reads an answer that is not what was expected as nothing found", () => {
    expect(parsePlaces(null)).toEqual([]);
    expect(parsePlaces({ message: "Invalid key" })).toEqual([]);
    expect(parsePlaces({ features: "none" })).toEqual([]);
  });
});

describe("what a picked place writes into the address box", () => {
  it("writes the name and its nearest area", () => {
    const [road, quarter] = parsePlaces(ANSWER);
    expect(addressFor(road!)).toBe("Pheroze Nowrojee Road, Kilimani");
    expect(addressFor(quarter!)).toBe("Pheroze, Mowlem");
  });

  it("writes an earlier address back exactly as it was", () => {
    expect(addressFor({ id: "used-o1", title: "Karen Rd 1, blue gate", detail: "", lat: -1.3, lng: 36.7, source: "used" })).toBe(
      "Karen Rd 1, blue gate"
    );
  });
});

describe("places a customer was delivered to before", () => {
  const past = (o: Partial<Parameters<typeof usedPlaces>[0][number]>) => ({
    id: "x",
    drop_address: "Karen Rd 1",
    drop_lat: -1.3191,
    drop_lng: 36.7073,
    created_at: "2026-11-20T10:00:00Z",
    ...o,
  });

  it("lists each address once with its latest pin, newest first", () => {
    const places = usedPlaces(
      [
        past({ id: "a", created_at: "2026-11-10T10:00:00Z", drop_lat: -1.31, drop_lng: 36.7 }),
        past({ id: "b", drop_address: "Parklands Ave 9", drop_lat: -1.26, drop_lng: 36.81, created_at: "2026-11-25T10:00:00Z" }),
        past({ id: "c", drop_address: "  karen  rd 1 ", created_at: "2026-11-22T10:00:00Z", drop_lat: -1.32, drop_lng: 36.71 }),
      ],
      "editing"
    );
    expect(places).toEqual<Place[]>([
      { id: "used-b", title: "Parklands Ave 9", detail: "", lat: -1.26, lng: 36.81, source: "used" },
      { id: "used-c", title: "karen  rd 1", detail: "", lat: -1.32, lng: 36.71, source: "used" },
    ]);
  });

  it("leaves out the order being edited, and orders with no address or no pin", () => {
    expect(
      usedPlaces(
        [
          past({ id: "editing" }),
          past({ id: "a", drop_address: null }),
          past({ id: "b", drop_address: "   " }),
          past({ id: "c", drop_lat: null }),
          past({ id: "d", drop_lng: null }),
        ],
        "editing"
      )
    ).toEqual([]);
  });
});
