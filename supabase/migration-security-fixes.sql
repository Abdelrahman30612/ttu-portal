-- ============================================================================
-- TTU Portal — Migration إصلاحات الأمان والبيانات
-- ----------------------------------------------------------------------------
-- شغّل الملف ده مرة واحدة في Supabase Dashboard → SQL Editor → Run على
-- قاعدة بيانات قائمة (بعد migration-full-control.sql)، وقبل نشر كود
-- الواجهة الجديد. آمن على البيانات الحالية وآمن لإعادة التشغيل:
-- لا يحذف حسابات أو مواد أو درجات، ولا يعيد بذرة أي بيانات.
--
-- الإصلاحات:
--   1. teaches()/enrolled(): coalesce(..., false) + شرط صريح
--      role + status='approved' — الدكتور rejected/pending لم يعد يقدر
--      ينشئ كويزات أو يقرأ الأسئلة حتى لو مواده لسه مربوطة.
--      (السبب: app_role() ترجع null لغير المعتمد، وif not null في
--      PL/pgSQL لا تدخل فرع الرفض.)
--   2. get_my_quiz_result()/submit_quiz(): نفس إصلاح null، وآخر موعد
--      الكويز محسوب بتوقيت Africa/Cairo لا UTC.
--   3. حذف مادة عليها محاولات/درجات ممنوع صراحة في guard trigger.
--   4. approve_registration تقبل إعادة النظر في طلب rejected.
--   5. admin_delete_user(): حذف حساب الدخول نفسه من auth.users
--      (فيتحرر البريد لإعادة التسجيل) بصلاحية المسؤول فقط، من غير
--      service_role في الواجهة.
--   6. app_meta + علامة seed_applied: إعادة تشغيل schema.sql أو
--      migration-cohorts.sql بعد كده لا تعيد مواد/برامج حذفها
--      المسؤول ولا تلغي استبعادات مواد الطلاب.
--
-- ⚠️ الملف ده كان آخر مرحلة وآمن لإعادة التشغيل، لكن بعد ترقية
-- migration-faculties.sql (الكليتان + مادة لكل فرقة واحدة + فتح الدكتور
-- لمادته) إعادة تشغيله ممنوعة: الحارس تحت بيوقف التنفيذ فورًا عشان ما
-- يرجّعش guard_subject_delete القديمة. للترقية من حالتك الحالية شغّل
-- migration-faculties.sql، ولو شغّلت الملف ده بالغلط بعدها شغّل
-- migration-faculties.sql تاني عشان يرجّع الدوال الأحدث.
-- ============================================================================

do $$
begin
  if to_regclass('public.faculties') is not null
     or to_regprocedure('public.doctor_search_students(uuid, text)') is not null
     or to_regprocedure('public.set_subject_cohort(uuid, uuid)') is not null then
    raise exception 'ممنوع إعادة تشغيل migration-security-fixes.sql: قاعدة البيانات مترقية لمرحلة الكليتين (migration-faculties.sql)، وإعادة تشغيله هترجّع دوال أقدم. لا تشغّله تاني — قاعدتك محدثة أصلًا، ولو كنت شغّلته بالغلط شغّل migration-faculties.sql بعده عشان يرجّع الدوال الأحدث.';
  end if;
end $$;

begin;

-- علامات البذرة: قاعدة قائمة = لا بذرة جديدة أبدًا
create table if not exists public.app_meta (
  key text primary key,
  value text not null default '',
  created_at timestamptz not null default now()
);
alter table public.app_meta enable row level security;
drop policy if exists app_meta_admin on public.app_meta;
create policy app_meta_admin on public.app_meta for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
revoke all on public.app_meta from public, anon;
grant select, insert, update, delete on public.app_meta to authenticated;
insert into public.app_meta (key, value) values
  ('seed_applied', 'existing-db'),
  ('cohorts_backfill_applied', 'existing-db')
on conflict (key) do nothing;

create or replace function public.teaches(p_subject_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  -- coalesce(..., false) أساسية: app_role() ترجع null لغير المعتمد
  -- (pending/rejected)، وnull في شروط PL/pgSQL (if not ...) لا تُعامل
  -- كـfalse فكان الدكتور المرفوض يقدر ينشئ كويزات ويقرأ الأسئلة.
  select coalesce(
    exists (
      select 1 from public.profiles me
      where me.id = auth.uid() and me.role = 'doctor' and me.status = 'approved'
    )
    and exists (
      select 1 from public.doctor_subjects
      where doctor_id = auth.uid() and subject_id = p_subject_id
    ),
    false
  )
$$;

-- المواد الفعلية للطالب = (مواد فرقته − المستبعدة) ∪ مواده الإضافية.
create or replace function public.enrolled(p_subject_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(
    exists (
      select 1 from public.profiles me2
      where me2.id = auth.uid() and me2.role = 'student' and me2.status = 'approved'
    )
    and (
    exists (
      select 1 from public.student_subjects
      where student_id = auth.uid() and subject_id = p_subject_id
    )
    or exists (
      select 1
      from public.profiles me
      join public.cohort_subjects cs on cs.cohort_id = me.cohort_id
      where me.id = auth.uid()
        and cs.subject_id = p_subject_id
        and not (p_subject_id = any (me.excluded_subject_ids))
    )
  ), false)
$$;

revoke all on function public.teaches(uuid), public.enrolled(uuid) from public, anon;
grant execute on function public.teaches(uuid), public.enrolled(uuid) to authenticated;

-- profiles_select: شرط دكتور معتمد صريح (لا اعتماد على null في OR)
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated using (
  id = auth.uid()
  or public.is_admin()
  or (
    coalesce(public.app_role() = 'doctor', false)
    and role = 'student'
    and status = 'approved'
    and exists (
      select 1 from public.doctor_subjects ds
      where ds.doctor_id = auth.uid()
        and (
          exists (
            select 1 from public.student_subjects ss
            where ss.student_id = profiles.id and ss.subject_id = ds.subject_id
          )
          or exists (
            select 1 from public.cohort_subjects cs
            where cs.subject_id = ds.subject_id
              and cs.cohort_id = profiles.cohort_id
              and not (ds.subject_id = any (profiles.excluded_subject_ids))
          )
        )
    )
  )
);

create or replace function public.guard_subject_delete()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_lectures int; v_quizzes int; v_doctors int; v_students int; v_cohorts int; v_requests int; v_attempts int;
begin
  select count(*) into v_lectures from public.lectures where subject_id = old.id;
  select count(*) into v_quizzes from public.quizzes where subject_id = old.id;
  select count(*) into v_doctors from public.doctor_subjects where subject_id = old.id;
  select count(*) into v_students from public.student_subjects where subject_id = old.id;
  select count(*) into v_cohorts from public.cohort_subjects where subject_id = old.id;
  select count(*) into v_requests from public.profiles
  where old.id = any (requested_subject_ids)
     or old.id = any (excluded_subject_ids);
  select count(*) into v_attempts
  from public.quiz_attempts a
  join public.quizzes q on q.id = a.quiz_id
  where q.subject_id = old.id;
  if v_lectures + v_quizzes + v_doctors + v_students + v_cohorts + v_requests + v_attempts > 0 then
    raise exception 'لا يمكن حذف المادة «%»: مرتبطة بـ % محاضرة و% كويز و% محاولة/درجة طالب و% دكتور و% طالب إضافي و% فرقة و% طلب/استبعاد — شيل الروابط الأول (حذف المادة كان هيمسح درجات الطلاب)',
      old.name, v_lectures, v_quizzes, v_attempts, v_doctors, v_students, v_cohorts, v_requests;
  end if;
  return old;
end;
$$;

drop trigger if exists subjects_delete_guard on public.subjects;
create trigger subjects_delete_guard
  before delete on public.subjects
  for each row execute function public.guard_subject_delete();
drop trigger if exists subjects_delete_guard on public.subjects;
create trigger subjects_delete_guard
  before delete on public.subjects
  for each row execute function public.guard_subject_delete();
revoke all on function public.guard_subject_delete() from public, anon, authenticated;

-- موافقة المسؤول على طلب تسجيل في transaction واحدة: المواد النهائية
-- اللي اختارها الطالب تصبح مواده الفعلية بالضبط.
create or replace function public.approve_registration(p_student_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles%rowtype;
  v_program_id uuid;
  v_cohort_id uuid;
  v_selected uuid[];
  v_defaults uuid[];
begin
  if not public.is_admin() then
    raise exception 'الموافقة على طلبات التسجيل للمسؤول فقط';
  end if;
  select * into v_profile from public.profiles where id = p_student_id;
  if not found or v_profile.role <> 'student' or v_profile.status not in ('pending', 'rejected') then
    raise exception 'طلب التسجيل غير موجود أو سبق اعتماده';
  end if;

  v_program_id := coalesce(
    v_profile.program_id,
    (select s.program_id from public.subjects s
     where s.id = any (v_profile.requested_subject_ids) limit 1),
    (select id from public.programs order by sort_order, created_at limit 1)
  );
  if v_program_id is null then
    raise exception 'لا يوجد أي برنامج في المنصة — ضيف برنامجًا الأول';
  end if;

  v_cohort_id := v_profile.cohort_id;
  if v_cohort_id is null or not exists (
    select 1 from public.cohorts
    where id = v_cohort_id and program_id = v_program_id
  ) then
    select id into v_cohort_id from public.cohorts
    where program_id = v_program_id
    order by (cohort_number is null), cohort_number, sort_order, created_at
    limit 1;
  end if;
  if v_cohort_id is null then
    raise exception 'لا توجد أي فرقة لهذا البرنامج — ضيف فرقة الأول';
  end if;

  select coalesce(array_agg(cs.subject_id), '{}') into v_defaults
  from public.cohort_subjects cs
  where cs.cohort_id = v_cohort_id;

  select coalesce(array_agg(s.id), '{}') into v_selected
  from public.subjects s
  where s.id = any (v_profile.requested_subject_ids)
    and s.program_id = v_program_id;
  if cardinality(v_profile.requested_subject_ids) = 0 then
    v_selected := v_defaults;
  end if;

  delete from public.student_subjects where student_id = p_student_id;
  insert into public.student_subjects (student_id, subject_id)
  select p_student_id, sid
  from unnest(v_selected) as sid
  where not (sid = any (v_defaults))
  on conflict do nothing;

  update public.profiles
  set role = 'student',
      status = 'approved',
      program_id = v_program_id,
      cohort_id = v_cohort_id,
      requested_subject_ids = '{}',
      excluded_subject_ids = coalesce(
        (select array_agg(d) from unnest(v_defaults) as d
         where not (d = any (v_selected))),
        '{}'
      )
  where id = p_student_id;
end;
$$;

revoke all on function public.approve_registration(uuid) from public, anon;
grant execute on function public.approve_registration(uuid) to authenticated;

revoke all on function public.approve_registration(uuid) from public, anon;
grant execute on function public.approve_registration(uuid) to authenticated;

-- تفاصيل إجابات الطالب بعد التسليم فقط: لا تصل الإجابات الصحيحة قبل
-- وجود محاولة مسجلة باسمه، ولا يرى محاولات غيره.
create or replace function public.get_my_quiz_result(p_quiz_id uuid)
returns table (
  "position" int,
  text text,
  options text[],
  student_answer int,
  correct_index int,
  points int,
  earned_points int
)
language plpgsql stable security definer set search_path = public as $$
declare
  v_attempt public.quiz_attempts%rowtype;
begin
  if coalesce(public.app_role() <> 'student', true) then
    raise exception 'تفاصيل الإجابات للطالب صاحب المحاولة فقط';
  end if;
  select * into v_attempt
  from public.quiz_attempts
  where quiz_id = p_quiz_id and student_id = auth.uid();
  if not found then
    raise exception 'لا توجد محاولة مسجلة لك في هذا الكويز';
  end if;
  return query
    select q.position, q.text, q.options,
           v_attempt.answers[q.position + 1],
           q.correct_index, q.points,
           case when v_attempt.answers[q.position + 1] = q.correct_index
                then q.points else 0 end
    from public.quiz_questions q
    where q.quiz_id = p_quiz_id
    order by q.position, q.id;
end;
$$;

revoke all on function public.get_my_quiz_result(uuid) from public, anon;
grant execute on function public.get_my_quiz_result(uuid) to authenticated;

revoke all on function public.get_my_quiz_result(uuid) from public, anon;
grant execute on function public.get_my_quiz_result(uuid) to authenticated;

-- تسليم الكويز والتصحيح على السيرفر. مرة واحدة، قبل آخر موعد،
-- وللطالب المسجل في المادة والمعتمد فقط.
create or replace function public.submit_quiz(p_quiz_id uuid, p_answers int[])
returns table (score int, total int)
language plpgsql security definer set search_path = public as $$
declare
  v_quiz public.quizzes%rowtype;
  v_score int := 0;
  v_total int := 0;
  v_count int := 0;
begin
  if coalesce(public.app_role() <> 'student', true) then
    raise exception 'تسليم الكويز للطلاب المعتمدين فقط';
  end if;
  select * into v_quiz from public.quizzes where id = p_quiz_id;
  if not found then
    raise exception 'الكويز غير موجود';
  end if;
  if not public.enrolled(v_quiz.subject_id) then
    raise exception 'أنت غير مسجل في مادة هذا الكويز';
  end if;
  if v_quiz.due is not null and v_quiz.due < (now() at time zone 'Africa/Cairo')::date then
    raise exception 'انتهى موعد تسليم هذا الكويز';
  end if;
  select count(*), coalesce(sum(points), 0) into v_count, v_total
  from public.quiz_questions where quiz_id = p_quiz_id;
  if v_count = 0 then
    raise exception 'الكويز بلا أسئلة';
  end if;
  if p_answers is null or cardinality(p_answers) <> v_count
     or exists (select 1 from unnest(p_answers) a where a is null or a < 0 or a > 3) then
    raise exception 'إجابات غير صالحة';
  end if;
  select coalesce(sum(q.points), 0) into v_score
  from public.quiz_questions q
  where q.quiz_id = p_quiz_id
    and p_answers[q.position + 1] = q.correct_index;
  insert into public.quiz_attempts (quiz_id, student_id, answers, score, total)
  values (p_quiz_id, auth.uid(), p_answers, v_score, v_total);
  return query select v_score, v_total;
exception
  when unique_violation then
    raise exception 'سبق أن سلّمت هذا الكويز، ولا يمكن حله مرة أخرى';
end;
$$;

revoke all on function public.submit_quiz(uuid, int[]) from public, anon;
grant execute on function public.submit_quiz(uuid, int[]) to authenticated;

-- حذف حساب مستخدم نهائيًا: profile + حساب الدخول في auth.users،
-- فيتحرر البريد ويقدر يسجل من جديد. للمسؤول المعتمد فقط، ولا يحذف
-- نفسه ولا مسؤولًا آخر. security definer لأن حذف auth.users يحتاج
-- صلاحيات مالك الدالة (postgres في SQL Editor) — لا service_role
-- في الواجهة. حذف auth.users ي cascade على profiles وارتباطاتها.
create or replace function public.admin_delete_user(p_user_id uuid)
returns void
language plpgsql security definer set search_path = public, auth as $$
declare
  v_target public.profiles%rowtype;
begin
  if not public.is_admin() then
    raise exception 'حذف الحسابات للمسؤول فقط';
  end if;
  if p_user_id = auth.uid() then
    raise exception 'لا يمكنك حذف حسابك بنفسك';
  end if;
  select * into v_target from public.profiles where id = p_user_id;
  if not found then
    raise exception 'الحساب غير موجود';
  end if;
  if v_target.role = 'admin' then
    raise exception 'لا يمكن حذف حساب مسؤول من المنصة';
  end if;
  delete from auth.users where id = p_user_id;
  -- لو حساب الدخول كان محذوفًا أصلًا من اللوحة، احذف الـprofile الباقي
  delete from public.profiles where id = p_user_id;
end;
$$;

revoke all on function public.admin_delete_user(uuid) from public, anon;
grant execute on function public.admin_delete_user(uuid) to authenticated;

commit;
