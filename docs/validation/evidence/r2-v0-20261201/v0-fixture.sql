do $$
declare c record; v_y2 uuid; v_s2 uuid; a_ok uuid; a_no uuid; a_none uuid; a_main uuid;
begin
  select * into c from test_helpers.make_curriculum();
  select id into v_y2 from public.years where year_number=2;
  insert into public.subjects(year_id,name) values (v_y2,'V0_Y2_'||gen_random_uuid()) returning id into v_s2;
  a_main := test_helpers.make_admin('V0 Main');
  a_ok := test_helpers.make_limited_admin('V0 Admin Y1', array['manage_materials']);
  a_no := test_helpers.make_limited_admin('V0 Admin Unassigned', array['manage_materials']);
  a_none := test_helpers.make_limited_admin('V0 Admin NoPerm', '{}');
  perform test_helpers.as_user(a_main);
  perform public.set_admin_year_assignments(a_ok, array[c.year_id]);
  perform public.set_admin_year_assignments(a_none, array[c.year_id]);
  perform test_helpers.as_runner();
  create table if not exists public.v0_fx(k text primary key, v text);
  truncate public.v0_fx;
  insert into public.v0_fx values ('y1',c.year_id::text),('s1',c.subject_id::text),('y2',v_y2::text),('s2',v_s2::text),('a_main',a_main::text),('a_ok',a_ok::text),('a_no',a_no::text),('a_none',a_none::text);
end $$;
select json_object_agg(k,v) from public.v0_fx;
