-- Payment before hand-over, on the rider's page.
--
-- A rider can no longer mark an order delivered while it is unpaid.
--   * Cash: the rider records it (rider_collect_cash). The order is paid at
--     once, and the cash shows as held by that rider until the office
--     receives it (rider_cash_received).
--   * M-Pesa: the rider cannot confirm it. A message on the customer's phone
--     proves nothing. The rider sends the code (rider_report_mpesa); the
--     order stays unpaid until a manager has seen the money on the till and
--     confirms it (order_set_paid), or says it is not there
--     (order_payment_not_found). A code already used on another order is
--     refused.
--   * Later, with M-Pesa Express (STK push) registered, the till's own answer
--     can mark the order paid through the same columns. Nothing here needs to
--     change for that.
--
-- Applied to the live project as migration `rider_payment_gate`.
-- Guide: docs/rider-payments.md. Check: docs/checks/rider-payment-check.sql.

-- 1. Columns ----------------------------------------------------------------

alter table public.orders
  add column if not exists paid_by              uuid references public.profiles(id) on delete set null,
  add column if not exists cash_in_at           timestamptz,
  add column if not exists cash_in_by           uuid references public.profiles(id) on delete set null,
  add column if not exists pay_claim_ref        text,
  add column if not exists pay_claim_at         timestamptz,
  add column if not exists pay_claim_by         uuid references public.profiles(id) on delete set null,
  add column if not exists pay_claim_rejected_at timestamptz;

comment on column public.orders.paid_by is 'Who recorded the payment: a manager at the office, or the rider who took the cash.';
comment on column public.orders.cash_in_at is 'When the office received the cash. Null on a cash order means the rider in paid_by still holds it.';
comment on column public.orders.pay_claim_ref is 'M-Pesa code a rider sent in for the office to check. Not proof of payment.';
comment on column public.orders.pay_claim_rejected_at is 'Set when the office could not find the payment for pay_claim_ref.';

create index if not exists orders_pay_claim_idx on public.orders (pay_claim_at)
  where pay_claim_at is not null and not is_paid;
create index if not exists orders_cash_held_idx on public.orders (paid_by)
  where is_paid and pay_method = 'cash' and cash_in_at is null;

-- 2. Nobody edits payment columns by hand, the new ones included -------------

create or replace function public.guard_payment_columns()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if new.is_paid is distinct from old.is_paid
     or new.pay_ref is distinct from old.pay_ref
     or new.pay_method is distinct from old.pay_method
     or new.paid_at is distinct from old.paid_at
     or new.paid_by is distinct from old.paid_by
     or new.cash_in_at is distinct from old.cash_in_at
     or new.cash_in_by is distinct from old.cash_in_by
     or new.pay_claim_ref is distinct from old.pay_claim_ref
     or new.pay_claim_at is distinct from old.pay_claim_at
     or new.pay_claim_by is distinct from old.pay_claim_by
     or new.pay_claim_rejected_at is distinct from old.pay_claim_rejected_at then
    if auth.role() <> 'service_role'
       and coalesce(current_setting('nyama.system_write', true), 'off') <> 'on' then
      raise exception 'payment state is recorded by a manager, not edited directly';
    end if;
  end if;
  return new;
end $function$;

-- 3. What the rider reads -----------------------------------------------------
-- New columns go at the end: a view keeps the order of the ones it has.

create or replace view public.rider_runs as
 select d.id as delivery_id,
    d.order_id,
    d.status as delivery_status,
    d.created_at,
    o.receiver,
    o.receiver_phone,
    o.drop_address,
    o.drop_lat,
    o.drop_lng,
    o.drop_note,
    o.total_ksh,
    o.is_paid,
    o.cook_status,
    o.due_from,
    o.due_by,
    o.is_scheduled,
    coalesce(( select jsonb_agg(jsonb_build_object('name', i.name_snapshot, 'qty', i.qty, 'unit', i.unit) order by i.created_at, i.name_snapshot) as jsonb_agg
           from public.order_items i
          where i.order_id = o.id), '[]'::jsonb) as items,
    o.subtotal_ksh,
    o.delivery_fee_ksh,
    o.pay_method,
    o.pay_claim_ref,
    o.pay_claim_at,
    o.pay_claim_rejected_at
   from public.deliveries d
     join public.orders o on o.id = d.order_id
  where d.rider_id = auth.uid() and (d.status = any (array['assigned'::text, 'picked_up'::text])) and public.my_role() = 'rider'::public.app_role;

-- 4. Delivered needs a paid order ---------------------------------------------

create or replace function public.rider_advance(p_delivery_id uuid, p_next text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  cur text; owner uuid; v_due timestamptz; v_cook text; v_returned text;
  v_paid boolean; v_total integer; v_method text; v_paid_by uuid; v_cash_in timestamptz;
begin
  if public.my_role() is distinct from 'rider' then
    raise exception 'not permitted for role %', coalesce(public.my_role()::text, 'anon')
      using errcode = '42501';
  end if;

  select d.status, d.rider_id, o.due_from, o.cook_status, o.kitchen_return_reason,
         o.is_paid, o.total_ksh, o.pay_method, o.paid_by, o.cash_in_at
    into cur, owner, v_due, v_cook, v_returned, v_paid, v_total, v_method, v_paid_by, v_cash_in
    from public.deliveries d
    join public.orders o on o.id = d.order_id
   where d.id = p_delivery_id
     for update of o;
  if cur is null or owner is distinct from auth.uid() then
    raise exception 'run not found' using errcode = 'P0002';
  end if;

  if (cur, p_next) not in (('assigned','picked_up'),('picked_up','delivered'),('picked_up','failed')) then
    raise exception 'cannot move a run from % to %', cur, p_next using errcode = '22023';
  end if;

  if p_next = 'picked_up'
     and (v_due at time zone 'Africa/Nairobi')::date > (now() at time zone 'Africa/Nairobi')::date then
    raise exception 'this run is booked for a later day' using errcode = '22023';
  end if;

  -- An order the manager sent back (or changed after cooking started) stays
  -- with the kitchen until the kitchen marks it ready again.
  if p_next = 'picked_up' and v_returned is not null and v_cook in ('accepted', 'preparing') then
    raise exception 'The kitchen is fixing this order. Wait until it is ready again.' using errcode = '22023';
  end if;

  -- No hand-over without payment. The order row is locked above, so a payment
  -- cannot be undone between this check and the update.
  if p_next = 'delivered' and not v_paid and v_total > 0 then
    raise exception 'This order is not paid. Do not hand it over. Record the cash, or wait for the office to confirm the M-Pesa payment.'
      using errcode = '22023';
  end if;

  -- Cash the rider took is not left hanging on an order marked failed.
  if p_next = 'failed' and v_paid and v_method = 'cash' and v_paid_by = auth.uid() and v_cash_in is null then
    raise exception 'You recorded cash for this order. Hand it over and mark it delivered, or ask the office to undo the payment.'
      using errcode = '22023';
  end if;

  update public.deliveries set status = p_next where id = p_delivery_id;
  return jsonb_build_object('delivery_id', p_delivery_id, 'status', p_next);
end $function$;

-- 5. The rider records cash -----------------------------------------------------

create or replace function public.rider_collect_cash(p_delivery_id uuid, p_amount integer)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_actor  public.app_role := public._actor_role(array['rider']::public.app_role[], false);
  v_order  uuid; v_run text; v_owner uuid; v_total integer; v_paid boolean; v_status text;
begin
  select d.order_id, d.status, d.rider_id, o.total_ksh, o.is_paid, o.status
    into v_order, v_run, v_owner, v_total, v_paid, v_status
    from public.deliveries d
    join public.orders o on o.id = d.order_id
   where d.id = p_delivery_id
     for update of o;
  if v_order is null or v_owner is distinct from auth.uid() then
    raise exception 'run not found' using errcode = 'P0002';
  end if;
  if v_status = 'cancelled' then
    raise exception 'This order was cancelled. Do not take money for it.' using errcode = '22023';
  end if;
  if v_paid then
    raise exception 'This order is already paid.' using errcode = '22023';
  end if;
  if v_run <> 'picked_up' then
    raise exception 'Pick the order up first. Cash is recorded when you are with the customer.' using errcode = '22023';
  end if;
  if p_amount is distinct from v_total then
    raise exception 'The amount for this order is now KSh %. Check the order and try again.', to_char(v_total, 'FM999,999,999')
      using errcode = '22023';
  end if;

  perform set_config('nyama.system_write', 'on', true);
  update public.orders o
     set is_paid = true, pay_method = 'cash', pay_ref = null, paid_at = now(), paid_by = auth.uid(),
         cash_in_at = null, cash_in_by = null,
         pay_claim_ref = null, pay_claim_at = null, pay_claim_by = null, pay_claim_rejected_at = null
   where o.id = v_order;
  perform set_config('nyama.system_write', 'off', true);

  insert into public.audit_logs (actor_id, action, object_type, object_id, details, ip)
  values (auth.uid(), 'order.payment', 'orders', v_order::text,
          jsonb_build_object('paid', true, 'was_paid', false, 'method', 'cash', 'ref', null,
                             'total_ksh', v_total, 'collected_by', 'rider'),
          inet_client_addr());
  return jsonb_build_object('order_id', v_order, 'is_paid', true, 'method', 'cash', 'total_ksh', v_total);
end $function$;

-- 6. The rider sends an M-Pesa code for the office to check ----------------------

create or replace function public.rider_report_mpesa(p_delivery_id uuid, p_ref text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_actor  public.app_role := public._actor_role(array['rider']::public.app_role[], false);
  v_ref    text := upper(regexp_replace(coalesce(p_ref, ''), '[^A-Za-z0-9]', '', 'g'));
  v_order  uuid; v_run text; v_owner uuid; v_total integer; v_paid boolean; v_status text;
  v_other  uuid;
begin
  if v_ref !~ '^[A-Z0-9]{10}$' or v_ref !~ '[A-Z]' then
    raise exception 'An M-Pesa code is 10 letters and numbers, like SGR7XY12AB. Check it and type it again.'
      using errcode = '22023';
  end if;

  select d.order_id, d.status, d.rider_id, o.total_ksh, o.is_paid, o.status
    into v_order, v_run, v_owner, v_total, v_paid, v_status
    from public.deliveries d
    join public.orders o on o.id = d.order_id
   where d.id = p_delivery_id
     for update of o;
  if v_order is null or v_owner is distinct from auth.uid() then
    raise exception 'run not found' using errcode = 'P0002';
  end if;
  if v_status = 'cancelled' then
    raise exception 'This order was cancelled. Do not take money for it.' using errcode = '22023';
  end if;
  if v_paid then
    raise exception 'This order is already paid.' using errcode = '22023';
  end if;
  if v_run <> 'picked_up' then
    raise exception 'Pick the order up first. Payment is checked when you are with the customer.' using errcode = '22023';
  end if;

  -- One M-Pesa payment pays one order. The same code shown twice is the
  -- commonest trick, and the easiest to catch.
  select o.id into v_other
    from public.orders o
   where o.id <> v_order
     and (upper(regexp_replace(coalesce(o.pay_ref, ''), '[^A-Za-z0-9]', '', 'g')) = v_ref
          or (o.pay_claim_ref = v_ref and o.pay_claim_rejected_at is null))
   limit 1;
  if v_other is not null then
    insert into public.audit_logs (actor_id, action, object_type, object_id, details, ip)
    values (auth.uid(), 'order.payment_code_reused', 'orders', v_order::text,
            jsonb_build_object('ref', v_ref, 'total_ksh', v_total, 'other_order', v_other),
            inet_client_addr());
    return jsonb_build_object('order_id', v_order, 'accepted', false, 'reason', 'reused',
      'message', 'This M-Pesa code is already on another order. Do not hand over. Call the office.');
  end if;

  perform set_config('nyama.system_write', 'on', true);
  update public.orders o
     set pay_claim_ref = v_ref, pay_claim_at = now(), pay_claim_by = auth.uid(), pay_claim_rejected_at = null
   where o.id = v_order;
  perform set_config('nyama.system_write', 'off', true);

  insert into public.audit_logs (actor_id, action, object_type, object_id, details, ip)
  values (auth.uid(), 'order.payment_reported', 'orders', v_order::text,
          jsonb_build_object('method', 'mpesa', 'ref', v_ref, 'total_ksh', v_total),
          inet_client_addr());
  return jsonb_build_object('order_id', v_order, 'accepted', true, 'ref', v_ref);
end $function$;

-- 7. The office: confirm, or say the money is not there ---------------------------

create or replace function public.order_set_paid(p_order uuid, p_paid boolean, p_method text default 'cash'::text, p_ref text default null::text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_actor  public.app_role := public._actor_role(array['manager', 'admin']::public.app_role[], true);
  v_status text;
  v_total  integer;
  v_was    boolean;
  v_ref    text := nullif(left(btrim(coalesce(p_ref, '')), 60), '');
  v_claim  text;
  v_rider  uuid;
  v_other  uuid;
begin
  if p_paid is null then
    raise exception 'Say paid or not paid.' using errcode = '22023';
  end if;
  if p_paid and (p_method is null or p_method not in ('cash', 'mpesa')) then
    raise exception 'Choose cash or M-Pesa.' using errcode = '22023';
  end if;
  select o.status, o.total_ksh, o.is_paid, o.pay_claim_ref, o.pay_claim_by
    into v_status, v_total, v_was, v_claim, v_rider
    from public.orders o where o.id = p_order for update;
  if v_status is null then
    raise exception 'Order not found.' using errcode = 'P0002';
  end if;
  if p_paid and v_status = 'cancelled' then
    raise exception 'This order was cancelled.' using errcode = '22023';
  end if;

  if p_paid and p_method = 'mpesa' and v_ref is not null then
    v_ref := upper(v_ref);
    select o.id into v_other
      from public.orders o
     where o.id <> p_order and o.is_paid and o.pay_method = 'mpesa'
       and upper(regexp_replace(coalesce(o.pay_ref, ''), '[^A-Za-z0-9]', '', 'g'))
           = regexp_replace(v_ref, '[^A-Za-z0-9]', '', 'g')
     limit 1;
    if v_other is not null then
      raise exception 'This M-Pesa code is already recorded on order #%. One payment pays one order.', left(v_other::text, 6)
        using errcode = '22023';
    end if;
  end if;

  perform set_config('nyama.system_write', 'on', true);
  update public.orders o
     set is_paid    = p_paid,
         pay_method = case when p_paid then p_method end,
         pay_ref    = case when p_paid then v_ref end,
         paid_at    = case when p_paid then now() end,
         paid_by    = case when p_paid then auth.uid() end,
         -- Cash recorded at the office is in the till already.
         cash_in_at = case when p_paid and p_method = 'cash' then now() end,
         cash_in_by = case when p_paid and p_method = 'cash' then auth.uid() end,
         pay_claim_ref = null, pay_claim_at = null, pay_claim_by = null, pay_claim_rejected_at = null
   where o.id = p_order;
  perform set_config('nyama.system_write', 'off', true);

  insert into public.audit_logs (actor_id, action, object_type, object_id, details, ip)
  values (auth.uid(), 'order.payment', 'orders', p_order::text,
          jsonb_strip_nulls(jsonb_build_object('paid', p_paid, 'was_paid', v_was, 'method', case when p_paid then p_method end,
                             'ref', v_ref, 'total_ksh', v_total,
                             'reported_ref', case when p_paid then v_claim end,
                             'rider_id', case when p_paid and v_claim is not null then v_rider end)),
          inet_client_addr());
  return jsonb_build_object('order_id', p_order, 'is_paid', p_paid);
end $function$;

create or replace function public.order_payment_not_found(p_order uuid)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_actor public.app_role := public._actor_role(array['manager', 'admin']::public.app_role[], true);
  v_claim text; v_rider uuid; v_total integer; v_paid boolean; v_found boolean := false;
begin
  select true, o.pay_claim_ref, o.pay_claim_by, o.total_ksh, o.is_paid
    into v_found, v_claim, v_rider, v_total, v_paid
    from public.orders o where o.id = p_order for update;
  if not coalesce(v_found, false) then
    raise exception 'Order not found.' using errcode = 'P0002';
  end if;
  if v_paid then
    raise exception 'This order is already paid.' using errcode = '22023';
  end if;
  if v_claim is null then
    raise exception 'No M-Pesa code is waiting on this order.' using errcode = '22023';
  end if;

  perform set_config('nyama.system_write', 'on', true);
  update public.orders o set pay_claim_rejected_at = now() where o.id = p_order;
  perform set_config('nyama.system_write', 'off', true);

  insert into public.audit_logs (actor_id, action, object_type, object_id, details, ip)
  values (auth.uid(), 'order.payment_not_found', 'orders', p_order::text,
          jsonb_strip_nulls(jsonb_build_object('ref', v_claim, 'total_ksh', v_total, 'rider_id', v_rider)),
          inet_client_addr());
  return jsonb_build_object('order_id', p_order, 'ref', v_claim, 'found', false);
end $function$;

-- M-Pesa codes waiting for the office. Read by the manager's screen every few seconds.
create or replace function public.payment_checks()
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_actor public.app_role := public._actor_role(array['manager', 'admin', 'assistant_manager']::public.app_role[], false);
begin
  return (
    select coalesce(jsonb_agg(to_jsonb(c) order by c.reported_at, c.order_id), '[]'::jsonb)
      from (
        select o.id as order_id, o.receiver, o.receiver_phone, o.total_ksh,
               o.pay_claim_ref as ref, o.pay_claim_at as reported_at,
               coalesce(nullif(btrim(p.full_name), ''), 'Rider') as rider, p.phone as rider_phone
          from public.orders o
          left join public.profiles p on p.id = o.pay_claim_by
         where o.pay_claim_at is not null and o.pay_claim_rejected_at is null
           and not o.is_paid and o.status <> 'cancelled'
      ) c
  );
end $function$;

-- 8. Cash the riders hold ----------------------------------------------------------

create or replace function public.rider_cash()
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_actor public.app_role := public._actor_role(array['rider']::public.app_role[], false);
begin
  return (
    select jsonb_build_object('orders', count(*), 'total_ksh', coalesce(sum(o.total_ksh), 0))
      from public.orders o
     where o.is_paid and o.pay_method = 'cash' and o.cash_in_at is null and o.paid_by = auth.uid()
  );
end $function$;

create or replace function public.rider_cash_received(p_rider uuid, p_amount integer)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_actor public.app_role := public._actor_role(array['manager', 'admin']::public.app_role[], true);
  v_n integer; v_sum integer; v_ids uuid[];
begin
  with held as (
    select o.id, o.total_ksh from public.orders o
     where o.is_paid and o.pay_method = 'cash' and o.cash_in_at is null and o.paid_by = p_rider
       for update
  )
  select count(*), coalesce(sum(h.total_ksh), 0), array_agg(h.id) into v_n, v_sum, v_ids from held h;

  if v_n = 0 then
    raise exception 'This rider holds no cash.' using errcode = '22023';
  end if;
  if p_amount is distinct from v_sum then
    raise exception 'This rider now holds KSh %. Count again and try again.', to_char(v_sum, 'FM999,999,999')
      using errcode = '22023';
  end if;

  perform set_config('nyama.system_write', 'on', true);
  update public.orders o set cash_in_at = now(), cash_in_by = auth.uid() where o.id = any (v_ids);
  perform set_config('nyama.system_write', 'off', true);

  insert into public.audit_logs (actor_id, action, object_type, object_id, details, ip)
  values (auth.uid(), 'rider.cash_received', 'profiles', p_rider::text,
          jsonb_build_object('orders', v_n, 'total_ksh', v_sum, 'order_ids', to_jsonb(v_ids)),
          inet_client_addr());
  return jsonb_build_object('rider_id', p_rider, 'orders', v_n, 'total_ksh', v_sum);
end $function$;

-- The money report gains one list: cash each rider has recorded and not yet
-- handed in. It is not tied to the report's days: cash from last week that is
-- still out must not drop off the screen. Everything else is as it was.
create or replace function public.finance_report(p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_actor public.app_role := public._actor_role(array['manager', 'admin']::public.app_role[], false);
  v_out   jsonb;
begin
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then
    raise exception 'Pick a range of up to one year.' using errcode = '22023';
  end if;

  with o as (
    select x.id, x.status, x.fulfilment, x.receiver, x.total_ksh, x.is_paid, x.pay_method, x.due_by,
           coalesce(x.subtotal_ksh, x.total_ksh) as items_ksh,
           coalesce(x.delivery_fee_ksh, 0) as fee_ksh,
           (x.due_from at time zone 'Africa/Nairobi')::date as day,
           x.status in ('delivered', 'collected') as done,
           x.status in ('cancelled', 'failed') as lost
      from public.orders x
     where (x.due_from at time zone 'Africa/Nairobi')::date between p_from and p_to
  )
  select jsonb_build_object(
    'from', p_from,
    'to', p_to,
    'totals', (
      select jsonb_build_object(
        'orders', count(*),
        'completed', count(*) filter (where o.done),
        'open', count(*) filter (where not o.done and not o.lost),
        'cancelled', count(*) filter (where o.status = 'cancelled'),
        'failed', count(*) filter (where o.status = 'failed'),
        'sales_ksh', coalesce(sum(o.total_ksh) filter (where o.done), 0),
        'items_ksh', coalesce(sum(o.items_ksh) filter (where o.done), 0),
        'delivery_fees_ksh', coalesce(sum(o.fee_ksh) filter (where o.done), 0),
        'open_ksh', coalesce(sum(o.total_ksh) filter (where not o.done and not o.lost), 0),
        'lost_ksh', coalesce(sum(o.total_ksh) filter (where o.lost), 0),
        'collected_ksh', coalesce(sum(o.total_ksh) filter (where o.is_paid and not o.lost), 0),
        'outstanding_ksh', coalesce(sum(o.total_ksh) filter (where o.done and not o.is_paid), 0)
      ) from o
    ),
    'days', (
      select coalesce(jsonb_agg(to_jsonb(d) order by d.day), '[]'::jsonb)
        from (
          select o.day,
                 count(*) filter (where not o.lost) as orders,
                 coalesce(sum(o.total_ksh) filter (where o.done), 0) as sales_ksh,
                 coalesce(sum(o.total_ksh) filter (where not o.done and not o.lost), 0) as open_ksh,
                 coalesce(sum(o.total_ksh) filter (where o.is_paid and not o.lost), 0) as collected_ksh,
                 coalesce(sum(o.total_ksh) filter (where o.done and not o.is_paid), 0) as outstanding_ksh,
                 count(*) filter (where o.lost) as lost
            from o group by o.day
        ) d
    ),
    'fulfilment', (
      select coalesce(jsonb_agg(to_jsonb(f) order by f.fulfilment), '[]'::jsonb)
        from (
          select o.fulfilment, count(*) as orders, coalesce(sum(o.total_ksh), 0) as sales_ksh
            from o where o.done group by o.fulfilment
        ) f
    ),
    'methods', (
      select coalesce(jsonb_agg(to_jsonb(m) order by m.method), '[]'::jsonb)
        from (
          select coalesce(o.pay_method, 'not recorded') as method, count(*) as orders,
                 coalesce(sum(o.total_ksh), 0) as ksh
            from o where o.is_paid and not o.lost group by 1
        ) m
    ),
    'items', (
      select coalesce(jsonb_agg(to_jsonb(i) order by i.revenue_ksh desc, i.name), '[]'::jsonb)
        from (
          select oi.name_snapshot as name, oi.unit, sum(oi.qty) as qty,
                 sum(oi.qty * oi.unit_price_ksh) as revenue_ksh
            from public.order_items oi
            join o on o.id = oi.order_id
           where o.done
           group by oi.name_snapshot, oi.unit
           order by 4 desc
           limit 20
        ) i
    ),
    'riders', (
      select coalesce(jsonb_agg(to_jsonb(r) order by r.to_hand_in_ksh desc, r.rider), '[]'::jsonb)
        from (
          select coalesce(p.full_name, 'Rider') as rider, count(*) as delivered,
                 coalesce(sum(o.total_ksh), 0) as delivered_ksh,
                 coalesce(sum(o.total_ksh) filter (where not o.is_paid), 0) as to_hand_in_ksh
            from public.deliveries dl
            join o on o.id = dl.order_id
            left join public.profiles p on p.id = dl.rider_id
           where dl.status = 'delivered'
           group by dl.rider_id, p.full_name
        ) r
    ),
    'unpaid', (
      select coalesce(jsonb_agg(to_jsonb(u) order by u.day, u.due_by), '[]'::jsonb)
        from (
          select o.id, o.receiver, o.total_ksh, o.fulfilment, o.status, o.day, o.due_by,
                 p.full_name as rider
            from o
            left join public.deliveries dl on dl.order_id = o.id
            left join public.profiles p on p.id = dl.rider_id
           where o.done and not o.is_paid
           order by o.day, o.due_by
           limit 100
        ) u
    ),
    'cash_held', (
      select coalesce(jsonb_agg(to_jsonb(h) order by h.ksh desc, h.rider), '[]'::jsonb)
        from (
          select x.paid_by as rider_id,
                 coalesce(nullif(btrim(p.full_name), ''), 'Rider') as rider,
                 count(*) as orders,
                 coalesce(sum(x.total_ksh), 0) as ksh,
                 min(x.paid_at) as since
            from public.orders x
            left join public.profiles p on p.id = x.paid_by
           where x.is_paid and x.pay_method = 'cash' and x.cash_in_at is null and x.paid_by is not null
           group by x.paid_by, p.full_name
        ) h
    )
  ) into v_out;

  return v_out;
end $function$;

-- 9. Who may call what ----------------------------------------------------------------

revoke all on function public.rider_collect_cash(uuid, integer) from public, anon;
revoke all on function public.rider_report_mpesa(uuid, text) from public, anon;
revoke all on function public.order_payment_not_found(uuid) from public, anon;
revoke all on function public.payment_checks() from public, anon;
revoke all on function public.rider_cash() from public, anon;
revoke all on function public.rider_cash_received(uuid, integer) from public, anon;
grant execute on function public.rider_collect_cash(uuid, integer) to authenticated;
grant execute on function public.rider_report_mpesa(uuid, text) to authenticated;
grant execute on function public.order_payment_not_found(uuid) to authenticated;
grant execute on function public.payment_checks() to authenticated;
grant execute on function public.rider_cash() to authenticated;
grant execute on function public.rider_cash_received(uuid, integer) to authenticated;
