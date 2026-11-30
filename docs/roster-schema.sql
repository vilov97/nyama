-- Weekly roster: who works which shift on which day.
-- Migration `roster_editor`. Safe to run again.
--
--   1. shift_board counts the manager, assistant managers and the admin as
--      "someone in charge" of a shift (managers_rostered).
--   2. roster_overview(): the shifts, the staff who can be rostered, and the
--      ticks, for the Weekly roster screen.
--   3. roster_set(): put one person on one shift of one weekday, or take
--      them off.
--   4. roster_copy_day(): copy one weekday onto others.
--
-- staff_shifts.weekday follows Postgres dow: 0 Sunday .. 6 Saturday, in
-- Africa/Nairobi time. The roster repeats every week.

-- 1. the roster bar ----------------------------------------------------------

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
             and ss.weekday = extract(dow from (now() at time zone 'Africa/Nairobi'))::integer
             and not ss.is_off
             and p.is_active
             and p.role in ('manager', 'assistant_manager', 'admin')) as managers_rostered,
         (select count(*)
            from public.staff_shifts ss
            join public.profiles p on p.id = ss.profile_id
           where ss.shift_code = s.code
             and ss.weekday = extract(dow from (now() at time zone 'Africa/Nairobi'))::integer
             and not ss.is_off
             and p.is_active
             and p.role = 'kitchen'::public.app_role) as kitchen_rostered,
         (select count(*)
            from public.staff_shifts ss
            join public.profiles p on p.id = ss.profile_id
           where ss.shift_code = s.code
             and ss.weekday = extract(dow from (now() at time zone 'Africa/Nairobi'))::integer
             and not ss.is_off
             and p.is_active
             and p.role = 'rider'::public.app_role) as riders_rostered
    from public.shifts s
   order by s.start_time;

-- 2. read --------------------------------------------------------------------

create or replace function public.roster_overview() returns jsonb
language plpgsql stable security definer set search_path = ''
as $fn$
declare
  v_actor public.app_role := public._actor_role(array['manager', 'admin']::public.app_role[], false);
begin
  return jsonb_build_object(
    'today', extract(dow from (now() at time zone 'Africa/Nairobi'))::integer,
    'shifts', coalesce((
      select jsonb_agg(jsonb_build_object(
               'code', s.code, 'label', s.label,
               'start_time', to_char(s.start_time, 'HH24:MI'),
               'end_time', to_char(s.end_time, 'HH24:MI'),
               'is_current', s.code = public.current_shift())
             order by s.start_time)
        from public.shifts s), '[]'::jsonb),
    'staff', coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'full_name', p.full_name, 'role', p.role)
             order by case p.role when 'admin' then 0 when 'manager' then 1 when 'assistant_manager' then 2
                                  when 'kitchen' then 3 else 4 end,
                      lower(coalesce(p.full_name, '')), p.id)
        from public.profiles p
       where p.is_active and p.role <> 'customer'), '[]'::jsonb),
    'on', coalesce((
      select jsonb_agg(jsonb_build_object(
               'profile_id', ss.profile_id, 'weekday', ss.weekday, 'shift_code', ss.shift_code))
        from public.staff_shifts ss
        join public.profiles p on p.id = ss.profile_id
       where not ss.is_off and p.is_active and p.role <> 'customer'), '[]'::jsonb)
  );
end $fn$;

-- 3. one tick ----------------------------------------------------------------

create or replace function public.roster_set(p_staff uuid, p_weekday integer, p_shift text, p_on boolean)
returns jsonb
language plpgsql security definer set search_path = ''
as $fn$
declare
  v_actor  public.app_role := public._actor_role(array['manager', 'admin']::public.app_role[], false);
  v_role   public.app_role;
  v_active boolean;
begin
  if p_on is null then
    raise exception 'Say on or off.' using errcode = '22023';
  end if;
  if p_weekday is null or p_weekday < 0 or p_weekday > 6 then
    raise exception 'Pick a day of the week.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.shifts s where s.code = p_shift) then
    raise exception 'Shift not found.' using errcode = 'P0002';
  end if;
  select p.role, p.is_active into v_role, v_active from public.profiles p where p.id = p_staff;
  if v_role is null then
    raise exception 'Account not found.' using errcode = 'P0002';
  end if;

  if p_on then
    -- Taking someone off always works; putting on needs a working staff account.
    if v_role = 'customer' then
      raise exception 'Only staff can be put on the roster.' using errcode = '42501';
    end if;
    if not v_active then
      raise exception 'That account is switched off.' using errcode = '42501';
    end if;
    insert into public.staff_shifts (profile_id, weekday, shift_code, is_off)
    values (p_staff, p_weekday, p_shift, false)
    on conflict (profile_id, weekday, shift_code) do update set is_off = false;
  else
    delete from public.staff_shifts ss
     where ss.profile_id = p_staff and ss.weekday = p_weekday and ss.shift_code = p_shift;
  end if;

  return jsonb_build_object('profile_id', p_staff, 'weekday', p_weekday, 'shift_code', p_shift, 'on', p_on);
end $fn$;

-- 4. copy a day --------------------------------------------------------------

create or replace function public.roster_copy_day(p_from integer, p_to integer[]) returns jsonb
language plpgsql security definer set search_path = ''
as $fn$
declare
  v_actor public.app_role := public._actor_role(array['manager', 'admin']::public.app_role[], false);
  v_days  integer[];
  v_rows  integer;
begin
  if p_from is null or p_from < 0 or p_from > 6 then
    raise exception 'Pick a day of the week.' using errcode = '22023';
  end if;
  select coalesce(array_agg(distinct d), '{}') into v_days
    from unnest(coalesce(p_to, '{}'::integer[])) d
   where d is distinct from p_from;
  if exists (select 1 from unnest(v_days) d where d is null or d < 0 or d > 6) then
    raise exception 'Pick a day of the week.' using errcode = '22023';
  end if;
  if cardinality(v_days) = 0 then
    raise exception 'Pick the days to copy to.' using errcode = '22023';
  end if;

  -- The target days end up exactly like the source day. Rows of accounts that
  -- are switched off go too: they would come back unnoticed if the account
  -- were switched on again.
  delete from public.staff_shifts ss where ss.weekday = any (v_days);

  insert into public.staff_shifts (profile_id, weekday, shift_code, is_off)
  select ss.profile_id, d, ss.shift_code, false
    from public.staff_shifts ss
    join public.profiles p on p.id = ss.profile_id
    cross join unnest(v_days) d
   where ss.weekday = p_from and not ss.is_off and p.is_active and p.role <> 'customer';
  get diagnostics v_rows = row_count;

  return jsonb_build_object('days', cardinality(v_days), 'shifts', v_rows);
end $fn$;

revoke all on function public.roster_overview() from public, anon;
revoke all on function public.roster_set(uuid, integer, text, boolean) from public, anon;
revoke all on function public.roster_copy_day(integer, integer[]) from public, anon;
grant execute on function public.roster_overview() to authenticated;
grant execute on function public.roster_set(uuid, integer, text, boolean) to authenticated;
grant execute on function public.roster_copy_day(integer, integer[]) to authenticated;
