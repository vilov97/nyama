-- Dispatch: change an order after it was placed, and send it back to the kitchen.
-- Migration `dispatch_order_edit_return`. Safe to run again.
--
--   1. orders.kitchen_return_*: why and when an order went back to the kitchen.
--   2. kitchen_queue shows that reason while the kitchen is working on it.
--   3. order_edit(): receiver, phone, address, pin, notes, time slot and items.
--   4. order_return_to_kitchen(): a ready order goes back to "cooking".
--
-- Both functions are for the assistant manager, the manager and the admin.

-- 1. columns -----------------------------------------------------------------

alter table public.orders
  add column if not exists kitchen_return_reason text,
  add column if not exists kitchen_returned_at timestamptz,
  add column if not exists kitchen_returned_by uuid references public.profiles(id);

-- 2. the kitchen sees why ----------------------------------------------------

create or replace view public.kitchen_queue as
 select o.id as order_id,
    o.cook_status,
    o.delivery_status,
    o.fulfilment,
    o.created_at,
    o.due_from,
    o.due_by,
    o.is_scheduled,
    (o.due_from at time zone 'Africa/Nairobi')::date <= (now() at time zone 'Africa/Nairobi')::date as is_today,
    o.receiver,
    o.substitution,
    o.kitchen_note,
    coalesce(( select jsonb_agg(jsonb_build_object('name', i.name_snapshot, 'qty', i.qty, 'unit', i.unit, 'note', i.note) order by i.created_at, i.name_snapshot)
           from public.order_items i
          where i.order_id = o.id), '[]'::jsonb) as items,
    case when o.cook_status in ('accepted', 'preparing') then o.kitchen_return_reason end as returned_reason,
    case when o.cook_status in ('accepted', 'preparing') then o.kitchen_returned_at end as returned_at
   from public.orders o
  where o.status <> 'cancelled'
    and o.cook_status in ('pending', 'accepted', 'preparing', 'ready')
    and o.delivery_status not in ('picked_up', 'delivered', 'failed')
    and public.is_kitchen_or_above();

-- 3. change an order ---------------------------------------------------------

-- Stock follows a changed quantity. More of an item is taken off tracked
-- stock; less is put back, but never more than this order took in the first
-- place (the same rule a cancelled order follows).
create or replace function public._order_stock_shift(p_order uuid, p_item uuid, p_delta integer) returns void
language plpgsql security definer set search_path = ''
as $fn$
declare
  v_after numeric;
  v_taken numeric;
  v_give  numeric;
begin
  if p_item is null or p_delta = 0 then
    return;
  end if;
  if p_delta > 0 then
    update public.stock_levels s set qty = s.qty - p_delta, updated_at = now()
     where s.menu_item_id = p_item and s.is_tracked
    returning s.qty into v_after;
    if found then
      insert into public.stock_moves (menu_item_id, delta, qty_after, reason, note, order_id, actor_id)
      values (p_item, -p_delta, v_after, 'sold', 'Order changed', p_order, auth.uid());
    end if;
  else
    select coalesce(-sum(m.delta), 0) into v_taken
      from public.stock_moves m
     where m.order_id = p_order and m.menu_item_id = p_item and m.reason in ('sold', 'returned');
    v_give := least(-p_delta, greatest(v_taken, 0));
    if v_give > 0 then
      update public.stock_levels s set qty = s.qty + v_give, updated_at = now()
       where s.menu_item_id = p_item
      returning s.qty into v_after;
      if found then
        insert into public.stock_moves (menu_item_id, delta, qty_after, reason, note, order_id, actor_id)
        values (p_item, v_give, v_after, 'returned', 'Order changed', p_order, auth.uid());
      end if;
    end if;
  end if;
end $fn$;

revoke all on function public._order_stock_shift(uuid, uuid, integer) from public, anon, authenticated;

-- p holds only what changes. Keys: receiver, receiver_phone, drop_address,
-- drop_note, kitchen_note, drop_lat + drop_lng, slot_date + window_code, and
-- items: [{id, qty}] for a line already on the order (qty 0 removes it) or
-- [{menu_item_id, qty}] to add something from the menu.
create or replace function public.order_edit(p_order uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $fn$
declare
  v_actor    public.app_role := public._actor_role(array['assistant_manager', 'manager', 'admin']::public.app_role[], false);
  o          public.orders%rowtype;
  v_receiver text;
  v_phone    text;
  v_address  text;
  v_note     text;
  v_knote    text;
  v_lat      double precision;
  v_lng      double precision;
  v_from     timestamptz;
  v_by       timestamptz;
  v_window   text;
  v_sched    boolean;
  v_cook     text;
  v_slot     record;
  v_menu     record;
  v_line     public.order_items%rowtype;
  r          record;
  v_items    boolean := false;
  v_flag     boolean := false;
  v_back     boolean := false;
  v_subtotal integer;
  v_total    integer;
  v_lines    integer;
  v_changed  text[] := '{}';
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    raise exception 'Nothing to change.' using errcode = '22023';
  end if;
  select * into o from public.orders x where x.id = p_order for update;
  if not found then
    raise exception 'Order not found.' using errcode = 'P0002';
  end if;
  if o.status in ('cancelled', 'delivered', 'failed', 'collected') then
    raise exception 'This order is closed and cannot be changed.' using errcode = '22023';
  end if;

  v_receiver := o.receiver;   v_phone := o.receiver_phone; v_address := o.drop_address;
  v_note := o.drop_note;      v_knote := o.kitchen_note;   v_lat := o.drop_lat;  v_lng := o.drop_lng;
  v_from := o.due_from;       v_by := o.due_by;            v_window := o.window_code;
  v_sched := o.is_scheduled;  v_cook := o.cook_status;
  v_subtotal := o.subtotal_ksh; v_total := o.total_ksh;

  if p ? 'receiver' then
    v_receiver := btrim(coalesce(p->>'receiver', ''));
    if char_length(v_receiver) not between 2 and 80 then
      raise exception 'Enter the name of the person receiving the order.' using errcode = '22023';
    end if;
  end if;
  if p ? 'receiver_phone' then
    v_phone := public.normalize_ke_phone(p->>'receiver_phone');
    if v_phone is null then
      raise exception 'Enter a Kenyan mobile number, for example 0712 345 678.' using errcode = '22023';
    end if;
  end if;
  if p ? 'drop_note' then
    v_note := nullif(btrim(coalesce(p->>'drop_note', '')), '');
    if coalesce(char_length(v_note), 0) > 300 then
      raise exception 'The note for the rider is too long.' using errcode = '22023';
    end if;
  end if;
  if p ? 'kitchen_note' then
    v_knote := nullif(btrim(coalesce(p->>'kitchen_note', '')), '');
    if coalesce(char_length(v_knote), 0) > 300 then
      raise exception 'The note for the kitchen is too long.' using errcode = '22023';
    end if;
  end if;

  if o.fulfilment = 'delivery' then
    if p ? 'drop_address' then
      v_address := nullif(btrim(coalesce(p->>'drop_address', '')), '');
      if v_address is null or char_length(v_address) < 3 then
        raise exception 'Add the street, building or house.' using errcode = '22023';
      end if;
      if char_length(v_address) > 200 then
        raise exception 'The address is too long.' using errcode = '22023';
      end if;
    end if;
    if p ? 'drop_lat' or p ? 'drop_lng' then
      v_lat := (p->>'drop_lat')::double precision;
      v_lng := (p->>'drop_lng')::double precision;
      if v_lat is null or v_lng is null or (v_lat = 0 and v_lng = 0)
         or v_lat not between -90 and 90 or v_lng not between -180 and 180 then
        raise exception 'Drop the pin on the map.' using errcode = '22023';
      end if;
    end if;
  end if;

  if p ? 'slot_date' or p ? 'window_code' then
    select * into v_slot from public.delivery_slots(o.fulfilment) s
     where s.slot_date = (p->>'slot_date')::date and s.window_code = p->>'window_code';
    if not found then
      raise exception 'That time slot does not exist.' using errcode = '22023';
    end if;
    if v_slot.starts_at is distinct from o.due_from or v_slot.ends_at is distinct from o.due_by then
      if o.delivery_status = 'picked_up' then
        raise exception 'The rider has already picked this up. The time cannot be changed.' using errcode = '22023';
      end if;
      if v_slot.ends_at <= now() then
        raise exception 'That time slot has already ended.' using errcode = '22023';
      end if;
      v_from := v_slot.starts_at; v_by := v_slot.ends_at; v_window := v_slot.window_code; v_sched := true;
    end if;
  end if;

  if p ? 'items' then
    if jsonb_typeof(p->'items') is distinct from 'array' or jsonb_array_length(p->'items') > 60 then
      raise exception 'Send the items as a list.' using errcode = '22023';
    end if;
    for r in
      select (e->>'id')::uuid as id, (e->>'menu_item_id')::uuid as menu_id, (e->>'qty')::integer as qty
        from jsonb_array_elements(p->'items') e
    loop
      if r.qty is null or r.qty < 0 or r.qty > 99 then
        raise exception 'Quantities must be between 0 and 99.' using errcode = '22023';
      end if;
      if r.id is not null then
        select * into v_line from public.order_items i where i.id = r.id and i.order_id = p_order;
        if not found then
          raise exception 'A line on this order has changed. Close this and open the order again.' using errcode = 'P0002';
        end if;
        if r.qty = v_line.qty then
          continue;
        end if;
        v_items := true;
        perform public._order_stock_shift(p_order, v_line.menu_item_id, r.qty - v_line.qty);
        if r.qty = 0 then
          delete from public.order_items i where i.id = r.id;
        else
          update public.order_items i set qty = r.qty where i.id = r.id;
        end if;
      elsif r.menu_id is not null then
        if r.qty = 0 then
          continue;
        end if;
        select m.id, m.name, m.unit, m.price_ksh, m.is_available into v_menu
          from public.menu_items m where m.id = r.menu_id;
        if not found then
          raise exception 'That item is not on the menu.' using errcode = 'P0002';
        end if;
        if not v_menu.is_available then
          raise exception '% is off the menu and cannot be added.', v_menu.name using errcode = '22023';
        end if;
        v_items := true;
        select * into v_line from public.order_items i
         where i.order_id = p_order and i.menu_item_id = r.menu_id limit 1;
        if found then
          if v_line.qty + r.qty > 99 then
            raise exception 'Quantities must be between 0 and 99.' using errcode = '22023';
          end if;
          perform public._order_stock_shift(p_order, r.menu_id, r.qty);
          update public.order_items i set qty = i.qty + r.qty where i.id = v_line.id;
        else
          -- The insert trigger takes this off tracked stock.
          insert into public.order_items (order_id, menu_item_id, name_snapshot, unit, qty, unit_price_ksh)
          values (p_order, v_menu.id, v_menu.name, v_menu.unit, r.qty, v_menu.price_ksh);
        end if;
      else
        raise exception 'Each line needs an item.' using errcode = '22023';
      end if;
    end loop;

    if v_items then
      if o.delivery_status = 'picked_up' then
        raise exception 'The rider has already picked this up. The items cannot be changed.' using errcode = '22023';
      end if;
      select coalesce(sum(i.qty * i.unit_price_ksh), 0)::integer, count(*)::integer into v_subtotal, v_lines
        from public.order_items i where i.order_id = p_order;
      if v_lines = 0 then
        raise exception 'An order needs at least one item.' using errcode = '22023';
      end if;
      v_total := v_subtotal + o.delivery_fee_ksh;
      if o.is_paid and v_total <> o.total_ksh then
        raise exception 'This order is already paid. Undo the payment under Money before changing the items.'
          using errcode = '22023';
      end if;
      -- The kitchen has started: tell it. If it had finished, it goes back to cooking.
      if o.cook_status <> 'pending' then
        v_flag := true;
        if o.cook_status in ('ready', 'done') then
          v_back := true;
          v_cook := 'preparing';
        end if;
      end if;
    end if;
  end if;

  if v_receiver is distinct from o.receiver then v_changed := array_append(v_changed, 'receiver'); end if;
  if v_phone is distinct from o.receiver_phone then v_changed := array_append(v_changed, 'phone'); end if;
  if v_address is distinct from o.drop_address then v_changed := array_append(v_changed, 'address'); end if;
  if v_note is distinct from o.drop_note then v_changed := array_append(v_changed, 'rider note'); end if;
  if v_knote is distinct from o.kitchen_note then v_changed := array_append(v_changed, 'kitchen note'); end if;
  if v_lat is distinct from o.drop_lat or v_lng is distinct from o.drop_lng then v_changed := array_append(v_changed, 'pin'); end if;
  if v_from is distinct from o.due_from or v_by is distinct from o.due_by then v_changed := array_append(v_changed, 'time'); end if;
  if v_items then v_changed := array_append(v_changed, 'items'); end if;

  if cardinality(v_changed) = 0 then
    return jsonb_build_object('order_id', p_order, 'changed', '[]'::jsonb, 'total_ksh', o.total_ksh,
                              'was_total_ksh', o.total_ksh, 'back_to_kitchen', false, 'kitchen_told', false,
                              'due_from', o.due_from, 'due_by', o.due_by);
  end if;

  perform set_config('nyama.system_write', 'on', true);
  update public.orders x
     set receiver = v_receiver, receiver_phone = v_phone, drop_address = v_address, drop_note = v_note,
         kitchen_note = v_knote, drop_lat = v_lat, drop_lng = v_lng,
         due_from = v_from, due_by = v_by, window_code = v_window, is_scheduled = v_sched,
         subtotal_ksh = v_subtotal, total_ksh = v_total, cook_status = v_cook,
         kitchen_return_reason = case when v_flag then 'The order was changed. Check the items.' else x.kitchen_return_reason end,
         kitchen_returned_at   = case when v_flag then now() else x.kitchen_returned_at end,
         kitchen_returned_by   = case when v_flag then auth.uid() else x.kitchen_returned_by end
   where x.id = p_order;
  perform set_config('nyama.system_write', 'off', true);

  insert into public.audit_logs (actor_id, action, object_type, object_id, details, ip)
  values (auth.uid(), 'order.edited', 'orders', p_order::text,
          jsonb_build_object(
            'changed', to_jsonb(v_changed), 'by_role', v_actor,
            'before', jsonb_build_object('receiver', o.receiver, 'phone', o.receiver_phone, 'address', o.drop_address,
                                         'due_from', o.due_from, 'due_by', o.due_by, 'total_ksh', o.total_ksh),
            'after', jsonb_build_object('receiver', v_receiver, 'phone', v_phone, 'address', v_address,
                                        'due_from', v_from, 'due_by', v_by, 'total_ksh', v_total)),
          inet_client_addr());

  return jsonb_build_object('order_id', p_order, 'changed', to_jsonb(v_changed), 'total_ksh', v_total,
                            'was_total_ksh', o.total_ksh, 'back_to_kitchen', v_back, 'kitchen_told', v_flag,
                            'due_from', v_from, 'due_by', v_by);
end $fn$;

-- 4. back to the kitchen -----------------------------------------------------

create or replace function public.order_return_to_kitchen(p_order uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = ''
as $fn$
declare
  v_actor  public.app_role := public._actor_role(array['assistant_manager', 'manager', 'admin']::public.app_role[], false);
  o        public.orders%rowtype;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_picked boolean := false;
  v_rider  uuid;
begin
  select * into o from public.orders x where x.id = p_order for update;
  if not found then
    raise exception 'Order not found.' using errcode = 'P0002';
  end if;
  if o.status in ('cancelled', 'delivered', 'failed', 'collected') then
    raise exception 'This order is closed and cannot be changed.' using errcode = '22023';
  end if;
  if o.cook_status <> 'ready' then
    raise exception 'This order is still in the kitchen.' using errcode = '22023';
  end if;
  if char_length(v_reason) < 3 then
    raise exception 'Say what the kitchen needs to fix.' using errcode = '22023';
  end if;
  if char_length(v_reason) > 200 then
    raise exception 'Keep the reason under 200 characters.' using errcode = '22023';
  end if;

  -- A rider who had already collected it keeps the delivery, and collects it
  -- again when the kitchen is done.
  update public.deliveries d set status = 'assigned'
   where d.order_id = p_order and d.status = 'picked_up'
  returning true into v_picked;
  select d.rider_id into v_rider from public.deliveries d
   where d.order_id = p_order and d.status = 'assigned';

  perform set_config('nyama.system_write', 'on', true);
  update public.orders x
     set cook_status = 'preparing', kitchen_return_reason = v_reason,
         kitchen_returned_at = now(), kitchen_returned_by = auth.uid()
   where x.id = p_order;
  perform set_config('nyama.system_write', 'off', true);

  insert into public.audit_logs (actor_id, action, object_type, object_id, details, ip)
  values (auth.uid(), 'order.returned_to_kitchen', 'orders', p_order::text,
          jsonb_build_object('reason', v_reason, 'by_role', v_actor, 'was_picked_up', coalesce(v_picked, false),
                             'rider_id', v_rider),
          inet_client_addr());

  return jsonb_build_object('order_id', p_order, 'cook_status', 'preparing',
                            'was_picked_up', coalesce(v_picked, false), 'rider_kept', v_rider is not null);
end $fn$;

revoke all on function public.order_edit(uuid, jsonb) from public, anon;
revoke all on function public.order_return_to_kitchen(uuid, text) from public, anon;
grant execute on function public.order_edit(uuid, jsonb) to authenticated;
grant execute on function public.order_return_to_kitchen(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Migration: rider_waits_for_returned_order
--
-- A rider cannot mark an order picked up while the kitchen is fixing it.
-- Without this, "Return to kitchen" could be undone from the rider's phone,
-- and a picked-up order drops out of the kitchen queue. Only orders that were
-- sent back (or changed after cooking started) are held; other orders pick up
-- as before.
-- ---------------------------------------------------------------------------
create or replace function public.rider_advance(p_delivery_id uuid, p_next text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  cur text; owner uuid; v_due timestamptz; v_cook text; v_returned text;
begin
  if public.my_role() is distinct from 'rider' then
    raise exception 'not permitted for role %', coalesce(public.my_role()::text, 'anon')
      using errcode = '42501';
  end if;

  select d.status, d.rider_id, o.due_from, o.cook_status, o.kitchen_return_reason
    into cur, owner, v_due, v_cook, v_returned
    from public.deliveries d
    join public.orders o on o.id = d.order_id
   where d.id = p_delivery_id;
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

  if p_next = 'picked_up' and v_returned is not null and v_cook in ('accepted', 'preparing') then
    raise exception 'The kitchen is fixing this order. Wait until it is ready again.' using errcode = '22023';
  end if;

  update public.deliveries set status = p_next where id = p_delivery_id;
  return jsonb_build_object('delivery_id', p_delivery_id, 'status', p_next);
end $function$;
