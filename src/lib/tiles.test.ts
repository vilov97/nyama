import { describe, expect, it } from "vitest";
import { tileSource } from "./tiles";

describe("tileSource", () => {
  it("uses MapTiler when a key is configured", () => {
    const t = tileSource("AbCdEf1234567890");
    expect(t.provider).toBe("maptiler");
    expect(t.url).toBe(
      "https://api.maptiler.com/maps/streets-v2/{z}/{x}/{y}.png?key=AbCdEf1234567890"
    );
  });

  it("asks for 512px tiles with the matching zoom offset", () => {
    const { options } = tileSource("AbCdEf1234567890");
    expect(options.tileSize).toBe(512);
    expect(options.zoomOffset).toBe(-1);
    // zoomOffset -1 at map zoom 0 would request tile zoom -1, which does not exist.
    expect(options.minZoom).toBe(1);
  });

  it("credits both MapTiler and OpenStreetMap, as their terms require", () => {
    const { attribution } = tileSource("AbCdEf1234567890").options;
    expect(attribution).toContain("MapTiler");
    expect(attribution).toContain("OpenStreetMap");
  });

  it("ignores whitespace around the key", () => {
    expect(tileSource("  AbCdEf1234567890\n").url).toContain("key=AbCdEf1234567890");
  });

  it.each([undefined, null, "", "   "])("falls back to OpenStreetMap without a key (%j)", (key) => {
    const t = tileSource(key);
    expect(t.provider).toBe("osm");
    expect(t.url).toBe("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png");
    expect(t.options.tileSize).toBeUndefined();
    expect(t.options.zoomOffset).toBeUndefined();
  });

  it.each(["abc&style=x", "key with spaces", "short", "../../etc", "a".repeat(65)])(
    "refuses a malformed key rather than building a broken URL (%j)",
    (key) => {
      expect(tileSource(key).provider).toBe("osm");
    }
  );
});
