-- ============================================================================
-- TTU Portal — Migration: اختيار مواد الطالب عند التسجيل
-- ----------------------------------------------------------------------------
-- شغّل الملف ده مرة واحدة في Supabase Dashboard → SQL Editor → Run
-- على قاعدة البيانات الحالية، بعد supabase/migration-cohorts.sql وقبل
-- نشر كود الواجهة الجديد. آمن على البيانات الحالية، وإعادة تشغيله
-- آمنة فقط قبل أي ترقية أحدث منه؛ بعد الترقية للبرامج/الفرق
-- الديناميكية أو إصلاحات الأمان، الحارس تحت بيوقف إعادة تشغيله فورًا
-- عشان ما يرجّعش دوال قديمة.
--
-- النموذج:
--   * عند إنشاء حساب الطالب تظهر مواد فرقته الافتراضية معلّمة، ويقدر
--     يزود مواد من برنامجه أو يشيل من الافتراضية قبل إرسال الطلب.
--   * الاختيار النهائي يتحفظ في profiles.requested_subject_ids ويظهر
--     للمسؤول في طلب التسجيل.
--   * عند الموافقة (RPC approve_registration في transaction واحدة):
--       - المواد الافتراضية اللي شالها الطالب تتحفظ في
--         profiles.excluded_subject_ids فلا تظهر له رغم أنها من فرقته.
--       - المواد اللي زودها فوق الافتراضية تتحفظ في student_subjects.
--     وبالتالي مواده الفعلية = (مواد فرقته − المستبعدة) ∪ الإضافية،
--     وهي بالضبط المواد النهائية اللي اختارها.
--   * المسؤول يقدر يعدّل مواد أي طالب لاحقًا من لوحته عبر
--     RPC set_student_subject (تضيف/تشيل مادة فعلية أيا كان مصدرها).
--   * الطلبات القديمة المعلقة (قبل الميزة دي، requested_subject_ids فاضية)
--     عند موافقتها تأخذ مواد فرقتها الافتراضية كما كان.
-- ============================================================================

-- ⚠️ حارس ترقية: الملف ده مرحلة قديمة. لو قاعدة البيانات اترقّت بعده
-- (جداول programs/cohorts أو أعمدة program_id/cohort_id أو دالة
-- get_cohort_subject_ids(uuid) أو إصلاحات الأمان)، إعادة تشغيله
-- هترجّع دوال enrolled/handle_new_user/approve_registration قديمة —
-- فبنوقف التنفيذ فورًا برسالة واضحة قبل أي تغيير.
do $$
begin
  if to_regclass('public.programs') is not null
     or to_regclass('public.cohorts') is not null
     or exists (select 1 from information_schema.columns
                where table_schema = 'public' and table_name = 'profiles'
                  and column_name in ('program_id', 'cohort_id'))
     or to_regprocedure('public.get_cohort_subject_ids(uuid)') is not null
     or to_regprocedure('public.sync_profile_program_cohort()') is not null
     or to_regprocedure('public.admin_delete_user(uuid)') is not null then
    raise exception 'ممنوع إعادة تشغيل migration-signup-subjects.sql: قاعدة البيانات مترقية لمرحلة أحدث (برامج/فرق ديناميكية أو إصلاحات أمان)، وإعادة تشغيله هترجّع دوال قديمة. لا تشغّله تاني — للترقية من حالتك الحالية شغّل migration-full-control.sql ثم migration-security-fixes.sql، أو راجع README.';
  end if;
end $$;

alter table public.profiles
  add column if not exists requested_subject_ids uuid[] not null default '{}';

-- مواد افتراضية من فرقة الطالب استبعدها بنفسه عند التسجيل (أو استبعدها
-- المسؤول لاحقًا)، فلا تظهر له رغم أنها من مواد فرقته.
alter table public.profiles
  add column if not exists excluded_subject_ids uuid[] not null default '{}'
  check (cardinality(excluded_subject_ids) <= 100);

-- ----------------------------------------------------------------------------
-- مواد فرقة معينة لنموذج التسجيل قبل الدخول (anon).
-- المواد ومواد الفرق ليست بيانات حساسة، والدالة ترجع ids فقط.
-- ----------------------------------------------------------------------------

create or replace function public.get_cohort_subject_ids(p_program text, p_cohort int)
returns table (subject_id uuid)
language sql stable security definer set search_path = public as $$
  select cs.subject_id
  from public.cohort_subjects cs
  where cs.program = p_program and cs.cohort = p_cohort
$$;

revoke all on function public.get_cohort_subject_ids(text, int) from public;
grant execute on function public.get_cohort_subject_ids(text, int) to anon, authenticated;

-- ----------------------------------------------------------------------------
-- الصلاحيات: المواد الفعلية = (مواد الفرقة − المستبعدة) ∪ الإضافية
-- ----------------------------------------------------------------------------

create or replace function public.enrolled(p_subject_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.app_role() = 'student' and (
    exists (
      select 1 from public.student_subjects
      where student_id = auth.uid() and subject_id = p_subject_id
    )
    or exists (
      select 1
      from public.profiles me
      join public.cohort_subjects cs
        on cs.program = me.program and cs.cohort = me.cohort
      where me.id = auth.uid()
        and cs.subject_id = p_subject_id
        and not (p_subject_id = any (me.excluded_subject_ids))
    )
  ), false)
$$;

revoke all on function public.enrolled(uuid) from public, anon;
grant execute on function public.enrolled(uuid) to authenticated;

-- الدكتور يرى طلاب مواده الفعلية فقط (مادة شالها الطالب من فرقته لا
-- تجعله طالبًا عند دكتورها).
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated using (
  id = auth.uid()
  or public.is_admin()
  or (
    public.app_role() = 'doctor'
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
              and cs.program = profiles.program
              and cs.cohort = profiles.cohort
              and not (ds.subject_id = any (profiles.excluded_subject_ids))
          )
        )
    )
  )
);

-- ----------------------------------------------------------------------------
-- التسجيل الذاتي: الطالب يختار برنامجه وفرقته ومواده النهائية.
-- الـtrigger يفرض طالب pending دائمًا مهما كانت الـmetadata، ولا يقبل
-- إلا مواد حقيقية من برنامج الطالب نفسه (بحد أقصى 50 مادة).
-- ----------------------------------------------------------------------------

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_name text := nullif(trim(coalesce(new.raw_user_meta_data ->> 'name', '')), '');
  v_program text := nullif(trim(coalesce(new.raw_user_meta_data ->> 'program', '')), '');
  v_cohort smallint := null;
  v_requested uuid[] := '{}';
begin
  if v_program is not null and v_program not in (
    'تكنولوجيا الصناعات الخشبية', 'تكنولوجيا التصنيع الغذائي',
    'تكنولوجيا خدمات السياحة والسفر', 'تكنولوجيا الخدمات الفندقية',
    'تكنولوجيا الأغذية والمشروبات'
  ) then
    v_program := null;
  end if;
  begin
    v_cohort := (new.raw_user_meta_data ->> 'cohort')::smallint;
    if v_cohort not between 1 and 4 then
      v_cohort := null;
    end if;
  exception when others then
    v_cohort := null;
  end;
  -- المواد النهائية اللي اختارها الطالب: ids صالحة فقط، من برنامجه فقط،
  -- بدون تكرار. أي id غريب أو من برنامج تاني بيترفض بصمت.
  if v_program is not null
     and jsonb_typeof(new.raw_user_meta_data -> 'subject_ids') = 'array' then
    select coalesce(array_agg(s.id), '{}')
    into v_requested
    from (
      select distinct value as raw_id
      from jsonb_array_elements_text(new.raw_user_meta_data -> 'subject_ids')
      where value ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
      limit 50
    ) picked
    join public.subjects s
      on s.id = picked.raw_id::uuid and s.program = v_program;
  end if;
  insert into public.profiles (id, email, name, role, status, program, cohort, requested_subject_ids)
  values (
    new.id,
    lower(new.email),
    left(coalesce(v_name, split_part(new.email, '@', 1)), 100),
    'student',
    'pending',
    v_program,
    v_cohort,
    v_requested
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

revoke all on function public.handle_new_user() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- موافقة المسؤول على طلب تسجيل في transaction واحدة:
-- المواد النهائية المختارة تصبح مواده الفعلية بالضبط.
-- ----------------------------------------------------------------------------

create or replace function public.approve_registration(p_student_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles%rowtype;
  v_program text;
  v_cohort smallint;
  v_selected uuid[];
  v_defaults uuid[];
begin
  if not public.is_admin() then
    raise exception 'الموافقة على طلبات التسجيل للمسؤول فقط';
  end if;
  select * into v_profile from public.profiles where id = p_student_id;
  if not found or v_profile.role <> 'student' or v_profile.status <> 'pending' then
    raise exception 'طلب التسجيل غير موجود أو سبق البت فيه';
  end if;
  v_program := coalesce(
    v_profile.program,
    (select s.program from public.subjects s
     where s.id = any (v_profile.requested_subject_ids) limit 1),
    'تكنولوجيا الصناعات الخشبية'
  );
  v_cohort := coalesce(v_profile.cohort, 1);

  select coalesce(array_agg(cs.subject_id), '{}') into v_defaults
  from public.cohort_subjects cs
  where cs.program = v_program and cs.cohort = v_cohort;

  -- الاختيار النهائي: مواد حقيقية من برنامج الطالب فقط.
  -- طلب قديم بلا اختيار (قبل الميزة) يأخذ مواد فرقته الافتراضية.
  select coalesce(array_agg(s.id), '{}') into v_selected
  from public.subjects s
  where s.id = any (v_profile.requested_subject_ids)
    and s.program = v_program;
  if cardinality(v_profile.requested_subject_ids) = 0 then
    v_selected := v_defaults;
  end if;

  -- الإضافية فوق الافتراضية في student_subjects (استبدال كامل لضمان
  -- أن النتيجة هي الاختيار النهائي بالضبط).
  delete from public.student_subjects where student_id = p_student_id;
  insert into public.student_subjects (student_id, subject_id)
  select p_student_id, sid
  from unnest(v_selected) as sid
  where not (sid = any (v_defaults))
  on conflict do nothing;

  update public.profiles
  set role = 'student',
      status = 'approved',
      program = v_program,
      cohort = v_cohort,
      requested_subject_ids = '{}',
      -- الافتراضية اللي شالها الطالب تفضل مستبعدة حتى لو مواد الفرقة
      -- اتغيرت بعد طلبه؛ أي مادة افتراضية جديدة لم يخترها تُستبعد أيضًا
      -- عشان مواده تفضل هي اللي وافق عليها المسؤول بالضبط.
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

-- ----------------------------------------------------------------------------
-- تعديل المسؤول لمادة فعلية لطالب معين لاحقًا (إضافة/إزالة أيا كان
-- مصدر المادة: افتراضية من فرقته أو إضافية شايلها).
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
begin
  if not public.is_admin() then
    raise exception 'تعديل مواد الطلاب للمسؤول فقط';
  end if;
  select * into v_profile from public.profiles where id = p_student_id;
  if not found or v_profile.role <> 'student' then
    raise exception 'الطالب غير موجود';
  end if;
  if not exists (select 1 from public.subjects where id = p_subject_id) then
    raise exception 'المادة غير موجودة';
  end if;
  v_is_default := exists (
    select 1 from public.cohort_subjects cs
    where cs.program = v_profile.program
      and cs.cohort = v_profile.cohort
      and cs.subject_id = p_subject_id
  );
  if p_enrolled then
    -- شيلها من المستبعدة، ولو مش افتراضية ضيفها كإضافية.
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

revoke all on function public.set_student_subject(uuid, uuid, boolean) from public, anon;
grant execute on function public.set_student_subject(uuid, uuid, boolean) to authenticated;
