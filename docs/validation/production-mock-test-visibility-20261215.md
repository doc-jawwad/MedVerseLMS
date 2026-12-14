# Production release sign-off — Mock Tests visibility — 2026-12-15

**Status:** PRODUCTION DEPLOYED / PENDING AUTHENTICATED OWNER SMOKE CHECK  
**Product issue:** [#43 — Mock Tests student visibility](https://github.com/doc-jawwad/MedVerseLMS/issues/43)  
**Merged PR:** [#44](https://github.com/doc-jawwad/MedVerseLMS/pull/44)

## Release identity

- Production app source base before release: `72994e89298cd7068776729e857e3031bad31945`.
- Feature branch: `work/mock-test-visibility-20261214` @ `470c85e541b9ab70b6aa22c08c701007d3f48721`.
- Isolated production release branch: `release/mock-test-visibility-20261215`.
- Merge / deployed application SHA: `b70649b2b60a4b1d27e61fa007d99a12a043e994`.
- Deployed release directory: `/opt/medverse/releases/20261214T212611Z-b70649b-mock-tests`.
- Next.js build ID: `wZgHDv7usknTWP26r-HM2`.
- Runtime: Next.js 16.3.5, Node.js 22.23.2.
- Service restart: 2026-12-15 02:30:38 PKT; service ready 02:30:40 PKT.

The release branch was created from the exact deployed application SHA. PR #42 and its head branch were not changed.

## Pre-migration backup

A scheduled encrypted production backup completed before the migration:

- Database: `medverse`.
- R2 object: `medverse/production/scheduled/20261214T210231Z.dump.enc`.
- Encrypted size: 65,598,576 bytes.
- Backup script recorded `upload verified`; R2 HEAD ContentLength matched the local encrypted dump size.
- The backup completed at 2026-12-15 02:03:11 PKT.

## Production database migration

Applied only:

`supabase/migrations/20261214180000_mock_test_listing_catalog_parity.sql`

- Pre-change migration head: `20261201120000`.
- Post-change migration head: `20261214180000`.
- Database: PostgreSQL 17.11, `medverse`.
- The migration replaces `public.list_student_mock_tests()` only. It performs no row-data DML.

Verified after application:

- Function returns the planned 15 columns, including source-year fields, schedule fields and `content_allowed`.
- `SECURITY DEFINER` = true; owner = `postgres`; `search_path=public`.
- EXECUTE: `authenticated` = true; `service_role` = true; `anon` = false.
- Migration ledger contains `20261214180000`.
- PostgREST logged schema cache reload at 02:24:19 PKT.
- Anonymous RPC call returned HTTP 401 / SQLSTATE 42501, permission denied.

No tests, attempts, scores, ranks, question snapshots, audiences or grants were rewritten by the migration.

## Application build and promotion

- Source cloned from `release/mock-test-visibility-20261215` at merge SHA `b70649b2b60a4b1d27e61fa007d99a12a043e994`.
- Existing verified production `node_modules` reused; package lock matched the deployed base.
- `npm run build` passed.
- Next.js optimized compilation passed (57 seconds).
- TypeScript build check passed (45 seconds).
- Route generation completed, including `/mock-test`, `/admin/mock-tests`, `/admin/tests` and `/admin/tests/new`.
- New client bundle contains the release SHA marker.
- `/opt/medverse/current` was switched atomically to the new release.
- Only `medverse-next` was restarted. PostgREST, PostgreSQL and Caddy were not restarted.

## Production smoke checks

| Check | Result |
|---|---|
| Local `http://127.0.0.1:3000/api/health` | HTTP 200 |
| Public `https://lms.medversepk.com/api/health` | HTTP 200 |
| Public `/mock-test` unauthenticated | HTTP 307 to login (expected) |
| Public `/admin/tests?type=mock` unauthenticated | HTTP 307 to login (expected) |
| Public `/admin/mock-tests` unauthenticated | HTTP 307 to login (expected) |
| `medverse-next` | active / running |
| Current release marker | `b70649b2b60a4b1d27e61fa007d99a12a043e994` |

## Existing local validation evidence

These are prior local/synthetic results, not re-run against production:

- Unit: 934/934.
- pgTAP 235: 34 assertions passed after P20 checksum repair.
- pgTAP 203, 110_resource_entitlement, 150_year_isolation, 152_paid_access_grants passed.
- Playwright E1–E5, `test-builder.spec.ts`, `test-draft-manage.spec.ts` passed.
- M4 forward → rollback → reapply rehearsal passed on a disposable local stack.

## Remaining owner verification

The public unauthenticated route redirects are expected, but a real authenticated student session was not available to this deployment operator. The owner should sign in as a student and confirm the Mock Tests page displays all eligible Block / departmental / Mixed groups and the correct scheduled/locked states. Admin should also confirm the Mock type creation flow.

No production student/attempt records were read for historical cleanup. R0–R3 remediation was not performed. No staging deployment or paid CI was used.

## Rollback

- Previous application release remains intact at `/opt/medverse/releases/20261202T091448Z-72994e8-r2`.
- App rollback: atomically restore `/opt/medverse/current` to that release and restart `medverse-next`.
- The old app can consume the new RPC's additional return columns. If the database function itself must be rolled back, first restore an old-compatible app and then use `docs/validation/mock-test-listing-rollback-20261215.sql`.
