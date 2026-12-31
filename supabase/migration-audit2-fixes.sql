-- ============================================================================
-- TTU Portal — Migration إصلاحات الاختبار الثاني (Audit 2 fixes)
-- ----------------------------------------------------------------------------
-- شغّل الملف ده في Supabase SQL Editor بعد migration-audit-fixes.sql
-- وقبل نشر كود الواجهة الجديد. آمن لإعادة التشغيل وفي transaction واحدة:
-- لو وقف برسالة، مفيش أي تغيير اتحفظ.
--
-- ترتيب الترقية الكامل (للأمام فقط):
--   migration-cohorts.sql ← migration-signup-subjects.sql
--   ← migration-full-control.sql ← migration-security-fixes.sql
--   ← migration-faculties.sql ← migration-audit-fixes.sql
--   ← migration-audit2-fixes.sql (الملف ده) ← نشر الواجهة الجديدة.
-- قاعدة جديدة من schema.sql الحالي فيها كل الإصلاحات دي أصلًا،
-- وتشغيل الملف ده عليها آمن (idempotent) لكنه مش مطلوب.
--
-- أهم الإصلاحات:
--   1. كسر تكرار RLS اللانهائي بين quizzes وquiz_attempts بدالة
--      security definer اسمها has_my_attempt().
--   2. بريد طلاب الدكتور ما عادش يوصله: profiles_select للدكتور اتشالت،
--      وبيانات الطلاب/الدكاترة اللي يحتاجها بتيجي بـRPC بلا بريد
--      (visible_profiles_no_email).
--   3. تجميد الكويز وأسئلته بعد أول محاولة، ومنع الإنشاء/التعديل
--      المباشر للكويزات والأسئلة (create_quiz/update_quiz بس)،
--      ومزامنة المجاميع بـtrigger، وترتيب أسئلة متسلسل مفروض.
--   4. محاضرات الدكتور: التعديل/الحذف للمالك (أو المسؤول، أو دكتور
--      المادة للمحاضرة اليتيمة بلا دكتور)، ونوع الرابط يطابق الرابط.
--   5. موافقة التسجيل لا تخمّن برنامج/فرقة/مواد: الناقص يُرفض برسالة
--      عربية واضحة، وhandle_new_user يحتفظ بالبرنامج الصالح لو الفرقة
--      اتحذفت، وحد المواد المختارة 100 موحّد مع الواجهة، وحد
--      الاستبعادات اترفع لـ1000 فالموافقة ما تكسرش مع فرق كبيرة.
--   6. admin_delete_user ينضّف حساب دخول يتيم بلا profile.
--   7. قائمة طلاب مادة الدكتور بلا حد 2000 (الواجهة بتصفّحها).
-- ============================================================================

-- ⚠️ حارس مرحلة: الملف ده بعد الكليتين وإصلاحات الاختبار الأول.
do $$
begin
  if to_regclass('public.faculties') is null
     or to_regprocedure('public.set_subject_cohort(uuid, uuid)') is null
     or not exists (
       select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'subjects'
         and column_name = 'cohort_id' and is_nullable = 'NO'
     ) then
    raise exception 'شغّل الـmigrations الناقصة بالترتيب الأول لحد migration-audit-fixes.sql وبعدين شغّل migration-audit2-fixes.sql — راجع README. مفيش أي تغيير اتحفظ.';
  end if;
end $$;

begin;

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

-- ----------------------------------------------------------------------------
-- حدود مصفوفات المواد: المختارة 100 (موحّد مع الواجهة وhandle_new_user)،
-- والمستبعدة 1000 (فرقة كبيرة موادها الافتراضية أكتر من 100 ما تكسرش
-- الموافقة على الطلب).
-- ----------------------------------------------------------------------------
do $$
declare
  v_constraint record;
begin
  for v_constraint in
    select conname from pg_constraint
    where conrelid = 'public.profiles'::regclass
      and contype = 'c'
      and (pg_get_constraintdef(oid) like '%requested_subject_ids%'
           or pg_get_constraintdef(oid) like '%excluded_subject_ids%')
      and conname not in ('profiles_requested_subject_ids_max',
                          'profiles_excluded_subject_ids_max')
  loop
    execute format('alter table public.profiles drop constraint %I', v_constraint.conname);
  end loop;
  if not exists (select 1 from pg_constraint
                 where conname = 'profiles_requested_subject_ids_max') then
    alter table public.profiles
      add constraint profiles_requested_subject_ids_max
      check (cardinality(requested_subject_ids) <= 100);
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'profiles_excluded_subject_ids_max') then
    alter table public.profiles
      add constraint profiles_excluded_subject_ids_max
      check (cardinality(excluded_subject_ids) <= 1000);
  end if;
end $$;

-- ----------------------------------------------------------------------------
-- 1) كسر تكرار RLS: quizzes_select كانت تستعلم quiz_attempts مباشرة،
--    وquiz_attempts_select تستعلم quizzes — تكرار لا نهائي يكسر أي قراءة.
--    has_my_attempt security definer فلا تخضع لسياسات الجدولين.
-- ----------------------------------------------------------------------------
create or replace function public.has_my_attempt(p_quiz_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.quiz_attempts
    where quiz_id = p_quiz_id and student_id = auth.uid()
  )
$$;

create or replace function public.quiz_has_attempts(p_quiz_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.quiz_attempts where quiz_id = p_quiz_id
  )
$$;

revoke all on function public.has_my_attempt(uuid), public.quiz_has_attempts(uuid)
  from public, anon;
grant execute on function public.has_my_attempt(uuid), public.quiz_has_attempts(uuid)
  to authenticated;

drop policy if exists quizzes_select on public.quizzes;
create policy quizzes_select on public.quizzes for select to authenticated using (
  public.is_admin() or public.teaches(subject_id) or public.enrolled(subject_id)
  -- صاحب محاولة مسجلة يفضل شايف اسم الكويز ومادته في درجاته حتى لو
  -- المادة اتقفلت عنه بعد التسليم (بدالة definer لكسر تكرار RLS)
  or public.has_my_attempt(id)
);

-- ----------------------------------------------------------------------------
-- 2) بريد الطلاب لا يصل للدكتور: شيل فرع الدكتور من profiles_select
--    (كان بيوصله صف الطالب كاملًا ببريده)، والواجهة بتجيب اللي تحتاجه
--    بـRPC بلا بريد: نفسه + طلاب مواده + أصحاب محاولات كويزات مواده
--    (حتى لو المادة اتقفلت عنهم بعد التسليم) + دكاترة مواده.
-- ----------------------------------------------------------------------------
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated using (
  id = auth.uid()
  or public.is_admin()
);

create or replace function public.visible_profiles_no_email()
returns table (
  id uuid,
  email text,
  name text,
  role text,
  status text,
  program text,
  cohort int,
  program_id uuid,
  cohort_id uuid,
  requested_subject_ids uuid[],
  excluded_subject_ids uuid[],
  created_at timestamptz
)
language plpgsql stable security definer set search_path = public as $$
begin
  if coalesce(public.app_role() <> 'doctor', true) then
    raise exception 'قائمة الحسابات بلا بريد للدكاترة المعتمدين فقط';
  end if;
  return query
    select p.id, ''::text, p.name, p.role, p.status, p.program, p.cohort,
           p.program_id, p.cohort_id, '{}'::uuid[], p.excluded_subject_ids,
           p.created_at
    from public.profiles p
    where p.id = auth.uid()
       or (
         p.role = 'student' and p.status = 'approved' and (
           exists (
             select 1 from public.doctor_subjects ds
             where ds.doctor_id = auth.uid()
               and (
                 exists (select 1 from public.student_subjects ss
                         where ss.student_id = p.id and ss.subject_id = ds.subject_id)
                 or exists (select 1 from public.cohort_subjects cs
                            where cs.subject_id = ds.subject_id
                              and cs.cohort_id = p.cohort_id
                              and not (ds.subject_id = any (p.excluded_subject_ids)))
               )
           )
           or exists (
             select 1 from public.quiz_attempts a
             join public.quizzes q on q.id = a.quiz_id
             join public.doctor_subjects ds
               on ds.doctor_id = auth.uid() and ds.subject_id = q.subject_id
             where a.student_id = p.id
           )
         )
       )
       or (
         p.role = 'doctor' and p.status = 'approved' and exists (
           select 1 from public.doctor_subjects mine
           join public.doctor_subjects theirs
             on theirs.subject_id = mine.subject_id
           where mine.doctor_id = auth.uid() and theirs.doctor_id = p.id
         )
       )
    order by p.created_at, p.id;
end;
$$;

revoke all on function public.visible_profiles_no_email() from public, anon;
grant execute on function public.visible_profiles_no_email() to authenticated;

-- ----------------------------------------------------------------------------
-- 3) handle_new_user: يحتفظ بالبرنامج الصالح لو الفرقة المرسلة اتحذفت،
--    وحد المواد المختارة 100 موحّد مع الواجهة (كان 50 بيقصّ بصمت).
-- ----------------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_name text := nullif(trim(coalesce(new.raw_user_meta_data ->> 'name', '')), '');
  v_program_id uuid := null;
  v_cohort_id uuid := null;
  v_cohort_program_id uuid := null;
  v_requested uuid[] := '{}';
begin
  begin
    v_cohort_id := nullif(new.raw_user_meta_data ->> 'cohort_id', '')::uuid;
  exception when others then v_cohort_id := null;
  end;
  begin
    v_program_id := nullif(new.raw_user_meta_data ->> 'program_id', '')::uuid;
  exception when others then v_program_id := null;
  end;

  if v_cohort_id is not null then
    select program_id into v_cohort_program_id
    from public.cohorts where id = v_cohort_id;
    if found then
      -- الفرقة الصالحة تحدد برنامجها
      v_program_id := v_cohort_program_id;
    else
      -- الفرقة اتحذفت: صفّرها هي بس، وسيب البرنامج الصالح زي ما هو
      v_cohort_id := null;
    end if;
  end if;

  -- توافق خلفي مع metadata القديمة program + cohort
  if v_program_id is null then
    select id into v_program_id from public.programs
    where lower(trim(name)) = lower(trim(coalesce(new.raw_user_meta_data ->> 'program', '')));
  end if;
  if v_cohort_id is null and v_program_id is not null then
    begin
      select id into v_cohort_id from public.cohorts
      where program_id = v_program_id
        and cohort_number = (new.raw_user_meta_data ->> 'cohort')::int;
    exception when others then v_cohort_id := null;
    end;
  end if;
  if v_program_id is not null and not exists (
    select 1 from public.programs where id = v_program_id
  ) then
    v_program_id := null;
    v_cohort_id := null;
  end if;
  if v_cohort_id is not null and not exists (
    select 1 from public.cohorts
    where id = v_cohort_id and program_id = v_program_id
  ) then
    v_cohort_id := null;
  end if;

  if v_program_id is not null
     and jsonb_typeof(new.raw_user_meta_data -> 'subject_ids') = 'array' then
    select coalesce(array_agg(s.id), '{}')
    into v_requested
    from (
      select distinct lower(value) as raw_id
      from jsonb_array_elements_text(new.raw_user_meta_data -> 'subject_ids')
      where value ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
      limit 100
    ) picked
    join public.subjects s
      on s.id = picked.raw_id::uuid and s.program_id = v_program_id;
  end if;

  insert into public.profiles (
    id, email, name, role, status, program_id, cohort_id, requested_subject_ids
  )
  values (
    new.id,
    lower(new.email),
    left(coalesce(v_name, split_part(new.email, '@', 1)), 100),
    'student',
    'pending',
    v_program_id,
    v_cohort_id,
    v_requested
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

-- ----------------------------------------------------------------------------
-- 4) approve_registration: لا تخمين. برنامج/فرقة ناقصين أو مواد مختارة
--    اتحذفت كلها أو صفر مواد نهائية = رفض برسالة عربية واضحة للمسؤول.
--    الطلب القديم الفارغ المواد ياخد افتراضية فرقته (لو موجودة).
-- ----------------------------------------------------------------------------
create or replace function public.approve_registration(p_student_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles%rowtype;
  v_selected uuid[];
  v_defaults uuid[];
begin
  if not public.is_admin() then
    raise exception 'الموافقة على طلبات التسجيل للمسؤول فقط';
  end if;
  select * into v_profile from public.profiles where id = p_student_id for update;
  if not found or v_profile.role <> 'student' or v_profile.status not in ('pending', 'rejected') then
    raise exception 'طلب التسجيل غير موجود أو سبق اعتماده';
  end if;
  if v_profile.program_id is null
     or not exists (select 1 from public.programs where id = v_profile.program_id) then
    raise exception 'طلب «%» ناقص البرنامج — النظام مش هيخمّن برنامجًا افتراضيًا. ارفض الطلب أو احذفه وخلي الطالب يسجل من جديد باختيار كليته وبرنامجه وفرقته', v_profile.name;
  end if;
  if v_profile.cohort_id is null
     or not exists (select 1 from public.cohorts
                    where id = v_profile.cohort_id
                      and program_id = v_profile.program_id) then
    raise exception 'طلب «%» ناقص الفرقة أو فرقته اتحذفت — النظام مش هيخمّن فرقة افتراضية. ارفض الطلب أو احذفه وخلي الطالب يسجل من جديد', v_profile.name;
  end if;

  select coalesce(array_agg(cs.subject_id), '{}') into v_defaults
  from public.cohort_subjects cs
  where cs.cohort_id = v_profile.cohort_id;

  if cardinality(v_profile.requested_subject_ids) = 0 then
    -- طلب قديم قبل اختيار المواد: افتراضية فرقته
    v_selected := v_defaults;
  else
    select coalesce(array_agg(s.id), '{}') into v_selected
    from public.subjects s
    where s.id = any (v_profile.requested_subject_ids)
      and s.program_id = v_profile.program_id;
    if cardinality(v_selected) = 0 then
      raise exception 'المواد اللي اختارها «%» اتحذفت أو اتنقلت لبرنامج تاني، فالموافقة كانت هتفعّله بصفر مواد. ارفض الطلب أو احذفه وخليه يسجل من جديد', v_profile.name;
    end if;
  end if;
  if cardinality(v_selected) = 0 then
    raise exception 'فرقة «%» لسه مفيهاش مواد افتراضية، فالموافقة كانت هتفعّله بصفر مواد. حدد مواد فرقته من تبويب «المواد» الأول وبعدين وافق', v_profile.name;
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
      requested_subject_ids = '{}',
      excluded_subject_ids = coalesce(
        (select array_agg(d) from unnest(v_defaults) as d
         where not (d = any (v_selected))),
        '{}'
      )
  where id = p_student_id;
end;
$$;

-- ----------------------------------------------------------------------------
-- 5) set_student_subject: قيم null تُرفض برسالة واضحة بدل إغلاق صامت.
-- ----------------------------------------------------------------------------
create or replace function public.set_student_subject(
  p_student_id uuid,
  p_subject_id uuid,
  p_enrolled boolean
)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles%rowtype;
  v_is_default boolean;
  v_admin boolean := public.is_admin();
begin
  if p_student_id is null or p_subject_id is null or p_enrolled is null then
    raise exception 'حدد الطالب والمادة وحالة الفتح/الإغلاق صراحة — القيم الفاضية مرفوضة';
  end if;
  if not v_admin and not public.teaches(p_subject_id) then
    raise exception 'فتح/إغلاق مادة لطالب للمسؤول أو دكتور المادة فقط';
  end if;
  select * into v_profile from public.profiles where id = p_student_id;
  if not found or v_profile.role <> 'student' then
    raise exception 'الطالب غير موجود';
  end if;
  if not v_admin and v_profile.status <> 'approved' then
    raise exception 'الدكتور يقدر يفتح مادته لطالب معتمد بس';
  end if;
  if not exists (select 1 from public.subjects where id = p_subject_id) then
    raise exception 'المادة غير موجودة';
  end if;
  v_is_default := exists (
    select 1 from public.cohort_subjects cs
    where cs.cohort_id = v_profile.cohort_id
      and cs.subject_id = p_subject_id
  );
  if p_enrolled then
    update public.profiles
    set excluded_subject_ids = array_remove(excluded_subject_ids, p_subject_id)
    where id = p_student_id;
    if v_is_default then
      delete from public.student_subjects
      where student_id = p_student_id and subject_id = p_subject_id;
    else
      insert into public.student_subjects (student_id, subject_id)
      values (p_student_id, p_subject_id)
      on conflict do nothing;
    end if;
  else
    delete from public.student_subjects
    where student_id = p_student_id and subject_id = p_subject_id;
    if v_is_default then
      if cardinality(v_profile.excluded_subject_ids) >= 1000
         and not (p_subject_id = any (v_profile.excluded_subject_ids)) then
        raise exception 'الطالب مستبعد 1000 مادة أصلًا وهو الحد الأقصى — راجع مواده الأول';
      end if;
      update public.profiles
      set excluded_subject_ids = (
        select coalesce(array_agg(distinct x), '{}')
        from unnest(excluded_subject_ids || p_subject_id) as x
      )
      where id = p_student_id;
    end if;
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- 6) قائمة طلاب مادة الدكتور بلا حد 2000 — الواجهة بتصفّحها بـrange
--    بترتيب ثابت (name, id).
-- ----------------------------------------------------------------------------
create or replace function public.doctor_subject_students(p_subject_id uuid)
returns table (
  student_id uuid,
  name text,
  program_name text,
  cohort_name text,
  cohort_number int,
  enrolled boolean,
  is_default boolean,
  is_extra boolean,
  is_excluded boolean
)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.teaches(p_subject_id) then
    raise exception 'قائمة طلاب مادة للدكتور صاحب المادة فقط';
  end if;
  return query
    select p.id, p.name, pr.name, c.name, c.cohort_number,
      true,
      cs.subject_id is not null,
      ss.student_id is not null,
      false
    from public.profiles p
    left join public.programs pr on pr.id = p.program_id
    left join public.cohorts c on c.id = p.cohort_id
    left join public.student_subjects ss
      on ss.student_id = p.id and ss.subject_id = p_subject_id
    left join public.cohort_subjects cs
      on cs.cohort_id = p.cohort_id and cs.subject_id = p_subject_id
    where p.role = 'student' and p.status = 'approved'
      and (ss.student_id is not null
        or (cs.subject_id is not null
            and not (p_subject_id = any (p.excluded_subject_ids))))
    order by p.name, p.id;
end;
$$;

-- ----------------------------------------------------------------------------
-- 7) حذف حساب: حساب دخول يتيم بلا profile يتنضّف هو كمان (البريد كان
--    بيفضل محجوزًا)، مع منع حذف النفس وأي مسؤول.
-- ----------------------------------------------------------------------------
create or replace function public.admin_delete_user(p_user_id uuid)
returns void
language plpgsql security definer set search_path = public, auth as $$
declare
  v_target public.profiles%rowtype;
  v_auth_meta jsonb;
begin
  if not public.is_admin() then
    raise exception 'حذف الحسابات للمسؤول فقط';
  end if;
  if p_user_id is null then
    raise exception 'حدد الحساب المراد حذفه';
  end if;
  if p_user_id = auth.uid() then
    raise exception 'لا يمكنك حذف حسابك بنفسك';
  end if;
  select * into v_target from public.profiles where id = p_user_id;
  if found then
    if v_target.role = 'admin' then
      raise exception 'لا يمكن حذف حساب مسؤول من المنصة';
    end if;
    delete from auth.users where id = p_user_id;
    delete from public.profiles where id = p_user_id;
    return;
  end if;
  -- مفيش profile: حساب دخول يتيم (اتعمل وفشل إنشاء ملفه) بريده محجوز
  select raw_user_meta_data into v_auth_meta from auth.users where id = p_user_id;
  if not found then
    raise exception 'الحساب غير موجود — لا profile ولا حساب دخول بالمعرّف ده';
  end if;
  if coalesce(v_auth_meta ->> 'role', '') = 'admin' then
    raise exception 'لا يمكن حذف حساب مسؤول من المنصة';
  end if;
  delete from auth.users where id = p_user_id;
end;
$$;

-- ----------------------------------------------------------------------------
-- 8) حذف مادة: الطالب المستبعدها أو طلب مختارها بس ما يمنعش الحذف —
--    الروابط دي بتتنضّف من المصفوفات. المانع الحقيقي: محاضرات/كويزات/
--    محاولات/دكاترة/طلاب إضافيون/طلاب فرقتها الفعليون (غير المستبعدين).
-- ----------------------------------------------------------------------------
create or replace function public.guard_subject_delete()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_lectures int; v_quizzes int; v_doctors int; v_students int; v_attempts int;
  v_cohort_students int;
begin
  select count(*) into v_lectures from public.lectures where subject_id = old.id;
  select count(*) into v_quizzes from public.quizzes where subject_id = old.id;
  select count(*) into v_doctors from public.doctor_subjects where subject_id = old.id;
  select count(*) into v_students from public.student_subjects where subject_id = old.id;
  select count(*) into v_cohort_students from public.profiles
  where role = 'student' and status = 'approved' and cohort_id = old.cohort_id
    and not (old.id = any (excluded_subject_ids));
  select count(*) into v_attempts
  from public.quiz_attempts a
  join public.quizzes q on q.id = a.quiz_id
  where q.subject_id = old.id;
  if v_lectures + v_quizzes + v_doctors + v_students + v_attempts + v_cohort_students > 0 then
    raise exception 'لا يمكن حذف المادة «%»: مرتبطة بـ % محاضرة و% كويز و% محاولة/درجة طالب و% دكتور و% طالب إضافي و% طالب فعلي في فرقتها — شيل الروابط الأول (حذف المادة كان هيمسح درجات الطلاب)',
      old.name, v_lectures, v_quizzes, v_attempts, v_doctors, v_students, v_cohort_students;
  end if;
  -- تنضيف مراجع المادة من طلبات/استبعادات ما عادتش مانعة للحذف
  update public.profiles
  set requested_subject_ids = array_remove(requested_subject_ids, old.id),
      excluded_subject_ids = array_remove(excluded_subject_ids, old.id)
  where old.id = any (requested_subject_ids)
     or old.id = any (excluded_subject_ids);
  return old;
end;
$$;

-- ----------------------------------------------------------------------------
-- 9) مستوى المادة يتبع فرقتها عند الإنشاء أو نقلها لفرقة تانية،
--    وترتيب عرض ضخم يُرفض برسالة عربية بدل خطأ خام.
-- ----------------------------------------------------------------------------
create or replace function public.sync_subject_program()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_program public.programs%rowtype;
  v_cohort public.cohorts%rowtype;
  v_ordinals text[] := array['الأول','الثاني','الثالث','الرابع','الخامس',
                             'السادس','السابع','الثامن','التاسع','العاشر'];
begin
  if new.program_id is null and nullif(trim(coalesce(new.program, '')), '') is not null then
    select * into v_program from public.programs
    where lower(trim(name)) = lower(trim(new.program));
    if not found then raise exception 'البرنامج غير موجود: %', new.program; end if;
    new.program_id := v_program.id;
  end if;
  if new.program_id is null then
    raise exception 'لازم تختار برنامج المادة';
  end if;
  select * into v_program from public.programs where id = new.program_id;
  if not found then raise exception 'البرنامج غير موجود'; end if;
  if new.cohort_id is null then
    raise exception 'لازم تختار فرقة المادة من فرق برنامجها — مفيش مادة بلا فرقة';
  end if;
  select * into v_cohort from public.cohorts where id = new.cohort_id;
  if not found then raise exception 'الفرقة غير موجودة'; end if;
  if v_cohort.program_id <> new.program_id then
    raise exception 'فرقة المادة لازم تكون من فرق برنامجها — اختر فرقة من برنامج «%»', v_program.name;
  end if;
  if tg_op = 'UPDATE' and old.program_id is distinct from new.program_id and exists (
    select 1 from public.profiles
    where old.id = any (requested_subject_ids)
       or old.id = any (excluded_subject_ids)
  ) then
    raise exception 'لا يمكن نقل المادة لبرنامج آخر وهي مختارة في طلبات تسجيل أو استبعادات طلاب — شيل الروابط الأول';
  end if;
  new.program := v_program.name;
  new.level := nullif(trim(coalesce(new.level, '')), '');
  -- المستوى يتبع الفرقة: عند الإنشاء أو تغيير الفرقة، مستوى المادة
  -- يبقى مستوى فرقتها الجديدة (لو الفرقة مرقّمة)
  if v_cohort.cohort_number is not null
     and (tg_op = 'INSERT' or old.cohort_id is distinct from new.cohort_id) then
    new.level := 'المستوى ' || coalesce(
      v_ordinals[v_cohort.cohort_number], v_cohort.cohort_number::text);
  end if;
  if new.level is null then new.level := 'عام'; end if;
  return new;
end;
$$;

create or replace function public.guard_sort_order()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.sort_order is null or new.sort_order < 0 or new.sort_order > 1000000 then
    raise exception 'ترتيب العرض لازم يكون رقمًا صحيحًا من صفر إلى مليون';
  end if;
  return new;
end;
$$;

drop trigger if exists faculties_sort_order_guard on public.faculties;
create trigger faculties_sort_order_guard
  before insert or update on public.faculties
  for each row execute function public.guard_sort_order();
drop trigger if exists programs_sort_order_guard on public.programs;
create trigger programs_sort_order_guard
  before insert or update on public.programs
  for each row execute function public.guard_sort_order();
drop trigger if exists cohorts_sort_order_guard on public.cohorts;
create trigger cohorts_sort_order_guard
  before insert or update on public.cohorts
  for each row execute function public.guard_sort_order();

-- ----------------------------------------------------------------------------
-- 10) المحاضرات: التعديل/الحذف للمالك أو المسؤول (واليتيمة بلا دكتور
--     لدكتور مادتها)، نوع الرابط يطابق الرابط، والتاريخ معقول،
--     وملكية المحاضرة لا تتنقل لزميل.
-- ----------------------------------------------------------------------------
drop policy if exists lectures_doctor_update on public.lectures;
create policy lectures_doctor_update on public.lectures for update to authenticated
  using (
    public.is_admin()
    or (doctor_id = auth.uid() and public.teaches(subject_id))
    or (doctor_id is null and public.teaches(subject_id))
  )
  with check (
    public.is_admin()
    or (doctor_id = auth.uid() and public.teaches(subject_id))
  );
drop policy if exists lectures_delete on public.lectures;
create policy lectures_delete on public.lectures for delete to authenticated
  using (
    public.is_admin()
    or (doctor_id = auth.uid() and public.teaches(subject_id))
    or (doctor_id is null and public.teaches(subject_id))
  );

create or replace function public.guard_lecture_change()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.kind = 'youtube'
     and new.url !~ '^https://(www\.youtube\.com/watch\?v=|youtu\.be/)[A-Za-z0-9_-]{6,20}$' then
    raise exception 'نوع المحاضرة YouTube لكن الرابط مش رابط يوتيوب رسمي — راجع الرابط';
  end if;
  if new.kind = 'drive'
     and new.url !~ '^https://drive\.google\.com/file/d/[A-Za-z0-9_-]{10,128}/view$' then
    raise exception 'نوع المحاضرة Google Drive لكن الرابط مش رابط درايف رسمي — راجع الرابط';
  end if;
  if new.lecture_date is null
     or new.lecture_date < date '2000-01-01'
     or new.lecture_date > (now() at time zone 'Africa/Cairo')::date + 1 then
    raise exception 'تاريخ المحاضرة غير معقول — لازم يكون تاريخًا حقيقيًا مش في المستقبل';
  end if;
  if tg_op = 'UPDATE' and auth.uid() is not null and not public.is_admin()
     and old.doctor_id is not null
     and new.doctor_id is distinct from old.doctor_id then
    raise exception 'ملكية المحاضرة لا تتنقل لدكتور تاني — المسؤول بس يقدر ينقلها';
  end if;
  return new;
end;
$$;

drop trigger if exists lectures_change_guard on public.lectures;
create trigger lectures_change_guard
  before insert or update on public.lectures
  for each row execute function public.guard_lecture_change();

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'lectures_kind_url_match') then
    alter table public.lectures
      add constraint lectures_kind_url_match check (
        (kind = 'youtube'
          and url ~ '^https://(www\.youtube\.com/watch\?v=|youtu\.be/)[A-Za-z0-9_-]{6,20}$')
        or (kind = 'drive'
          and url ~ '^https://drive\.google\.com/file/d/[A-Za-z0-9_-]{10,128}/view$')
      ) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'lectures_date_sane') then
    alter table public.lectures
      add constraint lectures_date_sane check (
        lecture_date >= date '2000-01-01'
      ) not valid;
  end if;
end $$;

-- ----------------------------------------------------------------------------
-- 11) الكويزات: تجميد بعد أول محاولة، منع الإنشاء/التعديل المباشر،
--     مزامنة المجاميع، ترتيب أسئلة متسلسل، وتحقّق عربي واضح في
--     create_quiz/update_quiz (موعد ماضٍ، درجة كسرية، اختيارات
--     مكررة/فارغة).
-- ----------------------------------------------------------------------------
create or replace function public.validate_quiz_payload(
  p_title text,
  p_due date,
  p_questions jsonb
)
returns void
language plpgsql security definer set search_path = public as $$
declare
  q jsonb;
  v_options text[];
begin
  if char_length(trim(coalesce(p_title, ''))) not between 1 and 160 then
    raise exception 'عنوان الكويز لازم من حرف إلى 160 حرفًا';
  end if;
  if p_due is not null and p_due < (now() at time zone 'Africa/Cairo')::date then
    raise exception 'آخر موعد للكويز (%) في الماضي بتوقيت القاهرة — اختر تاريخًا من النهاردة لقدام', p_due;
  end if;
  if jsonb_typeof(p_questions) <> 'array'
     or jsonb_array_length(p_questions) not between 1 and 50 then
    raise exception 'عدد أسئلة الكويز لازم من 1 إلى 50 سؤالًا';
  end if;
  for q in select value from jsonb_array_elements(p_questions) loop
    if jsonb_typeof(q) <> 'object' then
      raise exception 'فيه سؤال غير صالح في الكويز — راجع الأسئلة';
    end if;
    if char_length(trim(coalesce(q ->> 'text', ''))) not between 1 and 500 then
      raise exception 'نص كل سؤال لازم من حرف إلى 500 حرف';
    end if;
    if jsonb_typeof(q -> 'options') <> 'array'
       or jsonb_array_length(q -> 'options') <> 4 then
      raise exception 'كل سؤال لازم له 4 اختيارات بالضبط';
    end if;
    select array_agg(trim(o.value) order by o.ord) into v_options
    from jsonb_array_elements_text(q -> 'options')
      with ordinality as o(value, ord);
    if exists (select 1 from unnest(v_options) o
               where char_length(o) not between 1 and 200) then
      raise exception 'اختيارات السؤال لازم تكون مكتوبة وكل اختيار لحد 200 حرف — فيه اختيار فاضي أو طويل';
    end if;
    if (select count(distinct lower(o)) from unnest(v_options) o) <> 4 then
      raise exception 'اختيارات السؤال مكررة — اكتب 4 اختيارات مختلفة لكل سؤال';
    end if;
    if coalesce(q ->> 'correct', '') !~ '^[0-3]$' then
      raise exception 'الإجابة الصحيحة لازم تكون اختيارًا من 1 إلى 4';
    end if;
    if coalesce(q ->> 'points', '') !~ '^[0-9]+$'
       or (q ->> 'points')::int not between 1 and 100 then
      raise exception 'درجة كل سؤال لازم تكون عددًا صحيحًا من 1 إلى 100 (من غير كسور)';
    end if;
  end loop;
end;
$$;

create or replace function public.create_quiz(
  p_subject_id uuid,
  p_title text,
  p_due date,
  p_questions jsonb
)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_quiz_id uuid;
  q jsonb;
  i int := 0;
begin
  if not public.teaches(p_subject_id) then
    raise exception 'ليست لديك صلاحية إنشاء كويز في هذه المادة';
  end if;
  perform public.validate_quiz_payload(p_title, p_due, p_questions);
  insert into public.quizzes (subject_id, doctor_id, title, due)
  values (p_subject_id, auth.uid(), trim(p_title), p_due)
  returning id into v_quiz_id;
  for q in select value from jsonb_array_elements(p_questions) loop
    insert into public.quiz_questions (quiz_id, position, text, options, correct_index, points)
    values (
      v_quiz_id, i, trim(q ->> 'text'),
      array(select trim(o.value)
            from jsonb_array_elements_text(q -> 'options')
              with ordinality as o(value, ord) order by o.ord),
      (q ->> 'correct')::int, (q ->> 'points')::int
    );
    i := i + 1;
  end loop;
  return v_quiz_id;
end;
$$;

-- تعديل كويز قبل أي محاولة بس: المالك الدكتور أو المسؤول
create or replace function public.update_quiz(
  p_quiz_id uuid,
  p_title text,
  p_due date,
  p_questions jsonb
)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_quiz public.quizzes%rowtype;
  q jsonb;
  i int := 0;
begin
  select * into v_quiz from public.quizzes where id = p_quiz_id for update;
  if not found then
    raise exception 'الكويز غير موجود';
  end if;
  if not public.is_admin()
     and not (v_quiz.doctor_id = auth.uid() and public.teaches(v_quiz.subject_id)) then
    raise exception 'تعديل الكويز لدكتوره صاحب المادة أو المسؤول فقط';
  end if;
  if public.quiz_has_attempts(p_quiz_id) then
    raise exception 'الكويز اتحلّ من طالب على الأقل فاتجمّد — ما ينفعش تعديل أسئلته أو إجاباته أو موعده بعد أول محاولة عشان الدرجات ما تتغيرش';
  end if;
  perform public.validate_quiz_payload(p_title, p_due, p_questions);
  update public.quizzes
  set title = trim(p_title), due = p_due
  where id = p_quiz_id;
  delete from public.quiz_questions where quiz_id = p_quiz_id;
  for q in select value from jsonb_array_elements(p_questions) loop
    insert into public.quiz_questions (quiz_id, position, text, options, correct_index, points)
    values (
      p_quiz_id, i, trim(q ->> 'text'),
      array(select trim(o.value)
            from jsonb_array_elements_text(q -> 'options')
              with ordinality as o(value, ord) order by o.ord),
      (q ->> 'correct')::int, (q ->> 'points')::int
    );
    i := i + 1;
  end loop;
end;
$$;

-- تجميد الكويز نفسه بعد أول محاولة + المجاميع دايمًا من الأسئلة فعليًا
create or replace function public.guard_quiz_change()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if public.quiz_has_attempts(old.id)
     and (new.title is distinct from old.title
          or new.due is distinct from old.due
          or new.subject_id is distinct from old.subject_id
          or new.doctor_id is distinct from old.doctor_id) then
    raise exception 'الكويز اتحلّ من طالب على الأقل فاتجمّد — ما ينفعش تعديل عنوانه أو موعده أو مادته بعد أول محاولة';
  end if;
  select count(*), coalesce(sum(points), 0)
    into new.question_count, new.total_points
  from public.quiz_questions where quiz_id = old.id;
  return new;
end;
$$;

drop trigger if exists quizzes_change_guard on public.quizzes;
create trigger quizzes_change_guard
  before update on public.quizzes
  for each row execute function public.guard_quiz_change();

-- تجميد الأسئلة بعد أول محاولة (حذف الكويز نفسه مسموح: الأسئلة
-- بتتحذف معاه cascade وساعتها الكويز ما عادش موجود)
create or replace function public.guard_quiz_question_change()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_quiz_id uuid := coalesce(new.quiz_id, old.quiz_id);
begin
  if exists (select 1 from public.quizzes where id = v_quiz_id)
     and public.quiz_has_attempts(v_quiz_id) then
    raise exception 'الكويز اتحلّ من طالب على الأقل فأسئلته وإجاباته الصحيحة اتجمّدت — التعديل كان هيغيّر درجات متسجلة';
  end if;
  if tg_op = 'UPDATE' and new.quiz_id is distinct from old.quiz_id
     and exists (select 1 from public.quizzes where id = old.quiz_id)
     and public.quiz_has_attempts(old.quiz_id) then
    raise exception 'الكويز اتحلّ من طالب على الأقل فأسئلته اتجمّدت';
  end if;
  return coalesce(new, old);
end;
$$;

drop trigger if exists quiz_questions_change_guard on public.quiz_questions;
create trigger quiz_questions_change_guard
  before insert or update or delete on public.quiz_questions
  for each row execute function public.guard_quiz_question_change();

-- مزامنة مجاميع الكويز مع أسئلته تلقائيًا
create or replace function public.sync_quiz_totals()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_quiz_id uuid := coalesce(new.quiz_id, old.quiz_id);
begin
  update public.quizzes q
  set question_count = (select count(*) from public.quiz_questions
                        where quiz_id = v_quiz_id),
      total_points = (select coalesce(sum(points), 0)
                      from public.quiz_questions where quiz_id = v_quiz_id)
  where q.id = v_quiz_id;
  if tg_op = 'UPDATE' and new.quiz_id is distinct from old.quiz_id then
    update public.quizzes q
    set question_count = (select count(*) from public.quiz_questions
                          where quiz_id = old.quiz_id),
        total_points = (select coalesce(sum(points), 0)
                        from public.quiz_questions where quiz_id = old.quiz_id)
    where q.id = old.quiz_id;
  end if;
  return coalesce(new, old);
end;
$$;

drop trigger if exists quiz_questions_totals_sync on public.quiz_questions;
create trigger quiz_questions_totals_sync
  after insert or update or delete on public.quiz_questions
  for each row execute function public.sync_quiz_totals();

-- ترتيب الأسئلة متسلسل 0..n-1 (deferred: التعديل بيحذف ويعيد الإدخال
-- في نفس الـtransaction فالفحص عند الـcommit)
create or replace function public.check_quiz_positions()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_quiz_id uuid := coalesce(new.quiz_id, old.quiz_id);
  v_count int;
  v_min int;
  v_max int;
  v_distinct int;
begin
  if not exists (select 1 from public.quizzes where id = v_quiz_id) then
    return coalesce(new, old);
  end if;
  select count(*), min(position), max(position), count(distinct position)
    into v_count, v_min, v_max, v_distinct
  from public.quiz_questions where quiz_id = v_quiz_id;
  if v_count > 0 and (v_min <> 0 or v_max <> v_count - 1 or v_distinct <> v_count) then
    raise exception 'ترتيب أسئلة الكويز لازم يكون متسلسلًا من أول سؤال لآخر سؤال من غير فجوات — أنشئ الكويز أو عدّله من الواجهة';
  end if;
  return coalesce(new, old);
end;
$$;

drop trigger if exists quiz_questions_positions_check on public.quiz_questions;
create constraint trigger quiz_questions_positions_check
  after insert or update or delete on public.quiz_questions
  deferrable initially deferred
  for each row execute function public.check_quiz_positions();

-- منع الإنشاء/التعديل المباشر: create_quiz/update_quiz بس (حذف الكويز
-- يفضل متاحًا للمالك/المسؤول/دكتور المادة لليتيم)
drop policy if exists quizzes_doctor_insert on public.quizzes;
drop policy if exists quizzes_doctor_update on public.quizzes;
drop policy if exists quizzes_delete on public.quizzes;
create policy quizzes_delete on public.quizzes for delete to authenticated
  using (
    public.is_admin()
    or (doctor_id = auth.uid() and public.teaches(subject_id))
    or (doctor_id is null and public.teaches(subject_id))
  );
drop policy if exists quiz_questions_write on public.quiz_questions;
drop policy if exists quiz_questions_delete on public.quiz_questions;
create policy quiz_questions_delete on public.quiz_questions for delete to authenticated
  using (public.is_admin());
revoke insert, update on public.quizzes, public.quiz_questions
  from anon, authenticated;
grant select, delete on public.quizzes, public.quiz_questions to authenticated;

-- التصحيح وعرض النتيجة بترتيب الأسئلة الفعلي (row_number) فحتى لو
-- positions قديمة غير متسلسلة، الإجابة بتتقارن بسؤالها الصح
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
    raise exception 'الكويز بلا أسئلة — تواصل مع دكتور المادة';
  end if;
  if p_answers is null or cardinality(p_answers) <> v_count
     or exists (select 1 from unnest(p_answers) a where a is null or a < 0 or a > 3) then
    raise exception 'إجابات غير صالحة — جاوب على كل الأسئلة';
  end if;
  select coalesce(sum(q.points), 0) into v_score
  from (
    select qq.points, qq.correct_index,
           row_number() over (order by qq.position, qq.id) as rn
    from public.quiz_questions qq
    where qq.quiz_id = p_quiz_id
  ) q
  where p_answers[q.rn] = q.correct_index;
  insert into public.quiz_attempts (quiz_id, student_id, answers, score, total)
  values (p_quiz_id, auth.uid(), p_answers, v_score, v_total);
  return query select v_score, v_total;
exception
  when unique_violation then
    raise exception 'سبق أن سلّمت هذا الكويز، ولا يمكن حله مرة أخرى';
end;
$$;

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
    select (q.rn - 1)::int, q.text, q.options,
           v_attempt.answers[q.rn],
           q.correct_index, q.points,
           case when v_attempt.answers[q.rn] = q.correct_index
                then q.points else 0 end
    from (
      select qq.text, qq.options, qq.correct_index, qq.points,
             row_number() over (order by qq.position, qq.id) as rn
      from public.quiz_questions qq
      where qq.quiz_id = p_quiz_id
    ) q
    order by q.rn;
end;
$$;

-- صلاحيات الدوال
revoke all on function
  public.handle_new_user(), public.guard_subject_delete(),
  public.sync_subject_program(), public.guard_sort_order(),
  public.guard_lecture_change(), public.guard_quiz_change(),
  public.guard_quiz_question_change(), public.sync_quiz_totals(),
  public.check_quiz_positions(), public.validate_quiz_payload(text, date, jsonb)
  from public, anon, authenticated;
revoke all on function
  public.approve_registration(uuid),
  public.set_student_subject(uuid, uuid, boolean),
  public.doctor_subject_students(uuid),
  public.admin_delete_user(uuid),
  public.create_quiz(uuid, text, date, jsonb),
  public.update_quiz(uuid, text, date, jsonb),
  public.submit_quiz(uuid, int[]),
  public.get_my_quiz_result(uuid)
  from public, anon;
grant execute on function
  public.approve_registration(uuid),
  public.set_student_subject(uuid, uuid, boolean),
  public.doctor_subject_students(uuid),
  public.admin_delete_user(uuid),
  public.create_quiz(uuid, text, date, jsonb),
  public.update_quiz(uuid, text, date, jsonb),
  public.submit_quiz(uuid, int[]),
  public.get_my_quiz_result(uuid)
  to authenticated;

-- علامتا المرحلة
insert into public.app_meta (key, value) values
  ('audit_fixes_applied', 'migration-audit2-fixes'),
  ('audit2_fixes_applied', 'migration-audit2-fixes')
on conflict (key) do nothing;

commit;
