-- Guardian Angel IA — schéma Supabase (tables préfixées ga_, sans toucher aux autres tables)
create table if not exists public.ga_docs (
  path text primary key,
  coll text generated always as (regexp_replace(path, '/[^/]+$', '')) stored,
  doc_id text generated always as (regexp_replace(path, '^.*/', '')) stored,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
create index if not exists ga_docs_coll_idx on public.ga_docs (coll);

create table if not exists public.ga_admins (uid uuid primary key references auth.users (id) on delete cascade);
create table if not exists public.ga_people (
  uid uuid primary key references auth.users (id) on delete cascade,
  email text, name text, created_at timestamptz not null default now()
);

create or replace function public.ga_is_admin() returns boolean
language sql stable security definer set search_path = public as
$$ select exists (select 1 from public.ga_admins where uid = auth.uid()) $$;

-- Chaque nouveau compte est enregistré ; le tout premier devient administrateur.
create or replace function public.ga_on_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.ga_people (uid, email, name)
  values (new.id, new.email, coalesce(new.raw_user_meta_data->>'name', split_part(new.email, '@', 1)))
  on conflict (uid) do nothing;
  if not exists (select 1 from public.ga_admins) then
    insert into public.ga_admins (uid) values (new.id);
  end if;
  return new;
end $$;
drop trigger if exists ga_on_user on auth.users;
create trigger ga_on_user after insert on auth.users for each row execute function public.ga_on_user();

-- Le rôle « admin » d'un compte (document accounts/<uid>) donne les droits d'administration.
create or replace function public.ga_sync_admin() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if old.coll = 'accounts' and (select count(*) from public.ga_admins) > 1 then
      delete from public.ga_admins where uid::text = old.doc_id;
    end if;
    return old;
  end if;
  if new.coll = 'accounts' then
    if new.data->>'role' = 'admin' then
      insert into public.ga_admins (uid)
      select u.id from auth.users u where u.id::text = new.doc_id
      on conflict (uid) do nothing;
    elsif (select count(*) from public.ga_admins) > 1 then
      delete from public.ga_admins where uid::text = new.doc_id;
    end if;
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists ga_sync_admin on public.ga_docs;
create trigger ga_sync_admin before insert or update or delete on public.ga_docs
for each row execute function public.ga_sync_admin();

alter table public.ga_docs enable row level security;
alter table public.ga_admins enable row level security;
alter table public.ga_people enable row level security;

drop policy if exists ga_docs_read on public.ga_docs;
create policy ga_docs_read on public.ga_docs for select to authenticated using (
  (public.ga_is_admin() and coll not like 'data/users/%')
  or coll in ('config', 'messages', 'i18n')
  or (coll in ('accounts', 'requests', 'inbox', 'reports', 'incidents') and doc_id = auth.uid()::text)
  or coll like 'data/users/' || auth.uid()::text || '%'
);
drop policy if exists ga_docs_insert on public.ga_docs;
create policy ga_docs_insert on public.ga_docs for insert to authenticated with check (
  (public.ga_is_admin() and coll not like 'data/users/%')
  or (coll in ('requests', 'incidents') and doc_id = auth.uid()::text)
  or coll like 'data/users/' || auth.uid()::text || '%'
);
drop policy if exists ga_docs_update on public.ga_docs;
create policy ga_docs_update on public.ga_docs for update to authenticated using (
  (public.ga_is_admin() and coll not like 'data/users/%')
  or (coll in ('requests', 'incidents') and doc_id = auth.uid()::text)
  or coll like 'data/users/' || auth.uid()::text || '%'
) with check (
  (public.ga_is_admin() and coll not like 'data/users/%')
  or (coll in ('requests', 'incidents') and doc_id = auth.uid()::text)
  or coll like 'data/users/' || auth.uid()::text || '%'
);
drop policy if exists ga_docs_delete on public.ga_docs;
create policy ga_docs_delete on public.ga_docs for delete to authenticated using (
  (public.ga_is_admin() and coll not like 'data/users/%')
  or coll like 'data/users/' || auth.uid()::text || '%'
);

drop policy if exists ga_admins_read on public.ga_admins;
create policy ga_admins_read on public.ga_admins for select to authenticated using (uid = auth.uid() or public.ga_is_admin());
drop policy if exists ga_people_read on public.ga_people;
create policy ga_people_read on public.ga_people for select to authenticated using (uid = auth.uid() or public.ga_is_admin());
drop policy if exists ga_people_update on public.ga_people;
create policy ga_people_update on public.ga_people for update to authenticated using (uid = auth.uid()) with check (uid = auth.uid());

grant select, insert, update, delete on public.ga_docs to authenticated;
grant select on public.ga_admins to authenticated;
grant select, update on public.ga_people to authenticated;
grant execute on function public.ga_is_admin() to authenticated;
