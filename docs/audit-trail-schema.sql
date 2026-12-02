-- A readable audit trail for the admin screen.
--
-- public.audit_logs holds who did what as ids and codes. This function hands
-- the admin the same rows with the names filled in, and does the filtering
-- (person, action, days) and paging in the database. It reads only; nothing
-- in audit_logs changes, and no existing function is touched.
--
-- Applied to the live project as migration `audit_trail_readable`.
-- Guide: docs/audit-trail.md. Check: docs/checks/audit-trail-check.sql.

create or replace function public.audit_trail(
  p_person uuid    default null,  -- anything this person did, or that was done to their account
  p_action text    default null,  -- one action code, e.g. 'order.edited'
  p_from   date    default null,  -- first shop day (Nairobi), included
  p_to     date    default null,  -- last shop day (Nairobi), included
  p_before bigint  default null,  -- for "show more": rows older than this id
  p_limit  integer default 50
) returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_actor        public.app_role := public._actor_role(array['admin']::public.app_role[], false);
  v_limit        integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_uuid         constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_person_email text;
  v_rows         jsonb;
  v_found        integer;
  v_total        integer;
begin
  if p_from is not null and p_to is not null and p_from > p_to then
    raise exception 'The first day is after the last day.' using errcode = '22023';
  end if;

  -- A removed account has no user row; its email survives in the log itself.
  if p_person is not null then
    select coalesce(
             (select u.email::text from auth.users u where u.id = p_person),
             (select b.details ->> 'email' from public.audit_logs b
               where b.object_type = 'profiles' and b.object_id = p_person::text and b.details ? 'email'
               order by b.id desc limit 1))
      into v_person_email;
  end if;

  with matching as (
    select a.id
      from public.audit_logs a
     where (p_action is null or a.action = p_action)
       and (p_from is null or a.created_at >= (p_from::timestamp at time zone 'Africa/Nairobi'))
       and (p_to is null or a.created_at < ((p_to + 1)::timestamp at time zone 'Africa/Nairobi'))
       and (p_person is null
            or a.actor_id = p_person
            or (a.object_type = 'profiles' and a.object_id = p_person::text)
            or a.details ->> 'staff_id' = p_person::text
            or a.details ->> 'rider_id' = p_person::text
            or (v_person_email is not null and a.details ->> 'actor_email' = v_person_email))
  ),
  picked as (
    select a.*,
           case when a.object_id ~ v_uuid then a.object_id::uuid end as obj,
           case when a.details ->> 'rider_id' ~ v_uuid then (a.details ->> 'rider_id')::uuid end as rider,
           case when a.details ->> 'staff_id' ~ v_uuid then (a.details ->> 'staff_id')::uuid end as staff
      from public.audit_logs a
     where a.id in (select m.id from matching m)
       and (p_before is null or a.id < p_before)
     order by a.id desc
     limit v_limit + 1
  ),
  named as (
    select a.id,
           jsonb_build_object(
             'id', a.id,
             'at', a.created_at,
             'actor', case when a.actor_id is null then null else jsonb_build_object(
                        'id', a.actor_id,
                        'name', nullif(btrim(ap.full_name), ''),
                        'email', au.email,
                        'role', ap.role) end,
             'action', a.action,
             'object_type', a.object_type,
             'object_id', a.object_id,
             -- The name of the thing the row is about, as it is now; from the log when it is gone.
             'subject', case a.object_type
                when 'profiles' then coalesce(
                  nullif(btrim(sp.full_name), ''), su.email::text, a.details ->> 'email',
                  (select b.details ->> 'email' from public.audit_logs b
                    where b.object_type = 'profiles' and b.object_id = a.object_id and b.details ? 'email'
                    order by b.id desc limit 1))
                when 'orders' then coalesce(o.receiver, a.details -> 'after' ->> 'receiver')
                when 'menu_items' then coalesce(mi.name, a.details ->> 'name')
                when 'delivery_windows' then
                  to_char(w.start_time, 'HH24:MI') || '–' || to_char(w.end_time, 'HH24:MI')
              end,
             'subject_role', sp.role,
             'subject_gone', case a.object_type
                when 'profiles' then sp.id is null
                when 'orders' then o.id is null
                when 'menu_items' then mi.id is null
                when 'delivery_windows' then w.code is null
                else false end,
             'rider_name', coalesce(nullif(btrim(rp.full_name), ''), ru.email::text),
             'staff_name', coalesce(nullif(btrim(tp.full_name), ''), tu.email::text),
             'details', a.details
           ) as r
      from picked a
      left join public.profiles ap on ap.id = a.actor_id
      left join auth.users au on au.id = a.actor_id
      left join public.profiles sp on a.object_type = 'profiles' and sp.id = a.obj
      left join auth.users su on su.id = sp.id
      left join public.orders o on a.object_type = 'orders' and o.id = a.obj
      left join public.menu_items mi on a.object_type = 'menu_items' and mi.id = a.obj
      left join public.delivery_windows w on a.object_type = 'delivery_windows' and w.code = a.object_id
      left join public.profiles rp on rp.id = a.rider
      left join auth.users ru on ru.id = a.rider
      left join public.profiles tp on tp.id = a.staff
      left join auth.users tu on tu.id = a.staff
  )
  select coalesce(jsonb_agg(n.r order by n.id desc), '[]'::jsonb),
         count(*)::integer,
         (select count(*)::integer from matching)
    into v_rows, v_found, v_total
    from named n;

  -- One row more than asked for was read, to know whether there are older ones.
  if v_found > v_limit then
    v_rows := v_rows - v_limit;
  end if;

  return jsonb_build_object(
    'rows', v_rows,
    'more', v_found > v_limit,
    'total', v_total,
    -- Everyone who appears in the log, as the one acting or the one acted on: the "person" filter.
    'people', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', x.id, 'name', x.name, 'role', x.role, 'gone', x.gone)
               order by x.gone, lower(x.name), x.id), '[]'::jsonb)
        from (
          select ids.id,
                 coalesce(
                   nullif(btrim(p.full_name), ''), u.email::text,
                   (select b.details ->> 'email' from public.audit_logs b
                     where b.object_type = 'profiles' and b.object_id = ids.id::text and b.details ? 'email'
                     order by b.id desc limit 1),
                   'Removed account ' || left(ids.id::text, 8)) as name,
                 p.role,
                 p.id is null as gone
            from (
              select a.actor_id as id from public.audit_logs a where a.actor_id is not null
              union
              select a.object_id::uuid from public.audit_logs a
               where a.object_type = 'profiles' and a.object_id ~ v_uuid
            ) ids
            left join public.profiles p on p.id = ids.id
            left join auth.users u on u.id = ids.id
        ) x),
    -- Every action code in the log: the "action" filter.
    'actions', (select coalesce(jsonb_agg(d.action order by d.action), '[]'::jsonb)
                  from (select distinct a.action from public.audit_logs a) d)
  );
end
$function$;

comment on function public.audit_trail(uuid, text, date, date, bigint, integer) is
  'Admin only. The audit log with names filled in, filtered by person, action and shop day.';

revoke all on function public.audit_trail(uuid, text, date, date, bigint, integer) from public, anon;
grant execute on function public.audit_trail(uuid, text, date, date, bigint, integer) to authenticated;
