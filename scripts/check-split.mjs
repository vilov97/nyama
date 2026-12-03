// Run after `vite build`. Fails the build when the files a shop visitor
// downloads on the first page contain staff screens.
//
// "First download" = the script in index.html, the files it preloads, and
// everything those import outright. Pages fetched later with import() are
// not part of it; that is the whole point of the split (docs/role-split.md).
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const dist = path.resolve(process.argv[2] ?? "dist");
const html = fs.readFileSync(path.join(dist, "index.html"), "utf8");

const start = [...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.js)"/g)].map((m) => m[1]);
if (start.length === 0) {
  console.error("check-split: no script found in dist/index.html");
  process.exit(1);
}

const seen = new Map();
const queue = [...start];
while (queue.length > 0) {
  const file = queue.pop();
  if (seen.has(file)) continue;
  const code = fs.readFileSync(path.join(dist, file), "utf8");
  seen.set(file, code);
  // Outright imports only: `import{a}from"./x.js"` and `import"./x.js"`, never `import("./x.js")`.
  for (const m of code.matchAll(/\bimport\s*(?:[\w$*{}\s,]+from\s*)?"\.\/([^"]+\.js)"/g)) {
    queue.push(path.posix.join(path.posix.dirname(file), m[1]));
  }
}

// Names of database objects only staff screens use. If one of these is in the
// first download, a staff screen has been pulled into the shop.
const STAFF_ONLY = [
  "kitchen_queue",
  "kitchen_advance",
  "rider_runs",
  "rider_advance",
  "rider_collect_cash",
  "rider_report_mpesa",
  "payment_checks",
  "rider_cash_received",
  "stock_overview",
  "staff_register",
  "finance_report",
  "roster_overview",
  "order_return_to_kitchen",
  "place_order_for_staff",
  "shop_settings_set",
  "delivery_window_save",
  "audit_trail",
];

const leaks = [];
let raw = 0;
let gzip = 0;
for (const [file, code] of seen) {
  raw += Buffer.byteLength(code);
  gzip += zlib.gzipSync(code).length;
  for (const word of STAFF_ONLY) if (code.includes(word)) leaks.push(`${file} contains "${word}"`);
}

const kb = (n) => `${(n / 1000).toFixed(1)} kB`; // same unit as the vite build report
console.log(`check-split: first download is ${seen.size} files, ${kb(raw)} (${kb(gzip)} compressed)`);
for (const file of [...seen.keys()].sort()) console.log(`  ${file}`);

if (leaks.length > 0) {
  console.error("\ncheck-split: FAILED. Staff code is in the shop's first download:");
  for (const leak of leaks) console.error(`  ${leak}`);
  console.error("A shop page (src/shop, src/components, src/App.tsx) imports a staff page outright.");
  console.error("Load it with lazyPage(() => import(...)) in src/App.tsx instead.");
  process.exit(1);
}
console.log("check-split: OK. No kitchen, rider or manager screen is in it.");
