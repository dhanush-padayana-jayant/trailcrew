-- TrailCrew: run this once in Supabase -> SQL Editor -> New query -> Run.
-- The server talks to Supabase with the secret/service key, so row level security is switched on
-- with no policies: nobody using the public (anon) key can read or write these tables.

create extension if not exists pgcrypto;

create table if not exists public.users (
  id uuid primary key default gen_random_uuid(),
  username text unique not null,
  display_name text not null,
  pw_salt text not null,
  pw_hash text not null,
  look jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.friendships (
  id uuid primary key default gen_random_uuid(),
  requester uuid not null references public.users(id) on delete cascade,
  addressee uuid not null references public.users(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at timestamptz not null default now(),
  unique (requester, addressee)
);

create table if not exists public.media (
  id text primary key,
  room text not null,
  uploader uuid references public.users(id) on delete set null,
  uploader_name text,
  kind text not null,
  mime text not null,
  ext text not null,
  size integer not null,
  created_at timestamptz not null default now()
);
create index if not exists media_room_idx on public.media (room, created_at);
create index if not exists media_uploader_idx on public.media (uploader, created_at);

-- Finished rides (name, riders, route and stats) are kept for good, for every logged-in rider who took part.
create table if not exists public.rides (
  id uuid primary key,
  code text not null,
  name text not null,
  started_at timestamptz not null,
  ended_at timestamptz not null,
  summary jsonb not null,
  created_at timestamptz not null default now()
);
create table if not exists public.ride_members (
  ride_id uuid not null references public.rides(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  stat jsonb,
  created_at timestamptz not null default now(),
  primary key (ride_id, user_id)
);
create index if not exists ride_members_user_idx on public.ride_members (user_id, created_at desc);

-- Columns added after the first version (harmless if they already exist):
alter table public.users add column if not exists look jsonb;
alter table public.ride_members add column if not exists stat jsonb;

alter table public.users enable row level security;
alter table public.friendships enable row level security;
alter table public.media enable row level security;
alter table public.rides enable row level security;
alter table public.ride_members enable row level security;

-- Private storage bucket for shared photos and videos (the server deletes files after 24 hours).
insert into storage.buckets (id, name, public)
values ('ride-media', 'ride-media', false)
on conflict (id) do nothing;
