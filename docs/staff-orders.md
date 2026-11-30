# Staff orders and the rider's page

## Staff do not order from the shop

Every account that is not a customer (rider, kitchen, assistant manager,
manager, admin) is a staff account. Staff accounts cannot place an order from
the shop.

| Where | What happens |
|---|---|
| Database | `place_order()` refuses any caller whose role is not `customer`, by the signed-in role and by the profile row. This is the rule; the rest is so nobody is shown a button that will fail |
| `/shop` | Staff see the cuts and prices. There is no "Add to cart", no cart and no checkout, and a notice says who to ask |
| `/checkout` | Customers only (as before) |
| Home page | "Order Now" is not shown to staff. The hero button reads "See the menu" |

## A manager or assistant manager orders for them

Manager portal → **Staff order** (`/manager?tab=staff-order`). Open to the
assistant manager, the manager and the admin.

1. Choose the member of staff. Only accounts that are switched on are listed.
2. Check their phone number (filled in from their account when there is one).
3. Add the cuts.
4. Choose **Collect at the shop** (the default, no fee) or **Deliver** (address
   and a pin on the map; the normal delivery fee applies).
5. Choose when: as soon as possible, or one of the open time slots.
6. Place the order.

After that it is an ordinary order. The kitchen sees it in its queue, a
delivery appears on the dispatch board, stock is deducted, and it counts in the
money report. It is unpaid until the manager marks it paid. In the Orders tab
it carries a **Staff** tag.

### In the database

`place_order_for_staff(p_staff uuid, p jsonb)` takes the same payload as
`place_order()`. It:

- allows only `assistant_manager`, `manager` and `admin`;
- refuses a customer account ("Customers order from the shop themselves"), an
  unknown account and an account that is switched off;
- prices the order from `menu_items`, never from the browser;
- stores the member of staff as `orders.customer_id` and the person who entered
  it as `orders.placed_by`;
- writes an `audit_logs` row, action `order.placed_for_staff`.

`staff_for_orders()` returns the accounts that can be chosen. Both shop and
staff orders run through one internal routine, `_place_order_core`, which no
client role can call directly.

A manager can enter an order for themselves. It is recorded like any other,
with their own name in `placed_by`.

SQL: `docs/staff-orders-schema.sql` (migration `staff_orders`).

## The rider's page

`/ride` shows the usual home page while the rider has no deliveries assigned.
A line under the menu bar says so and offers **Check now**.

The page asks again every 20 seconds while it is in view, and at once when the
rider returns to it. As soon as the manager assigns a delivery it becomes the
run list. When the last run is delivered or failed, it goes back to the home
page.

If the runs cannot be read, the rider sees the error on the run page, not the
home page, so a fault is never mistaken for "nothing assigned".
