# Audit trail in plain words

Added 2026-12-02. The admin page used to show the audit log as it is stored:
an id for the person, a code for the action (`profile.privilege_change`) and
the details as raw data. It now shows who did what as a sentence, under the
day it happened, and can be narrowed by person, action and day.

## Where it is

- Admin page (`/admin`), the last card, **Audit trail**.
- Admin only. The database refuses everyone else, whatever the screen shows.
- Reading it needs no authenticator code beyond the one the admin page already
  asks for at sign-in.

## What an entry shows

| Part | Example | Where it comes from |
| --- | --- | --- |
| Time | `19:05`, under `Today`, `Yesterday` or `Mon 30 Nov` | Nairobi time, whatever the device is set to |
| Who | **Nyama Admin** Admin | the person's name and the role they held when they did it |
| What | Edited order #1e746b for Demo Customer. | the action and its details, as a sentence |
| Detail lines | Time: Thu 3 Dec, 10:00–12:00 → Wed 2 Dec, 19:00–21:00 | what changed, from and to |
| Tag | ORDER EDITED | the kind of action, same words as the Action filter |

When nobody was signed in, "who" says what stood in for a person:

- **Maintenance**, at the owner's request: a change made directly in the
  database for the owner (demo accounts, removed test accounts).
- **System**, no person signed in: the database recorded a role change that
  was part of such a change.
- An email with "account since removed": the person who did it no longer has
  an account; the log kept their email.

Things that have gone are still named. An order is named by its receiver, a
person by their email, and a line says "This account has since been removed",
"This order has since been removed" or "This cut is no longer on the menu".

## Filters

| Filter | What it matches |
| --- | --- |
| Person | everything that person did, and everything done to their account (also orders placed for them, and orders taken off them as a rider). Removed accounts are listed apart, by email. |
| Action | one kind of action. Only kinds that are in the log are offered. |
| From day, To day | Nairobi days, both included. One of the two alone is allowed. |

"Today" and "Last 7 days" fill in the two days. "Clear all" empties the four
filters and the search box. The filters combine. The count on the right is the number of matching
entries; 50 are shown at a time and "Show older entries" fetches the next 50.

If the first day is after the last day the screen says so and asks nothing of
the database.

## Search

Added 2026-12-02. A search box sits above the filters.

- Type words and press **Search** (or Enter). Typing alone changes nothing.
- It looks at what is on the screen for each entry: the person, their role,
  the sentence, the detail lines and the tag. So `beef price`, `#1e746b`, a
  customer's name or `password` all work.
- Every word must be in the entry. Capital letters and accents do not matter.
- It works together with the filters: the search runs over the entries the
  filters let through.
- It reads the newest 1,000 matching entries, 200 at a time. If the log holds
  more than that, the line says "in the newest 1,000 of N entries" and asks
  you to set the days to reach older ones.
- "Show older entries" is hidden while a search is on; all results are listed.

Each day heading now carries the number of entries under it.

## Wording for each action

| Code in the log | Label | Sentence |
| --- | --- | --- |
| `shop.settings_changed` | Shop settings changed | Changed the delivery fee from KSh 200 to KSh 250. |
| `delivery_window.created` | Time slot added | Added a time slot, 21:00–22:00, for up to 6 orders. |
| `delivery_window.changed` | Time slot changed | Changed the time slot 19:00–21:00. |
| `delivery_window.removed` | Time slot removed | Removed the time slot 06:00–08:00, which took up to 4 orders. |
| `menu.price_changed` | Price changed | Changed the price of Beef Premium from KSh 720 to KSh 900. |
| `order.edited` | Order edited | Edited order #1e746b for Demo Customer. |
| `order.payment` | Payment recorded | Marked order #8d7b50 for Baraka as paid: KSh 1,570 by M-Pesa. |
| `order.placed_for_staff` | Staff order placed | Placed order #1e746b for Kip (Rider): KSh 1,200. |
| `order.returned_to_kitchen` | Order sent back to kitchen | Sent order #8d7b50 for Baraka back to the kitchen. |
| `profile.privilege_change` | Role or access changed | Changed the role of Baraka Tom from Customer to Assistant manager. / Switched the account of Kip off. |
| `staff.register` | Staff registered | Registered Baraka Tom as Assistant manager. |
| `staff.promote` | Customer made staff | Made Kip, who had a customer account, Kitchen. |
| `staff.password_reset` | Password reset | Reset the password of Baraka Tom. |
| `staff.removed` | Staff account removed | Removed the staff account of demo-admin@kwamaiko.test (Admin). |
| `staff.retired` | Staff account switched off | Switched off the staff account of rbac-manager@kwamaiko.test. |
| `customer.created` | Customer account created | Created a customer account for Demo Customer. |
| `customer.removed` | Customer account removed | Removed the customer account of demo-customer@kwamaiko.test. |

An order is written as `#` and the first six characters of its number, the
same short number the customer and the dispatch board see.

**An action the screen does not know** (one added later) is not hidden and not
shown raw: its code is turned into words (`stock.count_fixed` reads "Stock
count fixed") and each detail becomes a line, "Name: value". A new detail on a
known action is shown the same way. To give a new action a proper sentence,
add a `case` to `entryText` and a label to `ACTION_LABEL` in
`src/lib/auditTrail.ts`, with a test.

## How it works

- Database function `public.audit_trail(p_person, p_action, p_from, p_to,
  p_before, p_limit)`. It only reads. It checks the caller is an active admin,
  filters and pages in the database, and fills in the names: people from
  `profiles`, orders from `orders`, cuts from `menu_items`, slots from
  `delivery_windows`; for things that no longer exist, from what the log row
  itself kept. SQL: `docs/audit-trail-schema.sql` (live as migration
  `audit_trail_readable`).
- It returns `{rows, more, total, people, actions}`. `people` and `actions`
  fill the two filter lists, so they only offer what is in the log.
- `src/lib/auditTrail.ts` turns a row into words. `src/admin/AuditTrail.tsx`
  is the card. It loads by itself, so a failure in the lists above it does not
  hide it, and it reloads when the admin changes a role, switches an account
  on or off, or registers staff on the same page.
- The admin page no longer reads the `audit_logs` table directly.
- Nothing about what gets logged changed. `audit_logs` has the same rows,
  policies and writers as before.

## Checks

- `docs/checks/audit-trail-check.sql`: paste into the Supabase SQL editor. 22
  lines, each "ok": the function refuses a manager, assistant manager,
  kitchen, rider, customer and a signed-out caller; totals, names, paging and
  each filter agree with the table; the row count is the same before and
  after. Run on the live project on 2026-12-02: all ok.
- `src/lib/auditTrail.test.ts` (wording, filters, days) and
  `src/admin/AuditTrail.test.tsx` (the card against a stand-in database).
- `npm run build` fails if `audit_trail` ends up in the shop's first download
  (`scripts/check-split.mjs`).

## Limits

- The trail shows what was logged. A price changed straight in the database
  table, outside the app's functions, is not logged, so it is not here.
- Old rows written before names were kept show an email, or "Removed account"
  and the start of its id, for accounts that no longer exist.
- The archive location on a removed customer ("A copy is kept in …") is the
  database table and batch name, as recorded.
- No export to a file yet.
