# Demo accounts

Four logins for trying the system by hand, one per working role. They are
separate from the `rbac-*` fixtures, which exist for access-control checks.
Passwords are not kept in this repo.

| Role | Email | Lands on | Notes |
|---|---|---|---|
| Customer | `demo-customer@kwamaiko.test` | `/app` (or `/checkout` with a full cart) | No order history |
| Kitchen | `demo-kitchen@kwamaiko.test` | `/kitchen` | Rostered on all three shifts, every day |
| Rider | `demo-rider@kwamaiko.test` | `/ride` | Rostered on all shifts; sees runs once a manager assigns them |
| Manager | `demo-manager@kwamaiko.test` | `/manager` | Rostered on all shifts; **skips the authenticator** (`mfa_exempt`) |

There is no demo admin. `/admin` is the owner account only and always needs an
authenticator code.

## A full pass through the system

1. **Customer** - `/shop`, add cuts, Checkout, choose Delivery, drop a pin, place the order.
2. **Kitchen** - `/kitchen`: move the order on from the Cook now tab until it is ready.
3. **Manager** - `/manager`: select the order on the dispatch board and pick Demo Rider.
4. **Rider** - `/ride`: Picked up, then Delivered.
5. **Customer** - `/app`: the order shows as delivered.

For pickup, choose Pickup at checkout. No rider is involved: the kitchen marks
it ready and then hands it over, and the order shows as collected.

Both passes were run over real HTTP with these four accounts on 2026-11-29
(every step 200/201; a forged `total_ksh` of 1 was priced at 2,500 and 2,300).
The two test orders were deleted afterwards. The pages themselves were not
clicked through in a browser during that run.

Known gap: nothing in any portal marks an order as paid, so a delivered or
collected order keeps showing as unpaid.

## Removing them

```sql
-- Take the authenticator exemption off the demo manager only
update auth.users
   set raw_app_meta_data = raw_app_meta_data - 'mfa_exempt'
 where email = 'demo-manager@kwamaiko.test';

-- Or remove all four demo accounts (delete their orders first, if any)
delete from public.staff_shifts
 where profile_id in (select id from auth.users where email like 'demo-%@kwamaiko.test');
delete from auth.users where email like 'demo-%@kwamaiko.test';
```
