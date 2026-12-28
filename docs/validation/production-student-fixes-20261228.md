# Student fixes production release, 2026-12-28

Production switched from b70649b to 21553218dadb431417449a22614a2a7d53207770 in /opt/medverse/releases/20261228-2155321-student. Build ID fesTyqLtMJdV7HJ7wEmVf. The previous release remains available for app rollback. The review change is independent of the app switch.

Migration 20261228090000_review_each_submission.sql replaced get_attempt_review and advanced the production ledger from 152 to 153 entries. The prior function body matched the versioned baseline and was saved on the host before the transaction. The migration preserved owner-only student access, submission state, paid review and timing gates. The anonymous PostgREST request returned 401. No exam data was rewritten.

- All 58 reattempt checks passed on staging in a rolled-back transaction with temporary table privileges scoped to the transaction. All 81 focused unit checks passed, with all six worker tests rerun after adding the cache version.
- Production compilation, TypeScript and route generation passed. The loopback candidate and promoted app passed health, login and worker checks. Public worker bytes matched the release. Next and PostgREST remained active after promotion.
- Authenticated production student opened a free PDF in Chrome with Promise.withResolvers removed from the page. The versioned worker returned 200 and the canvas rendered. Actual older hardware was not tested.
- Authenticated production admin previewed two spreadsheet rows in reverse file order with the expected answer and confirmed the new test default. No content was saved or published. The test student had an empty OSPE class and no result links. Live batch publishing, student navigation between stations and live submitted review remain unverified.
- Existing after_close and never settings remain in force. OSPE import uses the existing 20-image, 100 MiB draft batch with explicit publish confirmation.
