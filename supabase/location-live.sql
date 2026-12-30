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


-- Ask PostgREST to refresh its schema cache so the REST API can see the new table.
notify pgrst, 'reload schema';
