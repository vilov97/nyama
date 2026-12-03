-- Payment before hand-over: who can do what, checked against the real database.
--
-- Run the whole file as one query in the Supabase SQL editor. It makes three
-- test orders for a real customer and rider, acts as each role in turn, and
-- returns one row per attempt with ok = true or false. Nothing is kept: all of
-- it runs inside a block that is rolled back, and the last rows prove it.
-- It needs one active customer, kitchen, manager and assistant manager, and
-- two active riders.
--
-- Runs:
--   2026-12-03, after migration rider_payment_gate: 57 rows, 57 ok, including
--     the two last rows (no test order and no audit row left behind).
-- See docs/rider-payments.md.

-- Runs one statement as that person (null: not signed in) and gives back its
-- one text value. A refusal comes back as text too. The caller stays postgres.
create or replace function pg_temp.try(p_as uuid, p_sql text) returns text language plpgsql as $f$
declare t text; v_meta jsonb;
begin
  begin
    if p_as is null then
      perform set_config('request.jwt.claims', '{"role":"anon"}', true);
      set local role anon;
    else
      select raw_app_meta_data into v_meta from auth.users where id = p_as;
      perform set_config('request.jwt.claims', json_build_object('sub', p_as, 'role', 'authenticated',
        'aal', 'aal2', 'app_metadata', v_meta)::text, true);
      set local role authenticated;
    end if;
    execute p_sql into t;
    reset role;
    return coalesce(t, 'null');
  exception when others then
    reset role;
    return 'refused ' || sqlstate || ' ' || sqlerrm;
  end;
end $f$;

create or replace function pg_temp.rider_payment_check() returns table(who text, rule text, got text, want text, ok boolean)
language plpgsql as $f$
declare
  res jsonb := '[]'::jsonb;
  cust uuid; rider uuid; rider2 uuid; kitchen uuid; asst uuid; mgr uuid;
  a uuid; b uuid; c uuid; da uuid; db uuid; dc uuid;
  orders0 bigint; audits0 bigint; t text; n bigint;
begin
  select p.id into cust from public.profiles p where p.role = 'customer' and p.is_active order by p.id limit 1;
  select p.id into rider from public.profiles p where p.role = 'rider' and p.is_active order by p.id limit 1;
  select p.id into rider2 from public.profiles p where p.role = 'rider' and p.is_active and p.id <> rider order by p.id limit 1;
  select p.id into kitchen from public.profiles p where p.role = 'kitchen' and p.is_active order by p.id limit 1;
  select p.id into asst from public.profiles p where p.role = 'assistant_manager' and p.is_active order by p.id limit 1;
  select p.id into mgr from public.profiles p where p.role = 'manager' and p.is_active order by p.id limit 1;
  select count(*) into orders0 from public.orders;
  select count(*) into audits0 from public.audit_logs;

  begin

    -- Three orders with the rider: A (KSh 1,570, of which 200 delivery), B (KSh 900), C (nothing to pay).
    insert into public.orders (customer_id, subtotal_ksh, delivery_fee_ksh, total_ksh, receiver, cook_status)
      values (cust, 1370, 200, 1570, 'Check A', 'ready') returning id into a;
    insert into public.orders (customer_id, subtotal_ksh, delivery_fee_ksh, total_ksh, receiver, cook_status)
      values (cust, 700, 200, 900, 'Check B', 'ready') returning id into b;
    insert into public.orders (customer_id, subtotal_ksh, delivery_fee_ksh, total_ksh, receiver, cook_status)
      values (cust, 0, 0, 0, 'Check C', 'ready') returning id into c;
    insert into public.deliveries (order_id, rider_id) values (a, rider) returning id into da;
    insert into public.deliveries (order_id, rider_id) values (b, rider) returning id into db;
    insert into public.deliveries (order_id, rider_id) values (c, rider) returning id into dc;

    -- What the rider reads.
    t := pg_temp.try(rider, format($q$select 'total ' || total_ksh || ', meat ' || subtotal_ksh || ', delivery ' || delivery_fee_ksh || ', paid ' || is_paid from public.rider_runs where delivery_id = %L$q$, da));
    res := res || jsonb_build_object('who','rider','rule','run list shows the total, the delivery fee and unpaid','got',t,'want','total 1570, meat 1370, delivery 200, paid false');

    -- Before pick-up.
    t := pg_temp.try(rider, format($q$select public.rider_collect_cash(%L, 1570)::text$q$, da));
    res := res || jsonb_build_object('who','rider','rule','cash before pick-up','got',t,'want','refused 22023 Pick the order up first');
    t := pg_temp.try(rider, format($q$select public.rider_report_mpesa(%L, 'SGR7XY12AB')::text$q$, da));
    res := res || jsonb_build_object('who','rider','rule','M-Pesa code before pick-up','got',t,'want','refused 22023 Pick the order up first');

    -- Pick up, then try to hand over unpaid.
    t := pg_temp.try(rider, format($q$select public.rider_advance(%L, 'picked_up') ->> 'status'$q$, da));
    res := res || jsonb_build_object('who','rider','rule','pick up A','got',t,'want','picked_up');
    t := pg_temp.try(rider, format($q$select public.rider_advance(%L, 'delivered') ->> 'status'$q$, da));
    res := res || jsonb_build_object('who','rider','rule','delivered while unpaid','got',t,'want','refused 22023 This order is not paid. Do not hand it over.');

    -- Cash: the amount has to be the order's amount.
    t := pg_temp.try(rider, format($q$select public.rider_collect_cash(%L, 1500)::text$q$, da));
    res := res || jsonb_build_object('who','rider','rule','cash with the wrong amount','got',t,'want','refused 22023 The amount for this order is now KSh 1,570');

    -- Other people cannot record it.
    t := pg_temp.try(rider2, format($q$select public.rider_collect_cash(%L, 1570)::text$q$, da));
    res := res || jsonb_build_object('who','another rider','rule','cash on a run that is not theirs','got',t,'want','refused P0002 run not found');
    t := pg_temp.try(rider2, format($q$select public.rider_report_mpesa(%L, 'SGR7XY12AB')::text$q$, da));
    res := res || jsonb_build_object('who','another rider','rule','M-Pesa code on a run that is not theirs','got',t,'want','refused P0002 run not found');
    t := pg_temp.try(cust, format($q$select public.rider_collect_cash(%L, 1570)::text$q$, da));
    res := res || jsonb_build_object('who','customer','rule','mark own order paid in cash','got',t,'want','refused 42501');
    t := pg_temp.try(cust, format($q$select public.rider_report_mpesa(%L, 'SGR7XY12AB')::text$q$, da));
    res := res || jsonb_build_object('who','customer','rule','send an M-Pesa code for own order','got',t,'want','refused 42501');
    t := pg_temp.try(cust, format($q$select public.order_set_paid(%L, true, 'mpesa', 'SGR7XY12AB')::text$q$, a));
    res := res || jsonb_build_object('who','customer','rule','confirm own payment','got',t,'want','refused 42501');
    t := pg_temp.try(cust, format($q$with u as (update public.orders set is_paid = true where id = %L returning 1) select count(*)::text from u$q$, a));
    res := res || jsonb_build_object('who','customer','rule','edit the paid flag directly','got',t,'want','0');
    t := pg_temp.try(kitchen, format($q$select public.rider_collect_cash(%L, 1570)::text$q$, da));
    res := res || jsonb_build_object('who','kitchen','rule','record cash','got',t,'want','refused 42501');
    t := pg_temp.try(null, format($q$select public.rider_collect_cash(%L, 1570)::text$q$, da));
    res := res || jsonb_build_object('who','not signed in','rule','record cash','got',t,'want','refused 42501');
    t := pg_temp.try(null, $q$select public.payment_checks()::text$q$);
    res := res || jsonb_build_object('who','not signed in','rule','read the M-Pesa codes waiting','got',t,'want','refused 42501');
    t := pg_temp.try(rider, format($q$with u as (update public.orders set is_paid = true where id = %L returning 1) select count(*)::text from u$q$, a));
    res := res || jsonb_build_object('who','rider','rule','edit the paid flag directly','got',t,'want','0');
    t := pg_temp.try(rider, format($q$select public.order_set_paid(%L, true, 'cash')::text$q$, a));
    res := res || jsonb_build_object('who','rider','rule','use the office function to mark paid','got',t,'want','refused 42501');
    t := pg_temp.try(rider, $q$select public.payment_checks()::text$q$);
    res := res || jsonb_build_object('who','rider','rule','read the M-Pesa codes waiting','got',t,'want','refused 42501');

    -- M-Pesa: a code is sent in, and changes nothing by itself.
    t := pg_temp.try(rider, format($q$select public.rider_report_mpesa(%L, 'ABC123')::text$q$, da));
    res := res || jsonb_build_object('who','rider','rule','M-Pesa code that is too short','got',t,'want','refused 22023 An M-Pesa code is 10 letters and numbers');
    t := pg_temp.try(rider, format($q$select (j ->> 'accepted') || ' ' || (j ->> 'ref') from public.rider_report_mpesa(%L, ' sgr7 xy12ab ') j$q$, da));
    res := res || jsonb_build_object('who','rider','rule','M-Pesa code sent in, typed in small letters with spaces','got',t,'want','true SGR7XY12AB');
    t := pg_temp.try(rider, format($q$select 'paid ' || is_paid || ', code ' || pay_claim_ref || ', turned down ' || (pay_claim_rejected_at is not null) from public.rider_runs where delivery_id = %L$q$, da));
    res := res || jsonb_build_object('who','rider','rule','after sending the code the order is still unpaid','got',t,'want','paid false, code SGR7XY12AB, turned down false');
    t := pg_temp.try(rider, format($q$select public.rider_advance(%L, 'delivered') ->> 'status'$q$, da));
    res := res || jsonb_build_object('who','rider','rule','delivered while the code waits for the office','got',t,'want','refused 22023 This order is not paid');

    -- The office sees it.
    t := pg_temp.try(asst, format($q$select count(*)::text from jsonb_array_elements(public.payment_checks()) e where e ->> 'order_id' = %L and e ->> 'ref' = 'SGR7XY12AB' and (e ->> 'total_ksh')::int = 1570$q$, a));
    res := res || jsonb_build_object('who','assistant manager','rule','sees the code waiting','got',t,'want','1');
    t := pg_temp.try(asst, format($q$select public.order_set_paid(%L, true, 'mpesa', 'SGR7XY12AB')::text$q$, a));
    res := res || jsonb_build_object('who','assistant manager','rule','confirm the payment','got',t,'want','refused 42501');
    t := pg_temp.try(asst, format($q$select public.order_payment_not_found(%L)::text$q$, a));
    res := res || jsonb_build_object('who','assistant manager','rule','say the payment is not there','got',t,'want','refused 42501');
    t := pg_temp.try(mgr, format($q$select count(*)::text from jsonb_array_elements(public.payment_checks()) e where e ->> 'order_id' = %L$q$, a));
    res := res || jsonb_build_object('who','manager','rule','sees the code waiting','got',t,'want','1');
    t := pg_temp.try(mgr, format($q$with u as (update public.orders set is_paid = true where id = %L returning 1) select count(*)::text from u$q$, a));
    res := res || jsonb_build_object('who','manager','rule','edit the paid flag directly, past the functions','got',t,'want','refused P0001 payment state is recorded by a manager, not edited directly');
    t := pg_temp.try(mgr, format($q$with u as (update public.orders set cash_in_at = now() where id = %L returning 1) select count(*)::text from u$q$, a));
    res := res || jsonb_build_object('who','manager','rule','edit the cash-received time directly','got',t,'want','refused P0001 payment state is recorded by a manager, not edited directly');

    -- Not found, then sent again.
    t := pg_temp.try(mgr, format($q$select (public.order_payment_not_found(%L) ->> 'found')$q$, a));
    res := res || jsonb_build_object('who','manager','rule','says the payment is not on the till','got',t,'want','false');
    t := pg_temp.try(mgr, format($q$select count(*)::text from jsonb_array_elements(public.payment_checks()) e where e ->> 'order_id' = %L$q$, a));
    res := res || jsonb_build_object('who','manager','rule','the code no longer waits','got',t,'want','0');
    t := pg_temp.try(rider, format($q$select 'paid ' || is_paid || ', turned down ' || (pay_claim_rejected_at is not null) from public.rider_runs where delivery_id = %L$q$, da));
    res := res || jsonb_build_object('who','rider','rule','is told the office did not find it','got',t,'want','paid false, turned down true');
    t := pg_temp.try(rider, format($q$select public.rider_advance(%L, 'delivered') ->> 'status'$q$, da));
    res := res || jsonb_build_object('who','rider','rule','delivered after the office said no','got',t,'want','refused 22023 This order is not paid');
    t := pg_temp.try(rider, format($q$select (j ->> 'accepted') from public.rider_report_mpesa(%L, 'SGR7XY12AB') j$q$, da));
    res := res || jsonb_build_object('who','rider','rule','sends the code again','got',t,'want','true');

    -- The same code on a second order.
    t := pg_temp.try(rider, format($q$select public.rider_advance(%L, 'picked_up') ->> 'status'$q$, db));
    t := pg_temp.try(rider, format($q$select (j ->> 'accepted') || ' ' || (j ->> 'reason') from public.rider_report_mpesa(%L, 'SGR7XY12AB') j$q$, db));
    res := res || jsonb_build_object('who','rider','rule','the same M-Pesa code on a second order','got',t,'want','false reused');
    select count(*)::text into t from public.audit_logs l where l.action = 'order.payment_code_reused' and l.object_id = b::text;
    res := res || jsonb_build_object('who','audit trail','rule','the reused code is logged','got',t,'want','1');

    -- The manager confirms A.
    t := pg_temp.try(mgr, format($q$select (public.order_set_paid(%L, true, 'mpesa', 'sgr7xy12ab') ->> 'is_paid')$q$, a));
    res := res || jsonb_build_object('who','manager','rule','confirms the M-Pesa payment for A','got',t,'want','true');
    t := pg_temp.try(mgr, format($q$select public.order_set_paid(%L, true, 'mpesa', 'SGR7XY12AB')::text$q$, b));
    res := res || jsonb_build_object('who','manager','rule','the same code for B','got',t,'want','refused 22023 This M-Pesa code is already recorded on order');
    t := pg_temp.try(rider, format($q$select 'paid ' || is_paid || ' by ' || pay_method || ', code waiting ' || (pay_claim_ref is not null) from public.rider_runs where delivery_id = %L$q$, da));
    res := res || jsonb_build_object('who','rider','rule','sees A paid','got',t,'want','paid true by mpesa, code waiting false');
    t := pg_temp.try(rider, format($q$select public.rider_advance(%L, 'delivered') ->> 'status'$q$, da));
    res := res || jsonb_build_object('who','rider','rule','delivered once paid','got',t,'want','delivered');
    select o.status || ', ref ' || o.pay_ref into t from public.orders o where o.id = a;
    res := res || jsonb_build_object('who','database','rule','order A afterwards','got',t,'want','delivered, ref SGR7XY12AB');

    -- Cash for B.
    t := pg_temp.try(rider, format($q$select (j ->> 'is_paid') || ' ' || (j ->> 'method') from public.rider_collect_cash(%L, 900) j$q$, db));
    res := res || jsonb_build_object('who','rider','rule','records KSh 900 cash for B','got',t,'want','true cash');
    t := pg_temp.try(rider, format($q$select public.rider_collect_cash(%L, 900)::text$q$, db));
    res := res || jsonb_build_object('who','rider','rule','records the same cash twice','got',t,'want','refused 22023 This order is already paid');
    t := pg_temp.try(rider, $q$select (j ->> 'orders') || ' order, KSh ' || (j ->> 'total_ksh') from public.rider_cash() j$q$);
    res := res || jsonb_build_object('who','rider','rule','cash the rider is holding','got',t,'want','1 order, KSh 900');
    t := pg_temp.try(rider, format($q$select public.rider_advance(%L, 'failed') ->> 'status'$q$, db));
    res := res || jsonb_build_object('who','rider','rule','failed after taking the cash','got',t,'want','refused 22023 You recorded cash for this order');
    t := pg_temp.try(rider, format($q$select public.rider_advance(%L, 'delivered') ->> 'status'$q$, db));
    res := res || jsonb_build_object('who','rider','rule','delivered once the cash is recorded','got',t,'want','delivered');

    -- Nothing to pay.
    t := pg_temp.try(rider, format($q$select public.rider_advance(%L, 'picked_up') ->> 'status'$q$, dc));
    t := pg_temp.try(rider, format($q$select public.rider_advance(%L, 'delivered') ->> 'status'$q$, dc));
    res := res || jsonb_build_object('who','rider','rule','an order with nothing to pay','got',t,'want','delivered');

    -- The office receives the cash.
    t := pg_temp.try(mgr, format($q$select (e ->> 'orders') || ' order, KSh ' || (e ->> 'ksh') from jsonb_array_elements(public.finance_report(current_date - 1, current_date + 1) -> 'cash_held') e where e ->> 'rider_id' = %L$q$, rider));
    res := res || jsonb_build_object('who','manager','rule','money report: cash with the rider','got',t,'want','1 order, KSh 900');
    t := pg_temp.try(mgr, format($q$select public.rider_cash_received(%L, 800)::text$q$, rider));
    res := res || jsonb_build_object('who','manager','rule','receives the wrong amount','got',t,'want','refused 22023 This rider now holds KSh 900');
    t := pg_temp.try(asst, format($q$select public.rider_cash_received(%L, 900)::text$q$, rider));
    res := res || jsonb_build_object('who','assistant manager','rule','receives the cash','got',t,'want','refused 42501');
    t := pg_temp.try(rider, format($q$select public.rider_cash_received(%L, 900)::text$q$, rider));
    res := res || jsonb_build_object('who','rider','rule','clears own cash','got',t,'want','refused 42501');
    t := pg_temp.try(mgr, format($q$select (j ->> 'orders') || ' order, KSh ' || (j ->> 'total_ksh') from public.rider_cash_received(%L, 900) j$q$, rider));
    res := res || jsonb_build_object('who','manager','rule','receives KSh 900 from the rider','got',t,'want','1 order, KSh 900');
    t := pg_temp.try(mgr, format($q$select count(*)::text from jsonb_array_elements(public.finance_report(current_date - 1, current_date + 1) -> 'cash_held') e where e ->> 'rider_id' = %L$q$, rider));
    res := res || jsonb_build_object('who','manager','rule','money report afterwards: nothing with the rider','got',t,'want','0');
    t := pg_temp.try(mgr, format($q$select public.rider_cash_received(%L, 0)::text$q$, rider));
    res := res || jsonb_build_object('who','manager','rule','receives again','got',t,'want','refused 22023 This rider holds no cash');
    t := pg_temp.try(rider, $q$select (j ->> 'orders') || ' orders, KSh ' || (j ->> 'total_ksh') from public.rider_cash() j$q$);
    res := res || jsonb_build_object('who','rider','rule','cash the rider is holding afterwards','got',t,'want','0 orders, KSh 0');

    -- What was written down.
    select string_agg(x.action || ' ' || x.n, ', ' order by x.action) into t from (
      select l.action, count(*) as n from public.audit_logs l
       where l.object_id in (a::text, b::text, c::text, rider::text) and l.id > (select coalesce(max(id), 0) from public.audit_logs) - 50
         and l.action in ('order.payment', 'order.payment_reported', 'order.payment_not_found', 'order.payment_code_reused', 'rider.cash_received')
       group by l.action) x;
    res := res || jsonb_build_object('who','audit trail','rule','every step is logged','got',t,
      'want','order.payment 2, order.payment_code_reused 1, order.payment_not_found 1, order.payment_reported 2, rider.cash_received 1');

    raise exception 'rollback' using errcode = 'P9999';
  exception when sqlstate 'P9999' then null;
  end;

  -- After the rollback: nothing above was kept.
  select count(*) into n from public.orders;
  res := res || jsonb_build_object('who','afterwards','rule','no test order is left','got',n::text,'want',orders0::text);
  select count(*) into n from public.audit_logs;
  res := res || jsonb_build_object('who','afterwards','rule','no audit row is left','got',n::text,'want',audits0::text);

  return query
    select e->>'who', e->>'rule', e->>'got', e->>'want', (e->>'got') like replace(replace(e->>'want', '%', '\%'), '_', '\_') || '%'
      from jsonb_array_elements(res) e;
end $f$;
select * from pg_temp.rider_payment_check();
