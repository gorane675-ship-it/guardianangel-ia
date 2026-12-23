-- Guardian Angel IA — à exécuter une fois dans Supabase (SQL Editor) après la mise en ligne de CinetPay.
-- 1) Le compte gorane675@gmail.com devient administrateur, maintenant ou dès qu'il sera créé.
create or replace function public.ga_on_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.ga_people (uid, email, name)
  values (new.id, new.email, coalesce(new.raw_user_meta_data->>'name', split_part(new.email, '@', 1)))
  on conflict (uid) do nothing;
  if not exists (select 1 from public.ga_admins) or lower(new.email) = 'gorane675@gmail.com' then
    insert into public.ga_admins (uid) values (new.id) on conflict (uid) do nothing;
  end if;
  return new;
end $$;

insert into public.ga_admins (uid)
select id from auth.users where lower(email) = 'gorane675@gmail.com'
on conflict (uid) do nothing;

insert into public.ga_docs (path, data)
select 'accounts/' || id, jsonb_build_object('role', 'admin', 'plan', 'payant', 'org', 'Guardian Angel IA', 'freq', 'mensuel', 'at', (extract(epoch from now()) * 1000)::bigint)
from auth.users where lower(email) = 'gorane675@gmail.com'
on conflict (path) do update set data = public.ga_docs.data || jsonb_build_object('role', 'admin');

-- 2) Vérification : doit afficher l'e-mail de l'administrateur.
select u.email from public.ga_admins a join auth.users u on u.id = a.uid;
