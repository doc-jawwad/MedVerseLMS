-- R2 / #25 D3 — reference-aware study-object discard authorization.
--
-- Redefines authorize_study_object_discard(text) with the SAME signature,
-- attributes (stable, security definer, search_path=public) and grants
-- (CREATE OR REPLACE keeps the existing ACL). Order of checks:
--   1. key shape            (unchanged; study_object_denied)
--   2. permission resolution (unchanged; unauthorized callers get the same
--                             'admin only' / 'permission_denied' errors)
--   3. NEW: reference check — a key that any live OR soft-deleted row still
--      references (r2_object_still_referenced) raises the same generic
--      'study_object_denied' used for the shape denial.
--
-- Properties and limits (plan addendum A1/C1):
--   * Defence in depth only. The check is a non-atomic snapshot: a key can be
--     attached by a concurrent writer after the check, and `authenticated`
--     holds table-level INSERT/UPDATE on ospe_stations, so key immutability
--     across all writers is not provable. This is NOT a deletion guarantee.
--   * Permission and ownership checks stay first, so callers learn nothing
--     about references of keys they may not discard.
--   * Reference-oracle containment (R2 review 7309850521): the reference
--     check is global (security definer), so success-vs-denial would reveal
--     whether ANY class references a key. Only a main admin (who can read all
--     classes) may therefore probe arbitrary keys. Every other caller
--     (manage_materials or edit_questions) is fail-closed to keys under its
--     own allocate_study_object_key prefix (study-content/<tenant>/<uid>/),
--     i.e. keys it allocated itself, which is the only existing cleanup
--     contract. Any other key is denied with the same permission error
--     whether or not it is referenced. Own-prefix keys can only be attached
--     to rows the caller can write, and those writes are year-isolated by
--     RLS, so a referenced own key never reveals another class's data.
--     Keys that no longer qualify are retained, never deleted.
--   * r2_object_still_referenced (last defined in 20261024120000) covers
--     materials r2/cover, OSPE, pearls, one-liners, avatars and payment
--     screenshots. Any future key column must extend that helper first.
--   * No grant, attribute or permission change.

create or replace function public.authorize_study_object_discard(p_object_key text)
returns text
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_uid uuid := (select auth.uid());
  v_prefix text;
  v_allowed boolean := false;
begin
  if p_object_key is null
     or p_object_key !~ '^study-content/'
     or p_object_key ~ '[[:space:]]' then
    raise exception 'study_object_denied';
  end if;

  if v_uid is not null then
    v_prefix := format(
      'study-content/%s/%s/',
      public.default_tenant()::text,
      v_uid::text
    );
  end if;

  if public.is_main_admin() and public.has_permission('manage_materials') then
    v_allowed := true;
  elsif v_uid is not null
     and (public.has_permission('manage_materials')
          or public.has_permission('edit_questions'))
     and left(p_object_key, length(v_prefix)) = v_prefix then
    -- Own allocation only (orphan cleanup after a failed upload).
    v_allowed := true;
  end if;

  if not v_allowed then
    if not public.is_admin() then
      raise exception 'admin only';
    end if;
    raise exception 'permission_denied';
  end if;

  if public.r2_object_still_referenced(p_object_key) then
    raise exception 'study_object_denied';
  end if;

  return p_object_key;
end;
$$;
