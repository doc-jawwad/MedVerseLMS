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
--   * The permission check stays first, so unauthorized callers learn nothing
--     about references. A caller authorized for a *known* key can still tell
--     "referenced" from "unreferenced" by success vs. denial (a reference
--     existence signal for that key only). No new disclosure is added: no
--     key, URL, row or table is returned, and the error text is the generic
--     one already used for denials.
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

  if public.has_permission('manage_materials') then
    v_allowed := true;
  elsif v_uid is not null
     and public.has_permission('edit_questions') then
    -- Orphan cleanup after failed MCQ Bank upload: own uid segment only.
    v_prefix := format(
      'study-content/%s/%s/',
      public.default_tenant()::text,
      v_uid::text
    );
    if left(p_object_key, length(v_prefix)) = v_prefix then
      v_allowed := true;
    end if;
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
