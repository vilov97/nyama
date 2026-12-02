# Rider page: run cards and the map

Changed 2026-12-02. What a rider sees at `/ride` once the manager has assigned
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

## What a card shows

Cards are in order of deadline and numbered from 1.

| Line | What it says |
| --- | --- |
| Name | Who receives the order, and the order number |
| Badge | **Assigned** or **Picked up** |
| Status | "The kitchen is still preparing it", "Ready to collect at the butchery", "Booked for a later day", or "On the way to the customer" |
| Payment | "Paid", or "Unpaid · collect KSh 1,570" |
| Time | "Due by 13:00 · 40 min left", "Late by 30 min", or the day and slot for a later order |

Then the items, the address and note, and the buttons: Call, Navigate (opens
the pin in the phone's maps app), and Picked up, Delivered or Failed.

## Show map

At the foot of each card. It opens a map inside the card:

- a red pin with the card's number: this customer;
- grey numbered pins: the rider's other stops;
- K: the butchery.

"This customer" and "All stops" move the view. One map is open at a time;
"Hide map" closes it. The map is only loaded when the button is pressed, so a
rider who never opens it uses no map tiles.

The pins are the ones placed on the order at checkout or by the manager. The
rider's own position is not read, shown or stored.

An order without a pin has no map button. The card says "No pin on this
order" and points to the address or the phone number.

The rider's map uses the same map tiles and pin style as the manager's
Dispatch map, but it is its own screen: a rider cannot open Dispatch and sees
only their own stops.

## Code

- `src/rider/RiderApp.tsx`: the page and the cards.
- `src/rider/RunMap.tsx`: the map.
- `src/lib/riderRuns.ts`: the wording and which pins to draw.
- Reads the `rider_runs` view, as before. No database change.

## Checked

- `src/lib/riderRuns.test.ts` (12), `src/rider/RiderApp.test.tsx` (25),
  `src/rider/RunMap.test.tsx` (7).
- Built page in a headless browser at 390 px with a stand-in backend and the
  site's content policy: deliveries assigned while the page was open showed
  after 2 seconds; the map opened inside the card with the right pins; two
  background checks left the map untouched; Picked up kept the list and the
  map on screen; no sideways scroll, no errors.
- The live `rider_runs` view read as each rider on 2026-12-02: the one live
  delivery is seen by its rider, with a pin; the demo rider has none.
- Not done: a signed-in run on the live site, on a real phone.
