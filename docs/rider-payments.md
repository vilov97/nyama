# Payment before hand-over

Added 2026-12-03. A rider cannot mark an order delivered until the system
shows it paid. The rule is kept by the database, so it holds whatever the
phone shows.

## What the rider does

1. Opens the order in the list at `/ride` and marks it **Picked up**.
2. A **Payment** box appears with the amount: "Collect KSh 1,570", and under
   it "Meat KSh 1,370 + delivery KSh 200".
3. At the door, one of two things:
   - **Cash collected.** The page asks "Do you have KSh 1,570 in cash from this
     customer?". After "Yes" the order shows **Paid · cash**.
   - **Paid by M-Pesa.** The rider types the 10-character code from the
     customer's message and presses "Send to the office". The order shows
     **M-Pesa being checked**. It is still unpaid.
4. **Delivered** stays grey until the order shows Paid. Then the rider hands
   over and presses it.

**Failed** always works for an unpaid order: a customer who will not pay gets
no meat, and the rider reports the delivery as failed.

## Why the M-Pesa code is not enough

A message on a customer's phone can be edited, forwarded from an old payment,
or made with an app. So the rider's code is only a report. The order becomes
paid when the manager finds that code, for that amount, on the till or the
M-Pesa statement.

On the manager's screen a yellow bar, **M-Pesa to check**, shows on every tab
as soon as a rider sends a code, with a sound if the sound is on:

- **Money is there**: the order is paid, and the rider's Delivered button
  unlocks within about 5 seconds.
- **Not there**: the rider sees "The office did not find a payment with code
  ... Do not hand over" and can take cash or send another code.

The system also refuses, by itself:

- a code that is already on another order ("This M-Pesa code is already on
  another order. Do not hand over. Call the office."). The attempt is written
  to the audit trail;
- a code that is not 10 letters and numbers;
- a cash amount that no longer matches the order, when the manager changed
  the order in the meantime.

The system **cannot** ask Safaricom whether a code is real. That needs the
M-Pesa Daraja API, which is not registered yet. Until then the check is the
manager's eyes on the till. See "Later: STK push".

An assistant manager sees the codes waiting and cannot answer them.

If the rider has no signal, the manager can record the payment from Dispatch:
tap the customer, **Paid by M-Pesa**, type the code from the till.

## Cash the rider is holding

Cash a rider records is counted as received, and marked as being with that
rider.

- The rider sees "Cash with you: KSh 4,140 from 2 orders. Hand it in at the
  butchery." at the top of the page, also when no delivery is left.
- The manager sees **Cash with riders now** on the Money tab. **Cash
  received** clears it after the manager confirms the counted amount. If the
  rider collected more since the page was read, the system refuses and shows
  the new figure.
- A rider who recorded cash cannot then mark that delivery Failed. The office
  has to undo the payment first.

## Who can do what

| Action | Rider | Assistant manager | Manager, admin |
| --- | --- | --- | --- |
| Record cash for own picked-up order | yes | no | on the Money tab |
| Send an M-Pesa code for own order | yes | no | no need |
| See codes waiting | no | yes | yes |
| Confirm or turn down a code | no | no | yes |
| Receive a rider's cash | no | no | yes |
| Mark an unpaid order delivered | no | not their action | not their action |

Customers, kitchen staff and signed-out visitors are refused on all of these.
Editing the paid mark directly in the table is refused for everyone.

## In the audit trail

- "Collected KSh 1,570 in cash at the door for order #..." (the rider)
- "Sent M-Pesa code SGR7XY12AB for order #... to the office to check."
- "Marked order #... as paid: KSh 1,570 by M-Pesa." with "The code was sent
  by Kip and found on the till"
- "Did not find an M-Pesa payment with code ... for order #..."
- "Tried M-Pesa code ... for order #..., but it is already on order #..."
- "Received KSh 4,140 in cash from Kip, for 2 orders."

## Later: STK push

When the Daraja account is registered, the rider's "Paid by M-Pesa" can send
a payment request to the customer's phone, and Safaricom's answer can mark
the order paid with no manager step. Nothing here has to be undone for that:
the answer writes the same paid mark the manager's button writes, and the
Delivered lock already waits for it. It needs the shop's till or paybill
number, the Daraja consumer key, secret and passkey, and a small server
function to receive Safaricom's answer.

## Code

- Database: `docs/rider-payment-schema.sql` (migration `rider_payment_gate`).
  Functions `rider_collect_cash`, `rider_report_mpesa`, `rider_cash`,
  `payment_checks`, `order_payment_not_found`, `rider_cash_received`; changed
  `rider_advance`, `order_set_paid`, `finance_report`, view `rider_runs`.
- Rider page: `src/rider/RiderApp.tsx`, `src/lib/riderRuns.ts`.
- Manager: `src/admin/manager/PaymentChecks.tsx` (the bar),
  `src/admin/manager/FinancePanel.tsx` (cash with riders),
  `src/admin/DispatchBoard.tsx` (Paid by M-Pesa on an order).
- Audit wording: `src/lib/auditTrail.ts`.

## Checked

- Database, 2026-12-03: `docs/checks/rider-payment-check.sql` run as each
  role against the live database, 57 of 57 ok. It makes test orders inside a
  block that is rolled back.
- Tests: `src/rider/RiderApp.test.tsx`, `src/lib/riderRuns.test.ts`,
  `src/admin/ManagerApp.test.tsx`, `src/admin/DispatchBoard.test.tsx`,
  `src/lib/auditTrail.test.ts`.
- Built rider page in a headless browser at 390 px, light and dark, with a
  stand-in backend: eight orders listed; payment box after Picked up; code
  sent, turned down, then cash; Delivered; map with all pins; pin tap opened
  the order. No sideways scroll, no errors, text contrast passes.
- Not done: a signed-in run on the live site; a real phone; the manager's bar
  and Money tab in a browser (tests only).
