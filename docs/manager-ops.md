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

**Wording.** The Inventory tab uses the words of a Kenyan shop's stock card
and stock-take sheet, so staff who have kept books by hand recognise them.
Keep to this list when adding text to `InventoryPanel.tsx` or `stock.ts`, and
in the messages of the `stock_*` functions.

| On the screen | Meaning | Not |
|---|---|---|
| Stock in hand / In hand | what the record says is there now | on hand |
| Stock take | counting what is physically there; the count becomes the balance | stock count, count |
| Physical count | the figure typed during a stock take | counted now |
| Stock in | goods received from a supplier | received, delivery |
| Wastage | spoilt, trimmed off or thrown away; written off | wasted or spoilt |
| Sale / Sales return | an order taking stock / a cancelled order putting it back | sold, order cancelled |
| Reorder level | the balance at which to buy more | warning level, warn at |
| Below reorder level / Reorder | at or under that level | running low, low |
| Selling price | what the customer pays, in Kenya shillings (KSh) | price |
| Stock value | stock in hand × selling price | |
| Stock card | the list of stock in and stock out: Date, Details, In, Out, Balance | stock movements |
| Balance | what was left after an entry | left |

There is no buying price in the system, so the value is at selling price and
no cost or profit is shown.

Stock is kept in the unit an item is sold in (kg, or pc for Chicken). The unit
is printed beside every quantity, every input box and every reorder level. An
item's record starts with its first *Stock in* or *Stock take*. After that:

- every order takes its quantity off, and a cancelled order puts it back;
- *Stock in* adds, *Wastage* subtracts, *Stock take* replaces the balance;
- the item is flagged Reorder at its reorder level (default 5) and Out of
  stock at zero.

Falling below the reorder level, or running out, does **not** stop customers
ordering.

**The screen**

- Tiles: Out of stock, Below reorder level, No stock take yet (of N items),
  and Stock value at selling price. The value shows a dash and "Pending stock
  take" until something is counted, then "From 2 of 8 items counted". `KSh 0`
  only appears when counted stock really is worth nothing.
- The list header carries the total, `Stock in hand (8)`, or `(3 of 8)` when a
  search or filter narrows it. Pills: All, No stock take, Below reorder level,
  Out of stock, Off menu, each with its count.
- Under the item name: "Sells at KSh 720 per kg".
- Under each quantity: what it is worth ("Worth KSh 8,640"), who last touched
  it ("Stock take today 12:15 · Achieng") and what open orders need ("2 open
  orders need 3 kg", "Still on sale", "Short by 4 kg: 3 open orders need
  9 kg").
- A row keeps *Stock take* and *Stock in*. *More* opens the rest: *Wastage*,
  the reorder level, the selling price (manager and admin only), the last
  stock take, the last stock in and the open orders.
- *Take off menu* sits in the On the menu column. It stops new orders and
  leaves the stock alone; orders already placed are not cancelled, and the
  screen says how many still need the item. *Wastage* writes stock off and
  leaves the item on sale. It is switched off, with the reason shown, while
  there is nothing on record to write off, and it refuses more than is in
  hand ("Only 3 kg in hand. Do a stock take instead.").
- *Start stock take* turns the last column into one *Physical count* box per
  item. Type what is on the shelf, leave the rest blank, press *Save stock
  take*. The counts are saved together or not at all.
- *Stock card* (latest 30 entries): Date, Item, Details, In, Out, Balance, By,
  Note. Stock in and sales returns sit in the In column; sales and wastage in
  the Out column; a stock take goes in whichever side the difference falls.

**Database** (SQL in `manager-ops-schema.sql` and `inventory-ops-schema.sql`)

Tables `stock_levels` and `stock_moves` are read-only to the manager roles;
changes go through functions that check the caller's role.

| Function | Who | What |
|---|---|---|
| `stock_adjust(item, kind, qty, note)` | assistant manager, manager, admin | one stock in, wastage write-off or stock take |
| `stock_count_many(counts, note)` | same | a stock take of many items; all or nothing; up to 200 |
| `stock_set_low(item, level)` | same | reorder level. On an item never counted it does not start tracking (`is_tracked` stays false) |
| `stock_overview()` | same | per item: last stock take, last stock in, open orders; plus the latest 30 stock card entries with who made them |
| `menu_set_price(item, price)` | manager, admin, with the authenticator step | selling price in whole shillings, 1 to 1,000,000; writes `menu.price_changed` to the audit log |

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
