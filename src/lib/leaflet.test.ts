// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type * as LeafletNs from "leaflet";
import { depotIcon, pinIcon } from "./leaflet";

/**
 * The live site sends a Content-Security-Policy without 'unsafe-inline' in
 * style-src. A browser under that policy drops every `style="..."` attribute
 * that arrives inside an HTML string, so a marker built that way is on the map
 * but has no shape and no colour. jsdom does not enforce the policy, so these
 * tests check the thing the policy cares about: how the styles are applied.
 */

type IconOptions = { html: unknown; className: string; iconSize: [number, number] };
const L = { divIcon: (o: IconOptions) => o } as unknown as typeof LeafletNs;
const made = (icon: unknown) => icon as IconOptions;

describe("map markers under the site's style policy", () => {
  it("builds a customer pin as an element, coloured from script", () => {
    const icon = made(pinIcon(L, "#dc2626", "+", false));
    expect(icon.html).toBeInstanceOf(HTMLElement);
    const drop = icon.html as HTMLElement;
    expect(drop.style.background).toBe("rgb(220, 38, 38)");
    expect(drop.style.width).toBe("28px");
    expect(drop.style.height).toBe("28px");
    expect(drop.textContent).toBe("+");
    expect(icon.iconSize).toEqual([28, 28]);
  });

  it("makes the selected or searched pin larger", () => {
    const drop = made(pinIcon(L, "#2563eb", "•", true)).html as HTMLElement;
    expect(drop.style.width).toBe("34px");
    expect(drop.style.borderWidth).toBe("3px");
  });

  it("writes the label as text, never as markup", () => {
    const drop = made(pinIcon(L, "#111111", "<b>1</b>", false)).html as HTMLElement;
    expect(drop.querySelector("b")).toBeNull();
    expect(drop.textContent).toBe("<b>1</b>");
  });

  it("builds the butchery marker as an element", () => {
    const icon = made(depotIcon(L));
    expect(icon.html).toBeInstanceOf(HTMLElement);
    const badge = icon.html as HTMLElement;
    expect(badge.style.background).toBe("rgb(17, 17, 17)");
    expect(badge.textContent).toBe("K");
  });

  it("has no style attribute inside an HTML string anywhere in the app", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) files.push(path);
      }
    };
    walk(join(process.cwd(), "src"));
    expect(files.length).toBeGreaterThan(20);
    // A tag carrying style="..." or style='...'. JSX's style={{...}} is set from script and is fine.
    const inlineStyle = /<[a-z][^>]*\sstyle\s*=\s*\\?["']/i;
    expect(inlineStyle.test('<div style="width:1px">')).toBe(true);
    expect(inlineStyle.test("<div style={{ width: 1 }}>")).toBe(false);
    const offenders = files.filter((f) => inlineStyle.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });
});
