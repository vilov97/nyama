# Manager portal: staff, inventory, money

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

## Inventory

Stock is counted in the unit an item is sold in. An item is tracked from its
first *Received* or *Count*. After that:

- every order takes its quantity off, and a cancelled order puts it back;
- *Received* adds, *Wasted* subtracts, *Count* replaces the number;
- the item is flagged Low at its warning level (default 5) and Out at zero.

Low or empty stock does **not** stop customers ordering. Use *Take off* on the
row to remove the item from the menu.

Tables `stock_levels` and `stock_moves` are read-only to the manager roles;
changes go through `stock_adjust(item, kind, qty, note)` and
`stock_set_low(item, level)`.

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
