# Rider page: the order list and the map

Changed 2026-12-02 and 2026-12-03. What a rider sees at `/ride` once the manager has assigned
them a delivery.

## When a delivery shows

- The page checks every 5 seconds while it is in view, and at once when the
  rider comes back to it. A delivery assigned in Dispatch is on the rider's
  screen within about 5 seconds, with nothing to press.
- A delivery that arrives while the page is open is marked **New**, and a
  yellow line at the top says how many arrived.
- With nothing assigned the rider still gets the home page with one line
  saying so; it turns into the run list when the first delivery arrives.
- A new delivery also plays a short sound and buzzes the phone, unless the
  rider turned it off with the **Sound** button at the top. See
  `order-sound.md`.
- The page has to be open. A phone with the screen locked, or the browser
  put away, is not told anything: this is not a push notification.

## The list

Changed 2026-12-03. Every assigned order is one line, in order of deadline and
numbered from 1. Above the list: "Still to collect: KSh 21,060".

| On the line | What it says |
| --- | --- |
| Name and badge | Who receives the order; **Assigned** or **Picked up** |
| Place | The first part of the address, and the order number |
| Payment | "Paid · cash", "Paid · M-Pesa", "Unpaid · collect KSh 1,570", "M-Pesa being checked · KSh 1,570", or "M-Pesa not found · collect KSh 1,570" |
| Delivery | "Delivery KSh 200", the fee of that order, or "Free delivery" |
| Time | "Due by 13:00 · 40 min left", "Late by 30 min", or the day and slot for a later order |

The delivery fee is the one stored on the order. It is already inside the
amount to collect.

## An open order

Tapping a line opens that order; tapping it again closes it. One is open at a
time. A rider with a single order sees it open.

It shows the status ("The kitchen is still preparing it", "Ready to collect at
the butchery", "Booked for a later day", "On the way to the customer"), the
payment, the delivery fee, the time, the items, the address and note, and the
buttons Call, Navigate and Picked up.

After Picked up the **Payment** box and the Delivered and Failed buttons
appear. Delivered is locked until the order is paid: see `rider-payments.md`.

## Show map

One button under the list. It opens one map with every stop that has a pin:

- numbered pins: the stops, with the numbers of the list;
- a red pin: the order that is open in the list;
- K: the butchery.

With no order open the map shows all stops. Opening an order moves the map to
its pin. Tapping a pin opens that order in the list. The buttons under the map
go to the open order or back to all stops. "Hide map" closes it. The map is
only loaded when the button is pressed, so a rider who never opens it uses no
map tiles.

The pins are the ones placed on the order at checkout or by the manager. The
rider's own position is not read, shown or stored.

An order without a pin is left off the map. Opened, it says "No pin on this
order" and points to the address or the phone number.

The rider's map uses the same map tiles and pin style as the manager's
Dispatch map, but it is its own screen: a rider cannot open Dispatch and sees
only their own stops.

## Code

- `src/rider/RiderApp.tsx`: the page, the list and the payment box.
- `src/rider/RunMap.tsx`: the map.
- `src/lib/riderRuns.ts`: the wording, the payment states and which pins to draw.
- Reads the `rider_runs` view. Payment goes through database functions: see
  `rider-payments.md`.

## Checked

- `src/lib/riderRuns.test.ts`, `src/rider/RiderApp.test.tsx`,
  `src/rider/RunMap.test.tsx`.
- Built page in a headless browser at 390 px, light and dark, with a stand-in
  backend and the site's content policy: eight orders listed with payment and
  delivery fee; one map under the list with all pins in view; a pin tap opened
  that order and turned its pin red; no sideways scroll, no errors.
- Not done: a signed-in run on the live site, on a real phone.
