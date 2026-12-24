-- Guardian Angel IA — « Écrivez-nous », erreurs des appareils, mises à jour diffusées.
-- À exécuter une fois dans Supabase › SQL Editor (après schema.sql).
-- Chaque utilisateur peut déposer ses propres messages (feedback/<uid>_…) et erreurs (errors/<uid>_…) ;
-- seul l'administrateur les lit et les supprime (règles déjà en place pour ga_is_admin()).
drop policy if exists ga_fb_read on public.ga_docs;
create policy ga_fb_read on public.ga_docs for select to authenticated using (coll in ('feedback', 'errors') and doc_id like auth.uid()::text || '\_%');
drop policy if exists ga_fb_insert on public.ga_docs;
create policy ga_fb_insert on public.ga_docs for insert to authenticated with check (coll in ('feedback', 'errors') and doc_id like auth.uid()::text || '\_%');
drop policy if exists ga_fb_update on public.ga_docs;
create policy ga_fb_update on public.ga_docs for update to authenticated using (coll in ('feedback', 'errors') and doc_id like auth.uid()::text || '\_%') with check (coll in ('feedback', 'errors') and doc_id like auth.uid()::text || '\_%');
