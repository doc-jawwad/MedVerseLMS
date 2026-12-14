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

M4 rollback rehearsal (§11) was **not** run; the rollback SQL is not yet recorded.
Lint: no new errors in touched files (pre-existing react-hooks errors remain in untouched admin files). `tsc` shows only the pre-existing `LayoutProps` error in `src/app/layout.tsx`.
