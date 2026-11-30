# Demo accounts

Six logins for trying the system by hand, one per role. Passwords are
not kept in this repo; the owner has them.

| Role | Email | Signs in at | Lands on | Notes |
|---|---|---|---|---|
| Customer | `demo-customer@kwamaiko.test` | `/login` | `/app` (or `/checkout` with a full cart) | No order history |
| Kitchen | `demo-kitchen@kwamaiko.test` | `/staff/login` | `/kitchen` | Rostered on all three shifts, every day |
| Rider | `demo-rider@kwamaiko.test` | `/staff/login` | `/ride` | Rostered on all shifts; sees runs once a manager assigns them |
| Assistant manager | `demo-assistant@kwamaiko.test` | `/staff/login` | `/manager` | No Money or Staff tab |
| Manager | `demo-manager@kwamaiko.test` | `/staff/login` | `/manager` | Rostered on all shifts; **skips the authenticator** (`mfa_exempt`) |
| Admin | `demo-admin@kwamaiko.test` | `/staff/login` | `/mfa-enroll` the first time, then `/admin` | **Full admin rights.** Not exempt: sets up an authenticator on first sign-in and needs a code every time after |

The customer, rider and assistant manager were made again on 2026-11-30, at the
owner's request, after the earlier test accounts had been cleared out (see the
sections below). They are new accounts with new passwords, not the old ones
restored.

The demo admin was added the same day, also at the owner's request. It is a
second full admin beside the owner's own account, so it is the first one to
remove when testing is over. `/admin` always needs an authenticator code; no
admin can be exempted, whatever flag the account carries.

## A full pass through the system

1. **Customer** - `/shop`, add cuts, Checkout, choose Delivery, drop a pin, place the order.
2. **Kitchen** - `/kitchen`: move the order on from the Cook now tab until it is ready.
3. **Manager** - `/manager`: tap the customer's pin (or find them in the customers list) and pick a rider.
4. **Rider** - `/ride`: Picked up, then Delivered.
5. **Customer** - `/app`: the order shows as delivered.

For pickup, choose Pickup at checkout. No rider is involved: the kitchen marks
it ready and then hands it over, and the order shows as collected.

Both passes were run over real HTTP on 2026-11-29, with the demo customer and
demo rider that existed then
(every step 200/201; a forged `total_ksh` of 1 was priced at 2,500 and 2,300).
The two test orders were deleted afterwards. The pages themselves were not
clicked through in a browser during that run.

Payment is recorded by the manager: `/manager` → Money → *Money to bring in*
→ Cash or M-Pesa.

## Staff are registered in the app

Riders and assistant managers are added by the manager under `/manager` →
Staff; the admin can also add kitchen staff and managers from `/admin`. See
`manager-ops.md`.

## Demo riders removed

`demo-rider@kwamaiko.test` and `rbac-rider@kwamaiko.test` were deleted on
2026-11-24 at the owner's request: sign-in, profile and roster rows. Two
deliveries the demo rider still held went back to "needs a rider" on the
dispatch board (the same as Dispatch → Remove this order). The audit log keeps
its earlier rows about both accounts and has one `staff.removed` row for each.
This cannot be undone; a new rider is registered under `/manager` → Staff.

## Test customers removed

`rbac-customer-a@kwamaiko.test`, `rbac-customer-b@kwamaiko.test` and
`demo-customer@kwamaiko.test` were deleted on 2026-11-24 at the owner's
request, together with their 11 test orders (27 order lines, 5 deliveries,
KSh 7,500 of it marked paid). Stock was not affected: none of those orders had
moved stock.

A copy of the removed rows is kept in `archive.removed_records`, batch
`test-customers-2026-11-24` (`docs/archive-schema.sql`). The app cannot reach
that table. The sign-ins themselves are gone and cannot be brought back; the
orders could be, by hand. To throw the copy away:

```sql
delete from archive.removed_records where batch = 'test-customers-2026-11-24';
```

## Last test accounts removed

`rbac-kitchen@kwamaiko.test` and `rbac-manager@kwamaiko.test` were deleted on
2026-11-24 at the owner's request. No `rbac-*` account is left; older documents
that name them (`kitchen-role-verification.md`, `staff-mfa.md`) describe checks
made while they existed. Four old audit rows that the test manager had made
are kept, with the account named as text (`details.actor_email`) because the
account they pointed to is gone.

Accounts now: the owner (admin), the staff and customers registered in the
app, and the six demo logins in the table above.

## Removing them

```sql
-- Take the authenticator exemption off the demo manager only
update auth.users
   set raw_app_meta_data = raw_app_meta_data - 'mfa_exempt'
 where email = 'demo-manager@kwamaiko.test';

-- Or remove all the demo accounts (delete their orders first, if any)
delete from public.staff_shifts
 where profile_id in (select id from auth.users where email like 'demo-%@kwamaiko.test');
delete from auth.users where email like 'demo-%@kwamaiko.test';
```
