-- R2 / #25 D3: authorize_study_object_discard refuses keys that any live or
-- soft-deleted row still references. Defence in depth, not an atomic
-- deletion guarantee. Transaction-scoped fixtures; rolled back.
begin;
select plan(40);

select test_helpers.as_runner();
select * into temp curriculum from test_helpers.make_curriculum();
select test_helpers.make_admin('D3 Main') as id into temp t_main;
select test_helpers.make_limited_admin('D3 Mats', array['manage_materials']) as id into temp t_mats;
select test_helpers.make_limited_admin('D3 Revoked', array['manage_materials']) as id into temp t_revoked;
select test_helpers.make_limited_admin('D3 EditQ', array['edit_questions']) as id into temp t_editq;
select test_helpers.make_limited_admin('D3 Zero', '{}') as id into temp t_zero;
select test_helpers.make_student((select year_id from curriculum), 'D3 Student') as id into temp t_student;
select public.default_tenant()::text as tenant into temp t_tenant;
grant select on curriculum, t_revoked, t_main, t_mats, t_editq, t_zero, t_student, t_tenant to anon, authenticated;

insert into public.material_folders (id, year_id, name, entitlement)
values ('d3d3d3d3-0000-4000-8000-000000000001'::uuid, (select year_id from curriculum), 'D3 folder', 'free');

-- Referenced keys, one per reference column (some soft-deleted).
insert into public.materials (folder_id, title, kind, status, r2_object_key, cover_object_key, file_type)
values ('d3d3d3d3-0000-4000-8000-000000000001'::uuid, 'D3 pdf', 'pdf', 'draft',
        'study-content/d3/material-key', 'study-content/d3/cover-key', 'pdf');
insert into public.ospe_stations (id, title, answer, year_id, subject_id, status, r2_object_key, r2_content_type, r2_byte_size, created_by)
values ('d3d3d3d3-0000-4000-8000-000000000002'::uuid, 'D3 ospe', 'a', (select year_id from curriculum), (select subject_id from curriculum),
        'draft', 'study-content/d3/ospe-active', 'image/png', 10, (select id from t_main));
insert into public.ospe_stations (id, title, answer, year_id, subject_id, status, r2_object_key, r2_content_type, r2_byte_size, created_by, deleted_at, purge_after)
values ('d3d3d3d3-0000-4000-8000-000000000003'::uuid, 'D3 ospe deleted', 'a', (select year_id from curriculum), (select subject_id from curriculum),
        'draft', 'study-content/d3/ospe-deleted', 'image/png', 10, (select id from t_main), now(), now() + interval '30 days');
insert into public.pearl_points (prompt, answer, year_id, subject_id, status, r2_object_key, r2_content_type, r2_byte_size)
values ('p', 'a', (select year_id from curriculum), (select subject_id from curriculum), 'draft', 'study-content/d3/pearl-key', 'application/pdf', 10);
insert into public.one_liners (title, year_id, status, r2_object_key, r2_content_type, r2_byte_size)
values ('ol', (select year_id from curriculum), 'draft', 'study-content/d3/oneliner-key', 'application/pdf', 10);
update public.profiles set avatar_object_key = 'study-content/avatars/d3-avatar-key' where id = (select id from t_student);
select set_config('medverse.subscription_application_rpc', '1', true);
insert into public.subscription_applications (student_id, amount, year_id, screenshot_object_key)
values ((select id from t_student), 100, (select year_id from curriculum), 'payment-proofs/d3/payment-screenshot-key');

-- 1) Main Admin (reads every class) may still discard an arbitrary unreferenced key
select test_helpers.as_user((select id from t_main));
select is(public.authorize_study_object_discard('study-content/d3/fresh-unreferenced'),
  'study-content/d3/fresh-unreferenced', 'main admin may discard an unreferenced key');

-- 2-4) permission-first: unauthorized callers get the same error whether or not the key is referenced
select test_helpers.as_anon();
select throws_ok($$select public.authorize_study_object_discard('study-content/d3/fresh-unreferenced')$$,
  '42501', null, 'anon cannot call authorize_study_object_discard');
select test_helpers.as_user((select id from t_zero));
select throws_ok($$select public.authorize_study_object_discard('study-content/d3/fresh-unreferenced')$$,
  'permission_denied', 'admin without permission is denied (unreferenced key)');
select throws_ok($$select public.authorize_study_object_discard('study-content/d3/ospe-active')$$,
  'permission_denied', 'admin without permission gets the identical error for a referenced key (no reference oracle)');

-- 5-6) shape denials unchanged
select test_helpers.as_user((select id from t_main));
select throws_ok($$select public.authorize_study_object_discard('not-study-content/x')$$,
  'study_object_denied', 'bad prefix denied');
select throws_ok($$select public.authorize_study_object_discard(null)$$,
  'study_object_denied', 'null key denied');

-- 7-13) referenced keys are refused with the same generic error as the shape denial
select throws_ok($$select public.authorize_study_object_discard('study-content/d3/material-key')$$,
  'study_object_denied', 'materials.r2_object_key is protected');
select throws_ok($$select public.authorize_study_object_discard('study-content/d3/cover-key')$$,
  'study_object_denied', 'materials.cover_object_key is protected');
select throws_ok($$select public.authorize_study_object_discard('study-content/d3/ospe-active')$$,
  'study_object_denied', 'active OSPE key is protected');
select throws_ok($$select public.authorize_study_object_discard('study-content/d3/ospe-deleted')$$,
  'study_object_denied', 'soft-deleted OSPE key is protected');
select throws_ok($$select public.authorize_study_object_discard('study-content/d3/pearl-key')$$,
  'study_object_denied', 'pearl key is protected');
select throws_ok($$select public.authorize_study_object_discard('study-content/d3/oneliner-key')$$,
  'study_object_denied', 'one-liner key is protected');
select throws_ok($$select public.authorize_study_object_discard('study-content/avatars/d3-avatar-key')$$,
  'study_object_denied', 'profile avatar key is protected');

-- 14) payment screenshots are covered by the shared helper (prefix cannot pass the shape check)
select test_helpers.as_runner();
select ok(public.r2_object_still_referenced('payment-proofs/d3/payment-screenshot-key'),
  'payment screenshot key is covered by the reference helper');

-- 15-17) edit_questions cleanup retains all keys, including own-prefix keys
insert into public.ospe_stations (id, title, answer, year_id, subject_id, status, r2_object_key, r2_content_type, r2_byte_size, created_by)
values ('d3d3d3d3-0000-4000-8000-000000000004'::uuid, 'D3 ospe own', 'a', (select year_id from curriculum), (select subject_id from curriculum),
        'draft', format('study-content/%s/%s/referenced', (select tenant from t_tenant), (select id from t_editq)),
        'image/png', 10, (select id from t_main));
select test_helpers.as_user((select id from t_editq));
select throws_ok(format($f$select public.authorize_study_object_discard(%L)$f$,
  format('study-content/%s/%s/fresh', (select tenant from t_tenant), (select id from t_editq))),
  'permission_denied', 'edit_questions fresh own-prefix key is retained');
select throws_ok(format($f$select public.authorize_study_object_discard(%L)$f$,
  format('study-content/%s/%s/referenced', (select tenant from t_tenant), (select id from t_editq))),
  'permission_denied', 'edit_questions referenced own-prefix key is denied identically');
select throws_ok($$select public.authorize_study_object_discard('study-content/d3/fresh-unreferenced')$$,
  'permission_denied', 'edit_questions outside its own prefix is still denied');

-- 18-20) raw-DML reattachment: a second row holding the same key keeps it protected
select test_helpers.as_user((select id from t_main));
select lives_ok(format($f$insert into public.ospe_stations (title, answer, year_id, subject_id, status, r2_object_key, r2_content_type, r2_byte_size, created_by)
  values ('D3 second', 'a', %L, %L, 'draft', 'study-content/d3/shared-key', 'image/png', 10, %L)$f$,
  (select year_id from curriculum), (select subject_id from curriculum), (select id from t_main)),
  'a second row can be attached to a key through raw DML (why D3 is only defence in depth)');
select test_helpers.as_runner();
update public.ospe_stations set deleted_at = now(), purge_after = now() + interval '30 days'
  where r2_object_key = 'study-content/d3/shared-key';
select test_helpers.as_user((select id from t_main));
select throws_ok($$select public.authorize_study_object_discard('study-content/d3/shared-key')$$,
  'study_object_denied', 'a soft-deleted row still protects its key');
select test_helpers.as_runner();
delete from public.ospe_stations where r2_object_key = 'study-content/d3/shared-key';
select test_helpers.as_user((select id from t_main));
select is(public.authorize_study_object_discard('study-content/d3/shared-key'),
  'study-content/d3/shared-key', 'once no row references the key it may be discarded');

-- Limited-admin foreign and own-prefix keys must be denied before reference lookup.
-- t_mats holds manage_materials but is assigned ONLY to a different class; the
-- referenced keys above live in the curriculum class. Referenced and
-- unreferenced foreign keys must give the identical error.
select test_helpers.as_user((select id from t_main));
select public.set_admin_year_assignments((select id from t_mats), array[(select id from public.years where year_number = 2)]);
select test_helpers.as_user((select id from t_mats));
select throws_ok($$select public.authorize_study_object_discard('study-content/d3/material-key')$$,
  'permission_denied', 'limited admin: key referenced in an inaccessible class gives permission_denied');
select throws_ok($$select public.authorize_study_object_discard('study-content/d3/never-used-key')$$,
  'permission_denied', 'limited admin: unreferenced well-shaped foreign key gives the identical permission_denied');
select throws_ok($$select public.authorize_study_object_discard('study-content/d3/ospe-deleted')$$,
  'permission_denied', 'limited admin: soft-deleted foreign reference gives the identical permission_denied');
select throws_ok($$select public.authorize_study_object_discard('study-content/d3/fresh-unreferenced')$$,
  'permission_denied', 'limited admin with manage_materials can no longer discard arbitrary foreign keys');
select throws_ok(format($f$select public.authorize_study_object_discard(%L)$f$,
  format('study-content/%s/%s/fresh-own', (select tenant from t_tenant), (select id from t_mats))),
  'permission_denied', 'limited admin fresh own-prefix key is retained');
select test_helpers.as_user((select id from t_zero));
select throws_ok(format($f$select public.authorize_study_object_discard(%L)$f$,
  format('study-content/%s/%s/fresh-own', (select tenant from t_tenant), (select id from t_zero))),
  'permission_denied', 'no permission: own-prefix key is still denied');

-- Revocation: an admin who loses the permission loses discard authority on own keys.
select test_helpers.as_runner();
delete from public.admin_permissions where admin_id = (select id from t_revoked);
select test_helpers.as_user((select id from t_revoked));
select throws_ok(format($f$select public.authorize_study_object_discard(%L)$f$,
  format('study-content/%s/%s/fresh-own', (select tenant from t_tenant), (select id from t_revoked))),
  'permission_denied', 'revoked permission: own-prefix key is denied');

-- Own-prefix key referenced by a Year 1 row is outside the Year 2 admin's scope.
select test_helpers.as_runner();
insert into public.ospe_stations (id, title, answer, year_id, subject_id, status, r2_object_key, r2_content_type, r2_byte_size, created_by)
values ('d3d3d3d3-0000-4000-8000-000000000005'::uuid, 'D3 ospe mats own', 'a', (select year_id from curriculum), (select subject_id from curriculum),
        'draft', format('study-content/%s/%s/referenced', (select tenant from t_tenant), (select id from t_mats)),
        'image/png', 10, (select id from t_main));
select test_helpers.as_user((select id from t_mats));
select throws_ok(format($f$select public.authorize_study_object_discard(%L)$f$,
  format('study-content/%s/%s/referenced', (select tenant from t_tenant), (select id from t_mats))),
  'permission_denied', 'cross-class referenced own-prefix key is denied identically to fresh own key');
select throws_ok(format($f$select public.authorize_study_object_discard(%L)$f$,
  format('study-content/%s/%s/fresh-own', (select tenant from t_tenant), (select id from t_editq))),
  'permission_denied', 'another admin''s prefix cannot be discarded');
select ok(not public.admin_can_access_year((select year_id from curriculum)),
  'limited admin cannot access the own-prefix reference class');
select test_helpers.as_runner();
update public.ospe_stations set deleted_at = now(), purge_after = now() + interval '30 days'
where id = 'd3d3d3d3-0000-4000-8000-000000000005'::uuid;
select test_helpers.as_user((select id from t_mats));
select throws_ok(format($f$select public.authorize_study_object_discard(%L)$f$,
  format('study-content/%s/%s/referenced', (select tenant from t_tenant), (select id from t_mats))),
  'permission_denied', 'cross-class soft-deleted own-prefix reference is denied identically');
select test_helpers.as_user((select id from t_main));
select public.set_admin_year_assignments((select id from t_mats), array[(select year_id from curriculum)]);
select test_helpers.as_user((select id from t_mats));
select throws_ok(format($f$select public.authorize_study_object_discard(%L)$f$,
  format('study-content/%s/%s/referenced', (select tenant from t_tenant), (select id from t_mats))),
  'permission_denied', 'limited admin in-scope own-prefix reference also denied');
select test_helpers.as_user((select id from t_main));
select is(public.authorize_study_object_discard('study-content/d3/never-used-key'), 'study-content/d3/never-used-key',
  'main admin unreferenced vs referenced remains distinguishable only to the main admin');
select throws_ok($$select public.authorize_study_object_discard('study-content/d3/material-key')$$,
  'study_object_denied', 'main admin: referenced key denied');

-- attributes and grants unchanged
select test_helpers.as_runner();
select ok((select prosecdef from pg_proc where oid = 'public.authorize_study_object_discard(text)'::regprocedure), 'still security definer');
select is((select provolatile::text from pg_proc where oid = 'public.authorize_study_object_discard(text)'::regprocedure), 's', 'still stable');
select is((select proconfig from pg_proc where oid = 'public.authorize_study_object_discard(text)'::regprocedure), array['search_path=public'], 'search_path unchanged');
select ok(not has_function_privilege('anon', 'public.authorize_study_object_discard(text)', 'execute'), 'anon has no execute');
select ok(has_function_privilege('authenticated', 'public.authorize_study_object_discard(text)', 'execute'), 'authenticated keeps execute');
select ok(has_function_privilege('service_role', 'public.authorize_study_object_discard(text)', 'execute'), 'service_role keeps execute');

select * from finish();
rollback;
