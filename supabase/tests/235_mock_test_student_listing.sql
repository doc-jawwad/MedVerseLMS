-- #43 Mock Tests student listing: catalog parity with can_view_test.
-- Synthetic fixtures only; everything is rolled back. The RPC is read-only.
begin;
select plan(34);

select test_helpers.as_runner();
select test_helpers.allow_direct_test_status();

-- Years / subjects ------------------------------------------------------
select id as y2 into temp yrs2 from public.years where year_number = 2;
select id as y3 into temp yrs3 from public.years where year_number = 3;
select
  (select s.id from public.subjects s where s.year_id = (select y3 from yrs3) and s.product_key = 'block-7') as b7,
  (select s.id from public.subjects s where s.year_id = (select y3 from yrs3) and s.product_key = 'block-8') as b8,
  (select s.id from public.subjects s where s.year_id = (select y3 from yrs3) and s.product_key = 'block-9') as b9,
  (select s.id from public.subjects s where s.year_id = (select y2 from yrs2) and s.product_key = 'block-4') as b4
  into temp blocks;
with ins as (
  insert into public.subjects (year_id, name) values ((select y3 from yrs3), 'PGTAP Pathology 235')
  returning id
) select id as path into temp dept from ins;

-- Taxonomy (for question rows) per year
-- build a topic chain for each year using a fresh departmental subject
create temp table topics235 (year_id uuid, topic_id uuid);
do $$
declare
  r record; v_subject uuid; v_book uuid; v_chapter uuid; v_topic uuid;
begin
  for r in select y3 as yid from yrs3 union all select y2 from yrs2 loop
    insert into public.subjects (year_id, name) values (r.yid, 'PGTAP tax ' || gen_random_uuid()) returning id into v_subject;
    insert into public.books (subject_id, name) values (v_subject, 'b') returning id into v_book;
    insert into public.chapters (book_id, name) values (v_book, 'c') returning id into v_chapter;
    insert into public.topics (chapter_id, name) values (v_chapter, 't') returning id into v_topic;
    insert into topics235 values (r.yid, v_topic);
  end loop;
end $$;

create or replace function pg_temp.mk_test(
  p_title text, p_year uuid, p_subject uuid, p_type text, p_status text,
  p_aud uuid[], p_nq int default 1
) returns uuid language plpgsql as $$
declare v uuid; q uuid; i int;
begin
  perform test_helpers.as_runner();
  insert into public.tests (title, year_id, subject_id, test_type, status, duration_minutes, min_questions)
  values (p_title, p_year, p_subject, p_type, 'draft', 30, 1) returning id into v;
  for i in 1..p_nq loop
    q := test_helpers.make_question((select topic_id from topics235 where year_id = p_year), 'A');
    insert into public.test_questions (test_id, question_id, position) values (v, q, i);
  end loop;
  insert into public.test_audiences (test_id, year_id) select v, unnest(p_aud);
  if p_status <> 'draft' then
    update public.tests set status = p_status where id = v;
  end if;
  return v;
end $$;

-- Students ---------------------------------------------------------------
select test_helpers.make_student((select y3 from yrs3), 'S1 Y3 active') as id into temp s1;
select test_helpers.make_student((select y2 from yrs2), 'S2 Y2 active') as id into temp s2;
select test_helpers.make_student((select y3 from yrs3), 'S3 suspended') as id into temp s3;
select test_helpers.make_student((select y3 from yrs3), 'S4 enrollment inactive') as id into temp s4;
select test_helpers.make_student((select y3 from yrs3), 'S5 restricted on A') as id into temp s5;
select test_helpers.make_student((select y2 from yrs2), 'S6 Y2 grantee') as id into temp s6;
select test_helpers.make_admin('MT235 Admin') as id into temp adm;
grant select on yrs2, yrs3, blocks, dept, s1, s2, s3, s4, s5, s6, adm to anon, authenticated;

select test_helpers.as_runner();
update public.enrollments set status = 'suspended' where student_id = (select id from s4);

-- Tests (see plan §7.2) --------------------------------------------------
select pg_temp.mk_test('A block7 Y3', (select y3 from yrs3), (select b7 from blocks), 'mock', 'published', array[(select y3 from yrs3)]) as id into temp ta;
select pg_temp.mk_test('B block8 Y3', (select y3 from yrs3), (select b8 from blocks), 'mock', 'published', array[(select y3 from yrs3)]) as id into temp tb;
select pg_temp.mk_test('C Pathology Y3', (select y3 from yrs3), (select path from dept), 'mock', 'published', array[(select y3 from yrs3)]) as id into temp tc;
select pg_temp.mk_test('D Mixed Y3', (select y3 from yrs3), null, 'mock', 'published', array[(select y3 from yrs3)]) as id into temp td;
select pg_temp.mk_test('E grant-only', (select y3 from yrs3), (select b7 from blocks), 'mock', 'published', '{}') as id into temp te;
select pg_temp.mk_test('F revoked grant-only', (select y3 from yrs3), (select b7 from blocks), 'mock', 'published', '{}') as id into temp tf;
select pg_temp.mk_test('G formal', (select y3 from yrs3), (select b7 from blocks), 'formal', 'published', array[(select y3 from yrs3)]) as id into temp tg;
select pg_temp.mk_test('H draft', (select y3 from yrs3), (select b7 from blocks), 'mock', 'draft', array[(select y3 from yrs3)]) as id into temp th;
select pg_temp.mk_test('I archived', (select y3 from yrs3), (select b7 from blocks), 'mock', 'archived', array[(select y3 from yrs3)]) as id into temp ti;
select pg_temp.mk_test('J invalidated', (select y3 from yrs3), (select b7 from blocks), 'mock', 'invalidated', array[(select y3 from yrs3)]) as id into temp tj;
select pg_temp.mk_test('K closed', (select y3 from yrs3), (select b7 from blocks), 'mock', 'closed', array[(select y3 from yrs3)]) as id into temp tk;
select pg_temp.mk_test('L block4 Y2', (select y2 from yrs2), (select b4 from blocks), 'mock', 'published', array[(select y2 from yrs2)]) as id into temp tl;
select pg_temp.mk_test('M block9 Y2+Y3', (select y3 from yrs3), (select b9 from blocks), 'mock', 'published',
  array[(select y2 from yrs2), (select y3 from yrs3)], 7) as id into temp tm;
select pg_temp.mk_test('N plan-gated', (select y3 from yrs3), (select b7 from blocks), 'mock', 'published', array[(select y3 from yrs3)]) as id into temp tn;
grant select on ta, tb, tc, td, te, tf, tg, th, ti, tj, tk, tl, tm, tn to anon, authenticated;

-- Admin: grants / restrictions / entitlement / account status (sanctioned RPCs)
select test_helpers.as_user((select id from adm));
select public.grant_access((select id from s6), 'test', null, (select id from te), null) as id into temp g_e;
select public.grant_access((select id from s1), 'test', null, (select id from tf), null) as id into temp g_f;
select public.revoke_access((select id from g_f));
select public.restrict_access((select id from s5), 'test', null, (select id from ta), null);
select public.set_account_status((select id from s3), 'restricted');
select public.set_resource_entitlement(
  'test', (select id from tn), 'plan',
  (select id from public.subscription_plans where is_complimentary = false order by sort_order, name limit 1)
);
select test_helpers.as_runner();

-- S1 view ----------------------------------------------------------------
select test_helpers.as_user((select id from s1));
create temp table v_s1 as select * from public.list_student_mock_tests();
grant select on v_s1 to authenticated;

select is((select product_key from v_s1 where test_id = (select id from ta)), 'block-7', 'P1 S1 sees A (Block 7 product_key)');
select is((select product_key from v_s1 where test_id = (select id from tb)), 'block-8', 'P2 S1 sees B (Block 8 product_key)');
select is((select subject_name from v_s1 where test_id = (select id from tc)), 'PGTAP Pathology 235', 'P3 S1 sees C under departmental subject; product_key null');
select ok(
  exists (select 1 from v_s1 where test_id = (select id from td) and subject_id is null and subject_name is null and product_key is null),
  'P4 S1 sees null-subject D (LEFT JOIN, Mixed)'
);
select ok((select content_allowed from v_s1 where test_id = (select id from ta)), 'P4b free test A is content_allowed for S1');
select is((select count(*)::int from v_s1 where test_id = (select id from te)), 0, 'P6 S1 does not see grant-only E');
select is((select count(*)::int from v_s1 where test_id = (select id from tf)), 0, 'P7a revoked grant: S1 does not see F');
select is((select count(*)::int from v_s1 where test_id = (select id from tg)), 0, 'P8 formal test G is not listed');
select is((select count(*)::int from v_s1 where test_id = (select id from th)), 0, 'P9 draft H is not listed');
select is((select count(*)::int from v_s1 where test_id = (select id from ti)), 0, 'P10 archived I is not listed');
select is((select count(*)::int from v_s1 where test_id = (select id from tj)), 0, 'P11 invalidated J is not listed');
select is((select status from v_s1 where test_id = (select id from tk)), 'closed', 'P12a closed K stays listed');
select is((select count(*)::int from v_s1 where test_id = (select id from tl)), 0, 'P13b Y2-only L not visible to Y3 student');
select is((select count(*)::int from v_s1 where test_id = (select id from tm)), 1, 'M1 multi-audience M listed exactly once');
select is((select question_count from v_s1 where test_id = (select id from tm)), 7::bigint, 'M2 question_count independent of audience fan-out (7)');
select ok(not (select content_allowed from v_s1 where test_id = (select id from tn)), 'P18 plan-gated N: content_allowed=false without the plan');

select throws_ok(
  format('select public.start_attempt(%L, %L::uuid)', (select id from tk), 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbb0012'),
  null, 'test_window_closed', 'P12b start_attempt refuses closed K (authority unchanged)'
);

select test_helpers.as_runner();
select test_helpers.as_user((select id from adm));
select public.grant_access((select id from s1), 'test', null, (select id from tn), null);
select test_helpers.as_user((select id from s1));
select ok((select content_allowed from public.list_student_mock_tests() where test_id = (select id from tn)), 'P19 grant overrides plan gate → content_allowed=true');

-- S2 (Y2) ------------------------------------------------------------------
select test_helpers.as_user((select id from s2));
create temp table v_s2 as select * from public.list_student_mock_tests();
grant select on v_s2 to authenticated;
select ok(exists (select 1 from v_s2 where test_id = (select id from tl)), 'P13a S2 sees Y2 test L');
select is((select count(*)::int from v_s2 where test_id in ((select id from ta), (select id from tb), (select id from tc), (select id from td))), 0, 'P13c S2 sees none of A–D');
select ok(
  (select count(*) = 1 and bool_and(test_year_number = 3 and test_year_id = (select y3 from yrs3)) from v_s2 where test_id = (select id from tm)),
  'M3 cross-year M returns its source test year (Y3) to the Y2 student, once'
);

-- S3 / S4 / anon -----------------------------------------------------------
select test_helpers.as_user((select id from s3));
select is((select count(*)::int from public.list_student_mock_tests()), 0, 'P15 non-active account gets 0 rows');
select test_helpers.as_user((select id from s4));
select is((select count(*)::int from public.list_student_mock_tests()), 0, 'P14 inactive enrollment without grant gets 0 rows');

-- S5 restriction -------------------------------------------------------------
select test_helpers.as_user((select id from s5));
select ok(
  (select count(*) = 1 and bool_and(content_allowed = false) from public.list_student_mock_tests() where test_id = (select id from ta)),
  'P17 restriction: A listed with content_allowed=false'
);

-- S6 grant-only ---------------------------------------------------------------
select test_helpers.as_user((select id from s6));
select ok(
  (select count(*) = 1 and bool_and(test_year_number = 3 and test_year_id = (select y3 from yrs3)) from public.list_student_mock_tests() where test_id = (select id from te)),
  'P5/P21 S6 (Y2) sees grant-only E once, with source year Y3'
);
select is((select count(*)::int from public.list_student_mock_tests() where test_id = (select id from tf)), 0, 'P7b revoked-grant F is not listed for anyone else either');

select test_helpers.as_anon();
select throws_ok($$ select * from public.list_student_mock_tests() $$, null, null, 'P16 anon is denied');

-- AUD-01: a real attempt + answer rows for S1 (existing exam RPCs, no new model),
-- so the attempt_answers checksum is not trivially empty.
select test_helpers.as_runner();
select test_helpers.make_published_test(
  (select topic_id from topics235 where year_id = (select y3 from yrs3)), (select y3 from yrs3), 3
) as id into temp tx_attempt_test;
grant select on tx_attempt_test to authenticated;
select test_helpers.as_user((select id from s1));
select public.start_attempt((select id from tx_attempt_test), '11111111-1111-1111-1111-111111111111'::uuid) as payload into temp t_start235;
grant select on t_start235 to authenticated;
select ((select payload from t_start235) ->> 'attempt_id')::uuid as aid,
       (value ->> 'question_version_id')::uuid as qv, ordinality
  into temp t_q235
  from jsonb_array_elements((select payload from t_start235) -> 'questions') with ordinality;
grant select on t_q235 to authenticated;
select public.save_answer(aid, qv, 'A', false, ordinality::bigint, '11111111-1111-1111-1111-111111111111'::uuid) from t_q235 where ordinality <= 2;
select public.submit_attempt((select aid from t_q235 limit 1), '11111111-1111-1111-1111-111111111111'::uuid) as result into temp t_sub235;
select test_helpers.as_runner();
select ok(
  (select count(*) from public.test_attempts where student_id = (select id from s1) and state = 'submitted') >= 1
  and (select count(*) from public.attempt_answers) >= 2,
  'AUD-01 fixture holds a submitted attempt with answer rows'
);

-- P20 read-only guarantee ------------------------------------------------------
select test_helpers.as_runner();
create temp table chk_before as
select
  (select md5(coalesce(string_agg(t::text, '|' order by t.id), '')) from public.test_attempts t) as att,
  (select md5(coalesce(string_agg(t::text, '|' order by t.id), '')) from public.attempt_answers t) as ans,
  (select md5(coalesce(string_agg(t::text, '|' order by t.test_id, t.year_id), '')) from public.test_audiences t) as aud,
  (select md5(coalesce(string_agg(t::text, '|' order by t.id), '')) from public.access_grants t) as grants,
  (select md5(coalesce(string_agg(t.id::text || coalesce(t.question_version_id::text, ''), '|' order by t.id), '')) from public.test_questions t) as frozen;

do $$
declare r record;
begin
  for r in select id from (select id from s1 union all select id from s2 union all select id from s3
                           union all select id from s4 union all select id from s5 union all select id from s6) x loop
    perform test_helpers.as_user(r.id);
    perform count(*) from public.list_student_mock_tests();
  end loop;
  perform test_helpers.as_runner();
end $$;
create temp table chk_after as
select
  (select md5(coalesce(string_agg(t::text, '|' order by t.id), '')) from public.test_attempts t) as att,
  (select md5(coalesce(string_agg(t::text, '|' order by t.id), '')) from public.attempt_answers t) as ans,
  (select md5(coalesce(string_agg(t::text, '|' order by t.test_id, t.year_id), '')) from public.test_audiences t) as aud,
  (select md5(coalesce(string_agg(t::text, '|' order by t.id), '')) from public.access_grants t) as grants,
  (select md5(coalesce(string_agg(t.id::text || coalesce(t.question_version_id::text, ''), '|' order by t.id), '')) from public.test_questions t) as frozen;
select is(
  (select (b.att, b.ans, b.aud, b.grants, b.frozen)::text from chk_before b),
  (select (a.att, a.ans, a.aud, a.grants, a.frozen)::text from chk_after a),
  'P20 RPC calls leave attempts (scores/ranks), attempt_answers, audiences, grants and frozen versions unchanged'
);

-- ACL / definer posture -----------------------------------------------------------
select ok(not has_function_privilege('anon', 'public.list_student_mock_tests()', 'execute'), 'ACL anon cannot execute');
select ok(has_function_privilege('authenticated', 'public.list_student_mock_tests()', 'execute'), 'ACL authenticated can execute');
select ok(has_function_privilege('service_role', 'public.list_student_mock_tests()', 'execute'), 'ACL service_role can execute');
select ok(
  (select p.prosecdef and exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%')
   from pg_proc p where p.oid = 'public.list_student_mock_tests()'::regprocedure),
  'DEFINER with pinned search_path'
);
select ok(
  not (select p.proretset is false from pg_proc p where p.oid = 'public.list_student_mock_tests()'::regprocedure)
  and (select pg_get_function_result(p.oid) like '%content_allowed boolean%' from pg_proc p where p.oid = 'public.list_student_mock_tests()'::regprocedure),
  'new return contract includes content_allowed'
);

select * from finish();
rollback;
