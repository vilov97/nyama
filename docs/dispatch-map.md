# Dispatch map — route planning for managers

**Scope decision:** this is a **static planning map, not live tracking.** No
position is ever streamed, polled or stored per-second. A pin is written once
when a customer sets their drop point; the map is a planning aid that a manager
refreshes on demand.

## What the manager gets

| Capability | Where |
|---|---|
| Day switch: Today, Tomorrow, and any later day that has orders, each with its count | top of the board |
| Customer drops plotted as pins for the chosen day, colour-coded by direction | `/manager` → *Dispatch* |
| Tap a pin → the customer opens over the map with one button per rider | map |
| Customers list with a rider picker on every row, and an *Unassigned* filter | side panel |
| *Riders going out*: per rider, the stops for that day with time windows, load and distance | side panel |
| *Copy list*: the same list as plain text to send to riders | side panel |
| Overload warning before you over-assign | confirm dialog |
| Search by customer (name, phone, address) or by rider | under the day switch |
| *Edit order*: receiver, phone, address, pin, notes, delivery time, items | open customer, or *Edit* on a list row |
| *Move to another rider* | open customer, or the rider picker on a list row |
| *Return to kitchen* with a reason the cooks see | open customer, once the order is ready |
| Dashed line per rider run in driving order (toggleable) | map |

Pins without a rider show `+`. A customer who gave an address but no pin is
assigned from the list.

**Planning tomorrow today.** An order belongs to the shop day (Nairobi) its
delivery window starts on. Overdue orders stay on Today. Tomorrow's orders can
be given to riders today; the rider sees them marked "Booked for a later day"
and cannot mark them picked up until that day (`rider_advance` refuses).
A rider's load is counted per day.

## Data model (applied to `nyama-dev`)

```sql
-- customers' reusable drop point
alter table public.profiles
  add column drop_address text,
  add column drop_lat     double precision,
  add column drop_lng     double precision,
  add column max_stops    integer not null default 5;  -- rider cap

-- per-order pin snapshot (so history survives a profile edit)
alter table public.orders
  add column drop_lat       double precision,
  add column drop_lng       double precision,
  add column route_id       uuid references public.routes(id) on delete set null,
  add column receiver       text,
  add column receiver_phone text;

-- named directions, one colour each
create table public.routes (id, name, color, created_at);
```

Seeded directions: Karen/Langata, Westlands/Parklands, Kilimani/Kileleshwa,
Eastlands/Embakasi, CBD/Industrial Area, Kikuyu/Ngong.

`routes` has RLS on: authenticated users may read; only managers/admins write.

## Capacities and distance

- `profiles.max_stops` — per-rider cap (default 5, 1–50). Managers see
  `n of cap`; at cap the row is amber ("Full"), above cap it is red
  ("Overloaded") and assignment asks for confirmation.
- Distances are **great-circle** (`haversineKm`), sequenced nearest-neighbour
  from the depot and always including the return leg. They are a planning
  estimate, not a road distance — expect reality to be 20–40% longer in Nairobi
  traffic. Do not quote these to customers.
- Depot default: `-1.2921, 36.8219` (`DEPOT` in `src/lib/dispatch.ts`) — change
  it to the real butchery point before go-live.

## Assigning without overloading

`assign()` in `src/admin/DispatchBoard.tsx`:

- **Assign** → insert a `deliveries` row; **reassign** → update its `rider_id`.
  The `sync_delivery_status` trigger moves the order, the board does not.
- **Remove this order** (shown once an order has a rider) → takes it off that rider's run by deleting the `deliveries` row. The order itself is not cancelled.
- Capacity is checked against the rider's `max_stops` for the chosen day
  **before** writing, with an explicit confirm when exceeded.
- Only riders who are switched on are offered. A delivery held by a rider who
  was switched off shows as needing a rider ("Rider switched off: choose another").

## Search

One box under the day switch. Every word typed has to appear in the delivery:
receiver, the account that placed the order, phone, address, rider note, or the
name or phone of the rider carrying it. Phone numbers match however they are
typed (`0712 345` finds `+254712345…`). `matchesSearch` in `src/lib/dispatch.ts`.

- The customers list and *Riders going out* both narrow. A rider's run shows
  when the rider matches or one of the stops does; a matching rider with no
  deliveries shows under *Free*.
- Matching pins are enlarged on the map.
- The search looks at the chosen day. When other days have matches, a button
  per day says how many ("Tomorrow: 1 more") and switches to it.

## Editing an order

`OrderEditDialog` (`src/admin/manager/OrderEditDialog.tsx`) saves through
`order_edit(p_order, p)`; `p` holds only the keys that changed
(`buildOrderEdit` in `src/lib/orderEdit.ts`). Assistant manager, manager and
admin. Every save writes an `order.edited` row to `audit_logs` with what
changed and the before and after values.

| Field | Rule |
|---|---|
| Receiver, phone, address, rider note, kitchen note | Same rules as checkout. Allowed until the order is closed, also after pick-up |
| Pin | Tapped on a map. "Use my location" is not offered: the manager's position is not the customer's |
| Delivery time | Any open slot from `checkout_options`. Not after pick-up. Capacity of the new slot is **not** rechecked |
| Items | Change a quantity, remove a line, add an item that is on the menu at today's price. Not after pick-up. At least one line stays |

What follows from an item change:

- Subtotal and total are recomputed in the database.
- Tracked stock moves with it (`_order_stock_shift`): more sold takes stock,
  less sold gives back at most what this order took.
- If cooking had started, the kitchen card shows "The order was changed. Check
  the items." A ready order goes back to *Cooking*.
- A **paid** order cannot change its total. Undo the payment under *Money*
  first, then edit, then take the payment again.

## Returning an order to the kitchen

`order_return_to_kitchen(p_order, p_reason)`: only for an order the kitchen
marked ready; the reason is 3 to 200 characters. Same three roles; audited as
`order.returned_to_kitchen`.

- The order goes back to *Cooking* and appears under *Cook now* in the kitchen
  with the reason and the time, whatever day it is due.
- The rider keeps the delivery. If it was already picked up it goes back to
  *assigned*, and the board says the rider has to bring it back.
- The rider cannot mark it picked up until the kitchen marks it ready again
  (`rider_advance` refuses: "The kitchen is fixing this order.").
- On the board the order reads *Sent back*, with the reason in the open
  customer, until the kitchen finishes it.

SQL for all of the above: `docs/dispatch-edit-schema.sql` (migrations
`dispatch_order_edit_return` and `rider_waits_for_returned_order`).

## Security posture (verified with a faithful JWT probe)

`public.rls_probe_as(email)` builds a real claim set (`sub`, `role`,
`app_metadata.user_role`) then switches to the `authenticated` role, so RLS
actually evaluates:

| Role | orders | customer profiles | deliveries | routes |
|---|---|---|---|---|
| manager | 10 | 2 | 5 | 6 |
| rider | 0 | 0 | 4 (own) | 6 |
| admin | all | all | all | 6 |

Riders cannot enumerate orders or customers — dispatch data stays manager-side.

> **Harness caveat:** the Supabase SQL connector runs as `postgres`
> (`rolbypassrls = true`). Testing RLS with only `set_config('request.jwt.claims')`
> silently bypasses every policy and produces false "leaks". Always switch role
> too — `rls_probe_as()` does this correctly.

## CSP and Leaflet

Leaflet is served from our own site: `public/vendor/leaflet-1.9.4/` holds a
byte-for-byte copy of the `leaflet` npm package (script, stylesheet, images),
and `src/lib/leaflet.ts` fetches it on the pages that show a map, so it stays
out of the shop's first download. `vercel.json` allows scripts from `'self'`
only; no other host can change what runs on our pages. `img-src` includes
`blob:`. Pins are CSS-drawn `divIcon`s; the location picker uses Leaflet's
default marker image from the same folder.

To upgrade Leaflet: bump the package, change `LEAFLET_VERSION` in
`src/lib/leaflet.ts`, and copy `dist/leaflet.js`, `dist/leaflet.css` and
`dist/images/*.png` from `node_modules/leaflet` into a new
`public/vendor/leaflet-<version>/` (delete the old folder).
`src/lib/leaflet.test.ts` fails while the copy and the package differ.

**No `style="..."` in HTML strings.** `style-src` has no `'unsafe-inline'`, so
the browser throws away a style attribute that arrives inside an HTML string
(`innerHTML`, which is what Leaflet does with `divIcon({ html: "<div style=…>" })`).
The marker is still placed, but with no size, shape or colour: all that shows
is a bare `+`, `•` or `K` in small black text. This shipped once and made every
customer pin and the butchery marker look missing on the live site, on the
dispatch board and on the checkout and edit-order pin pickers.

Styles set from script (`element.style.width = …`, which is also what React's
`style={{…}}` does) are allowed. `pinIcon` and `depotIcon` in
`src/lib/leaflet.ts` therefore build an element and pass that to `divIcon`.
`src/lib/leaflet.test.ts` checks this and fails if a `style="` string appears
anywhere in `src`.

The test suite cannot see this fault by itself: jsdom does not apply the
policy, and `npm run dev` sends no policy at all. After changing anything drawn
on a map, look at the deployed site, or serve `dist` with the header from
`vercel.json`.

### Address suggestions

The address box in *Edit order* (`src/components/AddressSuggest.tsx`) suggests
places and moves the pin to the one picked.

- **Delivered here before**: this customer's earlier orders that have both an
  address and a pin (`usedPlaces` in `src/lib/geocode.ts`), one entry per
  address with its latest pin. These are pins somebody already confirmed, so
  they come first. Read with the manager's own access to `orders`.
- **On the map**: MapTiler's geocoding API (`api.maptiler.com/geocoding/…`),
  with the same browser key as the tiles, limited to Kenya, nearest the
  butchery first, five answers. It knows streets, estates and landmarks, not
  house numbers, and the screen says so: the manager checks the pin on the map,
  which opens zoomed in on it, and taps the exact spot.

Each suggestion shows its area and how far it is from the butchery, so two
streets of one name can be told apart. Picking writes the name and area into
the address, sets the pin and offers *Undo*. Nothing is saved until *Save
changes*.

When it asks: on clicking into the box (for the address the customer wrote)
and about a third of a second after typing stops, for three letters or more.
Opening an order asks nothing, and the same text is not asked twice. Every
question is one request against the MapTiler plan's monthly allowance, the
same allowance the map tiles use.

What is sent to MapTiler is the text in the address box, nothing else about
the order or the customer.

`connect-src` in `vercel.json` must include `https://api.maptiler.com`, or the
browser blocks the search and the box says "Address search is not answering."
Without `VITE_MAPTILER_KEY` the box still offers the earlier places and does
no map search.

The search is used in *Edit order* only. Checkout and *Staff order* still take
a typed address and a tapped pin.

### Map tiles

Both maps (the dispatch board and the checkout pin picker) take their background
from `src/lib/tiles.ts`:

- With `VITE_MAPTILER_KEY` set, tiles come from MapTiler (`api.maptiler.com`,
  `streets-v2`, 512px raster). This is what production uses.
- Without it, they fall back to OpenStreetMap's public servers. Those are fine
  for local development only: they carry no service guarantee and answer with
  "Access blocked" tiles whenever the browser sends no `Referer` header.

Both hosts are covered by `img-src https:`; no CSP change is needed.

The key is a browser key, visible in the built page, so it is not a secret. It
lives in the Vercel project env (all three environments) and in the gitignored
`.env`, not in the repo. Lock it to the site's origins under **Allowed HTTP
Origins** in the MapTiler dashboard so nobody else can spend its quota. The
free plan is metered per tile request.

## Tests

`src/lib/dispatch.test.ts`: distance, stop ordering, capacity, planning days
(Nairobi calendar, overdue orders, later days) and the run-sheet text.

`src/admin/DispatchBoard.test.tsx`: the board against a stand-in database that
keeps writes and a stand-in map whose pins can be tapped: day tabs, assigning
from a pin and from the list, tomorrow's orders assigned today, reassigning,
taking off a run, the overload question, refused writes, and the riders list;
search by customer, phone, address and rider, including matches on another
day; editing (details, items, time, pin, paid and picked-up orders, refusals);
returning to the kitchen.

`src/lib/orderEdit.test.ts`: which fields count as changed, totals, and the
reasons a change cannot be saved. `src/kitchen/KitchenApp.test.tsx`: the
manager's reason on the kitchen card.

Run everything with `npm test`.
