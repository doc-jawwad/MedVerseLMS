# Mock Tests student visibility — local validation (#43 / master #11)

Local only (disposable Supabase CLI stack, synthetic fixtures). **Not** a staging or production sign-off; it does not authorize deployment.
Base `72994e89298cd7068776729e857e3031bad31945`; plan `a452ceef772e79928bd1e63ed96f9bb5dfae9908`.

| Check | Result |
|---|---|
| Unit (full `npm run test:unit`, incl. new U1–U5, 19 tests) | 934 pass / 0 fail |
| pgTAP `235_mock_test_student_listing.sql` (new, 33 assertions) | all pass |
| pgTAP 203, 110_resource_entitlement, 150_year_isolation, 152_paid_access_grants | all pass |
| M1 static: migration has no insert/update/delete/truncate/alter table | pass |
| M2 full chain `supabase start` (all migrations incl. `20261214180000`) | applied cleanly; RPC return type verified via `pg_get_function_result`; PostgREST OpenAPI lists `/rpc/list_student_mock_tests`; anon via PostgREST → 42501 |
| M3 `EXPLAIN ANALYZE`, 200 synthetic mock tests, one Y3 student | 364 ms (≈1.8 ms/test, `can_view_test`+`can_access_test` per row). Real tenant mock count unknown; if slow in staging add the planned set-based pre-filter. |
| Browser E1–E5 (`mock-test-visibility.spec.ts`) | 3/3 specs pass (E1+E2+E3 combined, E4, E5) |
| `test-builder.spec.ts`, `test-draft-manage.spec.ts` | pass |

M4 rollback rehearsal: see the repair run below (rollback SQL: `mock-test-listing-rollback-20261215.sql`).
Lint: no new errors in touched files (pre-existing react-hooks errors remain in untouched admin files). `tsc` shows only the pre-existing `LayoutProps` error in `src/app/layout.tsx`.

---

## Audit repair run (AUD-01 / AUD-02) — local, 2026-12-15

Tested tree: feature HEAD `064ef88` plus repair commit `ece8a4644ed263fffd41e49a3814312f44f4111b` (test + rollback SQL only; no application or migration code changed). Fresh local Supabase CLI stack (project `mockvis_impl`), full migration chain applied.

**Newly executed in this run**

| Check | Result |
|---|---|
| pgTAP `235_mock_test_student_listing.sql` (now 34 assertions) | all pass |
| AUD-01 fixture: S1 starts, answers 2 questions and submits a published test via `start_attempt` / `save_answer` / `submit_attempt` | assertion "fixture holds a submitted attempt with answer rows" passes |
| P20 checksum now covers `test_attempts` (incl. score/rank), `attempt_answers`, `test_audiences`, `access_grants`, frozen `question_version_id`s; RPC called as S1–S6 between snapshots | identical before/after (passes) |
| M4 step 1–2: full chain → new RPC | return = 15 columns incl. `content_allowed`; SECURITY DEFINER; `search_path=public`; ACL `postgres, authenticated, service_role` (no anon/public) |
| M4 step 3–4: run `docs/validation/mock-test-listing-rollback-20261215.sql` | return = original 9 columns; same definer/search_path/ACL; function body md5 `a8f9f3b0…` equals the body extracted from baseline `20260922000001_mock_tests.sql` |
| M4 step 5: PostgREST | `/rpc/list_student_mock_tests` present in OpenAPI after each step (`notify pgrst`); anon POST to the RPC denied (HTTP 401 in this run) |
| M4 step 6–7: reapply `20261214180000` | 15-column shape and ACL restored; body md5 `8f1a9c54…` identical to the first apply; PostgREST path present; anon denied |

**Not re-run here (historical evidence from the earlier run, unaffected by this repair):** unit 934/934, pgTAP 203/110/150/152, Playwright E1–E5, test-builder, test-draft-manage, EXPLAIN (364 ms / 200 tests).

**Limitations:** the rollback was rehearsed through psql + PostgREST schema introspection; an authenticated PostgREST call against the *old* shape was not made. Local only; no hosted DB, staging or production touched.
