# Admin overview

The top of `/admin` (`src/admin/AdminOverview.tsx`, sums in
`src/lib/overview.ts`). It reads; it changes nothing and needed no database
change. The user list and staff form below it are as before; the audit trail
was rewritten on 2026-12-02, see `docs/audit-trail.md`.

## Today at a glance

| Tile | Shows | Reads |
|---|---|---|
| Open orders | Orders still being worked on, by stage, and how many are past their deadline | `orders` where `status` is one of `pending`, `accepted`, `preparing`, `ready`, `assigned`, `picked_up` |
| Money in today | Money recorded as paid on today's orders; value completed today; value still open | `finance_report(today - 30, today)`, today's row of `days` |
| Not yet paid | Delivered or collected in the last 31 days with no payment recorded | same call: `totals.outstanding_ksh`, `unpaid` |
| On shift now | The shift running now and who the weekly roster puts on it | `shift_board` |
| Stock | Items on sale that are out or below their reorder level | `menu_items`, `stock_levels` |

Things to know when reading it:

- "Today" is the shop's day in Nairobi, and an order counts on the day it is
  for, not the day it was placed (the rule `finance_report` already uses).
- "Rider assigned" is its own stage: the database reports it as soon as a
  rider is picked, whether or not the kitchen has finished.
- "On shift now" is the roster, not attendance. Nobody clocks in.
- An item that was never counted cannot be flagged. With no stock take at all
  the tile shows a dash, not a zero.
- The unpaid list in the report stops at 100 orders; at 100 the tile says
  "100 or more". The amount is not cut.
- Each group loads on its own. A refused or failed request marks its own
  tiles "Could not load" and leaves the rest, and the user list, on screen.
- It refreshes like the kitchen and dispatch screens (`useAutoRefresh`, every
  20 s while the tab is in view). A failed background check keeps the last
  numbers and says since when.

## Shortcuts

- Every tile links to the manager tab that deals with it
  (`/manager?tab=orders`, `money`, `staff`, `inventory`).
- "Go to" lists the working screens: the seven manager tabs (Shop setup was
  added on 2026-12-01, see `shop-setup.md`), the kitchen queue and the shop.
- For an admin only, the page header (`PortalShell`) carries links between
  Admin, Manager screen and Kitchen screen, so there is a way back.

The links are a convenience. What an admin may open is still decided by
`ROUTE_ACCESS` and the database, and a test checks the shortcuts only point
where an admin is allowed.

## Checked

- `src/lib/overview.test.ts` (16) and `src/admin/AdminApp.test.tsx` (23).
- Built page in a headless browser with a stand-in backend, at 1100 px and
  390 px: tiles, links there and back, no sideways scroll, no write requests.
- The same reads run on the live database as the admin role on 2026-12-01:
  all allowed, shapes as the page expects.
- Not done: a signed-in click-through on the live site as the admin (it needs
  the owner's authenticator).

## Not built yet

Shift hours (opening hours), menu editing and refunds.

Built since: shop settings and time slots, see `shop-setup.md`; the readable
audit trail with names and filters, see `audit-trail.md`.
