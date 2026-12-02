-- Checks public.audit_trail() on the live project. Reads only: nothing is
-- written, and every "sign-in" below is undone before the next.
-- Each line of the result says what was tried and whether it came out right.

create or replace function pg_temp.as_user(p_email text, p_aal text) returns void language plpgsql as $f$
declare v_id uuid; v_meta jsonb;
begin
  select id, raw_app_meta_data into v_id, v_meta from auth.users where email = p_email;
  if v_id is null then raise exception 'no user %', p_email; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_id, 'role', 'authenticated',
    'aal', p_aal, 'app_metadata', v_meta)::text, true);
  set local role authenticated;
end $f$;

create temp table t_out(n serial, step text, ok boolean, got text) on commit drop;

do $do$
declare
  v_admin text := (select u.email from auth.users u join public.profiles p on p.id = u.id where p.role = 'admin' and p.is_active order by u.created_at limit 1);
  v_all int := (select count(*) from public.audit_logs);
  v_actor uuid := (select actor_id from public.audit_logs where actor_id is not null group by actor_id order by count(*) desc, actor_id limit 1);
  v_actor_rows int;
  v_action text := (select action from public.audit_logs group by action order by count(*) desc, action limit 1);
  v_action_rows int;
  v_day date := (select (created_at at time zone 'Africa/Nairobi')::date from public.audit_logs group by 1 order by count(*) desc, 1 limit 1);
  v_day_rows int;
  r record; j jsonb; j2 jsonb; v text;
begin
  select count(*) into v_actor_rows from public.audit_logs a
   where a.actor_id = v_actor or (a.object_type = 'profiles' and a.object_id = v_actor::text)
      or a.details ->> 'staff_id' = v_actor::text or a.details ->> 'rider_id' = v_actor::text
      or a.details ->> 'actor_email' = (select email from auth.users where id = v_actor);
  select count(*) into v_action_rows from public.audit_logs where action = v_action;
  select count(*) into v_day_rows from public.audit_logs where (created_at at time zone 'Africa/Nairobi')::date = v_day;

  -- Who may read it.
  for r in select * from (values
      ('manager', 'demo-manager@kwamaiko.test'), ('assistant manager', 'demo-assistant@kwamaiko.test'),
      ('kitchen', 'demo-kitchen@kwamaiko.test'), ('rider', 'demo-rider@kwamaiko.test'),
      ('customer', 'demo-customer@kwamaiko.test')) t(who, email)
  loop
    begin
      perform pg_temp.as_user(r.email, 'aal1');
      perform public.audit_trail();
      reset role;
      insert into t_out(step, ok, got) values (r.who || ' is refused', false, 'was let in');
    exception when others then
      reset role;
      insert into t_out(step, ok, got) values (r.who || ' is refused', sqlstate = '42501', sqlstate || ' ' || sqlerrm);
    end;
  end loop;

  begin
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    set local role anon;
    perform public.audit_trail();
    reset role;
    insert into t_out(step, ok, got) values ('a visitor who is not signed in is refused', false, 'was let in');
  exception when others then
    reset role;
    insert into t_out(step, ok, got) values ('a visitor who is not signed in is refused', sqlstate = '42501', sqlstate || ' ' || sqlerrm);
  end;

  -- The admin.
  perform pg_temp.as_user(v_admin, 'aal2');
  j := public.audit_trail();
  reset role;
  insert into t_out(step, ok, got) values ('admin: total is every row in the log', (j ->> 'total')::int = v_all, (j ->> 'total') || ' of ' || v_all);
  insert into t_out(step, ok, got) values ('admin: first page is 50 at most, newest first',
    jsonb_array_length(j -> 'rows') = least(v_all, 50)
      and (j -> 'rows' -> 0 ->> 'id')::bigint = (select max(id) from public.audit_logs),
    jsonb_array_length(j -> 'rows') || ' rows, first id ' || (j -> 'rows' -> 0 ->> 'id'));
  insert into t_out(step, ok, got) values ('admin: says whether there are older rows', (j ->> 'more')::boolean = (v_all > 50), j ->> 'more');
  insert into t_out(step, ok, got) values ('admin: every row with an actor has a name or an email',
    not exists (select 1 from jsonb_array_elements(j -> 'rows') e where e -> 'actor' <> 'null'::jsonb
                  and coalesce(e -> 'actor' ->> 'name', e -> 'actor' ->> 'email') is null),
    (select count(*)::text from jsonb_array_elements(j -> 'rows') e where e -> 'actor' <> 'null'::jsonb) || ' rows with an actor');
  insert into t_out(step, ok, got) values ('admin: every row about an account names the account',
    not exists (select 1 from jsonb_array_elements(j -> 'rows') e where e ->> 'object_type' = 'profiles' and e ->> 'subject' is null),
    coalesce((select string_agg(distinct e ->> 'object_id', ', ') from jsonb_array_elements(j -> 'rows') e where e ->> 'object_type' = 'profiles' and e ->> 'subject' is null), 'all named'));
  insert into t_out(step, ok, got) values ('admin: every row about an order names the receiver',
    not exists (select 1 from jsonb_array_elements(j -> 'rows') e where e ->> 'object_type' = 'orders' and e ->> 'subject' is null),
    coalesce((select string_agg(distinct e ->> 'object_id', ', ') from jsonb_array_elements(j -> 'rows') e where e ->> 'object_type' = 'orders' and e ->> 'subject' is null), 'all named'));
  insert into t_out(step, ok, got) values ('admin: the action list is every action in the log',
    (select count(*) from jsonb_array_elements_text(j -> 'actions')) = (select count(distinct action) from public.audit_logs),
    (j -> 'actions')::text);
  insert into t_out(step, ok, got) values ('admin: the people list has no one twice and no one without a name',
    (select count(*) = count(distinct e ->> 'id') and bool_and(length(e ->> 'name') > 0) from jsonb_array_elements(j -> 'people') e),
    (select string_agg((e ->> 'name') || case when (e ->> 'gone')::boolean then ' (gone)' else '' end, ' | ') from jsonb_array_elements(j -> 'people') e));

  -- Paging: two pages of 5 are the first 10 ids, with no row twice.
  perform pg_temp.as_user(v_admin, 'aal2');
  j := public.audit_trail(p_limit => 5);
  j2 := public.audit_trail(p_limit => 5, p_before => (j -> 'rows' -> 4 ->> 'id')::bigint);
  reset role;
  select string_agg(e ->> 'id', ',' order by (e ->> 'id')::bigint desc) into v
    from (select * from jsonb_array_elements(j -> 'rows') union all select * from jsonb_array_elements(j2 -> 'rows')) t(e);
  insert into t_out(step, ok, got) values ('admin: show more carries on where the page ended',
    v = (select string_agg(id::text, ',' order by id desc) from (select id from public.audit_logs order by id desc limit 10) x), v);

  -- Filters.
  perform pg_temp.as_user(v_admin, 'aal2');
  j := public.audit_trail(p_person => v_actor, p_limit => 200);
  reset role;
  insert into t_out(step, ok, got) values ('admin: person filter finds what they did and what was done to them',
    (j ->> 'total')::int = v_actor_rows and jsonb_array_length(j -> 'rows') = least(v_actor_rows, 200),
    (j ->> 'total') || ' of ' || v_actor_rows || ' for ' || (select coalesce(full_name, id::text) from public.profiles where id = v_actor));

  perform pg_temp.as_user(v_admin, 'aal2');
  j := public.audit_trail(p_action => v_action, p_limit => 200);
  reset role;
  insert into t_out(step, ok, got) values ('admin: action filter',
    (j ->> 'total')::int = v_action_rows
      and not exists (select 1 from jsonb_array_elements(j -> 'rows') e where e ->> 'action' <> v_action),
    (j ->> 'total') || ' of ' || v_action_rows || ' for ' || v_action);

  perform pg_temp.as_user(v_admin, 'aal2');
  j := public.audit_trail(p_from => v_day, p_to => v_day, p_limit => 200);
  reset role;
  insert into t_out(step, ok, got) values ('admin: one shop day, by Nairobi time',
    (j ->> 'total')::int = v_day_rows
      and not exists (select 1 from jsonb_array_elements(j -> 'rows') e
                       where ((e ->> 'at')::timestamptz at time zone 'Africa/Nairobi')::date <> v_day),
    (j ->> 'total') || ' of ' || v_day_rows || ' on ' || v_day);

  perform pg_temp.as_user(v_admin, 'aal2');
  j := public.audit_trail(p_person => v_actor, p_action => v_action, p_from => v_day, p_to => v_day, p_limit => 200);
  reset role;
  insert into t_out(step, ok, got) values ('admin: all three filters together',
    (j ->> 'total')::int = (select count(*) from public.audit_logs a where a.action = v_action
        and (a.created_at at time zone 'Africa/Nairobi')::date = v_day
        and (a.actor_id = v_actor or (a.object_type = 'profiles' and a.object_id = v_actor::text))),
    j ->> 'total');

  perform pg_temp.as_user(v_admin, 'aal2');
  j := public.audit_trail(p_from => date '2020-01-01', p_to => date '2020-01-02');
  reset role;
  insert into t_out(step, ok, got) values ('admin: days with nothing give an empty list, not an error',
    (j ->> 'total')::int = 0 and j -> 'rows' = '[]'::jsonb and jsonb_array_length(j -> 'people') > 0, (j -> 'rows')::text);

  begin
    perform pg_temp.as_user(v_admin, 'aal2');
    perform public.audit_trail(p_from => date '2026-12-02', p_to => date '2026-12-01');
    reset role;
    insert into t_out(step, ok, got) values ('admin: first day after last day is refused in words', false, 'accepted');
  exception when others then
    reset role;
    insert into t_out(step, ok, got) values ('admin: first day after last day is refused in words', sqlstate = '22023', sqlstate || ' ' || sqlerrm);
  end;

  insert into t_out(step, ok, got) values ('nothing was written', (select count(*) from public.audit_logs) = v_all, (select count(*)::text from public.audit_logs) || ' rows, as before');
end $do$;

select n, step, case when ok then 'ok' else 'WRONG' end as result, got from t_out order by n;
