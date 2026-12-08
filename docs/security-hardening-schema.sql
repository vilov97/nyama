-- Security hardening, 8 December 2026 (migration `security_hardening`).
--
-- Closes what the security review of that day got through with:
--   1. `shift_board` is read-only and staff-only. Until now every visitor
--      could write through the view into `shifts`, and so change the opening
--      hours without an account.
--   2. Users can no longer insert into `audit_logs`. Entries are written only
--      by the database functions, which do not need the rule that was dropped.
--   3. A role counts only while the account is switched on and the role in the
--      sign-in token is still the role on the account. A switched-off or
--      demoted member of staff loses the staff rules at once, not when the
--      token runs out (up to an hour later).
--   4. Length limits on the text a user can store: name, phone, address,
--      branch, and the note on an order line.
--   5. Branch and rider stop limit on an account are changed by a manager or
--      an admin only.
--
-- Check: `docs/checks/security-hardening-check.sql` (100 rows, all ok on the
-- day it was applied). Not in this file: the sign-in redirect list was cut to
-- the production address, and Leaflet is served from our own site, so the
-- Content-Security-Policy names no script host (`vercel.json`).
--
-- A view made by `postgres` in `public` gets every right for `anon` and
-- `authenticated` by default, and a simple view passes writes through to its
-- table with the owner's rights. Every new view therefore needs its own
-- `revoke` (see the last statements).

-- 1. shift_board ------------------------------------------------------------

create or replace view public.shift_board as
  select s.code as shift_code,
         s.label,
         s.start_time,
         s.end_time,
         (s.code = public.current_shift()) as is_current,
         (select count(*) from public.staff_shifts ss
            join public.profiles p on p.id = ss.profile_id
           where ss.shift_code = s.code
             and ss.weekday = extract(dow from (now() at time zone 'Africa/Nairobi'))::integer
             and not ss.is_off and p.is_active
             and p.role in ('manager', 'assistant_manager', 'admin')) as managers_rostered,
         (select count(*) from public.staff_shifts ss
            join public.profiles p on p.id = ss.profile_id
           where ss.shift_code = s.code
             and ss.weekday = extract(dow from (now() at time zone 'Africa/Nairobi'))::integer
             and not ss.is_off and p.is_active
             and p.role = 'kitchen') as kitchen_rostered,
         (select count(*) from public.staff_shifts ss
            join public.profiles p on p.id = ss.profile_id
           where ss.shift_code = s.code
             and ss.weekday = extract(dow from (now() at time zone 'Africa/Nairobi'))::integer
             and not ss.is_off and p.is_active
             and p.role = 'rider') as riders_rostered
    from public.shifts s
   where public.is_kitchen_or_above()
   order by s.start_time;

revoke all on public.shift_board from anon, authenticated;
grant select on public.shift_board to authenticated;

-- 2. audit trail --------------------------------------------------------------

drop policy if exists audit_insert on public.audit_logs;
revoke all on public.audit_logs from anon, authenticated;
grant select on public.audit_logs to authenticated;

-- 3. role only while the account is on and unchanged ----------------------------

create or replace function public.my_role() returns public.app_role
language sql stable security definer set search_path = '' as $$
  select p.role
    from public.profiles p
   where p.id = auth.uid()
     and p.is_active
     and p.role = nullif(auth.jwt() -> 'app_metadata' ->> 'user_role', '')::public.app_role
$$;

-- 4. length limits --------------------------------------------------------------

alter table public.profiles add constraint profiles_text_lengths check (
      coalesce(char_length(full_name), 0) <= 80
  and coalesce(char_length(phone), 0) <= 20
  and coalesce(char_length(drop_address), 0) <= 200
  and coalesce(char_length(branch_id), 0) <= 40);

alter table public.order_items add constraint order_items_note_length check (
  note is null or char_length(note) <= 300);

-- Sign-up never fails on a long name: it is cut to fit.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = 'public' as $$
begin
  insert into public.profiles (id, role, full_name, phone)
  values (new.id, 'customer',
          left(btrim(new.raw_user_meta_data ->> 'full_name'), 80),
          left(btrim(new.raw_user_meta_data ->> 'phone'), 20))
  on conflict (id) do nothing;
  return new;
end $$;

-- 5. staff-only fields on an account ---------------------------------------------

create or replace function public.guard_profile_privilege() returns trigger
language plpgsql security definer set search_path = 'public' as $$
declare
  caller app_role := coalesce(public.my_role(), 'customer');
  trusted boolean := coalesce(current_setting('nyama.system_write', true), 'off') = 'on';
begin
  if new.role is distinct from old.role and caller <> 'admin' and not trusted then
    raise exception 'role change requires admin';
  end if;

  if new.is_active is distinct from old.is_active and not trusted then
    if caller = 'admin' then null;
    elsif caller = 'manager' and old.role = 'rider' and new.role = 'rider' then null;
    else raise exception 'is_active change not permitted for this role';
    end if;
  end if;

  if (new.branch_id is distinct from old.branch_id or new.max_stops is distinct from old.max_stops)
     and auth.uid() is not null and caller not in ('manager', 'admin') and not trusted then
    raise exception 'branch and stop limit are set by a manager';
  end if;

  if new.role is distinct from old.role or new.is_active is distinct from old.is_active then
    insert into public.audit_logs (actor_id, action, object_type, object_id, details, ip)
    values (auth.uid(), 'profile.privilege_change', 'profiles', old.id::text,
            jsonb_build_object('old_role', old.role, 'new_role', new.role,
                               'old_active', old.is_active, 'new_active', new.is_active,
                               'source', case when trusted then 'system' else 'user' end),
            inet_client_addr());
  end if;
  new.updated_at = now();
  return new;
end $$;

-- The other two views were read-only already; said out loud here.
revoke all on public.kitchen_queue, public.rider_runs from anon;
revoke insert, update, delete, truncate, references, trigger
  on public.kitchen_queue, public.rider_runs from authenticated;
