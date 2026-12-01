# Shop setup: settings and time slots

Added 2026-12-01. A screen to change what the shop charges for delivery, how
soon an order is promised, how far ahead customers can book, and the time
slots they book into. Before this, those values could only be changed in the
database.

## Where it is

- Manager screen, tab **Shop setup**: `/manager?tab=setup`.
- Shown to the manager and the admin. An assistant manager does not get the
  tab, and the database refuses the read for them.
- The admin page has a "Shop setup" shortcut under "Go to".

## Who can change what

| | Admin | Manager | Assistant, kitchen, rider, customer |
| --- | --- | --- | --- |
| See the screen | yes | yes | no |
| Delivery fee, delivery time, pickup time, book ahead | yes | sees them, cannot change | no |
| Add, change, switch on or off, remove a slot | yes | yes | no |

Every change needs the authenticator code for an admin, and for a manager
unless the account is marked `mfa_exempt` (the demo manager is). The database
decides all of this; the screen only hides what would be refused.

## Shop settings (admin)

| Setting | Allowed | What it does |
| --- | --- | --- |
| Delivery fee | KSh 0 to 10,000 | Added to every delivery order. 0 makes delivery free. Pickup is always free. |
| Delivery time | 15 to 480 minutes | "As soon as possible" delivery is promised within this long. |
| Pickup time | 10 to 480 minutes | "As soon as possible" pickup is ready within this long. |
| Book ahead | 0 to 30 days | How many days after today a customer can book. 0 is today only. |

The screen shows what is about to change, in words, before Save. All four
values are saved together.

Opening hours are shown but not changed here: they are the first shift's
start to the last shift's end (07:00 to 21:00 today).

## Time slots (manager and admin)

A customer who orders for later picks a slot, for delivery or for pickup.
A slot takes up to its "orders a day", delivery and pickup together, then
shows as full for that day.

Rules, checked by the screen and again by the database:

- Inside opening hours, at least 30 minutes long, ends after it starts.
- 1 to 500 orders a day. To stop taking orders, switch the slot off.
- No two slots with exactly the same times. Overlapping slots are allowed;
  the screen mentions the overlap.
- At most 24 slots.
- A new slot is switched on at once.
- A slot that has ever had an order, even a cancelled one, can be switched
  off but not removed, because the order still points at it.

## What a change does and does not do

- It applies to orders placed afterwards. Checkout reads the values each time
  it opens, so the next customer sees them.
- An order already placed keeps its delivery fee and its times. Nothing here
  edits, moves or cancels an order.
- Switching a slot off, or moving its times, leaves the orders booked in it
  as they are. The screen says how many before it goes ahead.
- Lowering "orders a day" below what a day already holds cancels nothing;
  that day simply takes no more.
- Every change is written to the audit trail with who did it and the old and
  new values: `shop.settings_changed`, `delivery_window.created`,
  `delivery_window.changed`, `delivery_window.removed`. Saving values that
  are already in place writes nothing.

## Database

Migration `shop_setup_settings_and_slots`, in `shop-setup-schema.sql`.

| Function | Who | Does |
| --- | --- | --- |
| `shop_setup()` | manager, admin | Settings, opening hours and slots with what is booked, in one call |
| `shop_settings_set(fee, delivery min, pickup min, days)` | admin, authenticator | Saves the four settings |
| `delivery_window_save(code, start, end, capacity, active)` | manager, admin, authenticator | Adds a slot (code empty) or changes one |
| `delivery_window_remove(code)` | manager, admin, authenticator | Removes a slot no order ever used |

The same migration closed the old path: an admin could update
`shop_settings`, and a manager or admin `delivery_windows`, with a plain
`UPDATE`, with no authenticator check and nothing in the audit trail. Both
update policies are dropped and insert, update and delete are revoked from
signed-in users. Reading both tables is unchanged, and no screen used the old
path.

## Checked

- `src/lib/shopSetup.test.ts` (50): limits, wording, slot rules.
- `src/admin/manager/ShopSetupPanel.test.tsx` (34): what is shown, what is
  sent to the database, refusals, the manager's read-only view.
- `src/admin/ManagerApp.test.tsx`: the tab opens for a manager and the admin
  and not for an assistant manager.
- `checks/shop-setup-check.sql` on the live database, 2026-12-01: each role
  tried each action, the limits, the audit rows, what checkout then offers,
  and a booked slot. 71 attempts, 70 as expected; the one miss was a mistake
  in the check itself, corrected and rerun alone. Everything ran inside a
  rolled-back block; settings and slots were the same afterwards.
- The functions on the live database match `shop-setup-schema.sql` exactly
  (compared by checksum).
- Built page in a headless browser with a stand-in backend, as admin at
  1100 px and 390 px and as manager at 390 px: save settings, switch off,
  change, add, remove; no sideways scroll, no errors.
- Not done: a signed-in click-through on the live site. Nothing has been
  changed on the live settings or slots.

## Not covered

- Opening hours and shift times.
- Changing the capacity of one date only (a slot's number is the same every
  day), or closing a single day.
- Telling customers already booked in a slot that it changed.
