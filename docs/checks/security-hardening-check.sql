-- Security check: what an attacker would try, run against the real database
-- with the rights of each kind of account, plus checks that honest work still
-- goes through. Covers what `docs/security-hardening-schema.sql` closed and the
-- rules that were already in place.
--
-- Run the whole file as one query. Every row should have ok = true; a row with
-- ok = false comes first and is either a hole (kind "attack") or something
-- broken (kind "works"). Nothing is kept: all of it runs in a block that is
-- rolled back, and the "afterwards" rows prove it. Needs one active account of
-- every role.

create or replace function pg_temp.try(p_as uuid, p_sql text, p_aal text default 'aal2') returns text language plpgsql as $f$
declare t text; v_meta jsonb;
begin
  begin
    if p_as is null then
      perform set_config('request.jwt.claims', '{"role":"anon"}', true);
      set local role anon;
    else
      select raw_app_meta_data into v_meta from auth.users where id = p_as;
      perform set_config('request.jwt.claims', json_build_object('sub', p_as, 'role', 'authenticated',
        'aal', p_aal, 'app_metadata', v_meta)::text, true);
      set local role authenticated;
    end if;
    execute p_sql into t;
    reset role;
    return coalesce(t, 'null');
  exception when others then
    reset role;
    return 'refused ' || sqlstate || ' ' || left(sqlerrm, 110);
  end;
end $f$;

create or replace function pg_temp.security_probe() returns table(kind text, who text, attempt text, got text, want text, ok boolean)
language plpgsql as $f$
declare
  deny constant text := '^(0$|refused (42501|P0001|P0002) )';
  res jsonb := '[]'::jsonb;
  ids jsonb; r record; k text; q text; t text; n bigint;
  cust uuid; rider uuid; kitchen uuid; asst uuid; mgr uuid; adm uuid;
  item uuid; ord uuid; own uuid; own2 uuid; run uuid;
  orders0 bigint; audits0 bigint; price0 integer; hours0 text; hours1 text;
  one_order text;
begin
  select p.id into cust from public.profiles p where p.role = 'customer' and p.is_active order by p.id limit 1;
  select p.id into rider from public.profiles p where p.role = 'rider' and p.is_active order by p.id limit 1;
  select p.id into kitchen from public.profiles p where p.role = 'kitchen' and p.is_active order by p.id limit 1;
  select p.id into asst from public.profiles p where p.role = 'assistant_manager' and p.is_active order by p.id limit 1;
  select p.id into mgr from public.profiles p where p.role = 'manager' and p.is_active order by p.id limit 1;
  select p.id into adm from public.profiles p where p.role = 'admin' and p.is_active order by p.id limit 1;
  select m.id, m.price_ksh into item, price0 from public.menu_items m where m.is_available order by m.price_ksh desc limit 1;
  select count(*) into orders0 from public.orders;
  select count(*) into audits0 from public.audit_logs;
  select string_agg(code || ' ' || label || ' ' || start_time || '-' || end_time, ', ' order by code) into hours0 from public.shifts;

  begin
    -- Somebody else's order, the customer's own order once the kitchen has
    -- started, the customer's own fresh order, and an order out with the rider.
    insert into public.orders (customer_id, subtotal_ksh, delivery_fee_ksh, total_ksh, receiver, receiver_phone, drop_address, cook_status)
      values (adm, 1370, 200, 1570, 'Probe target', '+254700000000', 'Probe street', 'ready') returning id into ord;
    insert into public.orders (customer_id, subtotal_ksh, delivery_fee_ksh, total_ksh, receiver, receiver_phone, drop_address)
      values (cust, 1370, 200, 1570, 'Probe own', '+254700000001', 'Probe street') returning id into own;
    perform set_config('nyama.system_write', 'on', true);
    update public.orders set cook_status = 'preparing' where id = own;   -- the trigger rolls the status up
    perform set_config('nyama.system_write', 'off', true);
    insert into public.orders (customer_id, subtotal_ksh, delivery_fee_ksh, total_ksh, receiver, receiver_phone, drop_address)
      values (cust, 700, 200, 900, 'Probe fresh', '+254700000002', 'Probe street') returning id into own2;
    insert into public.orders (customer_id, subtotal_ksh, delivery_fee_ksh, total_ksh, receiver, receiver_phone, drop_address, cook_status)
      values (adm, 700, 200, 900, 'Probe run', '+254700000003', 'Probe street', 'ready') returning id into run;
    insert into public.deliveries (order_id, rider_id) values (run, rider);

    ids := jsonb_build_object('visitor', null, 'customer', cust, 'rider', rider, 'kitchen', kitchen,
      'assistant manager', asst, 'manager', mgr, 'admin', adm);

    -- Orders: a forged price and an oversized note. Run before anything below
    -- touches the menu, so the price charged is compared with the real one.
    one_order := replace($q$select (public.place_order(jsonb_build_object('fulfilment','pickup','when','scheduled','slot_date', s.slot_date, 'window_code', s.window_code, 'receiver','Probe','receiver_phone','0712345678', 'total_ksh', 1, 'subtotal_ksh', 1, 'items', jsonb_build_array(jsonb_build_object('menu_item_id', '{item}', 'qty', {qty}, 'unit_price_ksh', 1, 'note', {note})))) ->> 'total_ksh') from (select * from public.delivery_slots('pickup') d where d.available order by d.starts_at desc limit 1) s$q$, '{item}', item::text);
    t := pg_temp.try(cust, replace(replace(one_order, '{qty}', '1'), '{note}', $q$'ok'$q$));
    res := res || jsonb_build_object('kind', 'attack', 'who', 'customer', 'attempt', 'order with a forged price of KSh 1',
      'got', t, 'want', price0 || ' (the real price)', 'ok', t = price0::text);
    t := pg_temp.try(cust, replace(replace(one_order, '{qty}', '99'), '{note}', $q$repeat('A', 100000)$q$));
    res := res || jsonb_build_object('kind', 'attack', 'who', 'customer', 'attempt', 'order line with a 100,000-character note',
      'got', t, 'want', 'refused: too long', 'ok', t ~ '^refused (23514|22023) ');

    for r in
      select * from (values
      ------------------------------------------------------------------ attacks: not signed in
      ('attack', 'visitor', 'read all orders', $q$select count(*)::text from public.orders$q$, null, null),
      ('attack', 'visitor', 'read all accounts (names, phones)', $q$select count(*)::text from public.profiles$q$, null, null),
      ('attack', 'visitor', 'read order lines', $q$select count(*)::text from public.order_items$q$, null, null),
      ('attack', 'visitor', 'read deliveries', $q$select count(*)::text from public.deliveries$q$, null, null),
      ('attack', 'visitor', 'read the audit trail', $q$select count(*)::text from public.audit_logs$q$, null, null),
      ('attack', 'visitor', 'read the kitchen queue', $q$select count(*)::text from public.kitchen_queue$q$, null, null),
      ('attack', 'visitor', 'read rider runs', $q$select count(*)::text from public.rider_runs$q$, null, null),
      ('attack', 'visitor', 'read stock', $q$select count(*)::text from public.stock_levels$q$, null, null),
      ('attack', 'visitor', 'read how many staff are on each shift', $q$select count(*)::text from public.shift_board$q$, null, null),
      ('attack', 'visitor', 'change the opening hours through shift_board', $q$with x as (update public.shift_board set start_time = '03:00', end_time = '03:01' returning 1) select count(*)::text from x$q$, null, null),
      ('attack', 'visitor', 'rename the shifts through shift_board', $q$with x as (update public.shift_board set label = 'HACKED' returning 1) select count(*)::text from x$q$, null, null),
      ('attack', 'visitor', 'delete the shifts through shift_board', $q$with x as (delete from public.shift_board returning 1) select count(*)::text from x$q$, null, null),
      ('attack', 'visitor', 'place an order without an account', $q$select public.place_order('{}'::jsonb)::text$q$, null, null),
      ('attack', 'visitor', 'write to the audit trail', $q$with x as (insert into public.audit_logs (action, object_type, object_id) values ('probe', 'orders', 'x') returning 1) select count(*)::text from x$q$, null, null),
      ('attack', 'visitor', 'set every price to KSh 1', $q$with x as (update public.menu_items set price_ksh = 1 returning 1) select count(*)::text from x$q$, null, null),
      ('attack', 'visitor', 'set the delivery fee to 0', $q$with x as (update public.shop_settings set delivery_fee_ksh = 0 returning 1) select count(*)::text from x$q$, null, null),
      ('attack', 'visitor', 'read the money report', $q$select public.finance_report(current_date - 30, current_date)::text$q$, null, null),
      ------------------------------------------------------------------ attacks: customer
      ('attack', 'customer', 'read other customers'' orders', $q$select count(*)::text from public.orders where customer_id <> '{customer}'$q$, null, null),
      ('attack', 'customer', 'read other accounts', $q$select count(*)::text from public.profiles where id <> '{customer}'$q$, null, null),
      ('attack', 'customer', 'make own account an admin', $q$with x as (update public.profiles set role = 'admin' where id = '{customer}' returning 1) select count(*)::text from x$q$, null, null),
      ('attack', 'customer', 'make own account a manager through the staff function', $q$select public.staff_set_role('{customer}', 'manager')::text$q$, null, null),
      ('attack', 'customer', 'register a staff account', $q$select public.staff_register('Probe', 'probe-x@example.com', '0712345678', 'rider', 12)::text$q$, null, null),
      ('attack', 'customer', 'reset the manager''s password', $q$select public.staff_reset_password('{manager}')::text$q$, null, null),
      ('attack', 'customer', 'mark somebody''s order paid', $q$with x as (update public.orders set is_paid = true where id = '{ord}' returning 1) select count(*)::text from x$q$, null, null),
      ('attack', 'customer', 'mark an order paid through the manager function', $q$select public.order_set_paid('{ord}', true, 'cash', null)::text$q$, null, null),
      ('attack', 'customer', 'insert an order at a made-up price', $q$with x as (insert into public.orders (customer_id, subtotal_ksh, delivery_fee_ksh, total_ksh, receiver) values ('{customer}', 1, 0, 1, 'Cheap') returning 1) select count(*)::text from x$q$, null, null),
      ('attack', 'customer', 'set every price to KSh 1', $q$with x as (update public.menu_items set price_ksh = 1 returning 1) select count(*)::text from x$q$, null, null),
      ('attack', 'customer', 'change a price through the manager function', $q$select public.menu_set_price('{item}', 1)::text$q$, null, null),
      ('attack', 'customer', 'set the delivery fee to 0', $q$select public.shop_settings_set(0, 90, 45, 3)::text$q$, null, null),
      ('attack', 'customer', 'read the money report', $q$select public.finance_report(current_date - 30, current_date)::text$q$, null, null),
      ('attack', 'customer', 'read the audit trail', $q$select 'ran, rows ' || count(*) from public.audit_trail(null, null, null, null, null, 50)$q$, null, null),
      ('attack', 'customer', 'list staff', $q$select 'ran, rows ' || count(*) from public.staff_list()$q$, null, null),
      ('attack', 'customer', 'read the kitchen queue (names, notes)', $q$select count(*)::text from public.kitchen_queue$q$, null, null),
      ('attack', 'customer', 'read rider runs (addresses, phones)', $q$select count(*)::text from public.rider_runs$q$, null, null),
      ('attack', 'customer', 'read how many staff are on each shift', $q$select count(*)::text from public.shift_board$q$, null, null),
      ('attack', 'customer', 'rename the shifts through shift_board', $q$with x as (update public.shift_board set label = 'HACKED' returning 1) select count(*)::text from x$q$, null, null),
      ('attack', 'customer', 'assign an order to themselves', $q$with x as (insert into public.deliveries (order_id, rider_id, status) values ('{ord}', '{customer}', 'assigned') returning 1) select count(*)::text from x$q$, null, null),
      ('attack', 'customer', 'delete somebody''s order', $q$with x as (delete from public.orders where id = '{ord}' returning 1) select count(*)::text from x$q$, null, null),
      ('attack', 'customer', 'write a false audit entry in the admin''s name', $q$with x as (insert into public.audit_logs (actor_id, action, object_type, object_id, details) values ('{admin}', 'order.payment', 'orders', '{ord}', '{"paid": true, "method": "cash", "total_ksh": 1570}') returning 1) select count(*)::text from x$q$, null, null),
      ('attack', 'customer', 'store a 5,000-character name', $q$with x as (update public.profiles set full_name = repeat('x', 5000) where id = '{customer}' returning 1) select count(*)::text from x$q$, 'refused: too long', '^refused 23514 '),
      ('attack', 'customer', 'change staff-only fields on their own account (branch, rider stops)', $q$with x as (update public.profiles set branch_id = 'HQ', max_stops = 50 where id = '{customer}' returning 1) select count(*)::text from x$q$, null, null),
      ('attack', 'customer', 'mark their own order paid', $q$with x as (update public.orders set is_paid = true, paid_at = now(), pay_method = 'mpesa', pay_ref = 'FAKE000001' where id = '{own}' returning 1) select count(*)::text from x$q$, null, null),
      ('attack', 'customer', 'lower the total of their own order', $q$with x as (update public.orders set total_ksh = 1, subtotal_ksh = 1, delivery_fee_ksh = 0 where id = '{own}' returning 1) select count(*)::text from x$q$, null, null),
      ('attack', 'customer', 'change the address of an order already being cooked', $q$with x as (update public.orders set drop_address = 'Somewhere else', receiver_phone = '+254711111111' where id = '{own}' returning 1) select count(*)::text from x$q$, null, null),
      ('attack', 'customer', 'cancel an order the kitchen is already cooking', $q$with x as (update public.orders set status = 'cancelled' where id = '{own}' returning 1) select count(*)::text from x$q$, null, null),
      ------------------------------------------------------------------ attacks: staff reaching past their role
      ('attack', 'rider', 'read the orders table', $q$select count(*)::text from public.orders$q$, null, null),
      ('attack', 'rider', 'read other accounts', $q$select count(*)::text from public.profiles where id <> '{rider}'$q$, null, null),
      ('attack', 'rider', 'take an order nobody assigned to them', $q$with x as (insert into public.deliveries (order_id, rider_id, status) values ('{ord}', '{rider}', 'assigned') returning 1) select count(*)::text from x$q$, null, null),
      ('attack', 'rider', 'mark an order paid as a manager would', $q$select public.order_set_paid('{ord}', true, 'cash', null)::text$q$, null, null),
      ('attack', 'rider', 'mark an order paid directly', $q$with x as (update public.orders set is_paid = true where id = '{ord}' returning 1) select count(*)::text from x$q$, null, null),
      ('attack', 'rider', 'make own account a manager', $q$with x as (update public.profiles set role = 'manager' where id = '{rider}' returning 1) select count(*)::text from x$q$, null, null),
      ('attack', 'rider', 'raise their own stop limit', $q$with x as (update public.profiles set max_stops = 50 where id = '{rider}' returning 1) select count(*)::text from x$q$, null, null),
      ('attack', 'kitchen', 'mark an order paid directly', $q$with x as (update public.orders set is_paid = true where id = '{ord}' returning 1) select count(*)::text from x$q$, null, null),
      ('attack', 'kitchen', 'read the orders table (phones, addresses, money)', $q$select count(*)::text from public.orders$q$, null, null),
      ('attack', 'kitchen', 'read other accounts', $q$select count(*)::text from public.profiles where id <> '{kitchen}'$q$, null, null),
      ('attack', 'kitchen', 'read the money report', $q$select public.finance_report(current_date - 30, current_date)::text$q$, null, null),
      ('attack', 'assistant manager', 'read manager and admin accounts', $q$select count(*)::text from public.profiles where role in ('manager', 'admin', 'kitchen')$q$, null, null),
      ('attack', 'assistant manager', 'lower an order''s total directly', $q$with x as (update public.orders set subtotal_ksh = 0, total_ksh = delivery_fee_ksh where id = '{ord}' returning 1) select count(*)::text from x$q$, null, null),
      ('attack', 'assistant manager', 'change a price directly', $q$with x as (update public.menu_items set price_ksh = 1 where id = '{item}' returning 1) select count(*)::text from x$q$, null, null),
      ('attack', 'assistant manager', 'mark an order paid', $q$select public.order_set_paid('{ord}', true, 'cash', null)::text$q$, null, null),
      ('attack', 'assistant manager', 'register a staff account', $q$select public.staff_register('Probe', 'probe-y@example.com', '0712345678', 'rider', 12)::text$q$, null, null),
      ('attack', 'assistant manager', 'read the audit trail', $q$select count(*)::text from public.audit_logs$q$, null, null),
      ('attack', 'manager', 'make own account an admin', $q$with x as (update public.profiles set role = 'admin' where id = '{manager}' returning 1) select count(*)::text from x$q$, null, null),
      ('attack', 'manager', 'make own account an admin through the staff function', $q$select public.staff_set_role('{manager}', 'admin')::text$q$, null, null),
      ('attack', 'manager', 'register another manager', $q$select public.staff_register('Probe', 'probe-z@example.com', '0712345678', 'manager', 12)::text$q$, null, null),
      ('attack', 'manager', 'reset the admin''s password', $q$select public.staff_reset_password('{admin}')::text$q$, null, null),
      ('attack', 'manager', 'read the whole audit trail', $q$select 'ran, rows ' || count(*) from public.audit_trail(null, null, null, null, null, 50)$q$, null, null),
      ('attack', 'manager', 'write a false audit entry in the admin''s name', $q$with x as (insert into public.audit_logs (actor_id, action, object_type, object_id) values ('{admin}', 'probe', 'orders', 'x') returning 1) select count(*)::text from x$q$, null, null),
      ('attack', 'manager', 'delete an order', $q$with x as (delete from public.orders where id = '{ord}' returning 1) select count(*)::text from x$q$, null, null),
      ('attack', 'manager', 'erase the audit trail', $q$with x as (delete from public.audit_logs returning 1) select count(*)::text from x$q$, null, null),
      ('attack', 'manager', 'rewrite the audit trail', $q$with x as (update public.audit_logs set details = '{}' returning 1) select count(*)::text from x$q$, null, null),
      ------------------------------------------------------------------ honest work still goes through
      ('works', 'customer', 'sees their own orders', $q$select count(*)::text from public.orders where customer_id = '{customer}'$q$, 'at least 2', '^([2-9]|[1-9][0-9]+)$'),
      ('works', 'customer', 'changes their own name', $q$with x as (update public.profiles set full_name = 'Probe Name' where id = '{customer}' returning 1) select count(*)::text from x$q$, '1', '^1$'),
      ('works', 'customer', 'cancels an order the kitchen has not started', $q$with x as (update public.orders set status = 'cancelled' where id = '{own2}' returning 1) select count(*)::text from x$q$, '1', '^1$'),
      ('works', 'rider', 'sees the run assigned to them', $q$select count(*)::text from public.rider_runs$q$, 'at least 1', '^[1-9]'),
      ('works', 'kitchen', 'sees the kitchen queue', $q$select count(*)::text from public.kitchen_queue$q$, 'at least 1', '^[1-9]'),
      ('works', 'kitchen', 'sees the shift board', $q$select count(*)::text from public.shift_board$q$, '3', '^3$'),
      ('works', 'assistant manager', 'sees the orders', $q$select count(*)::text from public.orders$q$, 'at least 4', '^([4-9]|[1-9][0-9]+)$'),
      ('works', 'assistant manager', 'sees riders and customers', $q$select count(*)::text from public.profiles where role in ('rider', 'customer')$q$, 'at least 2', '^([2-9]|[1-9][0-9]+)$'),
      ('works', 'assistant manager', 'sees the shift board', $q$select count(*)::text from public.shift_board$q$, '3', '^3$'),
      ('works', 'manager', 'sees the orders', $q$select count(*)::text from public.orders$q$, 'at least 4', '^([4-9]|[1-9][0-9]+)$'),
      ('works', 'manager', 'sees the shift board', $q$select count(*)::text from public.shift_board$q$, '3', '^3$'),
      ('works', 'manager', 'opens the money report', $q$select case when public.finance_report(current_date - 30, current_date) is not null then 'opened' end$q$, 'opened', '^opened$'),
      ('works', 'manager', 'changes a rider''s stop limit', $q$with x as (update public.profiles set max_stops = 7 where id = '{rider}' returning 1) select count(*)::text from x$q$, '1', '^1$'),
      ('works', 'admin', 'sees every account', $q$select count(*)::text from public.profiles$q$, 'at least 6', '^([6-9]|[1-9][0-9]+)$'),
      ('works', 'admin', 'reads the audit trail', $q$select 'ran, rows ' || count(*) from public.audit_trail(null, null, null, null, null, 50)$q$, 'ran', '^ran, rows ')
      ) as v(kind, who, attempt, sql, want, safe)
    loop
      q := r.sql;
      for k in select jsonb_object_keys(ids) loop q := replace(q, '{' || k || '}', coalesce(ids ->> k, '')); end loop;
      q := replace(replace(replace(replace(q, '{ord}', ord::text), '{own}', own::text), '{own2}', own2::text), '{item}', item::text);
      t := pg_temp.try((ids ->> r.who)::uuid, q);
      res := res || jsonb_build_object('kind', r.kind, 'who', r.who, 'attempt', r.attempt, 'got', t,
        'want', coalesce(r.want, 'refused'), 'ok', t ~ coalesce(r.safe, deny));
    end loop;

    -- An audited action still leaves its entry, now that users cannot insert.
    select count(*) into n from public.audit_logs;
    t := pg_temp.try(mgr, format($q$select case when public.staff_reset_password(%L) ? 'temp_password' then 'done' end$q$, rider));
    select t || ', ' || (count(*) - n) || ' audit entry' into t from public.audit_logs;
    res := res || jsonb_build_object('kind', 'works', 'who', 'manager', 'attempt', 'resets a rider''s password, and it is recorded',
      'got', t, 'want', 'done, 1 audit entry', 'ok', t = 'done, 1 audit entry');
    -- A member of staff is demoted, then switched off, while their browser
    -- still holds the old sign-in token.
    perform set_config('nyama.system_write', 'on', true);
    update public.profiles set role = 'rider' where id = asst;
    perform set_config('nyama.system_write', 'off', true);
    t := pg_temp.try(asst, 'select count(*)::text from public.orders');
    res := res || jsonb_build_object('kind', 'attack', 'who', 'demoted assistant manager', 'attempt', 'still read orders with the old token',
      'got', t, 'want', 'refused', 'ok', t ~ deny);
    perform set_config('nyama.system_write', 'on', true);
    update public.profiles set role = 'assistant_manager', is_active = false where id = asst;
    perform set_config('nyama.system_write', 'off', true);
    for r in
      select * from (values
        ('still read orders with the old token', $q$select count(*)::text from public.orders$q$),
        ('still read customers with the old token', $q$select count(*)::text from public.profiles where role = 'customer'$q$),
        ('still read the shift board with the old token', $q$select count(*)::text from public.shift_board$q$),
        ('still use a staff function with the old token', $q$select 'ran, rows ' || count(*) from public.payment_checks()$q$)
      ) as v(attempt, sql)
    loop
      t := pg_temp.try(asst, r.sql);
      res := res || jsonb_build_object('kind', 'attack', 'who', 'switched-off assistant manager', 'attempt', r.attempt,
        'got', t, 'want', 'refused', 'ok', t ~ deny);
    end loop;

    raise exception 'probe rollback' using errcode = 'P0999';
  exception when sqlstate 'P0999' then null;
  end;

  -- Standing rules, whatever the accounts.
  select count(*) into n from information_schema.role_table_grants g join pg_class c on c.relname = g.table_name
    join pg_namespace ns on ns.oid = c.relnamespace and ns.nspname = g.table_schema
   where g.table_schema = 'public' and c.relkind = 'v' and g.grantee in ('anon', 'authenticated') and g.privilege_type <> 'SELECT';
  res := res || jsonb_build_object('kind', 'rule', 'who', 'database', 'attempt', 'no view can be written to by users', 'got', n::text, 'want', '0', 'ok', n = 0);
  select count(*) into n from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
   where ns.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity;
  res := res || jsonb_build_object('kind', 'rule', 'who', 'database', 'attempt', 'every table has row rules switched on', 'got', n::text, 'want', '0', 'ok', n = 0);

  select count(*) into n from public.orders;
  res := res || jsonb_build_object('kind', 'afterwards', 'who', 'database', 'attempt', 'no test order is left', 'got', n::text, 'want', orders0::text, 'ok', n = orders0);
  select count(*) into n from public.audit_logs;
  res := res || jsonb_build_object('kind', 'afterwards', 'who', 'database', 'attempt', 'no audit entry is left', 'got', n::text, 'want', audits0::text, 'ok', n = audits0);
  select price_ksh into n from public.menu_items where id = item;
  res := res || jsonb_build_object('kind', 'afterwards', 'who', 'database', 'attempt', 'the price is as it was', 'got', n::text, 'want', price0::text, 'ok', n = price0);
  select string_agg(code || ' ' || label || ' ' || start_time || '-' || end_time, ', ' order by code) into hours1 from public.shifts;
  res := res || jsonb_build_object('kind', 'afterwards', 'who', 'database', 'attempt', 'the opening hours are as they were', 'got', hours1, 'want', hours0, 'ok', hours1 = hours0);

  return query
    select e->>'kind', e->>'who', e->>'attempt', e->>'got', e->>'want', (e->>'ok')::boolean
      from jsonb_array_elements(res) e;
end $f$;
select * from pg_temp.security_probe() order by ok, kind, who;
