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
--   * Permission checks precede the global reference check.
--   * Founder-approved Main Admin-only discard (issue #25, checkpoint
--     7316023533). A limited administrator may know a previously assigned
--     class's own-prefix key, or another writer may attach a known key.
--     Therefore ALL non-Main-Admin callers are denied before querying
--     references, even for an own-prefix key. Their cleanup objects are
--     retained; a separately reviewed retirement protocol is required.
--     This does not change upload/edit permissions or perform deletion.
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
begin
  if p_object_key is null
     or p_object_key !~ '^study-content/'
     or p_object_key ~ '[[:space:]]' then
    raise exception 'study_object_denied';
  end if;

  -- Retain existing Main Admin permission requirement; never allow a limited
  -- administrator to distinguish referenced and unreferenced valid keys.
  if not (coalesce(public.is_main_admin(), false)
          and coalesce(public.has_permission('manage_materials'), false)) then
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
