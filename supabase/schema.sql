-- Together: private two-person space
-- Run this complete script once in Supabase SQL Editor.

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

create table if not exists public.couples (
  id uuid primary key default gen_random_uuid(),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now()
);

create table if not exists public.couple_members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  couple_id uuid not null references public.couples(id) on delete cascade,
  role text not null check (role in ('A', 'B')),
  joined_at timestamptz not null default now(),
  unique (couple_id, role)
);

create index if not exists couple_members_couple_id_idx
  on public.couple_members(couple_id);

create table if not exists public.pairing_invites (
  id uuid primary key default gen_random_uuid(),
  couple_id uuid not null references public.couples(id) on delete cascade,
  created_by uuid not null references auth.users(id) on delete cascade,
  code_hash text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  accepted_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists pairing_invites_couple_id_idx
  on public.pairing_invites(couple_id);

create table if not exists public.couple_data (
  couple_id uuid primary key references public.couples(id) on delete cascade,
  payload jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

-- Helper for RLS. SECURITY DEFINER avoids recursive RLS on couple_members.
create or replace function public.is_couple_member(p_couple_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.couple_members m
    where m.couple_id = p_couple_id
      and m.user_id = auth.uid()
  );
$$;

revoke all on function public.is_couple_member(uuid) from public;
grant execute on function public.is_couple_member(uuid) to authenticated;

-- Partner A creates a new private couple and receives a one-time invite code.
create or replace function public.create_couple_with_invite()
returns table (couple_id uuid, invite_code text, expires_at timestamptz)
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_couple_id uuid;
  v_code text;
  v_expiry timestamptz := now() + interval '30 minutes';
begin
  if v_user is null then
    raise exception 'Sign in before creating a Together space.';
  end if;

  if exists (select 1 from public.couple_members where user_id = v_user) then
    raise exception 'This account is already linked to a Together space.';
  end if;

  insert into public.couples(created_by)
  values (v_user)
  returning id into v_couple_id;

  insert into public.couple_members(user_id, couple_id, role)
  values (v_user, v_couple_id, 'A');

  insert into public.couple_data(couple_id, payload, updated_by)
  values (v_couple_id, '{}'::jsonb, v_user);

  v_code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 16));

  insert into public.pairing_invites(couple_id, created_by, code_hash, expires_at)
  values (
    v_couple_id,
    v_user,
    encode(digest(convert_to(v_code, 'UTF8'), 'sha256'), 'hex'),
    v_expiry
  );

  return query select v_couple_id, v_code, v_expiry;
end;
$$;

-- Partner A can rotate the invitation while the space still has only one member.
create or replace function public.create_pairing_invite()
returns table (invite_code text, expires_at timestamptz)
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_couple_id uuid;
  v_member_count integer;
  v_code text;
  v_expiry timestamptz := now() + interval '30 minutes';
begin
  if v_user is null then
    raise exception 'Sign in first.';
  end if;

  select m.couple_id into v_couple_id
  from public.couple_members m
  where m.user_id = v_user and m.role = 'A';

  if v_couple_id is null then
    raise exception 'Only Partner A can create a new invitation.';
  end if;

  select count(*) into v_member_count
  from public.couple_members m
  where m.couple_id = v_couple_id;

  if v_member_count <> 1 then
    raise exception 'This Together space already has two members.';
  end if;

  update public.pairing_invites
  set used_at = now()
  where couple_id = v_couple_id and used_at is null;

  v_code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 16));

  insert into public.pairing_invites(couple_id, created_by, code_hash, expires_at)
  values (
    v_couple_id,
    v_user,
    encode(digest(convert_to(v_code, 'UTF8'), 'sha256'), 'hex'),
    v_expiry
  );

  return query select v_code, v_expiry;
end;
$$;

-- Partner B uses the code. A code is one-use, expires after 30 minutes,
-- and the database constraints cap each couple at roles A and B only.
create or replace function public.accept_pairing_invite(p_code text)
returns uuid
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_invite public.pairing_invites%rowtype;
  v_member_count integer;
begin
  if v_user is null then
    raise exception 'Sign in before entering an invitation code.';
  end if;

  if p_code is null or length(trim(p_code)) < 8 then
    raise exception 'Enter a valid invitation code.';
  end if;

  if exists (select 1 from public.couple_members where user_id = v_user) then
    raise exception 'This account is already linked to a Together space.';
  end if;

  select *
  into v_invite
  from public.pairing_invites i
  where i.code_hash = encode(digest(convert_to(upper(trim(p_code)), 'UTF8'), 'sha256'), 'hex')
    and i.used_at is null
    and i.expires_at > now()
  for update;

  if not found then
    raise exception 'Invitation code is invalid, expired, or already used.';
  end if;

  select count(*) into v_member_count
  from public.couple_members m
  where m.couple_id = v_invite.couple_id;

  if v_member_count <> 1 then
    raise exception 'This Together space is no longer accepting a partner.';
  end if;

  insert into public.couple_members(user_id, couple_id, role)
  values (v_user, v_invite.couple_id, 'B');

  update public.pairing_invites
  set used_at = now(), accepted_by = v_user
  where id = v_invite.id;

  return v_invite.couple_id;
end;
$$;

revoke all on function public.create_couple_with_invite() from public;
revoke all on function public.create_pairing_invite() from public;
revoke all on function public.accept_pairing_invite(text) from public;
grant execute on function public.create_couple_with_invite() to authenticated;
grant execute on function public.create_pairing_invite() to authenticated;
grant execute on function public.accept_pairing_invite(text) to authenticated;

-- Enable RLS on every browser-accessible table.
alter table public.couples enable row level security;
alter table public.couple_members enable row level security;
alter table public.pairing_invites enable row level security;
alter table public.couple_data enable row level security;

drop policy if exists "Members can read their couple" on public.couples;
create policy "Members can read their couple"
on public.couples for select to authenticated
using (public.is_couple_member(id));

drop policy if exists "Members can read partner membership" on public.couple_members;
create policy "Members can read partner membership"
on public.couple_members for select to authenticated
using (public.is_couple_member(couple_id));

drop policy if exists "Members can read shared data" on public.couple_data;
create policy "Members can read shared data"
on public.couple_data for select to authenticated
using (public.is_couple_member(couple_id));

drop policy if exists "Members can create shared data" on public.couple_data;
create policy "Members can create shared data"
on public.couple_data for insert to authenticated
with check (
  public.is_couple_member(couple_id)
  and updated_by = auth.uid()
);

drop policy if exists "Members can update shared data" on public.couple_data;
create policy "Members can update shared data"
on public.couple_data for update to authenticated
using (public.is_couple_member(couple_id))
with check (
  public.is_couple_member(couple_id)
  and updated_by = auth.uid()
);

-- No direct client access to invitation tokens or membership mutations.
revoke all on public.couples from anon, authenticated;
revoke all on public.couple_members from anon, authenticated;
revoke all on public.pairing_invites from anon, authenticated;
revoke all on public.couple_data from anon, authenticated;

grant select on public.couples to authenticated;
grant select on public.couple_members to authenticated;
grant select, insert, update on public.couple_data to authenticated;

-- Enable Realtime for the shared payload and pairing status.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'couple_data'
  ) then
    alter publication supabase_realtime add table public.couple_data;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'couple_members'
  ) then
    alter publication supabase_realtime add table public.couple_members;
  end if;
exception
  when undefined_object then
    raise notice 'supabase_realtime publication was not found; enable Realtime for couple_data and couple_members in the Dashboard.';
end;
$$;


-- Live location support
-- Together Live Location migration
-- Run this once in Supabase SQL Editor for the existing Together project.

create table if not exists public.couple_locations (
  user_id uuid primary key references auth.users(id) on delete cascade,
  couple_id uuid not null references public.couples(id) on delete cascade,
  role text not null check (role in ('A', 'B')),
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  accuracy_m double precision check (accuracy_m is null or accuracy_m >= 0),
  speed_kmh double precision check (speed_kmh is null or speed_kmh >= 0),
  heading_deg double precision check (heading_deg is null or (heading_deg >= 0 and heading_deg <= 360)),
  is_sharing boolean not null default true,
  updated_at timestamptz not null default now(),
  constraint couple_locations_one_role_per_couple unique (couple_id, role)
);

create index if not exists couple_locations_couple_id_idx
  on public.couple_locations(couple_id);

alter table public.couple_locations enable row level security;

drop policy if exists "Couple members can read live locations" on public.couple_locations;
create policy "Couple members can read live locations"
on public.couple_locations
for select
to authenticated
using (public.is_couple_member(couple_id));

drop policy if exists "Users can insert their own live location" on public.couple_locations;
create policy "Users can insert their own live location"
on public.couple_locations
for insert
to authenticated
with check (
  user_id = auth.uid()
  and exists (
    select 1
    from public.couple_members m
    where m.user_id = auth.uid()
      and m.couple_id = couple_locations.couple_id
      and m.role = couple_locations.role
  )
);

drop policy if exists "Users can update their own live location" on public.couple_locations;
create policy "Users can update their own live location"
on public.couple_locations
for update
to authenticated
using (
  user_id = auth.uid()
  and public.is_couple_member(couple_id)
)
with check (
  user_id = auth.uid()
  and exists (
    select 1
    from public.couple_members m
    where m.user_id = auth.uid()
      and m.couple_id = couple_locations.couple_id
      and m.role = couple_locations.role
  )
);

revoke all on public.couple_locations from anon, authenticated;
grant select, insert, update on public.couple_locations to authenticated;

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'couple_locations'
  ) then
    alter publication supabase_realtime add table public.couple_locations;
  end if;
exception
  when undefined_object then
    raise notice 'supabase_realtime publication was not found. Enable Realtime for public.couple_locations in the Supabase Dashboard.';
end;
$$;
