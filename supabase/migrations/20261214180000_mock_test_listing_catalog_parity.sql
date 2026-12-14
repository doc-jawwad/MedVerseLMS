-- Mock Tests student listing: catalog parity with can_view_test (#43 / master #11).
--
-- Function/API-contract change ONLY — no table, column, constraint, RLS or row
-- data change (no DML). Plan + ADR-MT-01: docs/plans/mock-test-student-visibility-20261214.md
--
-- Fixes (RC-2..RC-4):
--   * INNER JOIN subjects dropped null-subject ("Mixed") mock tests  -> LEFT JOIN
--   * year-audience-only joins dropped grant-only mock tests          -> can_view_test
--   * ignored account_allows_lms(); count(tq.id) ran through audience/enrollment
--     joins                                                           -> can_view_test + scalar subquery
-- Catalog membership is exactly the canonical can_view_test(t.id) contract
-- (docs/permissions.md): published/closed AND (year audience with active
-- enrollment OR live allow-grant) AND account_allows_lms().
-- content_allowed = can_access_test(t.id) is a UX hint only; start_attempt stays authoritative.
--
-- The return shape gains columns, so the function is dropped and recreated in
-- this one transaction; ACLs are re-applied before COMMIT. Deploy order: apply
-- this migration and verify the RPC shape BEFORE promoting the app.

begin;

drop function if exists public.list_student_mock_tests();

create function public.list_student_mock_tests()
returns table (
  test_id uuid,
  title text,
  subject_id uuid,
  subject_name text,
  product_key text,
  subject_sort_order int,
  test_year_id uuid,
  test_year_number int,
  status text,
  opens_at timestamptz,
  closes_at timestamptz,
  duration_minutes int,
  question_count bigint,
  my_attempt_state text,
  content_allowed boolean
)
language sql
stable
security definer
set search_path = public
as $$
  select
    t.id,
    t.title,
    s.id,
    s.name,
    s.product_key,
    s.sort_order,
    t.year_id,
    y.year_number,
    t.status,
    t.opens_at,
    t.closes_at,
    t.duration_minutes,
    (select count(*) from public.test_questions tq where tq.test_id = t.id),
    (
      select ta2.state
      from public.test_attempts ta2
      where ta2.test_id = t.id
        and ta2.student_id = auth.uid()
        and ta2.state <> 'invalidated'
      order by ta2.created_at desc
      limit 1
    ),
    public.can_access_test(t.id)
  from public.tests t
  join public.years y on y.id = t.year_id
  left join public.subjects s on s.id = t.subject_id
  where t.test_type = 'mock'
    and t.status in ('published', 'closed')
    and public.can_view_test(t.id)
  order by t.created_at desc;
$$;

revoke execute on function public.list_student_mock_tests() from public, anon;
grant execute on function public.list_student_mock_tests() to authenticated, service_role;

notify pgrst, 'reload schema';

commit;
