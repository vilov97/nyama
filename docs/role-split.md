# The app, split by role

The shop is public and small. Rider, kitchen and manager screens are separate
files that a browser only fetches when someone opens that page. Staff sign in
at their own address, which the shop never links to.

This follows the "strict role split" brief, fitted to what this project
already is. Where the brief and the project differ, the project won (see
[Where this differs from the brief](#where-this-differs-from-the-brief)).

## Folders

```
src/
  shop/      HomePage, ShopPage            public, part of the first download
             CheckoutPage, CustomerApp     customer, fetched when opened
  rider/     RiderApp                      rider
  kitchen/   KitchenApp                    kitchen, assistant manager, manager, admin
  admin/     ManagerApp, DispatchBoard,    assistant manager, manager, admin
             manager/ (stock, roster,
             staff, money, staff order)
             AdminApp                      admin
  account/   LoginPage, SignupPage, ForgotPasswordPage, ResetPasswordPage,
             MfaEnrollPage, ForbiddenPage
  auth/      AuthProvider, RequireRole, roles.ts, PortalShell
  lib/       shared helpers; lazyPage.tsx loads a page on demand
  components/ shared pieces of the public site (Navbar, Hero, CartDrawer, ...)
```

`src/pages/` no longer exists.

## Addresses

| Address | Who | Notes |
| --- | --- | --- |
| `/`, `/shop` | everyone | no sign-in, basket works signed out |
| `/checkout` | customer | signed out → `/login`, then back to checkout with the basket |
| `/app` | customer | their orders. `/orders` also works and lands here |
| `/ride` | rider | `/rider` also works and lands here |
| `/kitchen` | kitchen, assistant manager, manager, admin | |
| `/manager` | assistant manager, manager, admin | tabs by `?tab=` |
| `/admin` | admin | |
| `/login` | | customers' sign-in, linked from the shop |
| `/staff/login` | | staff sign-in, **not linked from the shop** |
| `/signup`, `/forgot-password`, `/reset-password`, `/mfa-enroll`, `/403` | | |

The list of who may open each area is `ROUTE_ACCESS` in `src/auth/roles.ts`.
The router's guards and the sign-in pages both read it.

## Signing in

There is one sign-in form behind two addresses.

- A signed-out visitor who opens a customer page (`/checkout`, `/app`) is sent
  to `/login`. One who opens a staff page is sent to `/staff/login`.
- The page they wanted is remembered. After signing in they go back to it,
  provided their role may open it. `/manager?tab=inventory` comes back to the
  Inventory tab.
- If their role may not open it, they go to their own page instead of to a
  refusal. A cook who followed a link to `/manager` lands on `/kitchen`.
- With nothing remembered: a customer with a basket goes to checkout,
  everyone else to their own page.
- Either address accepts any account. A rider who signs in at `/login` still
  reaches `/ride`. Nobody is locked out by using the wrong door.
- Signing out returns staff to `/staff/login` and customers to `/login`.
- The remembered page is only ever one of this site's own guarded areas. An
  address pointing at another site is ignored (`afterSignIn` in `roles.ts`).
- Managers and the admin still pass the authenticator step (`/mfa-enroll`)
  before a dashboard opens. That did not change.
- New staff are told to sign in at `/staff/login` (the message the manager
  copies when registering someone).

A signed-in person who opens a page for another role sees `/403`, which names
their role and links to their own page.

The home page no longer has the "Staff Portals" block. The top bar shows
"Sign in" to visitors and, once signed in, a link to the person's own page.

## What a customer downloads

| | Before | After |
| --- | --- | --- |
| Script on the first visit | 691 kB (197 kB compressed), everything | 517 kB (151 kB compressed), three files |
| The part that changes with each release | all of it | 58 kB (17 kB compressed) |
| Rider, kitchen, manager, admin screens | included | not fetched |

The three files are `index` (the shop itself), `react` and `supabase`. The two
library files keep the same name from one release to the next unless the
library version changes, so a returning customer's browser already has them and
fetches only the 58 kB script again.

Fetched only when opened: manager page 96 kB, checkout 14 kB, kitchen 7 kB,
rider 5 kB, customer orders 6 kB, sign-in 5 kB.

**`npm run build` now fails if a staff screen ends up in the first download.**
`scripts/check-split.mjs` follows the files named in `dist/index.html` and
looks for the names of the database calls only staff screens make. To see it
fail, import `../kitchen/KitchenApp` at the top of `src/shop/ShopPage.tsx`.

The stylesheet is still one 39.5 kB file (7.9 kB compressed). It is made of
small shared classes that the shop and the staff screens both use, so there is
no staff-only part worth splitting off. The map library is loaded only by the
pages that show a map.

### After a release

Page files carry a fingerprint in their name. A tab left open across a release
may ask for a page file that is gone. `src/lib/lazyPage.tsx` reloads the tab
once to pick up the new version. If that does not help (no connection), the
page says "This page could not be loaded" with a "Try again" button, rather
than reloading in a loop.

## Who can do what, in the database

The screens only decide what to show. What each role can read and change is
decided by the database, for every request, whatever the browser sends.
`docs/checks/role-split-check.sql` tries the following as each role against
the live database and rolls everything back. Last run 2026-11-24: 48 attempts,
all as expected.

| Role | Can | Cannot (checked) |
| --- | --- | --- |
| Visitor | read the menu | see any order or profile, place an order, change a price |
| Customer | see own orders and their lines, edit their own profile, place an order through `place_order` | see anyone else's orders, insert an order row directly, change a total, delete an order, make themselves admin, read the rider or kitchen lists, the money report or the staff list |
| Rider | see deliveries assigned to them (`rider_runs`), move them on with `rider_advance` | see unassigned deliveries or another rider's, read the orders table, hand a delivery to someone else or take one, change a price, read stock, order from the shop |
| Kitchen | read `kitchen_queue`, move an order on with `kitchen_advance` | read the orders table or deliveries, read the money report |
| Assistant manager | see all orders, dispatch, edit orders, stock, staff orders | money report, staff list |
| Manager | the above plus money, roster, staff accounts, prices | change someone's role, delete an order |
| Admin | everything, including roles | change roles on a password alone: the authenticator is required |

The "can" column is what each role's screen uses. The check confirms the
reads in it and every refusal in the "cannot" column; the actions that change
data (placing, advancing, editing an order) were checked when each was built.

No role has a rule that lets it delete an order. That is deliberate: the
record stays.

### The calls and who may make them

There is no server of our own between the browser and the database, so there
is no `/api/...` layer to guard. Supabase checks the signed token on every
request, and each call below starts by checking the caller's role
(`_actor_role` raises "42501" for anyone not on its list). This is the same
job the brief gives to an `authorize(...roles)` step.

| In the brief | Here | Allowed |
| --- | --- | --- |
| `/api/orders` | `place_order`, `checkout_options`, reading `orders` | customer (own rows only). Staff are refused: the manager places staff orders |
| `/api/rider/*` | `rider_runs`, `rider_advance` | rider, own deliveries only |
| (kitchen) | `kitchen_queue`, `kitchen_advance` | kitchen, assistant manager, manager, admin |
| `/api/admin/*` orders | `order_edit`, `order_return_to_kitchen`, `place_order_for_staff`, `staff_for_orders` | assistant manager, manager, admin |
| `/api/admin/*` stock | `stock_overview`, `stock_adjust`, `stock_count_many`, `stock_set_low` | assistant manager, manager, admin |
| `/api/admin/*` money and roster | `finance_report`, `roster_overview`, `roster_set`, `roster_copy_day`, `staff_list` | manager, admin |
| `/api/admin/*` sensitive | `order_set_paid`, `menu_set_price`, `staff_register`, `staff_set_active`, `staff_reset_password` | manager, admin, with the authenticator |
| `/api/admin/*` roles | `staff_set_role` | admin, with the authenticator |

None of these functions or lists can be used without signing in.

One thing is readable without signing in besides the menu: `shift_board`,
which gives today's shift times and how many managers, cooks and riders are
rostered on each (numbers only, no names). The manager page is the only screen
that reads it. Left as it was; closing it to staff only is a one-line change.

## Where this differs from the brief

| The brief | This project | Why it stays |
| --- | --- | --- |
| Three roles: customer, rider, admin | Six: customer, rider, kitchen, assistant manager, manager, admin | The kitchen screen and the manager / assistant manager split are in daily use |
| A `user_roles` table, several roles per account | One role per account, carried in the signed token (`app_metadata.user_role`) and mirrored in `profiles.role` | Staff do not order from the shop here; the manager enters staff orders. A rider who is also a customer would undo that rule |
| `has_role(text)` helper | `my_role()`, `is_admin()`, `is_manager_or_admin()`, `is_kitchen_or_above()` | Same purpose. They read the token, not a table, so a rule can never call itself |
| `products` with `price_cents`, `stock_qty`, `is_active` | `menu_items` with `price_ksh` and `is_available`; stock in `stock_levels` and `stock_moves` | Prices are whole shillings. Sold-out items stay on the menu, marked "sold out" |
| `orders.rider_id` | `deliveries.rider_id`, one row per delivery | Collection orders have no rider; reassignment keeps its history |
| Customers insert their own order rows | Customers call `place_order`; direct inserts are refused | The database works out prices, stock and the time slot. A browser cannot send its own total |
| Phone or one-time code sign-in | Email and password, plus an authenticator for the manager and admin | Already live, with password reset |
| An `/api` server with sign-in and role middleware | None. Role checks sit in the database calls | Nothing to deploy or keep in step, and a call cannot skip the check |

Database change made for this work: two indexes, on `orders.customer_id` and
`deliveries.rider_id`, the columns the customer and rider rules filter on
(`docs/role-split-schema.sql`). Nothing else in the database changed.

## Tests

- `src/auth/roles.test.ts`: which sign-in page, `afterSignIn`, `guardedArea`,
  `ROUTE_ACCESS`.
- `src/auth/loginFlow.test.tsx` ("two doors"): both sign-in pages with the
  real form, guard and session code.
- `src/lib/lazyPage.test.tsx`: reload once after a release, never in a loop.
- `scripts/check-split.mjs`: runs in every build.
