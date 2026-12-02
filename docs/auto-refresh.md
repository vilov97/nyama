# Screens that update by themselves

The kitchen queue (`/kitchen`), the Dispatch board (Manager → Dispatch) and the
rider's page (`/ride`) ask the database for changes on their own. Nobody has
to press Refresh, though the button is still there.

## What happens

- Every **20 seconds** while the page is in view (`AUTO_REFRESH_MS` in
  `src/lib/autoRefresh.ts`).
- The rider's page checks every **5 seconds** (`RIDER_REFRESH_MS`), so a
  delivery shows within seconds of being assigned. See `rider-runs.md`.
- At once when the person comes back to the tab or the window.
- **Not** while the tab is hidden: a screen nobody looks at sends nothing.
  The exception is a screen whose new-order sound is on and allowed by the
  browser: it keeps checking in the background so the sound can be heard
  (`whenHidden` in `useAutoRefresh`; see `order-sound.md`).
- **Not** while the person is in the middle of something: an update being
  sent, the Edit order dialog open, or a return-to-kitchen reason being typed.
- Not while the previous check is still waiting for its answer.

A background check never shows "Loading…" or "Refreshing…". When the answer is
the same as what is on screen, nothing is redrawn (`sameData`), so the map and
the lists stay still.

## Knowing the screen is fresh

Under the heading each screen says **"Updates by itself · last at 14:32"**
(`src/components/UpdatedNote.tsx`). When a check gets no answer it changes to
**"Not updated since 14:32. Check the connection. Still trying."** in amber.
The orders already on screen stay; the note goes away with the next good check.
Without it a lost connection looks exactly like a quiet hour.

## Why a timer and not live push

Supabase Realtime cannot push from a view, and the kitchen reads only the
`kitchen_queue` view (it has no access to `orders`, which is what keeps prices
and phone numbers away from it). A timer needs no database change and no new
permissions. The cost is that a change is seen up to 20 seconds late.

Requests: the kitchen sends 1 per check, Dispatch 5. One open kitchen screen
and one open Dispatch board are about 18 requests a minute.

## Late answers

Each load is numbered (`requestNo`). Only the newest may change the screen, so
a slow background answer from before a change cannot undo what the person has
just done.

## Not covered

- The three counters above the manager's tabs, the Orders tab and the
  customer's own order page still update only on Refresh or reload.

## Tests

`src/lib/autoRefresh.test.tsx`, and the sections "keeping itself up to date" in
`src/kitchen/KitchenApp.test.tsx` and `src/admin/DispatchBoard.test.tsx`.
