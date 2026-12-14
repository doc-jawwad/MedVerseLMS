# Plan + ADR — Mock Test student visibility (#43 / Master #11)

**Status:** PLAN COMPLETE / PENDING_CHATGPT_DESIGN_REVIEW. Nothing here is implemented or authorized for implementation.
**Source baseline:** `72994e89298cd7068776729e857e3031bad31945` (production, `release/r2-ospe-s360-20261201`). All findings below come from static reading of that tree.
**Plan branch:** `docs/mock-test-visibility-plan-20261214`. This branch is documentation only. PR #42 and the deployed branch are untouched.
**Data boundary:** no production DB access, no customer or attempt data read, no writes, no migrations applied, no paid CI.

---

## 0. Problem statement

Teachers publish several mock tests. Students see only one group ("Block 7") on `/mock-test`. The client expects every published mock test for the class to show.

There is no hard-coded Block 7 filter. The symptom comes from four defects that combine (§2). Static reading cannot tell which defect dropped which production test, because we read no data. §8 R0 gives the founder a read-only check in the admin UI to settle that.

---

## 1. Verified source facts (effective definitions at `72994e8`)

| # | Fact | Location |
|---|---|---|
| F1 | `/admin/mock-tests` redirects to `/admin/tests?type=mock`. | `src/app/(admin)/admin/mock-tests/page.tsx` |
| F2 | The filtered list's **Create test** button is a fixed `href="/admin/tests/new"`, so `type` is dropped. | `src/app/(admin)/admin/tests/page.tsx` (header buttons) |
| F3 | `/admin/tests/new` reads only `searchParams.year` and passes `initial={{ year_id }}`. Its class-picker `next` is the bare `/admin/tests/new`. | `src/app/(admin)/admin/tests/new/page.tsx` |
| F4 | `TestConfigForm` uses `useState(initial?.test_type ?? "formal")`. The type `Select` sits low on the form, below the schedule and marking fields. It is disabled whenever `testId` is set, even for drafts, and its helper text says "Test type is frozen after creation". | `src/app/(admin)/admin/tests/test-config-form.tsx` |
| F5 | `createTest()` spreads the client `TestConfig` into the insert without checking `test_type`. If `test_type` is absent, the DB default `'formal'` applies silently. | `src/lib/actions/tests.ts` |
| F6 | `tests.test_type text not null default 'formal' check (in ('formal','mock'))`. `protect_published_test` freezes `test_type` only when `old.status <> 'draft'`, so the DB allows changing the type while the test is a draft. | `20260922000001_mock_tests.sql` Parts A–B |
| F7 | `list_student_mock_tests()` is SECURITY DEFINER and its body is `tests JOIN subjects JOIN test_audiences JOIN enrollments(active, auth.uid()) LEFT JOIN test_questions`, filtered on `test_type='mock' AND status IN ('published','closed')`, grouped and ordered by `subjects.sort_order, created_at desc`. It never redefines anything later. | `20260922000001_mock_tests.sql` Part E |
| F8 | `validate_test()` (latest: `20261005010000`) passes the audience check on **either** a `test_audiences` row **or** an unrevoked `access_grants(grant_type='test')`. | `20261005010000_publish_test_validate_permission.sql` |
| F9 | Canonical catalog helper `can_view_test(id)` = `account_allows_lms()` AND status ∈ {published, closed} AND (year-audience with active enrollment OR `has_resource_grant('test', …)`). `can_access_test` = `can_view_test` AND `resource_content_allowed(...)` (account, restriction deny, grant allow, entitlement or subscription or plan). `20260922000004` Fix 4 restored this after `20260922000001` Part D regressed it. | `20260915034353_resource_entitlement.sql`, `20260922000004_fix_one_liners_grant.sql` |
| F10 | The student `/mock-test` page renders `SectionLock` unless `studentHasPaidLmsSections(getStudentHasLiveSubscription())`. It then groups rows by `subject_id`, uses `subject_name` as the header, and always links Start, Resume or Review to `/tests/[id]/attempt`. | `src/app/(student)/mock-test/page.tsx` |
| F11 | `subjects.product_key` (nullable; `block-1..12`, `medicine|surgery|gynecology|pediatrics`; unique per `(year_id, product_key)`) is the Block / Final-Year product identity. `NULL` means a departmental QB-taxonomy subject. The canonical order and labels are `BLOCK_PRODUCT_DEFS`. | `20260920073248_data_spine_prof_blocks_bin.sql`, `src/lib/academic-tree/product-structure.ts`, `docs/architecture.md` §2, §2c and "Major data-migration risk" |
| F12 | The admin create form offers **every** subject row of the year: departmental rows, Block rows and `— Mixed —` (NULL). | `test-config-form.tsx`, `new/page.tsx` |
| F13 | `return_to_draft_test` is allowed only when the test is published, `opens_at > now()` and it has zero attempts. `reuse_test_as_draft` is allowed when the test is published or closed and `closes_at ≤ now()`. It copies `test_type`, subject, config, entitlement, audiences and questions, but not grants, attempts, ranks or placements, and leaves the source unchanged. | `docs/test-rules.md`, `20261012090000_test_max_attempts.sql` |
| F14 | `start_attempt` checks `status <> 'published' or now() < opens_at or now() >= closes_at`. A NULL window yields NULL and does not raise, so year-round mocks can start. A closed test raises `test_window_closed`. | `20261012120000_start_attempt_resume_race.sql` |
| F15 | The student `/tests` catalog reads `tests` through RLS (`can_view_test`) with **no** `test_type` filter. Mock tests, and formal tests created by mistake, are both listed there. | `src/app/(student)/tests/page.tsx`, `docs/permissions.md` (tests row) |
| F16 | Canonical docs (`test-rules.md`, `permissions.md`, `database.md`, `access-eligibility-analytics.md`) **never mention** `test_type` or the Mock Tests catalog. Leaderboards are formal-only by `architecture.md` §4. | docs grep |
| F17 | Inserts are already forced to `status='draft'` (`tests_zz_guard_initial_status`, `20261127120000`). Publication is re-checked by `guard_test_status_transition`. | `20261127120000_frozen_exam_membership_concurrency.sql` |
| F18 | Existing coverage: pgTAP `supabase/tests/203_mock_tests.sql` (10 assertions; only the zero-row and anon cases for the list RPC); e2e `test-builder.spec.ts` and `test-draft-*.spec.ts`. No e2e test covers `/mock-test`. | `supabase/tests`, `tests/e2e` |

---

## 2. Root causes

| ID | Root cause | Effect on student list | Evidence |
|---|---|---|---|
| RC-1 | **Admin create flow loses `type=mock`** (F2, F3, F4, F5). A teacher who starts at Admin → Mock Tests → Create test gets a form preset to **Formal**. Nothing on the page says they came from Mock Tests, and the type control is below the fold. | The test is saved as `formal`, so it never appears on `/mock-test`. It does appear on `/tests` (F15), which is why it "exists" and yet is not "a mock". | Static. This is the **most likely main cause**, to be confirmed by R0. |
| RC-2 | **INNER JOIN `subjects`** (F7). | Mock tests with `subject_id IS NULL` ("— Mixed —") are dropped. | Static |
| RC-3 | **Publish validation and the listing disagree** (F7 vs F8 and F9). The listing needs a year audience. Publish also accepts grant-only. | Grant-only mock tests publish fine but are never listed. | Static |
| RC-4 | **The listing reimplements catalog membership** instead of calling `can_view_test`. | Besides RC-3, it ignores `account_allows_lms()`: a suspended or blocked account calling the RPC directly would get catalog rows, although the page gate hides them in the UI. `count(tq.id)` is computed through the audience × enrollment join. Today that is safe only because `enrollments_one_live` allows a single live enrollment per student, so it is a latent fan-out and not a current defect. | Static |
| RC-5 | **Grouping key is the raw `subject_id` and the label is the raw `subject_name`** (F10, F11). | Departmental rows and Block rows are mixed under arbitrary headers. Block identity (`product_key`) is ignored. Null subjects have no key at all. | Static |

RC-1 explains "teachers published many, students see one". RC-2 to RC-4 make the same symptom possible for correctly typed tests. All five are fixed together. Fixing only RC-1 leaves mixed and grant-only mocks invisible. Fixing only RC-2 to RC-4 leaves new mocks mis-typed.

---

## 3. Request / data flow (target)

```
Admin nav "Mock Tests" ─▶ /admin/mock-tests ─redirect─▶ /admin/tests?type=mock
   └─ "Create mock test" ─▶ /admin/tests/new?type=mock          (RC-1 fix: href carries type)
        ├─ requireAdminClass(next="/admin/tests/new?type=mock")  (class picker round-trip keeps type)
        └─ TestConfigForm initial.test_type = parseRequestedTestType("mock") → "mock"
             └─ createTest(config) ─ server: assertTestType(config.test_type) ─▶ INSERT tests(status draft, test_type)
Draft builder (questions, audience/grants, entitlement) ─▶ validate_test / publish_test (unchanged)
                                                               │ status published, frozen
Student /mock-test ─ SectionLock gate (unchanged) ─▶ rpc list_student_mock_tests()
   DB: tests WHERE test_type='mock' AND status IN (published,closed) AND can_view_test(id)
       LEFT JOIN subjects; question_count via scalar subquery; content_allowed = can_access_test(id)
   App: groupMockTests(rows) → Block/FY groups (BLOCK_PRODUCT_DEFS order) → departmental groups → "Mixed"
        Start / Resume / Review / Locked / Closed per row ─▶ /tests/[id]/attempt ─▶ start_attempt (unchanged authority)
```

Authority stays in Postgres. `can_view_test` decides what is listed, and `start_attempt` with `can_access_test` decides who can sit the test. The app only presents.

---

## 4. Design

### 4.1 Admin creation (MT-01, MT-02)

1. **`/admin/tests` header link.** If `typeFilter === "mock"`, link to `/admin/tests/new?type=mock` with the label "Create mock test". If `typeFilter === "formal"`, link to `?type=formal`. Otherwise use the bare `/admin/tests/new` (generic = Formal). The "Show all" link is unchanged.
2. **`/admin/tests/new`.** Read `searchParams.type` through a new pure helper, `parseRequestedTestType(raw): "formal" | "mock"`, in `src/lib/tests/test-type.ts`. It is an allowlist: anything other than `"mock"` returns `"formal"`. Pass `initial={{ year_id, test_type }}`. Set the heading to "Create mock test" or "Create test". Pass `next` to `requireAdminClass` **with** the query string, so the class-picker round trip keeps the type. Check that `AdminClassPicker` accepts a `next` that has a query string; if it strips it, fix it there.
3. **`TestConfigForm`.**
   - Move the Test type control to the top, next to Title.
   - Enable it for **any draft** (`!readOnly`), not just for new tests. The DB already allows this (F6), and §8 depends on it.
   - When the test is no longer a draft, the control stays disabled and reads "Test type is frozen after publish."
   - The default stays `initial?.test_type ?? "formal"`.
4. **`createTest()` server validation.** Before inserting, reject unless `config.test_type ∈ {"formal","mock"}` (`isTestType` from the same helper). Return a typed error. Never fall back to the DB default when the field is missing. **Defence in depth:** build the insert row from an explicit allowlist of `TestConfig` keys, reusing `TEST_CONFIG_UPDATE_KEYS`, instead of `...config`. `status` is already DB-guarded (F17), so this hardens the action and does not change behaviour.
5. **Admin list visibility.** Add a compact **Type** badge (Formal or Mock) per row in `/admin/tests`. Without it, a mis-typed test cannot be seen from the unfiltered list. R0 depends on this.
6. **Unchanged:** `updateTestConfig` already allowlists `test_type`, and the DB freeze trigger is unchanged. `/admin/mock-tests` is still a redirect. No new admin route.

### 4.2 Student listing RPC (MT-03 to MT-09)

There is one new migration, `supabase/migrations/2026121xxxxxxx_mock_test_listing_catalog_parity.sql`. It is read-only and has **no data changes**.

- The return shape gains columns, so the migration does `DROP FUNCTION public.list_student_mock_tests(); CREATE FUNCTION …` in one transaction, then re-applies `REVOKE … FROM public, anon` and `GRANT … TO authenticated, service_role`.
- It stays `LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public`.

```sql
returns table (
  test_id uuid, title text,
  subject_id uuid,          -- now nullable (Mixed)
  subject_name text,        -- nullable
  product_key text,         -- nullable (departmental / Mixed)
  subject_sort_order int,   -- nullable; departmental ordering
  test_year_number int,     -- for off-year grant labelling
  status text, opens_at timestamptz, closes_at timestamptz,
  duration_minutes int, question_count bigint,
  my_attempt_state text,
  content_allowed boolean   -- can_access_test(t.id): Start vs Locked (UX only)
)
...
  from public.tests t
  join public.years y on y.id = t.year_id
  left join public.subjects s on s.id = t.subject_id
  where t.test_type = 'mock'
    and t.status in ('published', 'closed')
    and public.can_view_test(t.id)          -- the canonical catalog contract, nothing re-derived here
  order by t.created_at desc
```

- `question_count` comes from a scalar subquery (`select count(*) from test_questions where test_id = t.id`) rather than a join, so the count no longer depends on the join (RC-4, latent).
- `my_attempt_state` keeps the existing subquery: the latest non-invalidated attempt.
- Group ordering is presentation and lives in the app (§4.3). The SQL `order by` only fixes order within a group.
- **Why `can_view_test` and not inline joins.** It is the documented catalog contract (`permissions.md` §"Catalog", `access-eligibility-analytics.md` precedence rule 1). It brings `account_allows_lms()`, year audience with active enrollment, and live allow-grant into the listing all at once. Any future change to it applies here automatically. Draft, archived and invalidated tests are excluded twice: by the `status` predicate and inside `can_view_test`.
- **Performance.** There is one `can_view_test` call per published or closed mock test across the tenant (tens of rows). `tests_type_year_status_idx` (`20260922000001` Part A) supports the pre-filter. The acceptance step is an `EXPLAIN (ANALYZE)` on a synthetic fixture of ≥ 200 mock tests. If it is slow, add a set-based pre-filter that mirrors the audience-or-grant predicate *in addition to* `can_view_test`, never instead of it.
- `content_allowed` is **UX only**. `start_attempt` still checks `can_access_test`, the session and the window itself (F14). Restrictions, entitlement and plan gates stay where they are (MT-09).

### 4.3 Grouping semantics (MT-05, MT-11)

A new pure helper, `groupMockTests(rows)` in `src/lib/tests/mock-test-groups.ts`, is unit-testable and has no I/O.

| Row | Group key | Label | Group order |
|---|---|---|---|
| `product_key` set (Block or Final-Year) | `pk:<product_key>` | `findBlockProduct(key).name` (e.g., "Block 7", "Medicine") | Index in `BLOCK_PRODUCT_DEFS` (first tier) |
| `subject_id` set, `product_key` NULL (departmental row) | `subj:<subject_id>` | `subject_name` | Second tier, by `subject_sort_order` nulls last, then name |
| `subject_id` NULL | `mixed` | **"Mixed"**, matching the admin's "— Mixed —" | Last |

- If `test_year_number` ≠ the student's current enrolled year (only possible through an off-year allow-grant), append " (Year N)" to the label so same-named departmental groups from two years stay apart. The key already separates them.
- Inside a group, rows keep the RPC order (`created_at desc`). This is the existing behaviour.
- This **does not** remap departmental subjects to Blocks, rename `subjects`, or add a table (architecture §2 migration risk). The identity is the existing `product_key`, with the existing row as the fallback.
- It does not touch the `/tests` or Dashboard grouping and ordering work (#10, #31, #34): `group-incoming-open-tests.ts` and `student-test-state.ts` are not modified.

### 4.4 Student page

- **Keep the `SectionLock` gate exactly as it is** (F10). Grant-only, unsubscribed students keep reaching their granted test through `/tests`, as today (FD-2).
- Render the groups from `groupMockTests`. The per-row action is:
  - `in_progress` → Resume
  - `submitted` → Review
  - `status='closed'` with no attempt → disabled "Closed"
  - `!content_allowed` → "Locked" badge, no Start link
  - otherwise → Start
- These labels are UX only, because `start_attempt` stays authoritative.
- Old-app / new-RPC compatibility: an app that predates the change and calls the new RPC ignores the extra columns. A NULL `subject_id` groups under the key `null` with an empty header: degraded, but nothing is lost. New-app / old-RPC: missing columns are tolerated (`content_allowed ?? true`, `product_key ?? null`). Either deploy order is safe.

### 4.5 Database and authorization implications

- No table, column, constraint, RLS, grant-table or trigger change.
- One RPC is redefined. It stays SECURITY DEFINER with a pinned `search_path`. EXECUTE stays authenticated and service_role only; anon stays denied (203 #9 keeps passing).
- The listing becomes **narrower** for inactive accounts (account check added) and **wider** only where `can_view_test` already authorizes: grant-only and Mixed. It never lists anything `/tests` (RLS `tests_student_select`, same `can_view_test`) does not already list to the same caller. **This is the key safety argument: the change adds no new data exposure.**
- Write paths are untouched: publish, attempt, scoring and ranking. Leaderboards stay formal-only.

---

## 5. Canonical doc changes (doc first; approval gate D-DOC)

This is an AGENTS.md rule: the doc changes before the code. The implementation PR's first commit, after this plan is accepted:

1. **`docs/test-rules.md`** — new subsection, "Test type (formal / mock)". It covers:
   - `test_type` is chosen at creation, is editable **only while `draft`**, and is frozen after publish.
   - A mock schedule window is optional; a NULL window means it runs year-round.
   - The lifecycle, publish checklist and return-to-draft / reuse rules are the same for both types.
   - The **Mock Tests catalog** = `can_view_test` ∩ `test_type='mock'` ∩ status ∈ {published, closed}.
   - Grouping is presentation only: `product_key` → departmental subject → Mixed.
   - Mock tests still appear on `/tests`.
2. **`docs/permissions.md`** — RPC list entry for `list_student_mock_tests()`: SECURITY DEFINER; catalog via `can_view_test`; `content_allowed` via `can_access_test` is a UX hint only; the page keeps its live-subscription `SectionLock`.
3. **`docs/database.md`** — one line under the tests helpers, pointing to the above.

No new attempt states, transitions, grace periods or access rules are introduced. The listing is brought into line with rules the docs already state.

---

## 6. Acceptance criteria

| ID | Criterion | Verified by |
|---|---|---|
| MT-01 | Admin → Mock Tests → Create opens the form with **Mock** selected and the heading "Create mock test". The type survives the class-picker round trip, and the created row has `test_type='mock'`. | U1, U2, E1, E3 |
| MT-02 | `/admin/tests` → Create (unfiltered or `type=formal`) defaults to **Formal**. Junk `?type=` values map to Formal. A `createTest` call with a missing or invalid `test_type` is rejected. | U1, U3, E2 |
| MT-03 | Every published mock test whose `test_audiences` year matches the student's active enrollment is listed. That covers ≥ 2 Blocks, a departmental subject and Mixed. | P1–P4, E1 |
| MT-04 | A grant-only mock test (no audience, unrevoked grant) is listed for the grantee only. A revoked grant is not listed. Other students do not see it. | P5–P7 |
| MT-05 | A null-subject mock test is listed under "Mixed", last. | P4, U4, E1 |
| MT-06 | Formal, draft, archived and invalidated tests are never listed. | P8–P11 |
| MT-07 | A closed mock test stays listed, as `can_view_test` already does. It shows Review if the student has a submitted attempt, otherwise a disabled "Closed". `start_attempt` still refuses it. | P12, U5 |
| MT-08 | A wrong-year student, an inactive enrollment, a non-active account and anon get no rows, or an error for anon. | P13–P16 |
| MT-09 | The page `SectionLock` is unchanged for unsubscribed students. A restriction, or a plan the student lacks, gives `content_allowed=false`: listed as Locked, and `start_attempt` refuses. A grant overrides entitlement exactly as in `resource_content_allowed`. | P17–P19, E4 |
| MT-10 | Calling the RPC changes nothing: `test_attempts`, scores, ranks, `test_questions.question_version_id`, `test_audiences` and `access_grants` checksums are equal before and after. The migration contains no DML. | P20, M1 |
| MT-11 | Groups appear in `BLOCK_PRODUCT_DEFS` order, then departmental groups, then Mixed. Labels come from `product_key` and not from department names. Off-year grant groups carry "(Year N)". | U4, E1 |
| MT-12 | One authenticated synthetic browser journey covers create (mock default) → build → publish → student sees all intended groups. | E1 |

---

## 7. Test matrix (synthetic only; local Supabase CLI and disposable DB; no paid CI)

### 7.1 Unit (vitest, `tests/unit/`)

- **U1** `parseRequestedTestType`: `"mock"` → mock; `undefined`, `""`, `"formal"`, `"MOCK"`, `"x"` and arrays → formal.
- **U2** Admin create `href` builder: `?type=mock` round trip, and `next` keeps the query.
- **U3** `createTest` insert-row allowlist and `isTestType` rejection, through the pure picker. The action is not imported, matching the `test-config-update.ts` pattern.
- **U4** `groupMockTests`: Block ordering (block-8 row given before block-7 → block-7 group first); Final-Year keys; departmental fallback sorted by `sort_order`; null → Mixed last; two departmental subjects with the same name in different years stay separate and are labelled; stable order inside a group.
- **U5** Row action derivation: in_progress, submitted, closed, locked and open.

### 7.2 Database (pgTAP)

New file: `supabase/tests/235_mock_test_student_listing.sql`. `203_mock_tests.sql` stays as is; its #5 and #9 still hold.

**Fixtures:**
- Years Y2 and Y3, using the existing `test_helpers.make_curriculum` and `make_student` / `make_admin`.
- In Y3: subjects `block-7`, `block-8`, and a departmental row "Pathology" (`product_key` NULL). In Y2: `block-4`.
- Students:

| Student | Setup |
|---|---|
| S1 | Y3, active enrollment, active account |
| S2 | Y2, active |
| S3 | Y3, `account_status` not active |
| S4 | Y3, enrollment inactive |
| S5 | Y3, active, with a restriction on test A |
| S6 | Y2, active, holding a grant on test E |

- Mock tests: the admin creates each as a draft and publishes through `publish_test`. Statuses are set through the sanctioned RPCs (close-now, archive, kill switch) or, where those require it, the established helper pattern.

| Test | Setup |
|---|---|
| A | mock, block-7, Y3 audience, published |
| B | mock, block-8, Y3 audience |
| C | mock, Pathology, Y3 audience |
| D | mock, NULL subject, Y3 audience |
| E | mock, block-7, **no audience**, grant to S6 |
| F | mock, grant to S1, then revoked; no audience |
| G | **formal**, block-7, Y3 audience, published |
| H | mock, draft |
| I | mock, archived |
| J | mock, invalidated |
| K | mock, closed (close-now) |
| L | mock, block-4, Y2 audience |
| M | mock, block-9, audiences for **both** Y2 and Y3 (`unique(test_id, year_id)` allows this), 7 questions; used for the count and multi-audience check |

**Assertions (P#):**
- P1–P4: S1 sees A, B, C, D with correct `product_key` / NULLs.
- P5: S6 sees E.
- P6: S1 does not see E.
- P7: nobody sees F.
- P8–P11: G, H, I, J are absent for S1.
- P12: K is present with `status='closed'`, and `start_attempt(K)` raises `test_window_closed`.
- P13: S2 sees L but not A–D.
- P14: S4 gets 0 rows.
- P15: S3 gets 0 rows.
- P16: anon throws.
- P17: S5 sees A with `content_allowed=false`.
- P18: a plan-entitled test with no matching plan gives `content_allowed=false`.
- P19: a grant overrides it to true.
- P20: checksums over the attempts, answers, audiences, grants and frozen-version columns are equal before and after a series of RPC calls.
- M: S1 and S2 each see M once, with `question_count = 7`.
- `has_function_privilege` checks: anon false, authenticated true.

Also run the existing **203**, **110_resource_entitlement**, **150_year_isolation** and **152_paid_access_grants** (regression on the helpers we call). The other unrelated suites are not re-run.

### 7.3 Browser e2e (Playwright, local, synthetic accounts)

New file: `tests/e2e/mock-test-visibility.spec.ts`.
- **E1** Admin: Mock Tests → Create → assert Mock is selected → build three tests (Block 7, Block 8, Mixed) through the existing builder helpers → audience Y3 → publish. Student S1 (with a synthetic live subscription) opens `/mock-test` and sees the groups "Block 7", "Block 8" and "Mixed" in that order, each with its test.
- **E2** Admin: Tests (unfiltered) → Create → Formal is selected.
- **E3** Admin with no class selected: `/admin/tests/new?type=mock` → class picker → back on the form with Mock still selected.
- **E4** An unsubscribed student sees `SectionLock` on `/mock-test`; this is a regression check.

The existing `test-builder.spec.ts` and `test-draft-manage.spec.ts` are re-run only because the form changed.

### 7.4 Migration checks

- **M1** Static: the migration file contains no `insert|update|delete|truncate|alter table`.
- **M2** Apply it to a clean local DB, then run the full migration chain once. This is the only full-chain run.
- **M3** An `EXPLAIN` on 200 synthetic mock tests.
- **M4** Rollback rehearsal (§11).

---

## 8. Historical published tests — safe remediation (requires FD-1)

**Invariant:** no SQL backfill, no `UPDATE tests SET test_type`, and no edits to frozen snapshots, audiences, grants, attempts, scores or ranks. Every step below is an **admin product action** through existing audited RPCs, and runs only after the founder authorizes it (FD-1). The engineering agents do not run these steps.

- **R0 — Read-only diagnosis (founder or admin, in the UI, after §4.1 ships the Type badge).** For each class, open `/admin/tests?type=formal` and `?type=mock` and list the tests that were meant to be Mock. If the Subject column shows "—" on a mock test, it is Mixed, and §4.2 already fixes it without any data action. A grant-only mock with no audience is also fixed by §4.2. Only **mis-typed** tests (RC-1) need R1 or R2.
- **R1 — Mis-typed, published, `opens_at` still in the future, zero attempts.** `return_to_draft_test` (existing, audited `test_returned_to_draft`) → change Type to Mock (newly enabled for drafts, §4.1.3) → `publish_test` (re-freezes the current versions; no attempts existed). Nothing historical is lost.
- **R2 — Mis-typed, window closed (`closes_at ≤ now()`), with or without attempts.** `reuse_test_as_draft` (existing, audited `test_reused_as_draft`) → a new draft copy with audiences and questions → set Type to Mock, drop " (copy)" from the title if wanted, and clear or keep the window → publish. **The original formal test, its attempts, results, ranks and frozen snapshot stay exactly as they are**, still listed under `/tests` → Previous. Grants are not copied (F13): for grant-only sources the admin re-grants on the copy.
- **R3 — Mis-typed and currently open.** Leave it as is. Students can already take it from `/tests` and the Dashboard. After it closes, apply R2 if a mock copy is wanted. Do not use close-now for remediation unless the founder decides otherwise (FD-1c), because it would cut short a live sitting.
- **Never:** flip the type of a published row, or merge attempts across the original and the copy. A student's mock-copy attempt is a new attempt on a new test, and it is not added to formal ranks.

---

## 9. Implementation order (single Sonnet wave, after acceptance and D-DOC approval)

1. Doc-first commit (§5).
2. Pure helpers: `test-type.ts` and `mock-test-groups.ts`, with U1–U5.
3. Admin creation: list link, new page, form, `createTest` validation and allowlist, and the Type badge.
4. Migration (§4.2) and pgTAP 235, plus the regression set in §7.2.
5. Student page on the new RPC fields.
6. E2E E1–E4, plus the two touched builder specs.
7. Local validation record in `docs/validation/` (append-only), then a draft PR. **STOP** for independent implementation review.

Staging and production promotion, and any R1–R3 data actions, each need separate founder authorization. The `docs/validation/` sign-offs do not authorize deployment.

---

## 10. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Wider listing exposes something new | It cannot: the same `can_view_test` as `/tests` RLS (§4.5). P6, P7 and P13–P16 prove the negatives. |
| `DROP FUNCTION` window while the migration applies | Single transaction. The page shows its existing error banner if the call races. Grants are re-applied in the same migration. |
| Per-row `can_view_test` cost | Small tenant-wide mock set and an indexed pre-filter. M3 is the gate, with a fallback pre-filter in §4.2. |
| Enabling type edit on drafts lets admins flip mock↔formal before publish | Intended. Formal still needs a window at publish (`validate_test`). Frozen after publish (DB trigger). |
| Admin confusion between departmental and Block subjects on the form | Out of scope (no Subjects-to-Blocks change). Student grouping uses `product_key` correctly either way. |
| Mock copies (R2) double-count in analytics | Copies are separate tests. Mock tests are already outside formal leaderboards (architecture §4). Analytics treatment of mock is unchanged. |

---

## 11. Rollback / compatibility

- **App:** revert the PR. The DB stays compatible (§4.4).
- **DB:** a forward-fix migration that re-creates the `20260922000001` Part E definition verbatim, with its grants. It is pre-written as `docs/validation/mock-test-listing-rollback-<date>.sql`, following the existing `mcq-bank-subject-gate-rollback-20261123.sql` convention. No data to restore, because the migration has no DML.
- The R1 and R2 admin actions are not reversible by rollback, but they never destroy anything. A copy can be archived. A returned-to-draft test is re-published.

---

## 12. ADR-MT-01 — Mock Tests catalog uses the canonical catalog helper

- **Context.** `list_student_mock_tests` re-derived catalog membership with inner joins. It diverged from `validate_test`, `can_view_test` and the documented catalog rule, and it ignored account status and null subjects. Separately, the admin create flow did not carry the intended type.
- **Decision.**
  1. The Mock Tests list is defined as `can_view_test(t.id) ∧ test_type='mock' ∧ status ∈ {published, closed}`, with a LEFT JOIN to subjects.
  2. Grouping is a presentation rule over the existing `subjects.product_key` (Block / Final-Year), then the departmental subject, then "Mixed".
  3. `test_type` is carried by the create URL, validated server-side, editable only in draft, and frozen after publish.
  4. Historical mis-typed tests are remediated only through existing audited lifecycle RPCs (return-to-draft or reuse-as-draft), never by rewriting published rows.
- **Alternatives rejected.**
  - (a) Patch the joins inline (LEFT JOIN plus an inline grant clause). This keeps a second copy of the catalog law that can drift again; RC-4 is the proof.
  - (b) Make the subject required for mock tests. Mixed is a legitimate admin choice already offered, and historical null-subject tests are frozen and could never become visible.
  - (c) Map departmental subjects to Blocks for grouping. That is forbidden here (architecture §2 migration risk).
  - (d) A mutable "also list in Mock Tests" overlay flag on formal tests. A formal test would show on a page that promises practice semantics, it adds new schema, and it blurs ranking semantics. It could be revisited only if FD-1 rejects R2 copies.
  - (e) A SQL backfill of `test_type`. It violates the frozen-config rule and rewrites history.
  - (f) Let a grant open the Mock Tests `SectionLock`. That is a product change (FD-2) and is not needed for correctness.
- **Consequences.** The listing is exactly as wide as `/tests` for mock tests. One function now owns catalog membership. A small UI change makes type visible and editable in draft. There is no schema change.

---

## 13. Founder decisions

| ID | Decision | Blocking? | Recommended default |
|---|---|---|---|
| **FD-1** | (a) Authorize the admin team to run R0, then R1 or R2, in **production** for named mis-typed tests after the fix ships. (b) Confirm that R2 copies are acceptable: a new Mock test alongside the untouched original Formal test and its results. (c) Confirm that close-now is **not** used to accelerate remediation of currently open tests. | Blocks remediation only, **not** the code fix. | (a) yes, per named test list from R0; (b) yes; (c) not used. |
| **FD-2** | Should an **unsubscribed** student holding a live grant to a mock test see `/mock-test`? Today `SectionLock` blocks the page, and the test is still reachable via `/tests`. | Non-blocking. | Keep the gate (no change). |
| **FD-3** | Label for null-subject mock tests. | Non-blocking. | "Mixed", matching the admin form. |
| D-DOC | Approve the §5 canonical doc additions (doc-first rule). | Blocks implementation. | Approve with this plan. |

Grant-only listing (MT-04) is **not** treated as an open decision. `permissions.md` and `access-eligibility-analytics.md` already define catalog membership as "current year/audience **or** live allow-grant", and `validate_test` already publishes grant-only tests. The listing is brought into line with that rule.

---

## 14. Out of scope

- Subjects-to-Blocks migration.
- `/tests` and Dashboard grouping and ordering (#10, #31, #34).
- Leaderboard and analytics semantics for mock tests.
- PR #42.
- Any staging or production action.
- Paid CI.
