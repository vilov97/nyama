-- Role split: who can see and change what, checked against the real database.
--
-- Run the whole file as one query in the Supabase SQL editor. It acts as a
-- visitor, a customer, a rider, kitchen staff, the assistant manager, the
-- manager and the admin in turn, tries what each should and should not be able
-- to do, and returns one row per attempt with ok = true or false.
--
-- Nothing is kept: every attempt runs inside a block that is rolled back.
-- It uses the accounts in docs/demo-accounts.md and whichever rider holds the
-- most deliveries. Two rider rows need a second rider holding a delivery; with
-- only one rider they say "not checked".
--
-- Whole file last run 2026-11-24: 48 rows, all ok (there were two riders then).
-- The demo riders were removed later that day; the rider section was run again
-- with the one rider left: 11 rows, all ok, 2 of them "not checked".
-- See docs/role-split.md.

create or replace function pg_temp.split_check() returns table(who text, rule text, got text, want text, ok boolean)
language plpgsql as $f$
declare
  res jsonb := '[]'::jsonb;
  cust_a uuid; noclaim uuid; rider1 uuid; rider2 uuid;
  kitchen uuid := 'b14f3376-597d-4b1c-9afa-11e55252d985'; mgr uuid := '66fd3090-95e1-4454-bee4-d7b9afd4235d'; adm uuid := '1bd3d015-9838-4d77-9cbe-faf17c2f97d0'; asst uuid;
  all_orders bigint; a_orders bigint; a_items bigint; nc_orders bigint; all_profiles bigint; r1_deliv bigint; other_deliv uuid; own_deliv uuid; a_order uuid; item uuid;
  n bigint; m bigint; msg text; t text;
begin
  select id into cust_a from auth.users where email = 'rbac-customer-a@kwamaiko.test';
  select id into noclaim from auth.users where email = 'customer-without-role@example.test';
  select id into asst from auth.users where email = 'assistant-manager@example.test';
  -- The rider with the most deliveries in hand, and any second rider.
  select p.id into rider1 from public.profiles p where p.role = 'rider' and p.is_active
   order by (select count(*) from public.deliveries d where d.rider_id = p.id) desc, p.id limit 1;
  select p.id into rider2 from public.profiles p where p.role = 'rider' and p.id <> rider1 order by p.id limit 1;
  select count(*) into all_orders from public.orders;
  select count(*) into a_orders from public.orders where customer_id = cust_a;
  select count(*) into nc_orders from public.orders where customer_id = noclaim;
  select count(*) into a_items from public.order_items i join public.orders o on o.id = i.order_id where o.customer_id = cust_a;
  select count(*) into all_profiles from public.profiles;
  select count(*) into r1_deliv from public.deliveries where rider_id = rider1 and status in ('assigned','picked_up');
  select id into other_deliv from public.deliveries where rider_id = rider2 limit 1;
  select id into own_deliv from public.deliveries where rider_id = rider1 limit 1;
  select id into a_order from public.orders where customer_id = cust_a limit 1;
  select id into item from public.menu_items limit 1;

  begin
    ---------------------------------------------------------------- visitor
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    set local role anon;
    select count(*) into n from public.menu_items;
    res := res || jsonb_build_object('who','visitor','rule','reads the menu','got',(n > 0)::text,'want','true');
    select count(*) into n from public.orders;
    res := res || jsonb_build_object('who','visitor','rule','orders visible','got',n::text,'want','0');
    select count(*) into n from public.profiles;
    res := res || jsonb_build_object('who','visitor','rule','profiles visible','got',n::text,'want','0');
    begin perform public.place_order('{}'::jsonb); t := 'ran'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','visitor','rule','place_order without signing in','got',t,'want','refused 42501');
    begin update public.menu_items set price_ksh = 1; get diagnostics n = row_count; t := n::text || ' rows'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','visitor','rule','change a price','got',t,'want','0 rows | refused 42501');
    reset role;

    ---------------------------------------------------------------- customer
    perform set_config('request.jwt.claims', jsonb_build_object('sub',cust_a,'role','authenticated','aal','aal1','app_metadata',jsonb_build_object('user_role','customer'))::text, true);
    set local role authenticated;
    select count(*), count(*) filter (where customer_id <> cust_a) into n, m from public.orders;
    res := res || jsonb_build_object('who','customer','rule','orders visible (own / other people''s)','got',n || ' / ' || m,'want',a_orders || ' / 0');
    select count(*) into n from public.order_items;
    res := res || jsonb_build_object('who','customer','rule','order lines visible','got',n::text,'want',a_items::text);
    select count(*) into n from public.profiles;
    res := res || jsonb_build_object('who','customer','rule','profiles visible','got',n::text,'want','1');
    begin update public.profiles set full_name = full_name where id = cust_a; get diagnostics n = row_count; t := n || ' rows'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','customer','rule','edit own name','got',t,'want','1 rows');
    begin update public.profiles set role = 'admin' where id = cust_a; get diagnostics n = row_count; t := n || ' rows'; exception when others then t := 'refused ' || sqlstate; end;
    reset role; select t || ', role now ' || role::text into t from public.profiles where id = cust_a; set local role authenticated;
    res := res || jsonb_build_object('who','customer','rule','make themselves admin','got',t,'want','role now customer');
    begin insert into public.orders (customer_id, status, total_ksh) values (cust_a, 'pending', 1); t := 'inserted'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','customer','rule','insert an order row directly (bypassing place_order)','got',t,'want','refused 42501');
    begin update public.orders set total_ksh = 1 where id = a_order; get diagnostics n = row_count; t := n || ' rows'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','customer','rule','change the total of an own order','got',t,'want','0 rows | refused');
    begin delete from public.orders where id = a_order; get diagnostics n = row_count; t := n || ' rows'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','customer','rule','delete an own order','got',t,'want','0 rows | refused');
    begin update public.menu_items set price_ksh = 1 where id = item; get diagnostics n = row_count; t := n || ' rows'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','customer','rule','change a price','got',t,'want','0 rows | refused');
    begin select count(*) into n from public.rider_runs; t := n || ' rows'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','customer','rule','rider run list','got',t,'want','0 rows | refused');
    begin select count(*) into n from public.kitchen_queue; t := n || ' rows'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','customer','rule','kitchen queue','got',t,'want','0 rows | refused');
    begin perform public.finance_report(current_date, current_date); t := 'ran'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','customer','rule','money report','got',t,'want','refused 42501');
    begin perform public.staff_list(); t := 'ran'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','customer','rule','staff list','got',t,'want','refused 42501');
    begin perform public.rider_advance(own_deliv, 'picked_up'); t := 'ran'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','customer','rule','mark a delivery picked up','got',t,'want','refused');
    reset role;

    ---------------------------------------------------------------- signed-up customer whose token carries no role
    perform set_config('request.jwt.claims', jsonb_build_object('sub',noclaim,'role','authenticated','aal','aal1','app_metadata','{}'::jsonb)::text, true);
    set local role authenticated;
    select count(*), count(*) filter (where customer_id <> noclaim) into n, m from public.orders;
    res := res || jsonb_build_object('who','customer, no role in token','rule','orders visible (own / other people''s)','got',n || ' / ' || m,'want',nc_orders || ' / 0');
    begin perform public.finance_report(current_date, current_date); t := 'ran'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','customer, no role in token','rule','money report','got',t,'want','refused 42501');
    reset role;

    ---------------------------------------------------------------- rider
    perform set_config('request.jwt.claims', jsonb_build_object('sub',rider1,'role','authenticated','aal','aal1','app_metadata',jsonb_build_object('user_role','rider'))::text, true);
    set local role authenticated;
    select count(*), count(*) filter (where rider_id is distinct from rider1) into n, m from public.deliveries;
    res := res || jsonb_build_object('who','rider','rule','deliveries visible (own / unassigned or another rider''s)','got',n || ' / ' || m,'want',r1_deliv || ' / 0');
    select count(*) into n from public.rider_runs;
    res := res || jsonb_build_object('who','rider','rule','run list rows','got',n::text,'want',r1_deliv::text);
    select count(*) into n from public.orders;
    res := res || jsonb_build_object('who','rider','rule','orders table read directly','got',n::text,'want','0');
    select count(*) into n from public.order_items;
    res := res || jsonb_build_object('who','rider','rule','order lines read directly','got',n::text,'want','0');
    select count(*) into n from public.profiles;
    res := res || jsonb_build_object('who','rider','rule','profiles visible','got',n::text,'want','1');
    begin update public.deliveries set rider_id = coalesce(rider2, mgr) where id = own_deliv; get diagnostics n = row_count; t := n || ' rows'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','rider','rule','hand an own delivery to someone else','got',t,'want','0 rows | refused');
    if other_deliv is null then
      -- Needs a second rider holding a delivery. With one rider there is nothing to try.
      res := res || jsonb_build_object('who','rider','rule','take another rider''s delivery','got','not checked: no second rider with a delivery','want','not checked: no second rider with a delivery');
      res := res || jsonb_build_object('who','rider','rule','mark another rider''s delivery picked up','got','not checked: no second rider with a delivery','want','not checked: no second rider with a delivery');
    else
      begin update public.deliveries set rider_id = rider1 where id = other_deliv; get diagnostics n = row_count; t := n || ' rows'; exception when others then t := 'refused ' || sqlstate; end;
      res := res || jsonb_build_object('who','rider','rule','take another rider''s delivery','got',t,'want','0 rows | refused');
      begin perform public.rider_advance(other_deliv, 'picked_up'); t := 'ran'; exception when others then t := 'refused ' || sqlstate; end;
      res := res || jsonb_build_object('who','rider','rule','mark another rider''s delivery picked up','got',t,'want','refused');
    end if;
    begin update public.menu_items set price_ksh = 1 where id = item; get diagnostics n = row_count; t := n || ' rows'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','rider','rule','change a price','got',t,'want','0 rows | refused');
    begin perform public.stock_overview(); t := 'ran'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','rider','rule','stock list','got',t,'want','refused 42501');
    begin perform public.place_order('{}'::jsonb); t := 'ran'; exception when others then t := 'refused ' || sqlstate || ' ' || sqlerrm; end;
    res := res || jsonb_build_object('who','rider','rule','place a customer order','got',t,'want','refused');
    reset role;

    ---------------------------------------------------------------- kitchen
    perform set_config('request.jwt.claims', jsonb_build_object('sub',kitchen,'role','authenticated','aal','aal1','app_metadata',jsonb_build_object('user_role','kitchen'))::text, true);
    set local role authenticated;
    select count(*) into n from public.orders;
    res := res || jsonb_build_object('who','kitchen','rule','orders table read directly','got',n::text,'want','0');
    begin select count(*) into n from public.kitchen_queue; t := 'readable'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','kitchen','rule','kitchen queue','got',t,'want','readable');
    select count(*) into n from public.deliveries;
    res := res || jsonb_build_object('who','kitchen','rule','deliveries visible','got',n::text,'want','0');
    begin perform public.finance_report(current_date, current_date); t := 'ran'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','kitchen','rule','money report','got',t,'want','refused 42501');
    reset role;

    ---------------------------------------------------------------- assistant manager
    perform set_config('request.jwt.claims', jsonb_build_object('sub',asst,'role','authenticated','aal','aal1','app_metadata',jsonb_build_object('user_role','assistant_manager'))::text, true);
    set local role authenticated;
    select count(*) into n from public.orders;
    res := res || jsonb_build_object('who','assistant manager','rule','orders visible','got',n::text,'want',all_orders::text);
    begin perform public.stock_overview(); t := 'ran'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','assistant manager','rule','stock list','got',t,'want','ran');
    begin perform public.finance_report(current_date, current_date); t := 'ran'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','assistant manager','rule','money report','got',t,'want','refused 42501');
    begin perform public.staff_list(); t := 'ran'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','assistant manager','rule','staff list','got',t,'want','refused 42501');
    reset role;

    ---------------------------------------------------------------- manager (demo, exempt from the authenticator)
    perform set_config('request.jwt.claims', jsonb_build_object('sub',mgr,'role','authenticated','aal','aal1','app_metadata',jsonb_build_object('user_role','manager','mfa_exempt',true))::text, true);
    set local role authenticated;
    select count(*) into n from public.orders;
    res := res || jsonb_build_object('who','manager','rule','orders visible','got',n::text,'want',all_orders::text);
    begin perform public.finance_report(current_date, current_date); t := 'ran'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','manager','rule','money report','got',t,'want','ran');
    begin perform public.staff_set_role(rider1, 'manager'); t := 'ran'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','manager','rule','change someone''s role','got',t,'want','refused 42501');
    begin delete from public.orders where id = a_order; get diagnostics n = row_count; t := n || ' rows'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','manager','rule','delete an order','got',t,'want','0 rows | refused');
    reset role;

    ---------------------------------------------------------------- admin
    perform set_config('request.jwt.claims', jsonb_build_object('sub',adm,'role','authenticated','aal','aal1','app_metadata',jsonb_build_object('user_role','admin'))::text, true);
    set local role authenticated;
    begin perform public.staff_set_role(rider1, 'rider'); t := 'ran'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','admin, password only','rule','change someone''s role','got',t,'want','refused 42501');
    reset role;
    perform set_config('request.jwt.claims', jsonb_build_object('sub',adm,'role','authenticated','aal','aal2','app_metadata',jsonb_build_object('user_role','admin'))::text, true);
    set local role authenticated;
    select count(*) into n from public.orders;
    res := res || jsonb_build_object('who','admin, with authenticator','rule','orders visible','got',n::text,'want',all_orders::text);
    select count(*) into n from public.profiles;
    res := res || jsonb_build_object('who','admin, with authenticator','rule','profiles visible','got',n::text,'want',all_profiles::text);
    begin perform public.staff_list(); t := 'ran'; exception when others then t := 'refused ' || sqlstate; end;
    res := res || jsonb_build_object('who','admin, with authenticator','rule','staff list','got',t,'want','ran');
    reset role;

    raise exception 'rollback' using errcode = 'P9999';
  exception when sqlstate 'P9999' then null;
  end;

  return query
    select e->>'who', e->>'rule', e->>'got', e->>'want',
           exists (select 1 from unnest(string_to_array(e->>'want', ' | ')) w where (e->>'got') = w or (w like 'refused%' and (e->>'got') like w || '%') or (w like 'role now%' and (e->>'got') like '%' || w))
    from jsonb_array_elements(res) e;
end $f$;
select * from pg_temp.split_check();
