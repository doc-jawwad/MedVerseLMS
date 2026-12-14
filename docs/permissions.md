# Permissions, Sessions & RLS (canonical)

Four independent concepts. Do not collapse them:

| Concept | Where it lives | What it controls |
|---|---|---|
| **Account status** | `profiles.account_status` | Whether the person may sign in and enter the LMS at all |
| **Class enrollment** | `enrollments` | Assigned MBBS year (one live class). Not payment. Not LMS approval. |
| **Subscription** | `subscriptions` (+ applications) | Paid/complimentary time-bounded plan. Not the class year. |
| **Resource entitlement** | resource policy + grants + restrictions | Whether a visible catalog item can be **used** (start test, open file, practice) |

Email verification does **not** require admin approval. After verification, an **active** student enters the LMS immediately. Free students use Dashboard (incoming tests + Top 3 leaderboard card), Tests (history), **Resources** (same academic tree; only Admin-unlocked / free / granted nodes open), Contact Us, Career Counselling, and Get iMD & StepWise MD. The **full library** remains a separate subscribed surface over the **same** educational rows (no duplicate free copies). Paid resources stay locked until entitled. Pearl Points is not assumed free or paid — each row’s entitlement columns decide. Student shell/Academic chrome is **enrolled-class only**; student Block chrome omits Notes and nests OSPE Practice under OSPE — see [architecture.md](architecture.md) §2b/§2d/§3.

Do **not** infer historical test eligibility or academic history from current subscription. Lifetime analytics, missed vs not-eligible, and leaderboard population: [access-eligibility-analytics.md](access-eligibility-analytics.md). Class model, Blocks, Resources label, class lock, and limited-admin assigned classes: [architecture.md](architecture.md) “Product structure freeze”.

`/pending` is kept as a route for backward compatibility. It is **not** the registration-approval gate. It may send blocked accounts (`restricted` / `suspended` / `deactivated` / `revoked`) to a clear blocked notice.

## Roles

- **student** — default for every signup. May enter the LMS only when `account_status = 'active'`. Sees catalog for their assigned class; uses a resource only if entitled.
- **admin** — `profiles.role = 'admin'`. May enter `/admin`. **Does not** imply every mutation. Authorization is **permission-based** (below). Promoted only via Main Admin (or the one-time first-Main-Admin bootstrap); never self-service.

Role lives in `profiles.role`; users cannot change their own role (trigger-enforced). Students cannot change `account_status`, `is_main_admin`, or permission rows.

### Main Admin vs other admins

- **Main Admin** (`profiles.is_main_admin`): all permissions **and** all classes. The first migration sets every existing `role = 'admin'` row to Main Admin.
- **First Main Admin bootstrap:** `bootstrap_first_main_admin()` promotes the **caller** to Main Admin only when **no** `is_main_admin` row exists. Used by `scripts/create-dev-account.mjs --admin` on VPS staging/local where opaque `sb_secret_*` is not a PostgREST JWT. Additional admins still go through `set_admin_role` (Main Admin / `manage_admins`). The RPC does not accept `sb_secret_*` as a Bearer and does not grant PostgREST `service_role`.
- Other admins receive **granular** `admin_permissions` rows. They do not inherit full privilege.
- **Assigned-class scope (SPEC FREEZE):** limited admins additionally require a **separate** assigned-class relationship (admin ↔ `years`). Existing permission codes remain separate. **Main Admin** sees all classes without assignment rows. Limited Admin requires **both** an assigned class **and** the relevant permission code for that action. UI year cookies/selectors are not authorization.
- Presets (Main Admin, Academic/MCQ, Operations, Custom) are **UI convenience only**. The database authorizes `has_permission(code)` (and, once migrated, assigned-class checks), not the preset name.
- The **last** Main Admin cannot be removed or demoted.
- The **last active** Main Admin cannot be blocked (`restricted` / `suspended` / `deactivated` / `revoked`). That would lock the academy out of Main Admin recovery. Other admins may be disabled with `set_account_status`; targeting `role = 'admin'` also requires `manage_admins`.

## Account status

`profiles.account_status text check in ('active','restricted','suspended','deactivated','revoked')`, default `'active'` at `ensure_profile()`.

| Status | Sign in / enter LMS | Notes |
|---|---|---|
| `active` | Yes | Default after email verification |
| `restricted` | **No** | Fully blocked until an authorized admin restores. Distinct from **resource-level** deny. |
| `suspended` | **No** | Temporary hold |
| `deactivated` | **No** | Longer-term offboarding |
| `revoked` | **No** | Permanent bar; **Main Admin may restore** to `active` |

**Restricted (account) vs restricted (resource):** account `restricted` blocks the entire LMS (clear blocked notice, e.g. `/pending`). A **resource restriction** (`access_restrictions`) applies to an otherwise **active** student and denies that item only.

Restore is the transition back to `active` (from restricted, suspended, deactivated, or revoked). It is not a stored status.

**Kick** remains Layer 1 (replace/clear `active_session_id`, Auth `signOut` others). Blocking transitions must also kick the portal session.

`is_active_session()` for **portal** use requires `account_status = 'active'` (plus the JWT/`active_session_id` match). Exam continuation after a blocking status change is **not** implicit — see [exam-state-machine.md](exam-state-machine.md) “Account-status change during an in-progress attempt”.

## Identity on VPS vs Cloud Auth

Production Auth is **Supabase Cloud**; application rows are **VPS PostgreSQL** ([architecture.md](architecture.md)).

- `profiles.id` is the Auth user UUID (`JWT sub`). On the VPS it is **not** a foreign key to `auth.users` (that table is not on the VPS).
- RLS and SECURITY DEFINER helpers keep using `(select auth.uid())` and `auth.jwt() ->> 'session_id'`. Those read PostgREST JWT GUCs after PostgREST verifies the Cloud-issued access token. They do not query Cloud `auth.users`.
- Idempotent `ensure_profile()` creates `profiles` (`account_status` default `active`), copies `full_name` / `college_name` from JWT `user_metadata` into `profiles` (heals blank college without overwriting an edited value), and creates an **active** class enrollment from JWT `user_metadata.year_id` when that year exists and the student has **never** had any `enrollments` row (true first provision/signup only). Losing or ending an enrollment must not let the student pick another year via editable `user_metadata` alone. Later year changes follow SPEC FREEZE class-lock rules (free self-serve vs pending/active subscription lock; subscribed changes remain admin-mediated via `manage_year_changes` / year-change requests). Call it after signup (when a session exists) / verify / signIn, before `register_session()`. It never writes `role`, `account_status` (on update), or `is_main_admin`. `handle_new_user()` on `auth.users` remains in migrations for managed-Supabase portability; it will not fire across the Auth/DB split.
- Deleting a user in Cloud Auth does **not** cascade to VPS `profiles` / attempts. Exact user-delete semantics are **pending approval** ([deployment.md](deployment.md)).

## Session policy — two explicit layers

### Layer 1 — Portal session
One account = **one active authenticated session**. On login:
1. `register_session()` RPC sets `profiles.active_session_id` = the new JWT's `session_id` claim; sets `last_login_at`.
2. Client calls `supabase.auth.signOut({ scope: 'others' })`.

`src/proxy.ts` refreshes the Auth cookie and does optimistic redirects only. **Authoritative** Layer-1 check is `requireUser()` (and exam RPCs via `is_active_session()`): JWT `session_id` vs `profiles.active_session_id`. Mismatch without the exam exemption → local signOut → `/login?reason=kicked`. This is per request (`cache()` within one Server Component render), not a timed cache.

A non-`active` account status must not enter student or admin shells (dashboard, catalog, payments, year-change, etc.). UX may use `/pending` as the blocked-account destination (compatibility). That is not enrollment approval. The only LMS UI exception is the live exam player path (`/tests/[id]/attempt`) when `owns_live_attempt_session()` is true for the same device/session — Layer 2 RPCs remain authoritative for resume/save/submit. `requireUser()` must not reuse the live-attempt exemption for other student shell routes.

### Layer 1 companion — session watch (polling)

VPS production **does not run Supabase Realtime**. The client companion to Layer 1 (`SessionWatch`) **MUST** poll (for example `current_session_id` / `owns_live_attempt_session` / `profiles.active_session_id`), not `postgres_changes`. Polling interval is a UX choice; it must not be treated as the security boundary — RPCs still enforce `is_active_session()`.

`SessionWatch` polls the caller-only replacement decision from `current_session_id(p_require_token_session: true)` (15s, plus on tab visible). It must not subscribe to `postgres_changes`. Polling is not the security boundary — RPCs still enforce `is_active_session()`.

### Layer 2 — Exam session (strictest, independent)
An `in_progress` attempt is bound to the `device_id` (and `session_id`) that started it. Exam RPCs (`start_attempt` resume / `save_answer` / `submit_attempt`) verify `device_id` and reject any other device with `attempt_locked_other_device`.

### Interaction rule (protects the innocent student)
While a student has an `in_progress` attempt, **a new portal login does NOT evict the exam session**:
- `is_active_session()` returns true for a session that owns a live attempt, even if `active_session_id` has moved on.
- `requireUser()` applies the same Layer-1 kick exemption via `owns_live_attempt_session()` (session mismatch only).
- The *new* login may browse the portal but is refused entry to the attempt ("exam in progress on another device").
- When the attempt reaches a terminal state, the exemption ends and normal Layer-1 eviction applies.

This login-kick exemption is **unchanged**. It is not the same as an admin changing `account_status` mid-exam; that path requires an **explicit attempt disposition** ([exam-state-machine.md](exam-state-machine.md)). A blocked account must not enter the LMS shell via the live-attempt RPC; only the exam player path may continue.

## Admin permissions

`is_admin()` is `profiles.role = 'admin'` **and** `account_status = 'active'` (definer; avoids RLS recursion). Blocked statuses (`restricted` / `suspended` / `deactivated` / `revoked`) are not admin for RLS/RPC purposes. It gates **entry to the admin surface**, not sensitive student/ops reads, not content-bank answer-key SELECT, not material Drive URLs, and not every write.

Sensitive admin **SELECT** (student PII, enrollments, subscriptions/applications/payment settings, attempts/answers/practice rows, year-change requests, notifications, audit logs, admin permission rows) requires `has_permission(code)` for the matching job — not merely `is_admin()`. Main Admin still short-circuits every code. UI hiding is UX only; PostgREST RLS and permissioned DEFINER RPCs are the boundary.

Mutations of consequence go through SECURITY DEFINER RPCs that call `has_permission(code)` (Main Admin ⇒ all codes).

Permission codes (seeded catalog; RPCs check these names):

- `manage_admins` — create/remove admins, grant/revoke permissions (not the last Main Admin)
- `manage_system_settings` — including payment instructions
- `view_students`
- `manage_students` — profile fields that admins may edit (not self-serve role)
- `activate_students` — restore to `active`
- `restrict_students` — set restricted / suspended / deactivated / revoked (and kick)
- `manage_subscriptions` — activate, deactivate, extend, shorten, assign plan/dates
- `review_subscription_applications` — approve/reject, view amount and screenshot
- `manage_payment_settings`
- `grant_resource_access` — grants and resource-level restrictions
- `manage_year_changes` — approve/reject class-change requests; `promote_student`
- `edit_questions` — Question Bank mutations; Academic MCQ Bank folders/subfolders/questions; also may insert/update materials in `library_type = mcq_bank` shadow folders and allocate/discard study-content keys for those folders via `allocate_study_object_key(folder_id)` / `can_admin_manage_mcq_bank_material_folder` (does **not** grant general `manage_materials`)
- `import_questions` — Question Bank CSV (canonical MCQ Bank target is a **subfolder** via `p_mcq_bank_subfolder_id`); also satisfied for day-practice CSV attach when the caller has `edit_questions` or `manage_materials` (`can_admin_import_questions()` / `import_question_batch`). Duplicate stems are skipped (not overwritten) but their existing `question_id`s are returned so Prof. Session day attach still works.
- `publish_tests`
- `manage_materials` — materials, pearls, one-liners, OSPE, Prof. Session (including day CSV import via the shared question import path above); `allocate_study_object_key()` with null folder remains this permission only
- `manage_curriculum` — INSERT/UPDATE on years/subjects/books/chapters/topics; empty-node DELETE via `admin_delete_curriculum_node` (refuses non-empty parents, nodes with questions incl. Bin, product subjects, and subjects with linked content). Admin SELECT of the tree remains `is_admin()` so question/test builders can resolve parents
- `view_analytics`

An Academic/MCQ preset that has only question/test/materials/analytics codes **must fail** student, subscription, and year-change RPCs, must **not** have PostgREST `UPDATE`/`INSERT`/`DELETE` on those tables, and must **not** blanket-`SELECT` student profiles, subscriptions, applications, payment settings, year-change requests, audit logs, or other students’ notifications via PostgREST. Analytics DEFINER RPCs (`admin_platform_summary`, `test_summary`, `question_difficulty_report`, and admin access to `test_leaderboard` / `get_attempt_review`) remain gated by `view_analytics` (and/or `view_students` where names/review are needed).

Creating admins: server-side Auth Admin `createUser` (Cloud) plus a DB RPC that sets `role = 'admin'` and permission rows. Service role stays server-only.

Admin-management primitives (authorization in Postgres; admin UI is separate):

- `grant_admin_permission(admin_id, code)` / `revoke_admin_permission(admin_id, code)` — `manage_admins`; audit-logged
- `set_admin_role(user_id, is_admin)` — promote to `role=admin` with `is_main_admin=false` and no extra codes, or demote to student (clears permission rows). Cannot demote the last Main Admin.
- `set_main_admin(user_id, is_main)` — **caller must already be Main Admin** (and therefore passes `manage_admins` via short-circuit). Target must already be `role=admin`. A custom admin with only `manage_admins` **cannot** grant or revoke Main Admin.
- **`is_main_admin` column protection:** `protect_profile_gated_columns` allows flipping `profiles.is_main_admin` only when (a) the bootstrap GUC is set by `bootstrap_first_main_admin`, (b) `auth.uid()` is null (service/runner), or (c) the caller **is already Main Admin**. `manage_admins` alone is **not** enough — closes direct PostgREST `UPDATE profiles` escalation. `set_admin_role` demoting a Main Admin likewise requires the caller to be Main Admin (RPC + trigger).
- `grant_access` / `revoke_access` / `restrict_access` / `unrestrict_access` / `set_resource_entitlement` — `grant_resource_access` (replaces direct `access_grants` / `access_restrictions` / entitlement-column writes)
- `create_subscription_plan` / `update_subscription_plan` / `activate_subscription` / `extend_subscription` / `set_subscription_end` / `deactivate_subscription` / `restore_subscription` / `assign_subscription_plan` — `manage_subscriptions`
- `create_subscription_application` / `update_pending_subscription_application` / `allocate_payment_screenshot_object_key` / `authorize_payment_screenshot_access` / `authorize_payment_screenshot_discard` / `get_payment_instructions` — authenticated **and** `account_allows_lms()` where noted (own pending / active payment copy / orphan discard). Blocked account statuses cannot read payment instructions. Paid subscription state is independent. Admin screenshot read/discard still uses `review_subscription_applications`.
- `approve_subscription_application` — `review_subscription_applications` **and** `manage_subscriptions` (approval activates/extends)
- `reject_subscription_application` — `review_subscription_applications`
- `upsert_payment_settings` — `manage_payment_settings`

`set_account_status` uses `activate_students` when restoring to `active`, otherwise `restrict_students`. When the target is `role = 'admin'`, `manage_admins` is also required. The last **active** Main Admin cannot be blocked. Question create/version RPCs require `edit_questions` (create also allows `import_questions` so CSV import can insert). Test kill-switch / publish RPCs require `publish_tests`. Enrollment promote/status RPCs require `manage_year_changes`. Analytics RPCs require `view_analytics`. `admin_student_profile` requires `view_students`. `log_audit` is **not** directly callable by clients (`EXECUTE` revoked from `authenticated`/`anon`/`public`); permissioned mutation RPCs write the log internally (still gated by `is_admin()` on the JWT actor).

Admin accounts are created from the `/admin/admins` UI (`manage_admins`): Cloud Auth Admin `createUser` (already confirmed) plus `ensure_profile()` as that user, then `set_admin_role` and permission RPCs on the caller session. Promoting an existing student uses `set_admin_role` only. Removing an admin demotes them to student; Auth user-delete remains pending ([deployment.md](deployment.md)).

## Class enrollment (not subscription, not LMS approval)

After email verification, `ensure_profile()` inserts `enrollments.status = 'active'` for the registration year.

Live class: partial unique index `(student_id) WHERE status = 'active'` — one assigned year at a time.

Previous classes: `expired` (promotion, approved year change, or free self-serve class change).

**Class-change product law (SPEC FREEZE)** — see also [architecture.md](architecture.md) / [database.md](database.md):

| State | Class change |
|---|---|
| Free (no live subscription, no pending application) | Self-serve; student may change class **freely**. |
| Pending subscription application | Class **locked** while pending. Application stores selected purchase class (`subscription_applications.year_id`) and the explicit class-scoped `plan_id` (must match that year; student must be enrolled). |
| Live / active subscription | Class **locked** to `subscriptions.year_id`. Change only via admin-mediated `year_change_requests` / `promote_student`, keeping subscription class and `plan_id` in sync with the destination year. |

`promote_student(student_id)` remains: expire current, insert `active` for year+1, audit-logged. Requires `manage_year_changes`. Align live `subscriptions.year_id` and `subscriptions.plan_id` when present (same destination-plan remap as year-change approve).

**Year-change requests:** for **subscribed / class-locked** students needing admin approval (`create_year_change_request` / `update_pending_year_change_request`). One pending request per student. Admin approves or rejects (`approve_year_change_request` / `reject_year_change_request`, permission `manage_year_changes`). Approve expires the current class row and inserts `active` for the requested year without changing `account_status`; keep `subscriptions.year_id` and `subscriptions.plan_id` in sync (remap plan to an active destination-year plan; preserve the subscription window). Students never write `enrollments` directly.

**Migration:** existing `enrollments.status = 'pending'` rows are **auto-activated** (LMS-approval model retired).

Enrollment-level `suspended` / `revoked` are **retired as LMS gates**. Account blocking uses `profiles.account_status`. Mapping of any pre-existing enrollment rows still in `suspended`/`revoked` onto account status is a **pending owner decision** (do not guess in migrations).

**Historical note:** pre-freeze docs required every student (including free) to use year-change requests. That is superseded by the free self-serve / lock rules above.

## Subscriptions

Not enrollment. Absence of a live subscription row = non-active (free catalog still usable).

- Schema supports **multiple plans**; the product starts with **one** plan. Student apply UI does not need a plan picker yet (implicit current plan).
- At most **one** `subscriptions.status = 'active'` per student.
- `starts_at` / `ends_at` are `timestamptz`. **Server time is authoritative.** Paid-resource live access means `status = 'active' AND now() < ends_at + grace_days`. `grace_days` is `0`, `1`, or `2` (tenant default on `payment_settings.subscription_grace_days`, snapshotted onto the subscription at activate; admin may override per student).
- **Warnings** (in-app, `student_notifications`) fire at **7 / 3 / 1 days before `ends_at`**, not before `grace_until`. Insert helper and uniqueness live here; **8L Student Notification Inbox** contract (and OWNER DECISIONs) are in § “In-app notifications” below.
- After `ends_at`, if grace remains, the account stays usable and **paid resources stay unlocked**. After `grace_until`, paid tests/practice/materials lock; **free** resources stay usable; **account_status is unchanged**.
- Cron/`expire_due_subscriptions()` set `expired` when `now() >= ends_at + grace_days` (not at `ends_at` alone).
- **Renewal** of an still-live row (including during grace) extends `ends_at` from the **existing end date** (not from `now()`). Assigning a period when none is live: `starts_at = now()`, `ends_at` from duration or admin-set dates.
- **`paid_access_mode`** on the live subscription: `all_entitled` (default — paid entitlement + grants) or `grants_only` (paid resources require an unrevoked `access_grants` row; free entitlement still works). Deny-restrictions still win. Grants never override a blocked account.
- **Complimentary** access is a plan (and/or individual **grants**). Not a hard-coded student flag on `profiles`.

### Applications (manual bank transfer; no payment gateway)

Student: Get Subscription → configured payment instructions → enter **amount** → upload screenshot → submit (also confirms **selected purchase class** — SPEC FREEZE; stored on the application). Admin decides whether the amount is acceptable.

| Application status | Meaning |
|---|---|
| `pending` | Unresolved. Student may **edit/resubmit** this same row (amount, screenshot). One pending per student (partial unique). **Class locked** while pending. |
| `approved` | Terminal. Creates/activates/extends the subscription and stores the **purchased class** on `subscriptions.year_id` (align enrollment). |
| `rejected` | Terminal for that row. Student may submit a **new** application. |
| `cancelled` | Abandoned pending row (if used). |

Screenshot: **private Cloudflare R2** object key only (`payment-proofs/{tenant}/{student}/{uuid}`). Never a permanent public URL. Canonical bytes are **optimized WebP** (server-side convert on upload). Authorized admins fetch via authenticated same-origin proxy `GET /api/payment-proofs/[applicationId]` after `authorize_payment_screenshot_access` (no browser-visible signed R2 URL). Lifecycle: discard orphan uploads after a failed create/update attach (`authorize_payment_screenshot_discard` — students may delete only **unattached** keys under their prefix); delete the previous object on successful screenshot replace (prior key is no longer attached); delete the object on reject via the same authorize RPC with `review_subscription_applications` (row may keep the key for audit metadata; bytes are removed). When the linked subscription **ends** (expiry after grace, or immediate admin deactivate / end-into-expired), clear `screenshot_object_key` and enqueue `payment-proofs/` on `r2_purge_queue` if unreferenced. Students cannot discard a key that is still attached to a pending/approved/rejected/cancelled application.

Payment copy lives in `payment_settings` (Main Admin / `manage_payment_settings`), not hardcoded. Default currency is **PKR**.

Admin lists are queries: Applied (`pending` applications), Active (live subscriptions), Non-active (no live subscription).

## Resource access

Do **not** hard-code “paid = menu X” as entitlement. **Navigation visibility** (which surfaces look active vs locked) is Layer 10 UX driven by live subscription and the academic tree. **Catalog visibility** (see the item, lock state) and **content entitlement** (use it) remain separate.

**Resources (SPEC FREEZE):** free-student surface label is **Resources** (historical name “Free Resources” may still appear in routes/code until renamed). Same academic tree as the full library; only Admin-unlocked / free-entitled / granted nodes open; no duplicate educational rows. Full library remains a separate subscribed surface over the same store. Locked nodes must **not** fetch paid item payloads merely to blur them. Content RPCs still enforce free / grant / paid rules. Deep links to a free/granted item remain usable without unlocking the full library.

**Account-level blocking always overrides** resource access: non-`active` accounts get no LMS catalog and no content RPCs (except the explicit in-progress exam disposition in [exam-state-machine.md](exam-state-machine.md)).

For an **active** student, evaluate:

1. Catalog: **current** assigned class year (and test audience / equivalent) **or** an allow-grant that names the item. Unpublished tests stay hidden. After an approved year change (or free self-serve class change), previous-year catalog rows disappear unless explicitly granted. Guessing another year’s id via PostgREST/RPC must return no row / RPC denial — not a UI-only hide.
2. **Deny** (`access_restrictions`, unrevoked) → cannot use. **Deny wins** over grant and subscription.
3. **Allow** (`access_grants`, unrevoked) → can use (still subject to deny and `account_allows_lms()`). Off-year grants are the only way to keep a previous year’s item after a year change.
4. Else resource entitlement: `free` | `any_subscription` | `plan` (specific `required_plan_id`), using live subscription **including grace**. If the student’s live subscription is `paid_access_mode = grants_only`, paid entitlement does **not** unlock; only a grant (or free entitlement) can.

Locked paid items remain **listed** with a lock where the tree shows them. Secrets (Drive URL, signed URL, question payload, `correct_key`) must not ride on catalog SELECT. Content RPCs (`start_attempt` new starts, practice fetch, `open_material`, `get_attempt_review` items, future signed book/video URL) enforce entitlement. Owned score/result summary is not a content start.

**Practice:** Main Admin configures **each subject/Block** as free / subscription / plan. **MCQ Bank is subject-level only (founder decision D1a, Issue #11):** the `entitlement` of an `mcq_bank` shadow `material_folders` row is **not** a student access boundary and cannot be set (`set_resource_entitlement` raises `mcq_bank_access_is_subject_level`). MCQ Bank PDFs and practice follow `has_practice_access(subject)` plus explicit folder grants, and active folder or `practice_subject` restrictions always win over a grant. `set_resource_entitlement` for `materials_folder` / `pearl_point` is also class/year-scoped (`admin_can_access_year`) for `manage_materials`-only admins, **except** universal `career_counseling_series` folders (`year_id` null), which any `manage_materials` or `grant_resource_access` admin may set (not assigned-class scoped). Do not hard-code practice as always free or always paid. Practice product filters (All / Remaining / Done / Favorites, Incorrect set, reset, %, timer, report) are SPEC FREEZE in [architecture.md](architecture.md) / [database.md](database.md) — separate from exams; no `test_attempts` reuse. Favorites (`marked`) and Incorrect (`incorrect`) are historical cursors only — never entitlement; MCQ Bank practice/list paths use `can_access_mcq_bank_subfolder_practice` / `can_access_mcq_bank_folder_practice`.

**Notes** remains its own library category (SPEC FREEZE).

**Search (SPEC FREEZE):** tree/folder/subfolder **names** only.

**Compatibility:** existing tests, material folders, and practice subjects are backfilled to entitlement **`free`** so current year-based access is preserved. New resources may be free, subscription-required, or plan-specific.

**Note:** today’s practice UI already lists subjects with a lock unless `access_grants(practice_subject)` exists. After backfill to `free`, those existing subjects become usable without a grant unless the admin reconfigures entitlement or adds a restriction. Grants remain the allow overlay.

Future books/videos use the same visibility/entitlement split and **protected temporary URLs** after an access check ([architecture.md](architecture.md)).

**Identity / ensure_profile note:** `ensure_profile()` still creates the **first** enrollment from `user_metadata.year_id` only when the student has never had an enrollment row. Free self-serve class change (SPEC FREEZE) is a separate RPC path after provision — not editable Auth metadata as the security boundary.

## In-app notifications

Subscription expiry warnings at **7 days**, **3 days**, and **1 day** before `ends_at`. **In-app only** for now (`student_notifications`). No Brevo transactional subscription mail. `emit_subscription_expiry_warnings()` inserts rows (lazy from `expire_due_subscriptions`). Uniqueness `(student_id, kind, ref_id)` prevents repeat spam for the same subscription + kind. After `ends_at`, remaining access is grace only — no further pre-expiry warnings.

Auth email (Brevo SMTP for GoTrue) remains signup/reset only.

### 8L — Student Notification Inbox (canonical product/UX contract)

**Scope:** student-facing inbox for rows already stored in `student_notifications`. Backend foundation (table, RLS, `read_at`-only updates, emit helper, lazy emission) is **pre-8L** and must not be redesigned here. **Do not implement** until the **OWNER DECISION** items below are resolved (or explicitly waived in a follow-on doc approval).

#### Settled (already in schema / RLS / emission law)

| Topic | Contract |
|---|---|
| Kinds | At least `subscription_expiry_7d`, `subscription_expiry_3d`, `subscription_expiry_1d` (CHECK-constrained). |
| When rows appear | When `ends_at` is still in the future and remaining time is ≤ 7 / 3 / 1 days respectively; keyed off **`ends_at`**, not `grace_until`. |
| Uniqueness | One row per `(student_id, kind, ref_id)`; `ON CONFLICT DO NOTHING` on emit. |
| Payload written today | `jsonb` with at least `ends_at` and `grace_days` from the subscription row at emit time. |
| Student mutations | May **UPDATE own** rows; immutability trigger allows changing **`read_at` only** (not `kind`, `ref_id`, `payload`, `student_id`, `tenant_id`). |
| Student reads | SELECT own rows only (`student_id = auth.uid()`). |
| Admin | **SELECT** any notification (support / audit). No admin inbox UI is required for 8L. |
| Inserts | Not student-writable; produced by `emit_subscription_expiry_warnings` (security definer). |
| Deletes | No student DELETE policy; inbox must not invent client deletes. |
| Lazy emission | `expire_due_subscriptions` already calls `emit_subscription_expiry_warnings` for the scoped student (or admin/null batch). That path remains. |
| Infrastructure | No Redis, queues, or Realtime required for 8L. Normal navigation / page refresh is sufficient unless an OWNER DECISION below requires something else. SessionWatch polling is unrelated. |

#### Human-readable kind meaning (presentation law)

| `kind` | Meaning (must convey) |
|---|---|
| `subscription_expiry_7d` | Live subscription ends within **7 days** (`ends_at`). |
| `subscription_expiry_3d` | Live subscription ends within **3 days** (`ends_at`). |
| `subscription_expiry_1d` | Live subscription ends within **1 day** (`ends_at`). |

Exact English copy strings are **OWNER DECISION** (below). Do not invent marketing copy in migrations.

#### Allowed / forbidden display data

**Allowed for the owning student:** `kind`, `created_at`, `read_at`, `ref_id` (as opaque subscription id), and payload fields already stored for that row (`ends_at`, `grace_days`). Showing that the warning is about **their** subscription expiry timing is in scope.

**Forbidden:** another student’s notifications; forging `student_id`; displaying secrets (payment screenshots, service keys, JWTs); using the inbox to leak classmate scores, review content, or `correct_key`; treating payload as entitlement authority (live access remains time-of-read helpers / RPCs).

#### Read semantics (partially settled)

| Behavior | Contract |
|---|---|
| Unread | `read_at IS NULL`. |
| Mark one read | Student sets `read_at` to server time on **own** row (via allowed UPDATE or a thin RPC that only sets `read_at`). |
| Mark all read | **OWNER DECISION** whether 8L requires it. |
| Re-open as unread | **OWNER DECISION** whether clearing `read_at` is allowed. Default until decided: **do not** expose “mark unread” (schema allows null `read_at`, but product may keep read permanent). |
| Sort | Newest first (`created_at desc`), matching the existing student index intent. |

#### Admin scope

8L delivers a **student inbox only**. Preserve admin **SELECT** on `student_notifications`. Do not build an admin notification console in 8L unless a later doc explicitly adds it.

#### Security / privacy (must hold in any 8L UI)

1. Student sees **only** own notifications (RLS).
2. Only **`read_at`** may change on update.
3. No cross-student access via URL params, shared queries, or admin-impersonation shortcuts in the student app.
4. Payload must not be expanded with unauthorized joins (e.g. do not attach other students’ data to `ref_id`).
5. App checks are UX only; Postgres remains the boundary.

#### Cron (explicit)

**pg_cron emission is not required to ship the 8L student inbox.** Docs previously called it “optional” / “future.” Contract:

- **8L MVP:** lazy emission via existing `expire_due_subscriptions` → `emit_subscription_expiry_warnings` remains sufficient for correctness of *when a row may exist*.
- **Optional later:** an operator-configurable pg_cron (or systemd timer calling the same emit helper) may be added under [deployment.md](deployment.md) with separate approval. That job must target **staging/production rules already documented for cron**, must not invent new kinds, and is **out of 8L implementation** until approved.
- Do **not** implement cron as part of documenting or coding the inbox until that approval exists.

#### OWNER DECISION (block implementation until resolved)

Do not guess these in UI or migrations:

1. **Inbox route path** (e.g. whether `/notifications` or another student path under the existing App Router layout).
2. **Navigation label** and whether the item appears in desktop sidebar, mobile “More” drawer, and/or bottom tabs (current student nav pattern lives in `src/app/(student)/layout.tsx` — pattern only, not a chosen label).
3. **Exact title/body copy** for each of the three kinds (must still match the meaning table above).
4. **Deep link target** when a row is opened/activated: e.g. `/subscription`, dashboard, nowhere (informational only), or another settled student route. Do not invent a new product surface.
5. **Whether opening the inbox (and/or dashboard) must call `emit_subscription_expiry_warnings` for `auth.uid()`**, or whether emission stays solely on the existing lazy `expire_due_subscriptions` path.
6. **Mark all as read** — required in 8L or not.
7. **Mark unread / clear `read_at`** — allowed or forbidden.
8. **Unread badge** — required or not; if required, where (nav item only, layout chrome, both).
9. **Empty-state copy** — exact wording (**OWNER DECISION**). Spec-level requirement: empty state must exist and must not imply system failure when the student simply has zero rows.
10. **Pagination / retention UI** — whether the inbox lists all historical warnings forever or applies a product limit (**OWNER DECISION**; schema has no retention job today).

When these are decided, record the choices in this section (replace OWNER DECISION bullets with settled values) **before** implementing UI/routes.

## DB helpers (security definer, `set search_path = public`)

- `is_admin()` — `profiles.role = 'admin'` **and** `account_status = 'active'` for `auth.uid()`. Policies/RPC entry; not a substitute for `has_permission`.
- `is_main_admin()` — `is_main_admin` on the caller’s profile (flag only; effective admin authority still requires `is_admin()` / `has_permission`).
- `has_permission(code)` — Main Admin or (`is_admin()` and a matching `admin_permissions` row). Inherits the active-account requirement via `is_admin()`. Never `user_metadata` / frontend state.
- `require_permission(code)` — raises `admin only` for non-admins, `permission_denied` for admins missing the code.
- `account_allows_lms()` — `account_status = 'active'` for the caller.
- `is_active_session()` — JWT session_id = `profiles.active_session_id` **OR** the session owns an `in_progress` attempt (Layer 2 exemption). Portal use also requires `account_allows_lms()` except where an explicit exam disposition keeps Layer 2 alive ([exam-state-machine.md](exam-state-machine.md)).
- `has_active_enrollment(p_year_id)` — live **class** enrollment (`status = 'active'`) for `auth.uid()` in that year. Not subscription.
- `has_live_subscription()` / `has_live_plan(p_plan_id)` — caller’s `subscriptions` row with `status = 'active' AND now() < ends_at + grace_days`, and `account_allows_lms()`. Time-of-read is authoritative; delayed cron cannot grant access. `expire_due_subscriptions()` (cron + lazy) normalizes `active` → `expired` after grace.
- `resource_content_allowed(...)` — central content evaluator after catalog visibility: account active, then deny-restriction, then allow-grant, then `free` / live subscription / matching plan (skipped for paid kinds when `paid_access_mode = grants_only`).
- `can_view_test(p_test_id)` — catalog visibility (published/closed + year audience or allow-grant). Does **not** by itself authorize `start_attempt`, owned result pages, or review.
- `can_access_test(p_test_id)` — **content** entitlement: `can_view_test` AND `resource_content_allowed`. **New** `start_attempt` uses this (plus session, account, window). Resume of `in_progress` skips it ([exam-state-machine.md](exam-state-machine.md)).
- `list_student_mock_tests()` — SECURITY DEFINER, pinned `search_path`; EXECUTE for `authenticated` / `service_role` only (anon denied). Returns `test_type = 'mock'`, `published`/`closed` tests where `can_view_test(id)` is true (catalog membership comes **only** from that helper; subjects are LEFT JOINed so Mixed tests are kept). `content_allowed` = `can_access_test(id)` and is a **UX hint only** — `start_attempt` still enforces content access, session and window. The `/mock-test` page keeps its existing live-subscription `SectionLock`. No new permission or access rule is introduced.
- `get_attempt_review(p_attempt_id)` — SECURITY DEFINER review payload. Permissioned admin (`view_students` / `view_analytics` via `can_admin_select_attempt_detail`) **or** owner with `account_allows_lms()`; then `show_review`; **and** for paid tests the student must have **live** content entitlement (`resource_content_allowed`) before stems, selected keys, correct keys, or explanations are returned. Blocked student accounts (`restricted` / `suspended` / `deactivated` / `revoked`) raise `account_not_eligible` even for their own submitted attempt — review is not part of Layer 2 live-exam continuation. Denied paid review is `{ allowed: false, reason: 'review_locked_entitlement' }` with **no items**. Score/result summary is not this RPC (`get_own_test_result`). After expiry, renewal may restore review; it never rescores.
- `get_own_test_result(p_test_id)` — SECURITY DEFINER historical **score / % / summary** for the caller’s own `submitted` attempt (`student_id = auth.uid()`, `test_id = p_test_id`). Independent of current `can_view_test`, entitlement, catalog year, and `can_access_test`. Returns `null` when the caller has no submitted attempt (including in-progress-only). Does **not** accept a client student id or attempt id; does **not** return review items. Admin viewing others uses admin SELECT / `get_attempt_review`, not this RPC.
- `can_view_practice_subject` / `has_practice_access` — catalog vs content for practice subjects (`practice_subjects().granted` is the content flag).
- `can_view_material_folder` / `can_access_material_folder` / `open_material(id)` / `open_study_item(id)` / `authorize_study_object(id)` — catalog vs content for materials. `can_view_material_folder` requires active enrollment in the folder’s `year_id` **except** `library_type = 'career_counseling_series'` (universal: `year_id` null; any `account_allows_lms` student). `open_material` is the only student path to `drive_url`. `open_study_item` is the only student path to guideline `body_text`. `authorize_study_object` is the only path to a PDF object key (Next.js signs; never a public R2 URL).
- `can_view_ospe_station` / `can_access_ospe_station` / `accessible_ospe_station_ids` / `authorize_ospe_station_object(id)` / `open_ospe_station(id)` / `get_ospe_station_for_admin(id)` — catalog vs content for OSPE Practice stations. Do **not** use `has_practice_access`. Image key never includes the answer; answer never includes the image key. Admin paths require `manage_materials` and assigned-class year for limited admins.
- `can_view_pearl` / `can_access_pearl` / `open_pearl(id)` — catalog vs content for pearl points. `open_pearl` is the only student path to `answer` / `explanation`.
- `get_test_prep_guidelines(test_id)` / `accessible_test_prep()` — test preparation body after `can_access_test` (or `publish_tests` / `edit_questions` admin select). Not a student table column.
- `ensure_profile()` — idempotent; profile UUID = `auth.uid()`. Inserts/updates email, full_name, and college_name from JWT claims / `user_metadata` (college heal only when `profiles.college_name` is blank); never writes `role` / `is_main_admin`. Creates an **active** enrollment from `user_metadata.year_id` when that year exists and the student has **never** had any enrollment row (first provision only).
- `bootstrap_first_main_admin()` — caller becomes Main Admin **only if** no Main Admin exists. Uses a transaction advisory lock so two callers cannot race. Caller must have an active profile. One-time bootstrap while the academy has zero Main Admins; additional admins use `set_admin_role` / `set_main_admin`. Not a re-promotion path when any Main Admin row exists.

These helpers stay valid on VPS PostgREST because they depend on JWT GUCs + `public` tables, not on a local `auth` schema of users.

## RLS matrix (deny-by-default; only listed access exists)

Admin **SELECT** on **sensitive student/ops tables** uses `has_permission(code)` (see matrix). Curriculum tree **SELECT** may use `is_admin()` so builders can resolve parents; curriculum **writes** require `manage_curriculum`. Admin **INSERT/UPDATE/DELETE** on sensitive tables is **RPC-only** with `has_permission`. Do not keep blanket `FOR ALL USING (is_admin())` or blanket `SELECT USING (is_admin())` on enrollments, subscriptions, applications, grants, restrictions, profiles (other users), payment settings, attempts, or audit logs.

| Table | student | admin |
|---|---|---|
| profiles | SELECT/UPDATE own row (role, account_status, is_main_admin protected) | SELECT own always; SELECT others if any of `view_students`, `manage_students`, `activate_students`, `restrict_students`, `manage_subscriptions`, `review_subscription_applications`, `manage_year_changes`, `manage_admins`, `grant_resource_access`. Status/role/main-admin via RPCs |
| admin_permissions / permissions | none | `permissions` SELECT if `manage_admins`; `admin_permissions` SELECT own rows or if `manage_admins`; writes via `manage_admins` RPCs |
| years/subjects/books/chapters/topics | SELECT current assigned year (account active); subjects/books/chapters/topics also if a live practice grant names that subject | SELECT if `is_admin()`; INSERT/UPDATE if `has_permission('manage_curriculum')`; empty-node DELETE via `admin_delete_curriculum_node` (same permission). Not a student-data write. |
| questions | no direct SELECT (RPC only) | SELECT if `edit_questions` or `import_questions`; INSERT/UPDATE/DELETE if `has_permission('edit_questions')`; create/import immediately `approved` (no approval step); Academic placement via assign/remove/bulk-move/bulk-bin/bulk-restore RPCs (`edit_questions` + `admin_can_access_year`) |
| mcq_bank_folders | SELECT live rows for enrolled year (`account_allows_lms` + enrollment); aggregate practice via `get_practice_batch('mcq_bank_folder*')` + `can_access_mcq_bank_folder_practice` | SELECT/INSERT/UPDATE (rename/reorder) if `edit_questions` **and** `admin_can_access_year(year_id)`; **cascade soft-delete + hierarchy restore: Main Admin only** (`is_main_admin`) via bin entity `mcq_bank_folder` |
| mcq_bank_subfolders | SELECT live rows for enrolled year; practice via `get_practice_batch('mcq_bank_subfolder*')` + `can_access_mcq_bank_subfolder_practice` | SELECT/INSERT/UPDATE (rename/reorder) if `edit_questions` **and** `admin_can_access_year(year_id)`; **cascade soft-delete + hierarchy restore: Main Admin only** via bin entity `mcq_bank_subfolder` |
| question_versions | no direct SELECT (RPC only); no UPDATE/DELETE for anyone | SELECT if `edit_questions` or `import_questions` (answer keys); INSERT if `has_permission('edit_questions')` |
| enrollments | SELECT own | SELECT if `view_students` or `manage_year_changes` or `manage_subscriptions` or `grant_resource_access`; writes via year-change / promote RPCs |
| year_change_requests | SELECT own; insert/update pending via RPC | SELECT if `manage_year_changes`; approve/reject RPC |
| access_grants / access_restrictions | SELECT own | SELECT if `grant_resource_access` or `view_students`; grant/revoke RPCs |
| subscription_plans | SELECT active plans for enrolled year | SELECT if (`manage_subscriptions` or `review_subscription_applications`) **and** `admin_can_access_year(year_id)`; create/update RPCs require the same year scope |
| payment_settings | current payment copy via RPC | SELECT if `manage_payment_settings` or `manage_system_settings`; writes via payment RPCs |
| subscriptions | SELECT own | SELECT if `manage_subscriptions` **and** `admin_can_access_year(year_id)`; activate/extend/deactivate/restore/assign RPCs require year scope; `activate_subscription` also rejects `plan_year_mismatch` |
| subscription_applications | SELECT own; create/edit pending via RPC | SELECT if `review_subscription_applications` **and** `admin_can_access_year(year_id)`; approve/reject/screenshot-read RPCs require year scope |
| student_notifications | SELECT/UPDATE own (read_at) | SELECT if `view_students` or `manage_subscriptions` |
| test_audiences | SELECT via viewable tests | SELECT if `publish_tests` or `edit_questions`; writes if `has_permission('publish_tests')` |
| test_open_list_groups | SELECT for enrolled year when `account_allows_lms()` | SELECT if `publish_tests` or `edit_questions` and `admin_can_access_year(year_id)`; no direct student/admin INSERT/UPDATE/DELETE — admin RPCs only (`publish_tests` + year scope) |
| test_open_list_placements | SELECT where `can_view_test(test_id)` | SELECT if `publish_tests` or `edit_questions` and `admin_can_access_year(year_id)`; writes via admin RPCs only (`publish_tests` + year scope); presentation metadata only |
| tests | SELECT where `can_view_test(id)` (locked paid still listed). Owned historical **result** must not depend on this policy ([access-eligibility-analytics.md](access-eligibility-analytics.md) §15) | SELECT if `publish_tests` or `edit_questions`; INSERT/UPDATE if `has_permission('publish_tests')`; DELETE only when `status='draft'` and `publish_tests`; draft hard-delete product path is `delete_draft_test` (same permission; refuses non-draft; audit-logged); publish/kill-switch RPCs check `publish_tests` |
| test_prep_guidelines | none (RPC after `can_access_test`) | SELECT if `publish_tests` or `edit_questions`; writes if `has_permission('publish_tests')` and the test is still `draft` |
| test_questions | none (RPC only) | SELECT if `publish_tests` or `edit_questions`; writes if `has_permission('publish_tests')` (immutability by trigger) |
| test_attempts | SELECT own; **no INSERT/UPDATE/DELETE** (RPC only) | SELECT if `view_students` or `view_analytics` or `publish_tests`; invalidate RPC |
| attempt_answers | **none** (RPC only — `save_answer` / scoring / `get_attempt_review`). Direct student SELECT is forbidden so post-expiry review cannot be bypassed | SELECT if `view_students` or `view_analytics` |
| practice_seen / practice_answers | via RPC; SELECT own | SELECT if `view_students` or `view_analytics` |
| material_folders | SELECT catalog for assigned year / grants; **`career_counseling_series`** is universal (`year_id` null) — any `account_allows_lms` student may SELECT (folder entitlement still gates content via `can_access_material_folder`) | SELECT/writes if `has_permission('manage_materials')`; `edit_questions` may SELECT/UPDATE live `mcq_bank` shadow folders in assigned class; CCS not assigned-class scoped |
| materials | SELECT published metadata **without** `drive_url` / `body_text` / R2 keys; Drive via `open_material`; guidelines via `open_study_item`; PDF bytes via signed Next.js path after `authorize_study_object` | SELECT metadata if `manage_materials` or `can_admin_manage_mcq_bank_material_folder(folder_id)`; writes if `manage_materials`, or `edit_questions` on `mcq_bank` folders; secrets via `get_material_for_admin` / `open_material` / `authorize_study_object` |
| pdf_highlights | SELECT/INSERT/UPDATE/DELETE own rows; INSERT/UPDATE require `can_annotate_pdf(material_id)` | SELECT if `view_students` (peer highlights not student-visible) |
| pdf_reading_progress | SELECT/INSERT/UPDATE/DELETE own rows; INSERT/UPDATE require `can_annotate_pdf(material_id)` | none (own-row only) |
| pearl_points | SELECT published metadata **without** `answer` / `explanation`; reveal via `open_pearl` | SELECT/writes if `has_permission('manage_materials')`; answers via `get_pearl_for_admin` or `open_pearl` |
| ospe_stations | SELECT published metadata **without** `answer` / R2 columns / `created_by`; image via `authorize_ospe_station_object` then private Next.js stream; reveal via `open_ospe_station` | SELECT/writes if `manage_materials` **and** `admin_can_access_year(year_id)`; secrets via `get_ospe_station_for_admin` / `authorize_ospe_station_object` / `open_ospe_station` |
| rank_dirty_queue | none | none (SECURITY DEFINER RPCs only) |
| audit_logs | none | SELECT if `manage_admins` or `manage_system_settings`; insert only via internal `log_audit` from permissioned mutation RPCs (no direct client `EXECUTE`) |
| import_* | none | SELECT/writes if `import_questions` |
| question_stats / test_stats | none | `view_analytics` SELECT (live via analytics RPCs; no direct table) |

Hard guarantees a student must NEVER bypass (tested in pgTAP):
- read another student's profile/attempts/answers/enrollment/subscription/application/results
- read any question's `correct_key`/`explanation` before answering (exam) or answering (practice)
- **use** an unpublished test, a denied resource, or a paid resource without entitlement (`start_attempt` / content RPCs fail server-side)
- read paid **review content** (stems, own `selected_key`, `correct_key`, explanations) after entitlement expiry — `get_attempt_review` and table RLS must deny; blur/lock is UX only. Owned **score / % / result summary** remains visible
- write questions, tests, grants, restrictions, subscriptions, or their own `role` / `account_status`
- mutate attempts outside the RPCs
- read a permanent public payment-screenshot URL

PostgREST on the VPS is the same trust model as today's hosted Data API: table grants exist, **RLS and RPC guards are the security boundary**. `service_role` bypasses RLS and stays off the browser. Entitlement is **not** stored in the JWT; RPCs re-read the database (no cached paid access after expiry).

## Pending owner decisions

Do not guess these in migrations:

1. **Pre-existing `enrollments.status` in `suspended` or `revoked`:** how to map onto `profiles.account_status` vs leave historical enrollment rows only.
2. **~~Curriculum tree CRUD permission code~~** — **resolved:** `manage_curriculum` for writes; admin SELECT remains `is_admin()`.
3. **R2 bucket name** for payment screenshots (private R2 is approved; prefix is `payment-proofs/`). Production requires dedicated `R2_PAYMENT_BUCKET` (no fallback to backup `R2_BUCKET`). Non-production may use `R2_PAYMENT_BUCKET` or `R2_BUCKET`. Study PDFs reuse that **same private objects bucket** with prefix `study-content/` — not `R2_BUCKET` (backups) and not a new Cloudflare bucket in this phase.
4. **Application `cancelled`:** whether the student UI exposes cancel, or only admin/system uses it. The status exists; no cancel RPC/UI in this step.
5. **R2 object retention** after reject/replace/orphan upload: **resolved for application security** — on successful **replace**, delete the previous object; on **reject**, delete the proof object (row keeps the key for audit metadata only; bytes are removed); after a successful R2 upload if create/update fails, **discard** the new object. Remaining race orphans (crash between upload and discard) are rare; do not expire the whole `payment-proofs/` prefix with a blind bucket lifecycle.
6. **8L Student Notification Inbox UX** — route path, nav label/placement, exact kind copy, deep-link target, emit-on-inbox/dashboard-load vs lazy-only, mark-all, mark-unread, unread badge, empty-state wording, list retention/pagination. Settled backend/security rules and the OWNER DECISION list: § “8L — Student Notification Inbox” above. Optional pg_cron emit is **not** part of 8L MVP.
