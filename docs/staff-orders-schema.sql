-- Staff orders (migration `staff_orders`).
--
-- Staff accounts cannot order from the shop: place_order() refuses any role
-- other than customer. A manager or an assistant manager places the order for
-- them with place_order_for_staff(). Both paths share one pricing and
-- validation routine, so a staff order is priced, slotted and stocked exactly
-- like a customer order.

alter table public.orders
  add column if not exists placed_by uuid references public.profiles(id);

comment on column public.orders.placed_by is
  'Who entered the order when it was not the customer: a manager or assistant manager ordering for a member of staff. Null for shop orders.';

-- The shared routine. Not callable by clients; the two entry points below
-- decide who the order is for and whether the caller may place it.
create or replace function public._place_order_core(p_customer uuid, p_placed_by uuid, p jsonb)
returns jsonb
language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_fulfil   text := coalesce(p->>'fulfilment', 'delivery');
  v_when     text := coalesce(p->>'when', 'asap');
  v_sub      text := coalesce(p->>'substitution', 'call_me');
  v_receiver text := btrim(coalesce(p->>'receiver', ''));
  v_phone    text := public.normalize_ke_phone(p->>'receiver_phone');
  v_address  text := nullif(btrim(coalesce(p->>'drop_address', '')), '');
  v_note     text := nullif(btrim(coalesce(p->>'drop_note', '')), '');
  v_knote    text := nullif(btrim(coalesce(p->>'kitchen_note', '')), '');
  v_lat      double precision;
  v_lng      double precision;
  v_fee      integer := 0;
  v_subtotal integer;
  v_lines    integer;
  v_missing  text;
  v_from     timestamptz;
  v_by       timestamptz;
  v_window   text;
  v_date     date;
  v_slot     record;
  v_id       uuid;
  v_req      jsonb;
begin
  if v_fulfil not in ('delivery', 'pickup') then
    raise exception 'Choose delivery or pickup.' using errcode = '22023';
  end if;
  if v_sub not in ('call_me', 'best_match', 'leave_out') then
    raise exception 'Unknown substitution choice.' using errcode = '22023';
  end if;
  if char_length(v_receiver) not between 2 and 80 then
    raise exception 'Tell us who is receiving the order.' using errcode = '22023';
  end if;
  if v_phone is null then
    raise exception 'Enter a Kenyan mobile number, for example 0712 345 678.' using errcode = '22023';
  end if;
  if coalesce(char_length(v_note), 0) > 300 or coalesce(char_length(v_knote), 0) > 300
     or coalesce(char_length(v_address), 0) > 200 then
    raise exception 'One of the notes is too long.' using errcode = '22023';
  end if;

  if v_fulfil = 'delivery' then
    v_lat := (p->>'drop_lat')::double precision;
    v_lng := (p->>'drop_lng')::double precision;
    if v_lat is null or v_lng is null or (v_lat = 0 and v_lng = 0)
       or v_lat not between -90 and 90 or v_lng not between -180 and 180 then
      raise exception 'Drop your pin on the map.' using errcode = '22023';
    end if;
    if v_address is null or char_length(v_address) < 3 then
      raise exception 'Add the street, building or house.' using errcode = '22023';
    end if;
    select delivery_fee_ksh into v_fee from public.shop_settings where id;
  else
    v_address := null;
    v_note := null;
  end if;

  if v_when = 'asap' then
    v_by := public.asap_due(v_fulfil);
    if v_by is null then
      raise exception 'We cannot finish an order before closing. Pick a time slot instead.'
        using errcode = '22023';
    end if;
    v_from := now();
  elsif v_when = 'scheduled' then
    v_date   := (p->>'slot_date')::date;
    v_window := p->>'window_code';
    perform pg_advisory_xact_lock(hashtext('slot:' || v_date::text || ':' || coalesce(v_window, '')));
    select * into v_slot from public.delivery_slots(v_fulfil) s
     where s.slot_date = v_date and s.window_code = v_window;
    if not found then
      raise exception 'That time slot does not exist.' using errcode = '22023';
    end if;
    if not v_slot.available then
      raise exception 'That time slot is %.',
        case v_slot.reason when 'full' then 'full' else 'no longer open' end
        using errcode = '22023';
    end if;
    v_from := v_slot.starts_at;
    v_by   := v_slot.ends_at;
  else
    raise exception 'Choose when you want the order.' using errcode = '22023';
  end if;

  if jsonb_typeof(p->'items') is distinct from 'array' or jsonb_array_length(p->'items') = 0 then
    raise exception 'Your cart is empty.' using errcode = '22023';
  end if;
  if jsonb_array_length(p->'items') > 40 then
    raise exception 'Too many lines in one order.' using errcode = '22023';
  end if;

  select jsonb_agg(jsonb_build_object('id', x.id, 'qty', x.qty, 'note', x.note)) into v_req
    from (select (e->>'menu_item_id')::uuid as id,
                 sum((e->>'qty')::integer)::integer as qty,
                 max(nullif(btrim(e->>'note'), '')) as note
            from jsonb_array_elements(p->'items') e
           group by 1) x;

  if exists (select 1 from jsonb_to_recordset(v_req) as r(id uuid, qty integer, note text)
              where r.id is null or r.qty is null or r.qty < 1 or r.qty > 99) then
    raise exception 'Quantities must be between 1 and 99.' using errcode = '22023';
  end if;

  select string_agg(coalesce(m.name, 'an item we no longer sell'), ', ') into v_missing
    from jsonb_to_recordset(v_req) as r(id uuid, qty integer, note text)
    left join public.menu_items m on m.id = r.id
   where m.id is null or not m.is_available;
  if v_missing is not null then
    raise exception 'No longer available: %. Remove it to continue.', v_missing
      using errcode = '22023';
  end if;

  select sum(r.qty * m.price_ksh)::integer, count(*)::integer into v_subtotal, v_lines
    from jsonb_to_recordset(v_req) as r(id uuid, qty integer, note text)
    join public.menu_items m on m.id = r.id;

  insert into public.orders (
    customer_id, placed_by, status, total_ksh, subtotal_ksh, delivery_fee_ksh, is_paid, fulfilment,
    receiver, receiver_phone, drop_address, drop_note, kitchen_note, drop_lat, drop_lng,
    due_from, due_by, is_scheduled, window_code, substitution)
  values (
    p_customer, p_placed_by, 'pending', v_subtotal + v_fee, v_subtotal, v_fee, false, v_fulfil,
    v_receiver, v_phone, v_address, v_note, v_knote, v_lat, v_lng,
    v_from, v_by, v_when = 'scheduled', case when v_when = 'scheduled' then v_window end, v_sub)
  returning id into v_id;

  insert into public.order_items (order_id, menu_item_id, name_snapshot, unit, qty, unit_price_ksh, note)
  select v_id, m.id, m.name, m.unit, r.qty, m.price_ksh, r.note
    from jsonb_to_recordset(v_req) as r(id uuid, qty integer, note text)
    join public.menu_items m on m.id = r.id
   order by m.category, m.sort_order, m.name;

  return jsonb_build_object(
    'order_id', v_id, 'lines', v_lines,
    'subtotal_ksh', v_subtotal, 'delivery_fee_ksh', v_fee, 'total_ksh', v_subtotal + v_fee,
    'due_from', v_from, 'due_by', v_by);
end $function$;

revoke all on function public._place_order_core(uuid, uuid, jsonb) from public, anon, authenticated;

-- The shop. Customers only; every staff role is refused.
create or replace function public.place_order(p jsonb)
returns jsonb
language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_uid  uuid := auth.uid();
  v_role public.app_role := coalesce(public.my_role(), 'customer');
begin
  if v_uid is null then
    raise exception 'Sign in to place an order.' using errcode = '42501';
  end if;
  if v_role <> 'customer'
     or exists (select 1 from public.profiles where id = v_uid and role <> 'customer') then
    raise exception 'Staff accounts cannot order from the shop. Ask the manager or the assistant manager to place your order.'
      using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles where id = v_uid and is_active) then
    raise exception 'This account cannot place orders.' using errcode = '42501';
  end if;
  return public._place_order_core(v_uid, null, p);
end $function$;

revoke all on function public.place_order(jsonb) from public, anon;
grant execute on function public.place_order(jsonb) to authenticated;

-- The people an order can be placed for: every member of staff who is switched on.
create or replace function public.staff_for_orders() returns jsonb
language plpgsql stable security definer set search_path = ''
as $fn$
begin
  perform public._actor_role(array['assistant_manager', 'manager', 'admin']::public.app_role[], false);
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', p.id, 'full_name', p.full_name, 'role', p.role, 'phone', p.phone)
             order by p.full_name, p.id), '[]'::jsonb)
      from public.profiles p
     where p.role <> 'customer' and p.is_active);
end $fn$;

revoke all on function public.staff_for_orders() from public, anon;
grant execute on function public.staff_for_orders() to authenticated;

-- A manager or an assistant manager places an order for a member of staff.
-- The order belongs to that member of staff; placed_by records who entered it.
create or replace function public.place_order_for_staff(p_staff uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $fn$
declare
  v_actor  public.app_role :=
    public._actor_role(array['assistant_manager', 'manager', 'admin']::public.app_role[], false);
  v_role   public.app_role;
  v_active boolean;
  v_name   text;
  v_res    jsonb;
begin
  select s.role, s.is_active, s.full_name into v_role, v_active, v_name
    from public.profiles s where s.id = p_staff;
  if v_role is null then
    raise exception 'Choose the member of staff the order is for.' using errcode = '22023';
  end if;
  if v_role = 'customer' then
    raise exception 'That is a customer account. Customers order from the shop themselves.'
      using errcode = '22023';
  end if;
  if not v_active then
    raise exception 'That account is switched off.' using errcode = '22023';
  end if;

  v_res := public._place_order_core(p_staff, auth.uid(), p);

  insert into public.audit_logs (actor_id, action, object_type, object_id, details, ip)
  values (auth.uid(), 'order.placed_for_staff', 'orders', v_res->>'order_id',
          jsonb_build_object('staff_id', p_staff, 'staff_role', v_role, 'placed_by_role', v_actor,
                             'total_ksh', v_res->'total_ksh'),
          inet_client_addr());

  return v_res || jsonb_build_object('for_name', v_name, 'for_role', v_role);
end $fn$;

revoke all on function public.place_order_for_staff(uuid, jsonb) from public, anon;
grant execute on function public.place_order_for_staff(uuid, jsonb) to authenticated;
