-- Manager operations: assistant managers, staff registration, inventory,
-- payments and the financial report.
--
-- Applied to the Supabase project as migration `manager_ops_staff_stock_finance`.
-- The enum value `assistant_manager` was added first, on its own, by migration
-- `app_role_assistant_manager` (a new enum value cannot be used in the
-- transaction that creates it):
--
--   alter type public.app_role add value if not exists 'assistant_manager' before 'manager';

-- ---------------------------------------------------------------- 1. roles

create or replace function public.is_kitchen_or_above() returns boolean
language sql stable
as $fn$ select public.my_role() in ('kitchen', 'assistant_manager', 'manager', 'admin') $fn$;

-- Assistant managers run the floor: they see orders, plan rider runs, switch
-- menu items on and off and keep stock. They do not get the manager's other
-- rights (refunds, rosters, routes, delivery windows, staff accounts, money).
create policy orders_assistant_select on public.orders
  for select to authenticated using (public.my_role() = 'assistant_manager');

create policy order_items_assistant_select on public.order_items
  for select to authenticated using (public.my_role() = 'assistant_manager');

create policy deliveries_assistant_all on public.deliveries
  for all to authenticated
  using (public.my_role() = 'assistant_manager')
  with check (public.my_role() = 'assistant_manager');

create policy menu_assistant_update on public.menu_items
  for update to authenticated
  using (public.my_role() = 'assistant_manager')
  with check (public.my_role() = 'assistant_manager');

create policy profiles_select_assistant on public.profiles
  for select to authenticated
  using (public.my_role() = 'assistant_manager' and role in ('rider', 'customer'));

alter policy profiles_select_staff on public.profiles
  using (
    public.is_manager_or_admin()
    and role in ('rider', 'assistant_manager', 'kitchen', 'manager', 'customer')
  );

-- Who is calling, read from the profile row (not only the token), and are they
-- allowed? `p_strong` also demands the second factor from an admin and from a
-- manager who is not exempt, so a stolen password alone cannot create staff.
create or replace function public._actor_role(p_allowed public.app_role[], p_strong boolean)
returns public.app_role
language plpgsql stable security definer set search_path = ''
as $fn$
declare
  v_role   public.app_role;
  v_active boolean;
  v_claims jsonb := auth.jwt();
begin
  if auth.uid() is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  select p.role, p.is_active into v_role, v_active from public.profiles p where p.id = auth.uid();
  if v_role is null or not v_active then
    raise exception 'This account is switched off.' using errcode = '42501';
  end if;
  if public.my_role() is distinct from v_role then
    raise exception 'Your role changed. Sign out and sign in again.' using errcode = '42501';
  end if;
  if not (v_role = any (p_allowed)) then
    raise exception 'Not permitted for role %.', v_role using errcode = '42501';
  end if;
  if p_strong
     and (v_role = 'admin'
          or (v_role = 'manager'
              and (v_claims -> 'app_metadata' -> 'mfa_exempt') is distinct from 'true'::jsonb))
     and coalesce(v_claims ->> 'aal', 'aal1') <> 'aal2' then
    raise exception 'Confirm your authenticator code first.' using errcode = '42501';
  end if;
  return v_role;
end $fn$;

revoke all on function public._actor_role(public.app_role[], boolean) from public, anon, authenticated;

-- ------------------------------------------------- 2. staff registration

create or replace function public._temp_password() returns text
language sql volatile security definer set search_path = ''
as $fn$ select translate(encode(extensions.gen_random_bytes(9), 'base64'), '+/', '-_') $fn$;

revoke all on function public._temp_password() from public, anon, authenticated;

-- May this actor manage that account? Returns the target's role.
create or replace function public._staff_target(p_id uuid, p_actor public.app_role)
returns public.app_role
language plpgsql stable security definer set search_path = ''
as $fn$
declare
  v_role public.app_role;
begin
  if p_id = auth.uid() then
    raise exception 'You cannot change your own account here.' using errcode = '42501';
  end if;
  select p.role into v_role from public.profiles p where p.id = p_id;
  if v_role is null then
    raise exception 'Account not found.' using errcode = 'P0002';
  end if;
  if p_actor = 'manager' and v_role not in ('rider', 'assistant_manager') then
    raise exception 'A manager can manage riders and assistant managers. Ask an admin for this one.'
      using errcode = '42501';
  end if;
  return v_role;
end $fn$;

revoke all on function public._staff_target(uuid, public.app_role) from public, anon, authenticated;

-- Register a rider or an assistant manager (an admin may also register kitchen
-- staff and managers). If the email already belongs to a customer who signed
-- up on their own, that account is promoted instead and keeps its password.
-- A new account gets a one-time password that is returned once and never stored.
create or replace function public.staff_register(
  p_full_name text,
  p_email     text,
  p_phone     text,
  p_role      text,
  p_max_stops integer default 5
) returns jsonb
language plpgsql security definer set search_path = ''
as $fn$
declare
  v_actor  public.app_role := public._actor_role(array['manager', 'admin']::public.app_role[], true);
  v_role   public.app_role;
  v_name   text := btrim(coalesce(p_full_name, ''));
  v_email  text := lower(btrim(coalesce(p_email, '')));
  v_phone  text := replace(replace(btrim(coalesce(p_phone, '')), ' ', ''), '-', '');
  v_stops  integer := coalesce(p_max_stops, 5);
  v_id     uuid;
  v_old    public.app_role;
  v_pw     text;
  v_new    boolean := false;
begin
  if p_role is null or p_role not in ('rider', 'assistant_manager', 'kitchen', 'manager') then
    raise exception 'Choose a staff role.' using errcode = '22023';
  end if;
  v_role := p_role::public.app_role;
  if v_actor = 'manager' and v_role not in ('rider', 'assistant_manager') then
    raise exception 'A manager can register riders and assistant managers. Ask an admin for other roles.'
      using errcode = '42501';
  end if;
  if char_length(v_name) < 2 or char_length(v_name) > 80 then
    raise exception 'Enter the full name.' using errcode = '22023';
  end if;
  if char_length(v_email) > 254 or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$' then
    raise exception 'Enter a valid email address.' using errcode = '22023';
  end if;
  if v_phone !~ '^[+]?[0-9]{9,15}$' then
    raise exception 'Enter a phone number, for example 0712 345 678.' using errcode = '22023';
  end if;
  if v_stops < 1 or v_stops > 50 then
    raise exception 'Stops per run must be between 1 and 50.' using errcode = '22023';
  end if;

  select u.id, p.role into v_id, v_old
    from auth.users u
    left join public.profiles p on p.id = u.id
   where lower(u.email) = v_email
   limit 1;

  if v_id is not null then
    if v_id = auth.uid() then
      raise exception 'You cannot change your own account here.' using errcode = '42501';
    end if;
    if v_old is distinct from 'customer' then
      raise exception 'That email already belongs to a staff account (%).', coalesce(v_old::text, 'unknown')
        using errcode = '23505';
    end if;
    -- Promote the self-signed-up account. The trigger on auth.users copies the
    -- role to the profile; ending the sessions makes the next login carry it.
    update auth.users u
       set raw_app_meta_data = coalesce(u.raw_app_meta_data, '{}'::jsonb) || jsonb_build_object('user_role', v_role),
           updated_at = now()
     where u.id = v_id;
    delete from auth.sessions s where s.user_id = v_id;
  else
    v_new := true;
    v_id  := gen_random_uuid();
    v_pw  := public._temp_password();
    insert into auth.users (
      instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
      confirmation_token, recovery_token, email_change_token_new, email_change
    ) values (
      '00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated', v_email,
      extensions.crypt(v_pw, extensions.gen_salt('bf', 10)), now(),
      jsonb_build_object('provider', 'email', 'providers', jsonb_build_array('email'), 'user_role', v_role),
      jsonb_build_object('full_name', v_name, 'phone', v_phone), now(), now(),
      '', '', '', ''
    );
    insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at)
    values (
      v_id::text, v_id,
      jsonb_build_object('sub', v_id::text, 'email', v_email, 'email_verified', true, 'phone_verified', false),
      'email', now(), now()
    );
  end if;

  insert into public.profiles (id, role, full_name, phone)
  values (v_id, 'customer', v_name, v_phone)
  on conflict (id) do nothing;

  update public.profiles p
     set full_name = v_name,
         phone     = v_phone,
         max_stops = case when v_role = 'rider' then v_stops else p.max_stops end
   where p.id = v_id;

  if not exists (select 1 from public.profiles p where p.id = v_id and p.role = v_role) then
    raise exception 'The role could not be saved. Nothing was changed.' using errcode = 'P0001';
  end if;

  insert into public.audit_logs (actor_id, action, object_type, object_id, details, ip)
  values (auth.uid(), case when v_new then 'staff.register' else 'staff.promote' end, 'profiles', v_id::text,
          jsonb_build_object('role', v_role, 'email', v_email), inet_client_addr());

  return jsonb_build_object(
    'id', v_id, 'email', v_email, 'role', v_role, 'full_name', v_name,
    'created', v_new, 'temp_password', v_pw
  );
end $fn$;

-- The staff list with login emails, which live in auth.users and are not
-- readable from the browser.
create or replace function public.staff_list() returns jsonb
language plpgsql stable security definer set search_path = ''
as $fn$
declare
  v_actor public.app_role := public._actor_role(array['manager', 'admin']::public.app_role[], false);
  v_out   jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', p.id, 'full_name', p.full_name, 'role', p.role, 'phone', p.phone,
           'email', u.email, 'is_active', p.is_active, 'max_stops', p.max_stops,
           'last_sign_in_at', u.last_sign_in_at, 'created_at', p.created_at,
           'can_manage', p.id <> auth.uid()
                         and (v_actor = 'admin' or p.role in ('rider', 'assistant_manager'))
         ) order by p.role, p.full_name), '[]'::jsonb)
    into v_out
    from public.profiles p
    join auth.users u on u.id = p.id
   where p.role in ('rider', 'assistant_manager', 'kitchen', 'manager')
      or (v_actor = 'admin' and p.role = 'admin');
  return v_out;
end $fn$;

-- Switch an account on or off. Off blocks sign-in and ends open sessions.
create or replace function public.staff_set_active(p_id uuid, p_active boolean) returns jsonb
language plpgsql security definer set search_path = ''
as $fn$
declare
  v_actor  public.app_role := public._actor_role(array['manager', 'admin']::public.app_role[], true);
  v_target public.app_role := public._staff_target(p_id, v_actor);
begin
  if p_active is null then
    raise exception 'Say on or off.' using errcode = '22023';
  end if;
  perform set_config('nyama.system_write', 'on', true);
  update public.profiles p set is_active = p_active where p.id = p_id;
  perform set_config('nyama.system_write', 'off', true);

  update auth.users u
     set banned_until = case when p_active then null else now() + interval '100 years' end,
         updated_at = now()
   where u.id = p_id;
  if not p_active then
    delete from auth.sessions s where s.user_id = p_id;
  end if;
  return jsonb_build_object('id', p_id, 'role', v_target, 'is_active', p_active);
end $fn$;

-- A fresh one-time password for someone who lost theirs.
create or replace function public.staff_reset_password(p_id uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $fn$
declare
  v_actor  public.app_role := public._actor_role(array['manager', 'admin']::public.app_role[], true);
  v_target public.app_role := public._staff_target(p_id, v_actor);
  v_pw     text := public._temp_password();
  v_email  text;
begin
  if v_target = 'customer' then
    raise exception 'Customers reset their own password from the sign-in page.' using errcode = '42501';
  end if;
  update auth.users u
     set encrypted_password = extensions.crypt(v_pw, extensions.gen_salt('bf', 10)),
         updated_at = now()
   where u.id = p_id
  returning u.email into v_email;
  delete from auth.sessions s where s.user_id = p_id;

  insert into public.audit_logs (actor_id, action, object_type, object_id, details, ip)
  values (auth.uid(), 'staff.password_reset', 'profiles', p_id::text,
          jsonb_build_object('role', v_target), inet_client_addr());
  return jsonb_build_object('id', p_id, 'email', v_email, 'temp_password', v_pw);
end $fn$;

-- Admin only: change any account's role. Writes the signed claim, which the
-- trigger on auth.users mirrors to the profile, so the token and the profile
-- can no longer disagree.
create or replace function public.staff_set_role(p_id uuid, p_role text) returns jsonb
language plpgsql security definer set search_path = ''
as $fn$
declare
  v_actor public.app_role := public._actor_role(array['admin']::public.app_role[], true);
  v_old   public.app_role := public._staff_target(p_id, v_actor);
  v_role  public.app_role;
begin
  if p_role is null
     or p_role not in ('customer', 'rider', 'kitchen', 'assistant_manager', 'manager', 'admin') then
    raise exception 'Unknown role.' using errcode = '22023';
  end if;
  v_role := p_role::public.app_role;
  if v_role is distinct from v_old then
    update auth.users u
       set raw_app_meta_data = coalesce(u.raw_app_meta_data, '{}'::jsonb) || jsonb_build_object('user_role', v_role),
           updated_at = now()
     where u.id = p_id;
    delete from auth.sessions s where s.user_id = p_id;
    if not exists (select 1 from public.profiles p where p.id = p_id and p.role = v_role) then
      raise exception 'The role could not be saved. Nothing was changed.' using errcode = 'P0001';
    end if;
  end if;
  return jsonb_build_object('id', p_id, 'role', v_role);
end $fn$;

revoke all on function public.staff_register(text, text, text, text, integer) from public, anon;
revoke all on function public.staff_list() from public, anon;
revoke all on function public.staff_set_active(uuid, boolean) from public, anon;
revoke all on function public.staff_reset_password(uuid) from public, anon;
revoke all on function public.staff_set_role(uuid, text) from public, anon;
grant execute on function public.staff_register(text, text, text, text, integer) to authenticated;
grant execute on function public.staff_list() to authenticated;
grant execute on function public.staff_set_active(uuid, boolean) to authenticated;
grant execute on function public.staff_reset_password(uuid) to authenticated;
grant execute on function public.staff_set_role(uuid, text) to authenticated;

-- ------------------------------------------------------------ 3. inventory
-- Stock is counted in the unit the item is sold in (kg or pieces). An item is
-- tracked from its first delivery or count; until then sales do not touch it.
-- Stock levels sit in their own table because menu_items is readable by anyone.

create table public.stock_levels (
  menu_item_id uuid primary key references public.menu_items(id) on delete cascade,
  qty          numeric(10,2) not null default 0,
  low_at       numeric(10,2) not null default 5 check (low_at >= 0),
  counted_at   timestamptz,
  updated_at   timestamptz not null default now()
);

create table public.stock_moves (
  id           bigint generated always as identity primary key,
  menu_item_id uuid not null references public.menu_items(id) on delete cascade,
  delta        numeric(10,2) not null,
  qty_after    numeric(10,2) not null,
  reason       text not null check (reason in ('received', 'sold', 'returned', 'waste', 'count')),
  note         text,
  order_id     uuid references public.orders(id) on delete set null,
  actor_id     uuid references public.profiles(id) on delete set null,
  created_at   timestamptz not null default now()
);

create index stock_moves_item_idx on public.stock_moves (menu_item_id, id desc);
create index stock_moves_order_idx on public.stock_moves (order_id) where order_id is not null;

alter table public.stock_levels enable row level security;
alter table public.stock_moves enable row level security;

revoke all on public.stock_levels from anon, authenticated;
revoke all on public.stock_moves from anon, authenticated;
grant select on public.stock_levels to authenticated;
grant select on public.stock_moves to authenticated;

create policy stock_levels_ops_read on public.stock_levels
  for select to authenticated
  using (public.my_role() in ('assistant_manager', 'manager', 'admin'));

create policy stock_moves_ops_read on public.stock_moves
  for select to authenticated
  using (public.my_role() in ('assistant_manager', 'manager', 'admin'));

-- received: stock came in (+). waste: spoilt or trimmed off (-).
-- count: what is physically there now (sets the level).
create or replace function public.stock_adjust(
  p_item uuid,
  p_kind text,
  p_qty  numeric,
  p_note text default null
) returns jsonb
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
         updated_at = now(),
         counted_at = case when p_kind = 'count' then now() else s.counted_at end
   where s.menu_item_id = p_item;

  insert into public.stock_moves (menu_item_id, delta, qty_after, reason, note, actor_id)
  values (p_item, v_after - v_before, v_after, p_kind, v_note, auth.uid());

  return jsonb_build_object('menu_item_id', p_item, 'qty', v_after);
end $fn$;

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
  insert into public.stock_levels (menu_item_id, qty, low_at) values (p_item, 0, v_low)
  on conflict (menu_item_id) do update set low_at = excluded.low_at, updated_at = now();
  return jsonb_build_object('menu_item_id', p_item, 'low_at', v_low);
end $fn$;

revoke all on function public.stock_adjust(uuid, text, numeric, text) from public, anon;
revoke all on function public.stock_set_low(uuid, numeric) from public, anon;
grant execute on function public.stock_adjust(uuid, text, numeric, text) to authenticated;
grant execute on function public.stock_set_low(uuid, numeric) to authenticated;

-- A sale takes stock off a tracked item. Stock book-keeping must never stop a
-- customer from ordering, so a fault here is logged and the order goes on.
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
     where s.menu_item_id = new.menu_item_id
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

create trigger stock_on_order_item
  after insert on public.order_items
  for each row execute function public.stock_on_order_item();

-- A cancelled order puts back exactly what it took.
create or replace function public.stock_on_order_cancel() returns trigger
language plpgsql security definer set search_path = ''
as $fn$
declare
  r       record;
  v_after numeric;
begin
  begin
    for r in
      select m.menu_item_id, -sum(m.delta) as back
        from public.stock_moves m
       where m.order_id = new.id and m.reason in ('sold', 'returned')
       group by m.menu_item_id
      having sum(m.delta) < 0
    loop
      update public.stock_levels s
         set qty = s.qty + r.back, updated_at = now()
       where s.menu_item_id = r.menu_item_id
      returning s.qty into v_after;
      if found then
        insert into public.stock_moves (menu_item_id, delta, qty_after, reason, note, order_id, actor_id)
        values (r.menu_item_id, r.back, v_after, 'returned', 'Order cancelled', new.id, auth.uid());
      end if;
    end loop;
  exception when others then
    raise warning 'stock_on_order_cancel: % (%)', sqlerrm, sqlstate;
  end;
  return new;
end $fn$;

create trigger stock_on_order_cancel
  after update of status on public.orders
  for each row
  when (new.status = 'cancelled' and old.status is distinct from 'cancelled')
  execute function public.stock_on_order_cancel();

revoke all on function public.stock_on_order_item() from public, anon, authenticated;
revoke all on function public.stock_on_order_cancel() from public, anon, authenticated;

-- ------------------------------------------------------------- 4. payments
-- Orders are paid on delivery or at the counter. A manager records the money
-- once it is in the till (or the M-Pesa message has been seen).

alter table public.orders
  add column paid_at timestamptz,
  add column pay_method text check (pay_method in ('cash', 'mpesa'));

create or replace function public.guard_payment_columns() returns trigger
language plpgsql security definer set search_path to 'public'
as $fn$
begin
  if new.is_paid is distinct from old.is_paid
     or new.pay_ref is distinct from old.pay_ref
     or new.pay_method is distinct from old.pay_method
     or new.paid_at is distinct from old.paid_at then
    if auth.role() <> 'service_role'
       and coalesce(current_setting('nyama.system_write', true), 'off') <> 'on' then
      raise exception 'payment state is recorded by a manager, not edited directly';
    end if;
  end if;
  return new;
end $fn$;

create or replace function public.order_set_paid(
  p_order  uuid,
  p_paid   boolean,
  p_method text default 'cash',
  p_ref    text default null
) returns jsonb
language plpgsql security definer set search_path = ''
as $fn$
declare
  v_actor  public.app_role := public._actor_role(array['manager', 'admin']::public.app_role[], true);
  v_status text;
  v_total  integer;
  v_was    boolean;
  v_ref    text := nullif(left(btrim(coalesce(p_ref, '')), 60), '');
begin
  if p_paid is null then
    raise exception 'Say paid or not paid.' using errcode = '22023';
  end if;
  if p_paid and (p_method is null or p_method not in ('cash', 'mpesa')) then
    raise exception 'Choose cash or M-Pesa.' using errcode = '22023';
  end if;
  select o.status, o.total_ksh, o.is_paid into v_status, v_total, v_was
    from public.orders o where o.id = p_order for update;
  if v_status is null then
    raise exception 'Order not found.' using errcode = 'P0002';
  end if;
  if p_paid and v_status = 'cancelled' then
    raise exception 'This order was cancelled.' using errcode = '22023';
  end if;

  perform set_config('nyama.system_write', 'on', true);
  update public.orders o
     set is_paid    = p_paid,
         pay_method = case when p_paid then p_method end,
         pay_ref    = case when p_paid then v_ref end,
         paid_at    = case when p_paid then now() end
   where o.id = p_order;
  perform set_config('nyama.system_write', 'off', true);

  insert into public.audit_logs (actor_id, action, object_type, object_id, details, ip)
  values (auth.uid(), 'order.payment', 'orders', p_order::text,
          jsonb_build_object('paid', p_paid, 'was_paid', v_was, 'method', case when p_paid then p_method end,
                             'ref', v_ref, 'total_ksh', v_total),
          inet_client_addr());
  return jsonb_build_object('order_id', p_order, 'is_paid', p_paid);
end $fn$;

revoke all on function public.order_set_paid(uuid, boolean, text, text) from public, anon;
grant execute on function public.order_set_paid(uuid, boolean, text, text) to authenticated;

-- ----------------------------------------------------- 5. financial report
-- Days are shop days (Africa/Nairobi) and an order belongs to the day it is
-- for (due_from), so an order booked on Monday for Tuesday counts on Tuesday.
--   sales        delivered or collected orders
--   open         still being cooked or on the road
--   lost         cancelled or failed
--   collected    money recorded as received
--   outstanding  delivered or collected, money not recorded yet
create or replace function public.finance_report(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = ''
as $fn$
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
    )
  ) into v_out;

  return v_out;
end $fn$;

revoke all on function public.finance_report(date, date) from public, anon;
grant execute on function public.finance_report(date, date) to authenticated;

-- ------------------------------------------- 6. runs planned a day ahead
-- A manager may give tomorrow's orders to riders today. The rider sees the
-- stop straight away but cannot pick it up before its day.
create or replace function public.rider_advance(p_delivery_id uuid, p_next text) returns jsonb
language plpgsql security definer set search_path to 'public'
as $fn$
declare
  cur text; owner uuid; v_due timestamptz;
begin
  if public.my_role() is distinct from 'rider' then
    raise exception 'not permitted for role %', coalesce(public.my_role()::text, 'anon')
      using errcode = '42501';
  end if;

  select d.status, d.rider_id, o.due_from into cur, owner, v_due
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

  update public.deliveries set status = p_next where id = p_delivery_id;
  return jsonb_build_object('delivery_id', p_delivery_id, 'status', p_next);
end $fn$;
