-- Lets the admin choose who gets a workout uploaded from screenshots. Everyone else can still only add their own.

-- Exercise keys for the screenshot reader now also cover workouts someone else uploaded and assigned to this member.
create or replace function public.begin_workout_read()
 returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare mid uuid := private.current_member_id(); known jsonb;
begin
  if mid is null then raise exception 'Not signed in'; end if;
  perform 1 from members where id = mid for update;
  delete from workout_reads where at < now() - interval '7 days';
  if (select count(*) from workout_reads where member_id = mid and at > now() - interval '24 hours') >= 10 then
    raise exception 'That is 10 screenshot uploads in a day, which is the limit. Try again tomorrow.';
  end if;
  insert into workout_reads(member_id) values (mid);
  select coalesce(jsonb_object_agg(ex, nm), '{}'::jsonb) into known from (
    select distinct on (i->>'ex') i->>'ex' as ex, i->>'name' as nm
      from workouts w cross join jsonb_array_elements(w.blocks) b cross join jsonb_array_elements(b->'items') i
     where coalesce(i->>'ex','') <> '' and (w.created_by is null or w.created_by = mid
            or exists (select 1 from workout_assignments a where a.workout_id = w.id and a.member_id = mid))
     order by i->>'ex', w.date desc) t;
  return known;
end $function$;

drop function if exists public.save_my_workout(date, text, jsonb, boolean);

-- Saves an uploaded workout for the signed-in member, or (admin only) for the people in p_members.
-- Never replaces a workout that has sets or notes logged, or a locked day.
create or replace function public.save_my_workout(p_date date, p_label text, p_blocks jsonb, p_replace boolean default false, p_members uuid[] default null)
 returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare mid uuid := private.current_member_id(); old uuid[]; lg record; new_id uuid; who uuid[]; taken text;
begin
  if mid is null then raise exception 'Not signed in'; end if;
  if p_date is null or p_date < current_date - 60 or p_date > current_date + 60 then raise exception 'Pick a date within 60 days of today.'; end if;
  if p_blocks is null or jsonb_typeof(p_blocks) <> 'array' or pg_column_size(p_blocks) > 60000 then raise exception 'That workout could not be saved.'; end if;
  if jsonb_array_length(p_blocks) not between 1 and 15 then raise exception 'A workout needs 1 to 15 blocks.'; end if;
  if exists (select 1 from jsonb_array_elements(p_blocks) b
              where jsonb_typeof(b) <> 'object' or jsonb_typeof(b->'name') is distinct from 'string'
                 or coalesce(b->>'kind','') not in ('weight','comment','completion')
                 or jsonb_typeof(b->'items') is distinct from 'array') then
    raise exception 'That workout could not be saved.';
  end if;
  if exists (select 1 from jsonb_array_elements(p_blocks) b cross join jsonb_array_elements(b->'items') i
              where jsonb_typeof(i) <> 'object' or coalesce(i->>'id','') !~ '^[a-z0-9]{1,8}$'
                 or jsonb_typeof(i->'name') is distinct from 'string' or trim(i->>'name') = ''
                 or (i ? 'ex' and coalesce(i->>'ex','') !~ '^[a-z0-9-]{1,80}$')
                 or (i ? 'sets' and (jsonb_typeof(i->'sets') <> 'number' or (i->>'sets')::numeric not between 1 and 30))
                 or (i ? 'reps' and jsonb_typeof(i->'reps') <> 'string')
                 or (i ? 'rx' and jsonb_typeof(i->'rx') <> 'string')
                 or (i ? 'pair' and jsonb_typeof(i->'pair') <> 'boolean')
                 or (i ? 'notes' and jsonb_typeof(i->'notes') <> 'array')) then
    raise exception 'That workout could not be saved.';
  end if;
  if (select count(*) <> count(distinct i->>'id') or count(*) not between 1 and 80
        from jsonb_array_elements(p_blocks) b cross join jsonb_array_elements(b->'items') i) then
    raise exception 'That workout could not be saved.';
  end if;

  select array_agg(distinct x) into who from unnest(coalesce(p_members, array[mid])) x where x is not null;
  if who is null then raise exception 'Pick at least one person.'; end if;
  if who <> array[mid] and not private.is_admin() then raise exception 'You can only add workouts for yourself.'; end if;
  if (select count(*) from members where id = any(who) and active) <> cardinality(who) then raise exception 'One of those people is not active. Reopen the app and try again.'; end if;

  perform 1 from members where id = any(who) or id = mid order by id for update;  -- one save at a time per person
  -- Someone else's workout is never replaced from here, and their logs are never looked at.
  select string_agg(m.name, ' and ' order by m.name) into taken from members m
   where m.id = any(who) and m.id <> mid
     and exists (select 1 from workouts w join workout_assignments a on a.workout_id = w.id where a.member_id = m.id and w.date = p_date);
  if taken is not null then return jsonb_build_object('taken', taken); end if;

  if mid = any(who) then
    select array_agg(w.id) into old from workouts w join workout_assignments a on a.workout_id = w.id
     where a.member_id = mid and w.date = p_date;
    if old is not null and not coalesce(p_replace, false) then return jsonb_build_object('exists', true); end if;

    select data, locked into lg from logs where member_id = mid and date = p_date for update;
    if found then
      if lg.locked then raise exception 'That day is logged and locked. Unlock it first.'; end if;
      if exists (select 1 from jsonb_each(case when jsonb_typeof(lg.data->'sets') = 'object' then lg.data->'sets' else '{}'::jsonb end) e
                  cross join jsonb_array_elements(case when jsonb_typeof(e.value) = 'array' then e.value else '[]'::jsonb end) s
                  where coalesce(s->>'w','') <> '')
         or exists (select 1 from jsonb_each_text(case when jsonb_typeof(lg.data->'notes') = 'object' then lg.data->'notes' else '{}'::jsonb end) n
                     where trim(coalesce(n.value,'')) <> '') then
        raise exception 'You already logged sets or notes that day, so the workout was not changed.';
      end if;
      -- Nothing worth keeping: drop "block done" ticks that belong to the old blocks.
      update logs set data = coalesce(data, '{}'::jsonb) || '{"sets":{},"done":{}}'::jsonb, updated_at = now() where member_id = mid and date = p_date;
    end if;

    if old is not null then
      delete from workout_assignments where member_id = mid and workout_id = any(old);
      -- Only a workout this member uploaded goes away. One that Seth or Claude loaded is just unassigned from them.
      delete from workouts w where w.id = any(old) and w.created_by = mid
         and not exists (select 1 from workout_assignments a where a.workout_id = w.id);
    end if;
  end if;
  insert into workouts(date, label, blocks, created_by) values (p_date, nullif(left(trim(coalesce(p_label,'')), 80), ''), p_blocks, mid) returning id into new_id;
  insert into workout_assignments(workout_id, member_id) select new_id, unnest(who);
  return jsonb_build_object('id', new_id);
end $function$;

revoke all on function public.save_my_workout(date, text, jsonb, boolean, uuid[]) from public, anon;
grant execute on function public.save_my_workout(date, text, jsonb, boolean, uuid[]) to authenticated;
