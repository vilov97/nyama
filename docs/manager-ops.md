# Manager portal: staff, roster, inventory, money

`/manager` has six sections. An assistant manager gets the first four.

| Section | Manager, admin | Assistant manager |
|---|---|---|
| Dispatch (see `dispatch-map.md`) | yes | yes |
| Orders | yes | yes |
| Staff order (see `staff-orders.md`) | yes | yes |
| Inventory | yes | yes |
| Money | yes | no |
| Staff | yes | no |

The tabs are a convenience. Every action below is a database function that
checks the caller's role itself; the SQL is in `manager-ops-schema.sql`.

## Staff

A manager registers **riders** and **assistant managers**. An admin can also
register kitchen staff and managers (from `/admin`). Nobody is added through the
Supabase dashboard.

1. Staff → Register staff: name, email, phone, role (and stops per run for a rider).
2. The page shows a **one-time password**, once. Hand it over, or use *Copy
   message to send*. It is not stored anywhere readable.
3. If the email already belongs to a customer account, that account becomes the
   staff account and keeps its own password.

*Switch off* signs the person out and blocks sign-in until switched on again.
Accounts are never deleted, because orders, deliveries and the audit trail
refer to them. *New password* issues another one-time password.

| Function | Who | What |
|---|---|---|
| `staff_register(name, email, phone, role, max_stops)` | manager, admin | creates or promotes the account |
| `staff_list()` | manager, admin | everyone who is not a customer |
| `staff_set_active(id, on)` | manager, admin | switch on or off |
| `staff_reset_password(id)` | manager, admin | new one-time password |
| `staff_set_role(id, role)` | admin | change any role |

A manager can only touch riders and assistant managers. These calls need an
authenticator code (`aal2`), except for a manager flagged `mfa_exempt`.

Not yet done: the new member of staff is not forced to change the one-time
password at first sign-in.

## Weekly roster

Under Staff, below the staff list. Manager and admin only.

- Pick a day (the week starts on Monday; today is marked), then tick the shifts
  each person works. Each tick is saved as it is made. The roster repeats every
  week.
- Under each shift: the headcount and what is missing ("No manager",
  "No kitchen", "No rider"). The dot on each day shows covered, a shift needs
  cover, or not set.
- *Copy Monday to every other day* replaces the other six days with the day on
  screen, after asking.
- Everyone with a switched-on staff account is listed, including people
  registered after the roster was last edited. Switched-off accounts are not
  listed and not counted.

**The "Rostered today" bar** above the tabs reads the same ticks for today, per
shift: `1 mgr · 2 kitchen · 1 rider`. The manager, an assistant manager and the
admin each count as the manager on a shift. The current shift is flagged
"Needs cover" when nobody in charge is on it. When nobody is ticked on any
shift today the bar is replaced by "No roster set for today". The roster is the
plan; nothing records who actually came in.

**Database** (SQL in `roster-schema.sql`): `staff_shifts(profile_id, weekday,
shift_code)` with weekday 0 Sunday to 6 Saturday in Nairobi time; view
`shift_board` for the bar.

| Function | Who | What |
|---|---|---|
| `roster_overview()` | manager, admin | shifts, rosterable staff, ticks, today's weekday |
| `roster_set(staff, weekday, shift, on)` | manager, admin | one tick. Putting on needs a switched-on staff account; taking off always works |
| `roster_copy_day(from, to[])` | manager, admin | makes the target days identical to the source day |

## Inventory

Stock is counted in the unit an item is sold in (kg, or pc for Chicken). The
unit is printed beside every quantity, every input box and every warning level.
An item is tracked from its first *Received* or *Count*. After that:

- every order takes its quantity off, and a cancelled order puts it back;
- *Received* adds, *Wasted or spoilt* subtracts, *Count* replaces the number;
- the item is flagged Low at its warning level (default 5) and Out at zero.

Low or empty stock does **not** stop customers ordering.

**The screen**

- Tiles: Out of stock, Running low, Not counted yet (of N items), and Stock
  value at selling price. The value shows a dash and "Pending stock count"
  until something is counted, then "From 2 of 8 items counted". `KSh 0` only
  appears when counted stock really is worth nothing.
- The list header carries the total, `Stock on hand (8)`, or `(3 of 8)` when a
  search or filter narrows it. Pills: All, Not counted, Running low, Out of
  stock, Off menu, each with its count.
- Under each quantity: who last touched it ("Counted today 12:15 · Achieng")
  and what open orders need ("2 open orders need 3 kg", "Still on sale",
  "Short by 4 kg: 3 open orders need 9 kg").
- A row keeps *Count* and *Received*. *More* opens the rest: *Wasted or
  spoilt*, the warning level, the price (manager and admin only), the last
  count, the last delivery and the open orders.
- *Take off menu* sits in the On the menu column. It stops new orders and
  leaves the stock alone; orders already placed are not cancelled, and the
  screen says how many still need the item. *Wasted or spoilt* writes stock
  off and leaves the item on sale. It is switched off, with the reason shown,
  while there is nothing on record to write off.
- *Start stock count* turns the last column into one box per item. Type what
  is on the shelf, leave the rest blank, press *Save count*. The counts are
  saved together or not at all.

**Database** (SQL in `manager-ops-schema.sql` and `inventory-ops-schema.sql`)

Tables `stock_levels` and `stock_moves` are read-only to the manager roles;
changes go through functions that check the caller's role.

| Function | Who | What |
|---|---|---|
| `stock_adjust(item, kind, qty, note)` | assistant manager, manager, admin | one delivery, write-off or count |
| `stock_count_many(counts, note)` | same | a count of many items; all or nothing; up to 200 |
| `stock_set_low(item, level)` | same | warning level. On an item never counted it does not start tracking (`is_tracked` stays false) |
| `stock_overview()` | same | per item: last count, last delivery, open orders; plus the latest 30 movements with who made them |
| `menu_set_price(item, price)` | manager, admin, with the authenticator step | whole shillings, 1 to 1,000,000; writes `menu.price_changed` to the audit log |

"Open orders" are orders not cancelled whose kitchen status is pending,
accepted or preparing and which have not been picked up, delivered or failed.

A trigger on `menu_items` limits an assistant manager to `is_available`.
A manager can still change a price with a direct table update, which skips
the audit entry; the portal never does this.

## Money

`finance_report(from, to)` (manager and admin, at most 366 days). An order
counts on the Nairobi day it is for.

- **Sales**: orders delivered or collected.
- **Money received**: orders recorded as paid.
- **Not paid in yet**: delivered or collected, payment not recorded. Listed
  under *Money to bring in* with Cash and M-Pesa buttons.
- **Still to fulfil**: orders in progress.
- Also: split by delivery and counter, by payment method, per rider (cash still
  to hand in), day by day, and what sold.

`order_set_paid(order, paid, method, ref)` records the payment and writes an
audit row. Payment columns cannot be edited any other way.
