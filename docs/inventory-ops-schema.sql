-- Inventory round two (migration `inventory_overview_price_bulk_count`).
--
--   1. A warning level can be set on an item before it is counted without
--      turning it into "out of stock" (stock_levels.is_tracked).
--   2. stock_overview(): who counted or received each item last, what open
--      orders still need, and the latest movements with names.
--   3. stock_count_many(): a whole stock count saved in one go.
--   4. menu_set_price(): the manager changes a price, with an audit entry.
--      An assistant manager can only take items off the menu and put them back.
--   5. shift_board counts only staff whose account is switched on.

-- 1. tracked or not --------------------------------------------------------

alter table public.stock_levels
  add column if not exists is_tracked boolean not null default true;

comment on column public.stock_levels.is_tracked is
  'False while the row only holds a warning level. It turns true with the first delivery, waste entry or count, and only then do orders take stock off.';

create or replace function public.stock_set_low(p_item uuid, p_low numeric) returns jsonb
language plpgsql security definer set search_path = ''
as $fn$
declare
  v_actor public.app_role :=
    public._actor_role(array['assistant_manager', 'manager', 'admin']::public.app_role[], false);
  v_low   numeric := round(p_low, 2);
begin
  if v_low is null or v_low < 0 or v_low > 100000 then
    raise exception 'Enter a reorder level of zero or more.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.menu_items m where m.id = p_item) then
    raise exception 'Item not found.' using errcode = 'P0002';
  end if;
  -- A new row here holds the warning level only: the item is still uncounted.
  insert into public.stock_levels (menu_item_id, qty, low_at, is_tracked) values (p_item, 0, v_low, false)
  on conflict (menu_item_id) do update set low_at = excluded.low_at, updated_at = now();
  return jsonb_build_object('menu_item_id', p_item, 'low_at', v_low);
end $fn$;

create or replace function public.stock_adjust(p_item uuid, p_kind text, p_qty numeric, p_note text default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $fn$
declare
  v_actor  public.app_role :=
    public._actor_role(array['assistant_manager', 'manager', 'admin']::public.app_role[], false);
  v_qty    numeric := round(p_qty, 2);
  v_before numeric;
  v_after  numeric;
  v_note   text := nullif(left(btrim(coalesce(p_note, '')), 200), '');
begin
  if p_kind is null or p_kind not in ('received', 'waste', 'count') then
    raise exception 'Unknown stock change.' using errcode = '22023';
  end if;
  if v_qty is null or v_qty < 0 or v_qty > 100000 or (p_kind <> 'count' and v_qty = 0) then
    raise exception 'Enter a quantity above zero.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.menu_items m where m.id = p_item) then
    raise exception 'Item not found.' using errcode = 'P0002';
  end if;

  insert into public.stock_levels (menu_item_id, qty) values (p_item, 0)
  on conflict (menu_item_id) do nothing;
  select s.qty into v_before from public.stock_levels s where s.menu_item_id = p_item for update;

  if p_kind = 'waste' and v_qty > v_before then
    raise exception 'Only % in hand. Do a stock take instead.', v_before using errcode = '22023';
  end if;
  v_after := case p_kind
               when 'received' then v_before + v_qty
               when 'waste'    then v_before - v_qty
               else v_qty
             end;

  update public.stock_levels s
     set qty = v_after,
         is_tracked = true,
         updated_at = now(),
         counted_at = case when p_kind = 'count' then now() else s.counted_at end
   where s.menu_item_id = p_item;

  insert into public.stock_moves (menu_item_id, delta, qty_after, reason, note, actor_id)
  values (p_item, v_after - v_before, v_after, p_kind, v_note, auth.uid());

  return jsonb_build_object('menu_item_id', p_item, 'qty', v_after);
end $fn$;

create or replace function public.stock_on_order_item() returns trigger
language plpgsql security definer set search_path = ''
as $fn$
declare
  v_after numeric;
begin
  if new.menu_item_id is null then
    return new;
  end if;
  begin
    update public.stock_levels s
       set qty = s.qty - new.qty, updated_at = now()
     where s.menu_item_id = new.menu_item_id and s.is_tracked
    returning s.qty into v_after;
    if found then
      insert into public.stock_moves (menu_item_id, delta, qty_after, reason, order_id, actor_id)
      values (new.menu_item_id, -new.qty, v_after, 'sold', new.order_id, auth.uid());
    end if;
  exception when others then
    raise warning 'stock_on_order_item: % (%)', sqlerrm, sqlstate;
  end;
  return new;
end $fn$;

-- 2. who, when, and what open orders need ----------------------------------

create or replace function public.stock_overview() returns jsonb
language plpgsql stable security definer set search_path = ''
as $fn$
begin
  perform public._actor_role(array['assistant_manager', 'manager', 'admin']::public.app_role[], false);
  return jsonb_build_object(
    'items', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'menu_item_id',  m.id,
               'last_count',    lc.j,
               'last_received', lr.j,
               'prep_orders',   coalesce(d.orders, 0),
               'prep_qty',      coalesce(d.qty, 0))), '[]'::jsonb)
        from public.menu_items m
        left join lateral (
          select jsonb_build_object('at', sm.created_at, 'by', p.full_name, 'role', p.role, 'qty', sm.qty_after) as j
            from public.stock_moves sm
            left join public.profiles p on p.id = sm.actor_id
           where sm.menu_item_id = m.id and sm.reason = 'count'
           order by sm.id desc limit 1) lc on true
        left join lateral (
          select jsonb_build_object('at', sm.created_at, 'by', p.full_name, 'role', p.role, 'qty', sm.delta) as j
            from public.stock_moves sm
            left join public.profiles p on p.id = sm.actor_id
           where sm.menu_item_id = m.id and sm.reason = 'received'
           order by sm.id desc limit 1) lr on true
        -- Orders the kitchen has not finished: this is what still has to be cut.
        left join lateral (
          select count(distinct o.id) as orders, sum(i.qty) as qty
            from public.order_items i
            join public.orders o on o.id = i.order_id
           where i.menu_item_id = m.id
             and o.status <> 'cancelled'
             and o.cook_status in ('pending', 'accepted', 'preparing')
             and o.delivery_status not in ('picked_up', 'delivered', 'failed')) d on true),
    'moves', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.id desc), '[]'::jsonb)
        from (
          select sm.id, sm.menu_item_id, sm.delta, sm.qty_after, sm.reason, sm.note, sm.created_at, sm.order_id,
                 -- A sale is made by a customer; only staff entries carry a name.
                 case when sm.reason in ('received', 'waste', 'count') then p.full_name end as by_name,
                 case when sm.reason in ('received', 'waste', 'count') then p.role end as by_role
            from public.stock_moves sm
            left join public.profiles p on p.id = sm.actor_id
           order by sm.id desc
           limit 30) x));
end $fn$;

revoke all on function public.stock_overview() from public, anon;
grant execute on function public.stock_overview() to authenticated;

-- 3. a whole stock count at once -------------------------------------------

create or replace function public.stock_count_many(p_counts jsonb, p_note text default null) returns jsonb
language plpgsql security definer set search_path = ''
as $fn$
declare
  v_actor public.app_role :=
    public._actor_role(array['assistant_manager', 'manager', 'admin']::public.app_role[], false);
  r record;
  n integer := 0;
begin
  if jsonb_typeof(p_counts) is distinct from 'array' or jsonb_array_length(p_counts) = 0 then
    raise exception 'Enter at least one physical count.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_counts) > 200 then
    raise exception 'Too many items in one stock take.' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p_counts) e
              where jsonb_typeof(e) is distinct from 'object'
                 or jsonb_typeof(e->'qty') is distinct from 'number'
                 or coalesce(e->>'menu_item_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
    raise exception 'Enter a number, zero or more, for each item.' using errcode = '22023';
  end if;
  if (select count(*) <> count(distinct e->>'menu_item_id') from jsonb_array_elements(p_counts) e) then
    raise exception 'An item is listed twice.' using errcode = '22023';
  end if;

  -- One transaction: either every count is saved or none is.
  for r in
    select (e->>'menu_item_id')::uuid as item, (e->>'qty')::numeric as qty
      from jsonb_array_elements(p_counts) e
  loop
    perform public.stock_adjust(r.item, 'count', r.qty, p_note);
    n := n + 1;
  end loop;

  return jsonb_build_object('counted', n);
end $fn$;

revoke all on function public.stock_count_many(jsonb, text) from public, anon;
grant execute on function public.stock_count_many(jsonb, text) to authenticated;

-- 4. prices ----------------------------------------------------------------

create or replace function public.menu_set_price(p_item uuid, p_price integer) returns jsonb
language plpgsql security definer set search_path = ''
as $fn$
declare
  v_actor public.app_role := public._actor_role(array['manager', 'admin']::public.app_role[], true);
  v_old   integer;
  v_name  text;
begin
  if p_price is null or p_price < 1 or p_price > 1000000 then
    raise exception 'Enter a selling price between KSh 1 and KSh 1,000,000.' using errcode = '22023';
  end if;
  select m.price_ksh, m.name into v_old, v_name from public.menu_items m where m.id = p_item for update;
  if not found then
    raise exception 'Item not found.' using errcode = 'P0002';
  end if;
  if v_old = p_price then
    return jsonb_build_object('menu_item_id', p_item, 'price_ksh', p_price, 'was_ksh', v_old, 'changed', false);
  end if;

  update public.menu_items m set price_ksh = p_price where m.id = p_item;

  insert into public.audit_logs (actor_id, action, object_type, object_id, details, ip)
  values (auth.uid(), 'menu.price_changed', 'menu_items', p_item::text,
          jsonb_build_object('name', v_name, 'from_ksh', v_old, 'to_ksh', p_price, 'by_role', v_actor),
          inet_client_addr());

  return jsonb_build_object('menu_item_id', p_item, 'price_ksh', p_price, 'was_ksh', v_old, 'changed', true);
end $fn$;

revoke all on function public.menu_set_price(uuid, integer) from public, anon;
grant execute on function public.menu_set_price(uuid, integer) to authenticated;

-- An assistant manager may update menu_items (to take an item off the menu),
-- and row level security cannot limit that to one column. This does.
create or replace function public.guard_menu_columns() returns trigger
language plpgsql set search_path = ''
as $fn$
begin
  if public.my_role() = 'assistant_manager'
     and (to_jsonb(new) - 'is_available') is distinct from (to_jsonb(old) - 'is_available') then
    raise exception 'An assistant manager can take an item off the menu or put it back. Prices and names are changed by the manager.'
      using errcode = '42501';
  end if;
  return new;
end $fn$;

drop trigger if exists guard_menu_columns on public.menu_items;
create trigger guard_menu_columns before update on public.menu_items
  for each row execute function public.guard_menu_columns();

-- 5. the roster bar --------------------------------------------------------

-- Same columns as before; a switched-off account no longer counts.
create or replace view public.shift_board as
  select s.code as shift_code,
         s.label,
         s.start_time,
         s.end_time,
         (s.code = public.current_shift()) as is_current,
         (select count(*)
            from public.staff_shifts ss
            join public.profiles p on p.id = ss.profile_id
           where ss.shift_code = s.code
             and ss.weekday = (extract(dow from (now() at time zone 'Africa/Nairobi')))::integer
             and not ss.is_off and p.is_active
             and p.role = 'manager'::public.app_role) as managers_rostered,
         (select count(*)
            from public.staff_shifts ss
            join public.profiles p on p.id = ss.profile_id
           where ss.shift_code = s.code
             and ss.weekday = (extract(dow from (now() at time zone 'Africa/Nairobi')))::integer
             and not ss.is_off and p.is_active
             and p.role = 'kitchen'::public.app_role) as kitchen_rostered,
         (select count(*)
            from public.staff_shifts ss
            join public.profiles p on p.id = ss.profile_id
           where ss.shift_code = s.code
             and ss.weekday = (extract(dow from (now() at time zone 'Africa/Nairobi')))::integer
             and not ss.is_off and p.is_active
             and p.role = 'rider'::public.app_role) as riders_rostered
    from public.shifts s
   order by s.start_time;

-- ---------------------------------------------------------------------------
-- Migration: stock_wording_kenyan_terms
--
-- Wording only. The messages of stock_adjust, stock_count_many, stock_set_low
-- and menu_set_price were changed in place to the words the Inventory tab uses
-- (stock take, stock in hand, reorder level, selling price). The definitions
-- above already carry the new text. Applied as:
--
--   execute replace(pg_get_functiondef(<function>), <old message>, <new message>);
--
-- for each of the five messages, failing if a message was not found.
-- ---------------------------------------------------------------------------
