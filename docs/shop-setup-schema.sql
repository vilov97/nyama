-- Shop settings and time slots: the functions behind the Shop setup tab
-- (/manager?tab=setup, for the manager and the admin).
--
-- Applied to the live project on 2026-12-01 as migration
-- `shop_setup_settings_and_slots`. Safe to run again.
--
--   1. shop_setup()            what the screen shows, in one call.
--   2. shop_settings_set()     delivery fee, lead times, days ahead. Admin.
--   3. delivery_window_save()  add or change a slot. Manager and admin.
--   4. delivery_window_remove() remove a slot no order ever used.
--   5. The direct UPDATE path on both tables is closed, so every change goes
--      through a function that checks the person and writes the audit trail.
--
-- Nothing here touches an order. An order keeps the times and the delivery
-- fee it was booked with; settings and slots apply to orders placed after.
-- See docs/shop-setup.md.

-- ---------------------------------------------------------------- 1. read

create or replace function public.shop_setup()
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_actor public.app_role := public._actor_role(array['manager', 'admin']::public.app_role[], false);
begin
  return jsonb_build_object(
    'can_edit_settings', v_actor = 'admin',
    'settings', (
      select jsonb_build_object(
        'delivery_fee_ksh', s.delivery_fee_ksh,
        'asap_minutes', s.asap_minutes,
        'pickup_minutes', s.pickup_minutes,
        'days_ahead', s.days_ahead,
        'updated_at', s.updated_at)
      from public.shop_settings s where s.id
    ),
    -- Opening hours are the shifts: first start to last end.
    'hours', (
      select jsonb_build_object(
        'opens', to_char(min(sh.start_time), 'HH24:MI'),
        'closes', to_char(max(sh.end_time), 'HH24:MI'))
      from public.shifts sh
    ),
    'windows', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.start_time, x.end_time, x.code), '[]'::jsonb)
      from (
        select w.code,
               to_char(w.start_time, 'HH24:MI') as start_time,
               to_char(w.end_time, 'HH24:MI') as end_time,
               w.capacity, w.is_active, w.shift_code,
               -- Orders still to come in this slot, over all days.
               (select count(*) from public.orders o
                 where o.window_code = w.code and o.is_scheduled
                   and o.status <> 'cancelled' and o.due_by > now()) as upcoming,
               -- The most booked single day still to come: what "orders per slot" is compared with.
               (select coalesce(max(d.n), 0) from (
                  select count(*) as n from public.orders o
                   where o.window_code = w.code and o.is_scheduled
                     and o.status <> 'cancelled' and o.due_by > now()
                   group by (o.due_from at time zone 'Africa/Nairobi')::date) d) as busiest_day,
               -- Any order at all, past or cancelled, keeps the slot from being removed.
               exists (select 1 from public.orders o where o.window_code = w.code) as used
          from public.delivery_windows w
      ) x
    )
  );
end $function$;

-- ------------------------------------------------------------ 2. settings

create or replace function public.shop_settings_set(
  p_delivery_fee_ksh integer,
  p_asap_minutes integer,
  p_pickup_minutes integer,
  p_days_ahead integer
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_actor   public.app_role := public._actor_role(array['admin']::public.app_role[], true);
  v_old     public.shop_settings;
  v_changes jsonb := '{}'::jsonb;
begin
  if p_delivery_fee_ksh is null or p_delivery_fee_ksh < 0 or p_delivery_fee_ksh > 10000 then
    raise exception 'Enter a delivery fee between KSh 0 and KSh 10,000.' using errcode = '22023';
  end if;
  if p_asap_minutes is null or p_asap_minutes < 15 or p_asap_minutes > 480 then
    raise exception 'Delivery time must be between 15 and 480 minutes.' using errcode = '22023';
  end if;
  if p_pickup_minutes is null or p_pickup_minutes < 10 or p_pickup_minutes > 480 then
    raise exception 'Pickup time must be between 10 and 480 minutes.' using errcode = '22023';
  end if;
  if p_days_ahead is null or p_days_ahead < 0 or p_days_ahead > 30 then
    raise exception 'Days ahead must be between 0 and 30.' using errcode = '22023';
  end if;

  select * into v_old from public.shop_settings s where s.id for update;
  if not found then
    raise exception 'Shop settings are missing.' using errcode = 'P0002';
  end if;

  if v_old.delivery_fee_ksh <> p_delivery_fee_ksh then
    v_changes := v_changes || jsonb_build_object('delivery_fee_ksh', jsonb_build_object('from', v_old.delivery_fee_ksh, 'to', p_delivery_fee_ksh));
  end if;
  if v_old.asap_minutes <> p_asap_minutes then
    v_changes := v_changes || jsonb_build_object('asap_minutes', jsonb_build_object('from', v_old.asap_minutes, 'to', p_asap_minutes));
  end if;
  if v_old.pickup_minutes <> p_pickup_minutes then
    v_changes := v_changes || jsonb_build_object('pickup_minutes', jsonb_build_object('from', v_old.pickup_minutes, 'to', p_pickup_minutes));
  end if;
  if v_old.days_ahead <> p_days_ahead then
    v_changes := v_changes || jsonb_build_object('days_ahead', jsonb_build_object('from', v_old.days_ahead, 'to', p_days_ahead));
  end if;

  if v_changes = '{}'::jsonb then
    return jsonb_build_object('changed', false, 'changes', v_changes);
  end if;

  update public.shop_settings s
     set delivery_fee_ksh = p_delivery_fee_ksh,
         asap_minutes = p_asap_minutes,
         pickup_minutes = p_pickup_minutes,
         days_ahead = p_days_ahead,
         updated_at = now()
   where s.id;

  insert into public.audit_logs (actor_id, action, object_type, object_id, details, ip)
  values (auth.uid(), 'shop.settings_changed', 'shop_settings', 'shop',
          jsonb_build_object('changes', v_changes, 'by_role', v_actor), inet_client_addr());

  return jsonb_build_object('changed', true, 'changes', v_changes);
end $function$;

-- --------------------------------------------------------------- 3. slots

create or replace function public.delivery_window_save(
  p_code text,
  p_start time,
  p_end time,
  p_capacity integer,
  p_active boolean
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_actor   public.app_role := public._actor_role(array['manager', 'admin']::public.app_role[], true);
  v_opens   time;
  v_closes  time;
  v_shift   text;
  v_old     public.delivery_windows;
  v_code    text := nullif(btrim(coalesce(p_code, '')), '');
  v_changes jsonb := '{}'::jsonb;
begin
  if p_start is null or p_end is null then
    raise exception 'Enter a start and an end time.' using errcode = '22023';
  end if;
  -- Seconds would only make two slots that look the same differ.
  p_start := date_trunc('minute', p_start);
  p_end := date_trunc('minute', p_end);
  if p_end <= p_start then
    raise exception 'The slot must end after it starts.' using errcode = '22023';
  end if;
  if p_end - p_start < interval '30 minutes' then
    raise exception 'A slot must be at least 30 minutes long.' using errcode = '22023';
  end if;
  if p_capacity is null or p_capacity < 1 or p_capacity > 500 then
    raise exception 'Orders per slot must be between 1 and 500. To stop taking orders, switch the slot off.' using errcode = '22023';
  end if;
  if p_active is null then
    raise exception 'Say whether the slot is on or off.' using errcode = '22023';
  end if;

  select min(sh.start_time), max(sh.end_time) into v_opens, v_closes from public.shifts sh;
  if p_start < v_opens or p_end > v_closes then
    raise exception 'The slot must be inside opening hours, % to %.',
      to_char(v_opens, 'HH24:MI'), to_char(v_closes, 'HH24:MI') using errcode = '22023';
  end if;
  -- The shift the slot starts in: who is on when the first of these orders goes out.
  select sh.code into v_shift from public.shifts sh
   where p_start >= sh.start_time and p_start < sh.end_time
   order by sh.start_time limit 1;
  if v_shift is null then
    raise exception 'No shift is running at %.', to_char(p_start, 'HH24:MI') using errcode = '22023';
  end if;

  if exists (select 1 from public.delivery_windows w
              where w.start_time = p_start and w.end_time = p_end and w.code is distinct from v_code) then
    raise exception 'There is already a slot from % to %.',
      to_char(p_start, 'HH24:MI'), to_char(p_end, 'HH24:MI') using errcode = '23505';
  end if;

  if v_code is null then
    if (select count(*) from public.delivery_windows) >= 24 then
      raise exception 'There are already 24 slots. Remove or reuse one.' using errcode = '22023';
    end if;
    loop
      v_code := 'w' || left(replace(gen_random_uuid()::text, '-', ''), 6);
      exit when not exists (select 1 from public.delivery_windows w where w.code = v_code);
    end loop;
    insert into public.delivery_windows (code, shift_code, start_time, end_time, capacity, is_active)
    values (v_code, v_shift, p_start, p_end, p_capacity, p_active);

    insert into public.audit_logs (actor_id, action, object_type, object_id, details, ip)
    values (auth.uid(), 'delivery_window.created', 'delivery_windows', v_code,
            jsonb_build_object('start_time', to_char(p_start, 'HH24:MI'), 'end_time', to_char(p_end, 'HH24:MI'),
                               'capacity', p_capacity, 'is_active', p_active, 'shift_code', v_shift, 'by_role', v_actor),
            inet_client_addr());
    return jsonb_build_object('code', v_code, 'created', true, 'changed', true);
  end if;

  select * into v_old from public.delivery_windows w where w.code = v_code for update;
  if not found then
    raise exception 'That slot no longer exists.' using errcode = 'P0002';
  end if;

  if v_old.start_time <> p_start then
    v_changes := v_changes || jsonb_build_object('start_time', jsonb_build_object('from', to_char(v_old.start_time, 'HH24:MI'), 'to', to_char(p_start, 'HH24:MI')));
  end if;
  if v_old.end_time <> p_end then
    v_changes := v_changes || jsonb_build_object('end_time', jsonb_build_object('from', to_char(v_old.end_time, 'HH24:MI'), 'to', to_char(p_end, 'HH24:MI')));
  end if;
  if v_old.capacity <> p_capacity then
    v_changes := v_changes || jsonb_build_object('capacity', jsonb_build_object('from', v_old.capacity, 'to', p_capacity));
  end if;
  if v_old.is_active <> p_active then
    v_changes := v_changes || jsonb_build_object('is_active', jsonb_build_object('from', v_old.is_active, 'to', p_active));
  end if;

  if v_changes = '{}'::jsonb then
    return jsonb_build_object('code', v_code, 'created', false, 'changed', false);
  end if;

  update public.delivery_windows w
     set start_time = p_start, end_time = p_end, capacity = p_capacity, is_active = p_active, shift_code = v_shift
   where w.code = v_code;

  insert into public.audit_logs (actor_id, action, object_type, object_id, details, ip)
  values (auth.uid(), 'delivery_window.changed', 'delivery_windows', v_code,
          jsonb_build_object('changes', v_changes, 'by_role', v_actor), inet_client_addr());

  return jsonb_build_object('code', v_code, 'created', false, 'changed', true, 'changes', v_changes);
end $function$;

create or replace function public.delivery_window_remove(p_code text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_actor public.app_role := public._actor_role(array['manager', 'admin']::public.app_role[], true);
  v_old   public.delivery_windows;
begin
  select * into v_old from public.delivery_windows w where w.code = p_code for update;
  if not found then
    raise exception 'That slot no longer exists.' using errcode = 'P0002';
  end if;
  -- An order points at its slot for good. A used slot is switched off, never removed.
  if exists (select 1 from public.orders o where o.window_code = p_code) then
    raise exception 'Orders have been booked in this slot. Switch it off instead.' using errcode = '23503';
  end if;

  delete from public.delivery_windows w where w.code = p_code;

  insert into public.audit_logs (actor_id, action, object_type, object_id, details, ip)
  values (auth.uid(), 'delivery_window.removed', 'delivery_windows', p_code,
          jsonb_build_object('start_time', to_char(v_old.start_time, 'HH24:MI'), 'end_time', to_char(v_old.end_time, 'HH24:MI'),
                             'capacity', v_old.capacity, 'is_active', v_old.is_active, 'by_role', v_actor),
          inet_client_addr());

  return jsonb_build_object('code', p_code, 'removed', true);
end $function$;

-- ------------------------------------------------------------- 4. rights

revoke all on function public.shop_setup() from public, anon;
revoke all on function public.shop_settings_set(integer, integer, integer, integer) from public, anon;
revoke all on function public.delivery_window_save(text, time, time, integer, boolean) from public, anon;
revoke all on function public.delivery_window_remove(text) from public, anon;
grant execute on function public.shop_setup() to authenticated;
grant execute on function public.shop_settings_set(integer, integer, integer, integer) to authenticated;
grant execute on function public.delivery_window_save(text, time, time, integer, boolean) to authenticated;
grant execute on function public.delivery_window_remove(text) to authenticated;

-- Until now an admin could change shop_settings, and a manager or admin a
-- delivery slot, with a plain UPDATE: no authenticator check, no limits beyond
-- the column checks, nothing in the audit trail. No screen used that path.
drop policy if exists shop_settings_admin_update on public.shop_settings;
drop policy if exists delivery_windows_manager_update on public.delivery_windows;
revoke insert, update, delete on public.shop_settings from anon, authenticated;
revoke insert, update, delete on public.delivery_windows from anon, authenticated;
