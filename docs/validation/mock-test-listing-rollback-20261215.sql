-- ROLLBACK for 20261214180000_mock_test_listing_catalog_parity.sql (#43, plan §11).
-- Restores list_student_mock_tests() VERBATIM from production baseline
-- 72994e89298cd7068776729e857e3031bad31945 (supabase/migrations/20260922000001_mock_tests.sql Part E),
-- including its original return shape and grants. No row data is touched.
-- Run ONLY after the app is back on a version compatible with the old shape
-- (the new Mock Tests page requires the new columns). Rehearsed locally only.

begin;

drop function if exists public.list_student_mock_tests();

create function public.list_student_mock_tests()
returns table (
  test_id uuid,
  title text,
  subject_id uuid,
  subject_name text,
  product_key text,
  status text,
  duration_minutes int,
  question_count bigint,
  my_attempt_state text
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
    t.status,
    t.duration_minutes,
    count(tq.id),
    (
      select ta2.state
      from public.test_attempts ta2
      where ta2.test_id = t.id
        and ta2.student_id = auth.uid()
        and ta2.state <> 'invalidated'
      order by ta2.created_at desc
      limit 1
    )
  from public.tests t
  join public.subjects s on s.id = t.subject_id
  join public.test_audiences ta on ta.test_id = t.id
  join public.enrollments e
    on e.year_id = ta.year_id
   and e.student_id = auth.uid()
   and e.status = 'active'
  left join public.test_questions tq on tq.test_id = t.id
  where t.test_type = 'mock'
    and t.status in ('published', 'closed')
  group by t.id, t.title, s.id, s.name, s.product_key, t.status, t.duration_minutes
  order by s.sort_order nulls last, t.created_at desc;
$$;

revoke execute on function public.list_student_mock_tests() from public, anon;
grant execute on function public.list_student_mock_tests() to authenticated, service_role;

notify pgrst, 'reload schema';

commit;
