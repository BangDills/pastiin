-- Skema database Pastiin untuk Supabase (Postgres).
-- Jalankan sekali di Supabase: SQL Editor > New query > tempel > Run.
-- Setiap seller login dengan email (Supabase Auth) dan hanya bisa melihat datanya sendiri (Row Level Security).

create table if not exists public.sellers (
  id uuid primary key references auth.users (id) on delete cascade,
  nama_toko text not null default 'Toko saya',
  created_at timestamptz not null default now()
);

create table if not exists public.orders (
  seller_id uuid not null references public.sellers (id) on delete cascade,
  id text not null,                      -- nomor pesanan dari seller atau file CSV
  nama text not null,
  telepon text not null default '',      -- format +62...
  produk text not null,
  harga integer not null check (harga >= 1000),
  alamat text not null,
  kota text not null default '',
  toko text not null default '',
  status text not null default 'menunggu'
    check (status in ('menunggu', 'menelepon', 'terkonfirmasi', 'jadwal', 'cek', 'batal')),
  catatan text not null default '',
  conversation_id text,
  transkrip jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (seller_id, id)
);
create index if not exists orders_status_idx on public.orders (seller_id, status);
create index if not exists orders_conversation_idx on public.orders (conversation_id);

-- Riwayat setiap perubahan status (dari agen, webhook, simulasi, atau manual).
create table if not exists public.order_events (
  id bigint generated always as identity primary key,
  seller_id uuid not null,
  order_id text not null,
  at timestamptz not null default now(),
  source text not null,
  status text not null,
  detail jsonb,
  foreign key (seller_id, order_id) references public.orders (seller_id, id) on delete cascade
);

alter table public.sellers enable row level security;
alter table public.orders enable row level security;
alter table public.order_events enable row level security;

drop policy if exists "seller lihat dirinya" on public.sellers;
create policy "seller lihat dirinya" on public.sellers
  for all using (id = auth.uid()) with check (id = auth.uid());
drop policy if exists "seller kelola pesanannya" on public.orders;
create policy "seller kelola pesanannya" on public.orders
  for all using (seller_id = auth.uid()) with check (seller_id = auth.uid());
drop policy if exists "seller lihat riwayatnya" on public.order_events;
create policy "seller lihat riwayatnya" on public.order_events
  for select using (seller_id = auth.uid());
drop policy if exists "seller tulis riwayatnya" on public.order_events;
create policy "seller tulis riwayatnya" on public.order_events
  for insert with check (seller_id = auth.uid());
-- Pembaruan dari webhook ElevenLabs dilakukan server dengan service role key,
-- yang melewati RLS. Kunci itu hanya disimpan di pengaturan hosting, tidak pernah di browser atau di chat.

-- Buat baris seller otomatis saat ada user baru mendaftar.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.sellers (id) values (new.id) on conflict do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();
