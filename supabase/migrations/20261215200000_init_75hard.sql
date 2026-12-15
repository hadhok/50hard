-- =========================================================================
-- 75 Hard Tracker : préparation du projet Supabase.
-- Appliqué automatiquement par l'intégration GitHub de Supabase à chaque fusion dans main.
-- Peut aussi être collé à la main dans SQL Editor → Run. Peut être relancé sans risque.
--
-- Rappel sécurité : tout ce qui est stocké ici est DÉJÀ chiffré par l'app
-- (AES-GCM, clé dérivée de ta phrase secrète). Les règles ci-dessous ajoutent
-- une seconde barrière : chaque compte ne peut lire ou modifier que ses propres données.
-- =========================================================================

-- 1. Données de l'app (un seul bloc chiffré par utilisateur)
create table if not exists public.vault (
  user_id    uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  salt       text not null,          -- sel PBKDF2 (pas secret)
  data       text not null,          -- état chiffré, en base64
  updated_at timestamptz not null default now()
);

alter table public.vault enable row level security;

-- Aucun accès pour les visiteurs non connectés.
revoke all on public.vault from anon;
grant select, insert, update, delete on public.vault to authenticated;

drop policy if exists "vault: lire le sien" on public.vault;
drop policy if exists "vault: créer le sien" on public.vault;
drop policy if exists "vault: modifier le sien" on public.vault;
drop policy if exists "vault: supprimer le sien" on public.vault;

create policy "vault: lire le sien" on public.vault
  for select to authenticated using (user_id = (select auth.uid()));
create policy "vault: créer le sien" on public.vault
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "vault: modifier le sien" on public.vault
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "vault: supprimer le sien" on public.vault
  for delete to authenticated using (user_id = (select auth.uid()));

-- 2. Photos (fichiers chiffrés, bucket PRIVÉ, 10 Mo max par fichier)
insert into storage.buckets (id, name, public, file_size_limit)
values ('photos', 'photos', false, 10485760)
on conflict (id) do update set public = false, file_size_limit = 10485760;

drop policy if exists "photos: lire les siennes" on storage.objects;
drop policy if exists "photos: ajouter les siennes" on storage.objects;
drop policy if exists "photos: modifier les siennes" on storage.objects;
drop policy if exists "photos: supprimer les siennes" on storage.objects;

-- Chaque utilisateur n'accède qu'au dossier qui porte son identifiant.
create policy "photos: lire les siennes" on storage.objects
  for select to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "photos: ajouter les siennes" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "photos: modifier les siennes" on storage.objects
  for update to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "photos: supprimer les siennes" on storage.objects
  for delete to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
