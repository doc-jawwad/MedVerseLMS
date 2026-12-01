# R2 V0 — OSPE write contract on disposable authenticated PostgREST (2026-12-01)

Scope: local, disposable only (supabase/postgres 17.11.0.018 + PostgREST v16.5, synthetic JWTs, synthetic fixtures). No product code, staging, production or paid CI. Schema = all 144 migrations of `307e5ea` applied in filename order (the OSPE objects are identical in PR36/PR37). Client = `@supabase/postgrest-js` 2.116.0, the exact builder `supabase-js` uses for `.from().update().maybeSingle()`. Probe + raw results: `docs/validation/evidence/r2-v0-20261201/`.

| Check | Result |
|---|---|
| (a) `.update().select("id,r2_object_key")` as a `manage_materials` admin | **42501 `permission denied for table ospe_stations`** (HTTP 403). PR36 as written would reject every replacement. Filtering on `r2_object_key` also 42501. `select("id,updated_at")` works. Row not mutated by the failed call. |
| (b) `updated_at` token | RPC returns microsecond string `2026-12-01T11:00:33.182514+00:00`; passing it unchanged to `.eq("updated_at", tok)` matches (the `+` is encoded by the client). New value differs after each write and equals the RPC readback. **A JS `Date` round-trip truncates to ms and never matches** — the string must be preserved verbatim. |
| (c) zero rows | PostgREST PATCH → HTTP 200, body `[]`. With `Accept: …object+json` → 406 `PGRST116 "0 rows"`. supabase-js `.maybeSingle()` → `{status:200,error:null,data:null}`; array form → `data:[]`. HTTP success alone is therefore not proof of an update; D4 must check the row. |
| (d) scope | Admin of another class, admin without `manage_materials`: RPC `permission_denied` (P0001), update → 200 with zero rows, row untouched. `anon` role → 401/42501. |
| (d) soft-deleted rows | **Update and status update on a soft-deleted row SUCCEED** when no `deleted_at` filter is used (RLS policy has no `deleted_at` predicate). With `.is("deleted_at", null)` both return zero rows. The RPC also returns soft-deleted rows and has no `deleted_at` field, so "active" must be read through the granted `deleted_at` column. |
| (d) key readback | After a CAS replace, `get_ospe_station_for_admin` returns the new key and an `updated_at` identical to the update's returning value. |
| (e) concurrency | Two independent clients loaded the same token, both held in flight on a row lock, then released: 10/10 runs exactly one winner, loser got zero rows, final row = winner. 25/25 free-running parallel pairs had exactly one winner. A metadata-only second writer with the stale token is also rejected (lost-update prevented). |

Caveats (binding conditions): `updated_at` is `now()` set by a trigger, i.e. a transaction timestamp, not a universal revision guarantee. It is sufficient here because every writer in this scope goes through the same trigger and two commits with an identical microsecond start are not credible for the admin UI; no schema/ACL change is made to strengthen it. A zero-row CAS cannot distinguish "lost to another writer" from "row hidden / deleted / out of class"; both are treated as definitive non-commit.

Contract adopted for D1/D4 (confirmed, no stop condition triggered): `.eq("id").eq("updated_at", token).is("deleted_at", null).select("id,updated_at").maybeSingle()`; key confirmation via `get_ospe_station_for_admin`; status update `…is("deleted_at", null).select("id").maybeSingle()` with zero rows = error.
