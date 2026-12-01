-- Shop settings and delivery slots: who can change what, and what a change
-- does, checked against the real database.
--
-- Run the whole file as one query in the Supabase SQL editor. It acts as each
-- role in turn and returns one row per attempt with ok = true or false.
-- Nothing is kept: every attempt runs inside a block that is rolled back.
-- Accounts are picked by role, so it needs one active account of each role.
--
-- Runs:
--   2026-12-01, after migration shop_setup_settings_and_slots: 71 rows, 70 ok.
--     The one miss was this script: it asked a slot that does not exist for
--     times another slot already had, and was told about the times first.
--     The script now asks for free times; that row, run alone, is ok.
-- See docs/shop-setup.md.

create or replace function pg_temp.shop_setup_check() returns table(who text, rule text, got text, want text, ok boolean)
language plpgsql as $f$
declare
  res jsonb := '[]'::jsonb;
  cust uuid; rider uuid; kitchen uuid; asst uuid; mgr uuid; adm uuid;
  first_code text; second_code text; new_code text; other_code text;
  s0 public.shop_settings; w0 public.delivery_windows; w1 public.delivery_windows;
  audits bigint; n bigint; t text; j jsonb; who_now text;
begin
  select p.id into cust from public.profiles p where p.role = 'customer' and p.is_active order by p.id limit 1;
  select p.id into rider from public.profiles p where p.role = 'rider' and p.is_active order by p.id limit 1;
  select p.id into kitchen from public.profiles p where p.role = 'kitchen' and p.is_active order by p.id limit 1;
  select p.id into asst from public.profiles p where p.role = 'assistant_manager' and p.is_active order by p.id limit 1;
  select p.id into mgr from public.profiles p where p.role = 'manager' and p.is_active order by p.id limit 1;
  select p.id into adm from public.profiles p where p.role = 'admin' and p.is_active order by p.id limit 1;
  if cust is null or rider is null or kitchen is null or asst is null or mgr is null or adm is null then
    raise exception 'this check needs one active customer, rider, kitchen, assistant manager, manager and admin';
  end if;
  select * into s0 from public.shop_settings where id;
  select w.code into first_code from public.delivery_windows w order by w.start_time, w.end_time limit 1;
  select w.code into second_code from public.delivery_windows w order by w.start_time, w.end_time offset 1 limit 1;
  select * into w0 from public.delivery_windows w where w.code = first_code;
  select * into w1 from public.delivery_windows w where w.code = second_code;
  if first_code is null or second_code is null then
    raise exception 'this check needs at least two delivery slots';
  end if;

  begin
    ---------------------------------------------------------------- visitor
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    set local role anon;
    begin perform public.shop_setup(); t := 'ran'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','visitor','rule','read the settings screen','got',t,'want','refused 42501');
    begin perform public.shop_settings_set(0, 15, 10, 0); t := 'ran'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','visitor','rule','change shop settings','got',t,'want','refused 42501');
    begin perform public.delivery_window_save(first_code, '08:00', '10:00', 1, false); t := 'ran'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','visitor','rule','change a slot','got',t,'want','refused 42501');
    begin update public.shop_settings set delivery_fee_ksh = 0; get diagnostics n = row_count; t := n || ' rows'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','visitor','rule','update shop_settings directly','got',t,'want','refused 42501');
    reset role;

    ------------------------------------------- everyone below manager, signed in
    for who_now, n in select * from (values ('customer', 1), ('rider', 2), ('kitchen', 3), ('assistant_manager', 4)) v loop
      perform set_config('request.jwt.claims', jsonb_build_object(
        'sub', case who_now when 'customer' then cust when 'rider' then rider when 'kitchen' then kitchen else asst end,
        'role','authenticated','aal','aal2','app_metadata',jsonb_build_object('user_role',who_now))::text, true);
      set local role authenticated;
      begin perform public.shop_setup(); t := 'ran'; exception when others then t := 'refused ' || sqlstate; end;
      res := res || jsonb_build_object('who',who_now,'rule','read the settings screen','got',t,'want','refused 42501');
      begin perform public.shop_settings_set(0, 15, 10, 0); t := 'ran'; exception when others then t := 'refused ' || sqlstate; end;
      res := res || jsonb_build_object('who',who_now,'rule','change shop settings','got',t,'want','refused 42501');
      begin perform public.delivery_window_save(first_code, '08:00', '10:00', 1, false); t := 'ran'; exception when others then t := 'refused ' || sqlstate; end;
      res := res || jsonb_build_object('who',who_now,'rule','change a slot','got',t,'want','refused 42501');
      begin perform public.delivery_window_save(null, '13:00', '15:00', 5, true); t := 'ran'; exception when others then t := 'refused ' || sqlstate; end;
      res := res || jsonb_build_object('who',who_now,'rule','add a slot','got',t,'want','refused 42501');
      begin perform public.delivery_window_remove(first_code); t := 'ran'; exception when others then t := 'refused ' || sqlstate; end;
      res := res || jsonb_build_object('who',who_now,'rule','remove a slot','got',t,'want','refused 42501');
      begin update public.delivery_windows set capacity = 0; get diagnostics n = row_count; t := n || ' rows'; exception when others then t := 'refused ' || sqlstate; end;
      res := res || jsonb_build_object('who',who_now,'rule','update delivery_windows directly','got',t,'want','refused 42501');
      reset role;
    end loop;

    ---------------------------------------------------------------- manager
    perform set_config('request.jwt.claims', jsonb_build_object('sub',mgr,'role','authenticated','aal','aal1','app_metadata',jsonb_build_object('user_role','manager'))::text, true);
    set local role authenticated;
    begin j := public.shop_setup(); t := 'ran, can_edit_settings ' || (j->>'can_edit_settings'); exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','manager, password only','rule','read the settings screen','got',t,'want','ran, can_edit_settings false');
    begin perform public.delivery_window_save(first_code, w0.start_time, w0.end_time, w0.capacity + 1, w0.is_active); t := 'ran'; exception when others then t := 'refused ' || sqlstate || ' ' || sqlerrm; end;
    res := res || jsonb_build_object('who','manager, password only','rule','change a slot','got',t,'want','refused 42501 Confirm your authenticator code first.');
    reset role;
    perform set_config('request.jwt.claims', jsonb_build_object('sub',mgr,'role','authenticated','aal','aal2','app_metadata',jsonb_build_object('user_role','manager'))::text, true);
    set local role authenticated;
    begin perform public.shop_settings_set(0, 15, 10, 0); t := 'ran'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','manager, with authenticator','rule','change shop settings','got',t,'want','refused 42501');
    begin j := public.delivery_window_save(first_code, w0.start_time, w0.end_time, w0.capacity + 1, w0.is_active); t := 'changed ' || (j->>'changed'); exception when others then t := 'refused ' || sqlstate || ' ' || sqlerrm; end;
    reset role; select t || ', capacity ' || w.capacity into t from public.delivery_windows w where w.code = first_code; set local role authenticated;
    res := res || jsonb_build_object('who','manager, with authenticator','rule','change a slot','got',t,'want','changed true, capacity ' || (w0.capacity + 1));
    begin update public.delivery_windows set capacity = 0; get diagnostics n = row_count; t := n || ' rows'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','manager, with authenticator','rule','update delivery_windows directly','got',t,'want','refused 42501');
    reset role;

    ------------------------------------------------------------------ admin
    perform set_config('request.jwt.claims', jsonb_build_object('sub',adm,'role','authenticated','aal','aal1','app_metadata',jsonb_build_object('user_role','admin'))::text, true);
    set local role authenticated;
    begin perform public.shop_settings_set(s0.delivery_fee_ksh + 50, s0.asap_minutes, s0.pickup_minutes, s0.days_ahead); t := 'ran'; exception when others then t := 'refused ' || sqlstate || ' ' || sqlerrm; end;
    res := res || jsonb_build_object('who','admin, password only','rule','change shop settings','got',t,'want','refused 42501 Confirm your authenticator code first.');
    begin perform public.delivery_window_remove(first_code); t := 'ran'; exception when others then t := 'refused ' || sqlstate || ' ' || sqlerrm; end;
    res := res || jsonb_build_object('who','admin, password only','rule','remove a slot','got',t,'want','refused 42501 Confirm your authenticator code first.');
    reset role;

    perform set_config('request.jwt.claims', jsonb_build_object('sub',adm,'role','authenticated','aal','aal2','app_metadata',jsonb_build_object('user_role','admin'))::text, true);
    set local role authenticated;
    who_now := 'admin, with authenticator';
    begin j := public.shop_setup(); t := 'ran, can_edit_settings ' || (j->>'can_edit_settings') || ', ' || jsonb_array_length(j->'windows') || ' slots, fee ' || (j->'settings'->>'delivery_fee_ksh') || ', hours ' || (j->'hours'->>'opens') || '-' || (j->'hours'->>'closes');
    exception when others then t := 'refused ' || sqlstate || ' ' || sqlerrm; end;
    reset role; select count(*) into n from public.delivery_windows; set local role authenticated;
    res := res || jsonb_build_object('who',who_now,'rule','read the settings screen','got',t,'want','ran, can_edit_settings true, ' || n || ' slots, fee ' || s0.delivery_fee_ksh || ', hours ');
    begin update public.shop_settings set delivery_fee_ksh = 0; get diagnostics n = row_count; t := n || ' rows'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who',who_now,'rule','update shop_settings directly','got',t,'want','refused 42501');

    -- settings: limits
    for t, j in select * from (values
        ('fee below 0', jsonb_build_array(-1, 90, 45, 6)), ('fee above 10,000', jsonb_build_array(10001, 90, 45, 6)),
        ('delivery time 14 min', jsonb_build_array(200, 14, 45, 6)), ('delivery time 481 min', jsonb_build_array(200, 481, 45, 6)),
        ('pickup time 9 min', jsonb_build_array(200, 90, 9, 6)), ('days ahead 31', jsonb_build_array(200, 90, 45, 31)),
        ('days ahead -1', jsonb_build_array(200, 90, 45, -1)), ('a value left empty', jsonb_build_array(200, null, 45, 6))) v loop
      declare r text; begin
        begin perform public.shop_settings_set((j->>0)::int, (j->>1)::int, (j->>2)::int, (j->>3)::int); r := 'ran'; exception when others then r := 'refused ' || sqlstate; end;
        res := res || jsonb_build_object('who',who_now,'rule','settings: ' || t,'got',r,'want','refused 22023');
      end;
    end loop;

    -- settings: a real change, logged once
    reset role; select count(*) into audits from public.audit_logs where action = 'shop.settings_changed'; set local role authenticated;
    begin j := public.shop_settings_set(s0.delivery_fee_ksh + 50, s0.asap_minutes, s0.pickup_minutes, 0); t := 'changed ' || (j->>'changed') || ', fields ' || (select string_agg(k, ',' order by k) from jsonb_object_keys(j->'changes') k);
    exception when others then t := 'refused ' || sqlstate || ' ' || sqlerrm; end;
    res := res || jsonb_build_object('who',who_now,'rule','settings: raise the fee by 50 and allow today only','got',t,'want','changed true, fields days_ahead,delivery_fee_ksh');
    reset role;
    select 'fee ' || s.delivery_fee_ksh || ', days ' || s.days_ahead || ', stamped ' || (s.updated_at > s0.updated_at) into t from public.shop_settings s where s.id;
    res := res || jsonb_build_object('who',who_now,'rule','settings: stored','got',t,'want','fee ' || (s0.delivery_fee_ksh + 50) || ', days 0, stamped true');
    select (count(*) - audits) || ' new' into t from public.audit_logs where action = 'shop.settings_changed';
    select t || ', fee ' || (a.details->'changes'->'delivery_fee_ksh'->>'from') || ' to ' || (a.details->'changes'->'delivery_fee_ksh'->>'to') || ', by admin ' || (a.actor_id = adm)
      into t from public.audit_logs a where a.action = 'shop.settings_changed' order by a.id desc limit 1;
    res := res || jsonb_build_object('who',who_now,'rule','settings: audit trail','got',t,'want','1 new, fee ' || s0.delivery_fee_ksh || ' to ' || (s0.delivery_fee_ksh + 50) || ', by admin true');
    set local role authenticated;
    begin j := public.shop_settings_set(s0.delivery_fee_ksh + 50, s0.asap_minutes, s0.pickup_minutes, 0); t := 'changed ' || (j->>'changed'); exception when others then t := 'refused ' || sqlstate; end;
    reset role; select t || ', ' || (count(*) - audits) || ' audit rows' into t from public.audit_logs where action = 'shop.settings_changed';
    res := res || jsonb_build_object('who',who_now,'rule','settings: saving the same values again','got',t,'want','changed false, 1 audit rows');

    -- what a customer is then offered
    perform set_config('request.jwt.claims', jsonb_build_object('sub',cust,'role','authenticated','aal','aal1','app_metadata',jsonb_build_object('user_role','customer'))::text, true);
    set local role authenticated;
    j := public.checkout_options();
    select 'fee ' || (j->>'delivery_fee_ksh') || ', days offered ' || count(distinct x->>'slot_date') into t from jsonb_array_elements(j->'slots'->'delivery') x;
    res := res || jsonb_build_object('who','customer','rule','checkout after the change: fee and days offered','got',t,'want','fee ' || (s0.delivery_fee_ksh + 50) || ', days offered 1');
    reset role;

    -- slots: limits
    perform set_config('request.jwt.claims', jsonb_build_object('sub',adm,'role','authenticated','aal','aal2','app_metadata',jsonb_build_object('user_role','admin'))::text, true);
    set local role authenticated;
    for t, j in select * from (values
        ('ends before it starts', jsonb_build_array('10:00', '09:00', 12)), ('shorter than 30 minutes', jsonb_build_array('09:00', '09:20', 12)),
        ('starts before opening', jsonb_build_array('05:00', '08:00', 12)), ('ends after closing', jsonb_build_array('20:00', '23:00', 12)),
        ('0 orders per slot', jsonb_build_array('08:00', '10:00', 0)), ('501 orders per slot', jsonb_build_array('08:00', '10:00', 501)),
        ('no end time', jsonb_build_array('08:00', null, 12))) v loop
      declare r text; begin
        begin perform public.delivery_window_save(first_code, (j->>0)::time, (j->>1)::time, (j->>2)::int, true); r := 'ran'; exception when others then r := 'refused ' || sqlstate; end;
        res := res || jsonb_build_object('who',who_now,'rule','slot: ' || t,'got',r,'want','refused 22023');
      end;
    end loop;
    begin perform public.delivery_window_save(first_code, w1.start_time, w1.end_time, 12, true); t := 'ran'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who',who_now,'rule','slot: same times as another slot','got',t,'want','refused 23505');
    begin perform public.delivery_window_save('no-such-slot', '08:15', '10:15', 12, true); t := 'ran'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who',who_now,'rule','slot: a code that does not exist','got',t,'want','refused P0002');

    -- slots: switch off, move, add, remove
    reset role; select count(*) into audits from public.audit_logs where action like 'delivery_window.%'; set local role authenticated;
    begin j := public.delivery_window_save(first_code, w0.start_time, w0.end_time, w0.capacity + 1, false); t := 'changed ' || (j->>'changed'); exception when others then t := 'refused ' || sqlstate || ' ' || sqlerrm; end;
    res := res || jsonb_build_object('who',who_now,'rule','slot: switch the first slot off','got',t,'want','changed true');
    begin j := public.delivery_window_save(first_code, w0.start_time, w0.end_time, w0.capacity + 1, false); t := 'changed ' || (j->>'changed'); exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who',who_now,'rule','slot: saving the same values again','got',t,'want','changed false');
    begin j := public.delivery_window_save(null, '13:07:45', '15:00', 5, true); new_code := j->>'code'; t := 'created ' || (j->>'created'); exception when others then t := 'refused ' || sqlstate || ' ' || sqlerrm; end;
    reset role; select t || ', ' || to_char(w.start_time, 'HH24:MI:SS') || '-' || to_char(w.end_time, 'HH24:MI') || ', shift ' || w.shift_code || ', capacity ' || w.capacity into t from public.delivery_windows w where w.code = new_code; set local role authenticated;
    res := res || jsonb_build_object('who',who_now,'rule','slot: add 13:07-15:00 (seconds dropped, shift worked out)','got',t,'want','created true, 13:07:00-15:00, shift afternoon, capacity 5');
    begin j := public.delivery_window_save(new_code, '18:00', '20:00', 5, true); t := 'changed ' || (j->>'changed'); exception when others then t := 'refused ' || sqlstate || ' ' || sqlerrm; end;
    reset role; select t || ', shift ' || w.shift_code into t from public.delivery_windows w where w.code = new_code; set local role authenticated;
    res := res || jsonb_build_object('who',who_now,'rule','slot: move it to the evening','got',t,'want','changed true, shift evening');
    reset role;
    select (count(*) - audits) || ' new' into t from public.audit_logs a where a.action like 'delivery_window.%';
    res := res || jsonb_build_object('who',who_now,'rule','slot: audit trail (off, add, move; not the unchanged save)','got',t,'want','3 new');

    -- what a customer is then offered
    perform set_config('request.jwt.claims', jsonb_build_object('sub',cust,'role','authenticated','aal','aal1','app_metadata',jsonb_build_object('user_role','customer'))::text, true);
    set local role authenticated;
    select 'switched-off slot offered ' || coalesce(bool_or(x.window_code = first_code), false) || ', new slot offered ' || coalesce(bool_or(x.window_code = new_code), false) into t from public.delivery_slots('delivery') x;
    res := res || jsonb_build_object('who','customer','rule','checkout after the change: slots offered','got',t,'want','switched-off slot offered false, new slot offered true');
    reset role;

    -- a booked slot: counted, cannot be removed, capacity below the bookings fills it
    update public.shop_settings set days_ahead = 6 where id;
    insert into public.orders (customer_id, status, total_ksh, subtotal_ksh, delivery_fee_ksh, fulfilment, due_from, due_by, is_scheduled, window_code)
    select cust, 'pending', 1000, 1000, 0, 'pickup',
           (((now() at time zone 'Africa/Nairobi')::date + 2) + time '18:00') at time zone 'Africa/Nairobi',
           (((now() at time zone 'Africa/Nairobi')::date + 2) + time '20:00') at time zone 'Africa/Nairobi', true, new_code
      from generate_series(1, 2);
    perform set_config('request.jwt.claims', jsonb_build_object('sub',adm,'role','authenticated','aal','aal2','app_metadata',jsonb_build_object('user_role','admin'))::text, true);
    set local role authenticated;
    j := public.shop_setup();
    select 'upcoming ' || (x->>'upcoming') || ', busiest day ' || (x->>'busiest_day') || ', used ' || (x->>'used') into t from jsonb_array_elements(j->'windows') x where x->>'code' = new_code;
    res := res || jsonb_build_object('who',who_now,'rule','slot with 2 orders in two days: what the screen is told','got',t,'want','upcoming 2, busiest day 2, used true');
    begin perform public.delivery_window_remove(new_code); t := 'ran'; exception when others then t := 'refused ' || sqlstate || ' ' || sqlerrm; end;
    res := res || jsonb_build_object('who',who_now,'rule','slot with orders: remove','got',t,'want','refused 23503 Orders have been booked in this slot. Switch it off instead.');
    begin j := public.delivery_window_save(new_code, '18:00', '20:00', 2, true); t := 'changed ' || (j->>'changed'); exception when others then t := 'refused ' || sqlstate || ' ' || sqlerrm; end;
    select t || ', that day: left ' || x.left_count || ', available ' || x.available || ', reason ' || coalesce(x.reason, '-') into t from public.delivery_slots('pickup') x
     where x.window_code = new_code and x.slot_date = (now() at time zone 'Africa/Nairobi')::date + 2;
    res := res || jsonb_build_object('who',who_now,'rule','slot with orders: capacity cut to the 2 already booked','got',t,'want','changed true, that day: left 0, available false, reason full');
    reset role; select count(*) || ' orders kept, due ' || to_char(min(o.due_from) at time zone 'Africa/Nairobi', 'HH24:MI') into t from public.orders o where o.window_code = new_code; set local role authenticated;
    res := res || jsonb_build_object('who',who_now,'rule','slot with orders: the orders themselves','got',t,'want','2 orders kept, due 18:00');

    -- an unused slot can go
    begin j := public.delivery_window_save(null, '09:00', '11:30', 8, false); other_code := j->>'code'; j := public.delivery_window_remove(other_code); t := 'removed ' || (j->>'removed'); exception when others then t := 'refused ' || sqlstate || ' ' || sqlerrm; end;
    reset role; select t || ', still there ' || exists (select 1 from public.delivery_windows w where w.code = other_code) || ', logged ' || exists (select 1 from public.audit_logs a where a.action = 'delivery_window.removed' and a.object_id = other_code) into t;
    res := res || jsonb_build_object('who',who_now,'rule','slot never used: add, then remove','got',t,'want','removed true, still there false, logged true');

    raise exception 'rollback' using errcode = 'P9999';
  exception when sqlstate 'P9999' then null;
  end;

  -- After the rollback: nothing above was kept.
  select 'fee ' || s.delivery_fee_ksh || ', days ' || s.days_ahead || ', slots ' || (select count(*) from public.delivery_windows)
         || ', first slot ' || (select w.capacity || ' ' || w.is_active from public.delivery_windows w where w.code = first_code)
    into t from public.shop_settings s where s.id;
  res := res || jsonb_build_object('who','afterwards','rule','live settings and slots untouched','got',t,
    'want','fee ' || s0.delivery_fee_ksh || ', days ' || s0.days_ahead || ', slots ' || (select count(*) from public.delivery_windows) || ', first slot ' || w0.capacity || ' ' || w0.is_active);

  return query
    select e->>'who', e->>'rule', e->>'got', e->>'want', (e->>'got') like replace(replace(e->>'want', '%', '\%'), '_', '\_') || '%'
      from jsonb_array_elements(res) e;
end $f$;
select * from pg_temp.shop_setup_check();
