# Demo accounts

Three logins for trying the system by hand. They are separate from the
`rbac-*` fixtures, which exist for access-control checks. There is no demo
rider any more (removed 2026-11-24, see below): to try the rider's screen,
register a rider under `/manager` → Staff.
Passwords are not kept in this repo.

| Role | Email | Lands on | Notes |
|---|---|---|---|
| Customer | `demo-customer@kwamaiko.test` | `/app` (or `/checkout` with a full cart) | No order history |
| Kitchen | `demo-kitchen@kwamaiko.test` | `/kitchen` | Rostered on all three shifts, every day |
| Manager | `demo-manager@kwamaiko.test` | `/manager` | Rostered on all shifts; **skips the authenticator** (`mfa_exempt`) |

There is no demo admin. `/admin` is the owner account only and always needs an
authenticator code.

## A full pass through the system

1. **Customer** - `/shop`, add cuts, Checkout, choose Delivery, drop a pin, place the order.
2. **Kitchen** - `/kitchen`: move the order on from the Cook now tab until it is ready.
3. **Manager** - `/manager`: tap the customer's pin (or find them in the customers list) and pick a rider.
4. **Rider** - a rider registered in the app signs in at `/staff/login`; `/ride`: Picked up, then Delivered.
5. **Customer** - `/app`: the order shows as delivered.

For pickup, choose Pickup at checkout. No rider is involved: the kitchen marks
it ready and then hands it over, and the order shows as collected.

Both passes were run over real HTTP on 2026-11-29, with the demo rider that
existed then
(every step 200/201; a forged `total_ksh` of 1 was priced at 2,500 and 2,300).
The two test orders were deleted afterwards. The pages themselves were not
clicked through in a browser during that run.

Payment is recorded by the manager: `/manager` → Money → *Money to bring in*
→ Cash or M-Pesa.

## Staff are registered in the app

Riders and assistant managers are added by the manager under `/manager` →
Staff; the admin can also add kitchen staff and managers from `/admin`. See
`manager-ops.md`.

The `rbac-manager@kwamaiko.test` fixture was switched off on 2026-11-30 (not
deleted: orders and audit rows refer to it). It cannot sign in. The admin can
switch it back on from `/admin`.

## Demo riders removed

`demo-rider@kwamaiko.test` and `rbac-rider@kwamaiko.test` were deleted on
2026-11-24 at the owner's request: sign-in, profile and roster rows. Two
deliveries the demo rider still held went back to "needs a rider" on the
dispatch board (the same as Dispatch → Remove this order). The audit log keeps
its earlier rows about both accounts and has one `staff.removed` row for each.
This cannot be undone; a new rider is registered under `/manager` → Staff.

## Removing them

```sql
-- Take the authenticator exemption off the demo manager only
update auth.users
   set raw_app_meta_data = raw_app_meta_data - 'mfa_exempt'
 where email = 'demo-manager@kwamaiko.test';

-- Or remove the remaining demo accounts (delete their orders first, if any)
delete from public.staff_shifts
 where profile_id in (select id from auth.users where email like 'demo-%@kwamaiko.test');
delete from auth.users where email like 'demo-%@kwamaiko.test';
```
