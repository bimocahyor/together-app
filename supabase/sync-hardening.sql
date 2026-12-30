-- Together shared-state synchronization hardening.
-- Run once in Supabase SQL Editor after schema.sql has been applied.
-- Deep merge preserves concurrent changes made by Partner A and Partner B.
create or replace function public.together_jsonb_merge(p_base jsonb, p_patch jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  v_result jsonb := case when jsonb_typeof(p_base) = 'object' then p_base else '{}'::jsonb end;
  v_key text;
  v_value jsonb;
  v_existing jsonb;
  v_merged jsonb;
begin
  if jsonb_typeof(p_patch) <> 'object' then
    return coalesce(p_patch, '{}'::jsonb);
  end if;

  for v_key, v_value in select key, value from jsonb_each(p_patch)
  loop
    v_existing := v_result -> v_key;
    if jsonb_typeof(v_existing) = 'object' and jsonb_typeof(v_value) = 'object' then
      v_merged := public.together_jsonb_merge(v_existing, v_value);
    elsif jsonb_typeof(v_existing) = 'array' and jsonb_typeof(v_value) = 'array' then
      select coalesce(jsonb_agg(value order by first_ordinality), '[]'::jsonb)
      into v_merged
      from (
        select value, min(ordinality) as first_ordinality
        from jsonb_array_elements(v_existing || v_value) with ordinality as items(value, ordinality)
        group by value
      ) deduplicated;
    else
      v_merged := v_value;
    end if;
    v_result := jsonb_set(v_result, array[v_key], v_merged, true);
  end loop;
  return v_result;
end;
$$;

revoke all on function public.together_jsonb_merge(jsonb, jsonb) from public;
grant execute on function public.together_jsonb_merge(jsonb, jsonb) to authenticated;

create or replace function public.merge_couple_data(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_couple_id uuid;
  v_payload jsonb;
begin
  if v_user is null then
    raise exception 'Sign in is required.';
  end if;

  select m.couple_id into v_couple_id
  from public.couple_members m
  where m.user_id = v_user;

  if v_couple_id is null then
    raise exception 'This account is not linked to a Together space.';
  end if;

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Shared data must be a JSON object.';
  end if;

  insert into public.couple_data(couple_id, payload, updated_at, updated_by)
  values (v_couple_id, p_payload, now(), v_user)
  on conflict (couple_id) do update
    set payload = public.together_jsonb_merge(public.couple_data.payload, excluded.payload),
        updated_at = now(),
        updated_by = v_user
  returning payload into v_payload;

  return v_payload;
end;
$$;

revoke all on function public.merge_couple_data(jsonb) from public;
grant execute on function public.merge_couple_data(jsonb) to authenticated;
