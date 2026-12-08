// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type * as LeafletNs from "leaflet";
import { LEAFLET_BASE, LEAFLET_VERSION, depotIcon, pinIcon } from "./leaflet";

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

/**
 * The map library is served from our own site. A copy that drifts from the npm
 * package is code nobody reviewed and `npm audit` does not see, and a script
 * host in the policy is somebody else's server deciding what runs on our pages.
 */
describe("the map library comes from our own site", () => {
  const root = process.cwd();
  const pkg = join(root, "node_modules", "leaflet");
  const vendored = join(root, "public", LEAFLET_BASE);

  it("serves the same version the lockfile installs", () => {
    const installed = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8")) as { version: string };
    expect(LEAFLET_VERSION).toBe(installed.version);
  });

  it("serves files identical to the npm package", () => {
    // To refresh after an upgrade: copy dist/leaflet.js, dist/leaflet.css and
    // dist/images/*.png from node_modules/leaflet into public/vendor/leaflet-<version>/.
    const files = ["leaflet.js", "leaflet.css", ...readdirSync(join(pkg, "dist", "images")).map((f) => `images/${f}`)];
    expect(files.length).toBeGreaterThan(4);
    for (const f of files) {
      const ours = readFileSync(join(vendored, f));
      const theirs = readFileSync(join(pkg, "dist", f));
      expect(ours.equals(theirs), f).toBe(true);
    }
  });

  it("allows scripts and styles from no other host than the font stylesheet", () => {
    const config = JSON.parse(readFileSync(join(root, "vercel.json"), "utf8")) as {
      headers: { headers: { key: string; value: string }[] }[];
    };
    const csp = config.headers.flatMap((h) => h.headers).find((h) => h.key === "Content-Security-Policy")?.value ?? "";
    const directive = (name: string) =>
      csp.split(";").map((d) => d.trim().split(/\s+/)).find((d) => d[0] === name)?.slice(1);
    expect(directive("script-src")).toEqual(["'self'"]);
    expect(directive("style-src")).toEqual(["'self'", "https://fonts.googleapis.com"]);
  });

  it("names no script host in the source", () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.(ts|tsx|html|css)$/.test(name) && !name.includes(".test.") && /unpkg\.com|cdnjs|jsdelivr/.test(readFileSync(full, "utf8"))) hits.push(full);
      }
    };
    walk(join(root, "src"));
    expect(hits).toEqual([]);
  });
});
