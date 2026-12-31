-- ============================================================================
-- TTU Portal — Migration إصلاحات الاختبار الشامل (Audit fixes)
-- ----------------------------------------------------------------------------
-- شغّل الملف ده مرة واحدة في Supabase SQL Editor على قاعدة بيانات قائمة
-- بعد migration-faculties.sql (آخر مرحلة قبلها)، وقبل نشر كود الواجهة
-- الجديد. آمن على البيانات الحالية وآمن لإعادة التشغيل، وفي transaction
-- واحدة: لو وقف برسالة، مفيش أي تغيير اتحفظ.
--
-- الإصلاحات:
--   1. كل مادة لازم لها فرقة: backfill فرقة المواد القديمة من رابطها
--      الوحيد في cohort_subjects، وبعدين subjects.cohort_id تبقى
--      NOT NULL وحراس تمنع تصفيرها (set_subject_cohort بـnull وشيل
--      علامة المادة من قسم مواد الفرق). لو فيه مواد لسه بلا أي رابط
--      فرقة، الملف بيوقف برسالة بعددها وأكوادها قبل أي تغيير — حدد
--      فرقة كل واحدة من تبويب «المواد» أو قسم مواد الفرق وشغّله تاني.
--   2. حذف مادة افتراضية لفرقة فيها طلاب معتمدون ممنوع في DB زي
--      الواجهة (كان بيعدّ الطلاب الإضافيين بس، مش طلاب الفرقة).
--   3. cohorts.program_id عليها FK صريحة لprograms (restrict).
--   4. approve_registration بتقفل صف الطلب FOR UPDATE: موافقتان
--      متزامنتان ما يعيدوش كتابة مواد/استبعادات الطالب مرتين.
--   5. doctor_subject_students حد صريح LIMIT 2000 (الواجهة range).
--   6. صاحب محاولة كويز يفضل شايف اسم الكويز/مادته في درجاته حتى لو
--      المادة اتقفلت عنه بعد التسليم (policy قراءة للكويزات).
--   7. delete_subject ما عادش يصفّر cohort_id (المحظور دلوقتي): علامة
--      جلسة داخل الـtransaction تسمح بفك رابط الفرقة مع حذف المادة.
-- ============================================================================

-- ⚠️ حارس مرحلة: الملف ده بعد الكليتين. لو القاعدة لسه قبل
-- migration-faculties.sql نوقف برسالة واضحة بدل ما نكسر ترتيب المراحل.
do $$
declare
  v_audit2_applied boolean := false;
begin
  if to_regclass('public.app_meta') is not null then
    execute 'select exists (select 1 from public.app_meta '
      || 'where key = ''audit2_fixes_applied'')'
      into v_audit2_applied;
  end if;
  if v_audit2_applied
     or to_regprocedure('public.has_my_attempt(uuid)') is not null then
    raise exception 'ممنوع إعادة تشغيل migration-audit-fixes.sql: قاعدة البيانات مترقية لمرحلة إصلاحات الاختبار الثاني (migration-audit2-fixes.sql)، وإعادة تشغيله هترجّع تكرار RLS ودوال أقدم. لا تشغّله تاني — قاعدتك محدثة أصلًا.';
  end if;
  if to_regclass('public.faculties') is null
     or to_regprocedure('public.set_subject_cohort(uuid, uuid)') is null then
    raise exception 'شغّل migration-faculties.sql الأول (وباقي المراحل اللي قبله بالترتيب لو ناقصة) وبعدين شغّل migration-audit-fixes.sql — راجع README.';
  end if;
end $$;

begin;

-- ----------------------------------------------------------------------------
-- 1) فرقة كل مادة إجبارية (backfill آمن ثم NOT NULL)
-- ----------------------------------------------------------------------------

-- مادة مربوطة بأكتر من فرقة: ما نخمّنش — نوقف قبل أي تغيير
do $$
begin
  if exists (select 1 from public.cohort_subjects
             group by subject_id having count(distinct cohort_id) > 1) then
    raise exception 'فيه مواد مربوطة بأكتر من فرقة: سيب ربطًا واحدًا لكل مادة من قسم مواد الفرق وبعدين شغّل الملف تاني. مفيش أي تغيير اتحفظ.';
  end if;
end $$;

-- فرقة المادة من رابطها الوحيد الحالي لو لسه فاضية
update public.subjects s
set cohort_id = cs.cohort_id
from public.cohort_subjects cs
where cs.subject_id = s.id and s.cohort_id is null;

-- مرآة cohort_subjects لأي مادة فرقتها مضبوطة ولسه ملهاش رابط
insert into public.cohort_subjects (cohort_id, subject_id, program, cohort)
select s.cohort_id, s.id, p.name, c.cohort_number
from public.subjects s
join public.cohorts c on c.id = s.cohort_id
join public.programs p on p.id = s.program_id
where s.cohort_id is not null
on conflict (cohort_id, subject_id) do nothing;

do $$
declare
  v_unassigned int;
  v_codes text;
begin
  select count(*), string_agg(code, '، ' order by code)
    into v_unassigned, v_codes
  from public.subjects where cohort_id is null;
  if v_unassigned > 0 then
    raise exception 'فيه % مادة لسه بلا فرقة (%): حدد فرقة كل واحدة من تبويب «المواد» أو قسم «مواد كل فرقة الافتراضية» وبعدين شغّل الملف تاني. مفيش أي تغيير اتحفظ.', v_unassigned, v_codes;
  end if;
end $$;

alter table public.subjects alter column cohort_id set not null;

-- ----------------------------------------------------------------------------
-- 3) FK صريحة لبرنامج الفرقة
-- ----------------------------------------------------------------------------
do $$
begin
  if exists (
    select 1 from public.cohorts c
    where not exists (select 1 from public.programs p where p.id = c.program_id)
  ) then
    raise exception 'فيه فرق برنامجها مش موجود في programs: صلّح ربطها يدويًا وبعدين شغّل الملف تاني. مفيش أي تغيير اتحفظ.';
  end if;
  if not exists (select 1 from pg_constraint where conname = 'cohorts_program_id_fkey') then
    alter table public.cohorts
      add constraint cohorts_program_id_fkey
      foreign key (program_id) references public.programs (id) on delete restrict;
  end if;
end $$;

-- ----------------------------------------------------------------------------
-- 6) درجة مادة مقفولة تفضل باسم كويزها ومادتها لصاحب المحاولة
-- ----------------------------------------------------------------------------
drop policy if exists quizzes_select on public.quizzes;
create policy quizzes_select on public.quizzes for select to authenticated using (
  public.is_admin() or public.teaches(subject_id) or public.enrolled(subject_id)
  or exists (
    select 1 from public.quiz_attempts a
    where a.quiz_id = quizzes.id and a.student_id = auth.uid()
  )
);

-- ----------------------------------------------------------------------------
-- الدوال المحدثة (نفس نسخ schema.sql الحالي)
-- ----------------------------------------------------------------------------

create or replace function public.sync_subject_program()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_program public.programs%rowtype;
  v_cohort public.cohorts%rowtype;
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
  if new.level is null then new.level := 'عام'; end if;
  return new;
end;
$$;

create or replace function public.guard_cohort_subject_delete()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- استثناء وحيد: حذف المادة نفسها عبر delete_subject (علامة جلسة
  -- داخل نفس الـtransaction) — رابط الفرقة يتشال مع المادة.
  if coalesce(current_setting('ttu.deleting_subject', true), '') = old.subject_id::text then
    return old;
  end if;
  if exists (
    select 1 from public.subjects s
    where s.id = old.subject_id and s.cohort_id = old.cohort_id
  ) then
    raise exception 'لا يمكن فك ربط المادة عن فرقتها مباشرة — كل مادة لازم لها فرقة: انقلها لفرقة تانية من تبويب «المواد» أو احذف المادة نفسها';
  end if;
  return old;
end;
$$;

create or replace function public.guard_subject_delete()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_lectures int; v_quizzes int; v_doctors int; v_students int; v_requests int; v_attempts int;
  v_cohort_students int;
begin
  select count(*) into v_lectures from public.lectures where subject_id = old.id;
  select count(*) into v_quizzes from public.quizzes where subject_id = old.id;
  select count(*) into v_doctors from public.doctor_subjects where subject_id = old.id;
  select count(*) into v_students from public.student_subjects where subject_id = old.id;
  -- طلاب فرقة المادة المعتمدون مرتبطون بها افتراضيًا حتى لو مفيش صف
  -- student_subjects (ومستبعدوها بيتحسبوا في v_requests) — زي الواجهة
  select count(*) into v_cohort_students from public.profiles
  where role = 'student' and status = 'approved' and cohort_id = old.cohort_id;
  select count(*) into v_requests from public.profiles
  where old.id = any (requested_subject_ids)
     or old.id = any (excluded_subject_ids);
  select count(*) into v_attempts
  from public.quiz_attempts a
  join public.quizzes q on q.id = a.quiz_id
  where q.subject_id = old.id;
  if v_lectures + v_quizzes + v_doctors + v_students + v_requests + v_attempts + v_cohort_students > 0 then
    raise exception 'لا يمكن حذف المادة «%»: مرتبطة بـ % محاضرة و% كويز و% محاولة/درجة طالب و% دكتور و% طالب إضافي و% طالب في فرقتها و% طلب/استبعاد — شيل الروابط الأول (حذف المادة كان هيمسح درجات الطلاب)',
      old.name, v_lectures, v_quizzes, v_attempts, v_doctors, v_students, v_cohort_students, v_requests;
  end if;
  return old;
end;
$$;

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
  -- FOR UPDATE: موافقتان متزامنتان على نفس الطلب تتسلسلان، والتانية
  -- تلاقي الحالة approved فترفض بدل ما تعيد كتابة المواد/الاستبعادات
  select * into v_profile from public.profiles where id = p_student_id for update;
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

create or replace function public.set_subject_cohort(
  p_subject_id uuid,
  p_cohort_id uuid
)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_subject public.subjects%rowtype;
  v_cohort public.cohorts%rowtype;
begin
  if not public.is_admin() then
    raise exception 'تحديد فرقة المادة للمسؤول فقط';
  end if;
  if p_cohort_id is null then
    raise exception 'كل مادة لازم لها فرقة — انقلها لفرقة تانية أو احذف المادة نفسها';
  end if;
  select * into v_subject from public.subjects where id = p_subject_id;
  if not found then raise exception 'المادة غير موجودة'; end if;
  select * into v_cohort from public.cohorts where id = p_cohort_id;
  if not found then raise exception 'الفرقة غير موجودة'; end if;
  if v_cohort.program_id <> v_subject.program_id then
    raise exception 'فرقة المادة لازم تكون من فرق برنامجها';
  end if;
  update public.subjects set cohort_id = p_cohort_id where id = p_subject_id;
end;
$$;

create or replace function public.delete_subject(p_subject_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'حذف المواد للمسؤول فقط';
  end if;
  if not exists (select 1 from public.subjects where id = p_subject_id) then
    raise exception 'المادة غير موجودة';
  end if;
  -- علامة داخل الـtransaction تسمح لحارس cohort_subjects بفك رابط
  -- الفرقة مع حذف المادة نفسها (من غير تصفير cohort_id المحظور)
  perform set_config('ttu.deleting_subject', p_subject_id::text, true);
  delete from public.subjects where id = p_subject_id;
end;
$$;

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
    order by p.name, p.id
    limit 2000; -- حد صريح (الواجهة بتطلب range(0, 1999) بنفس الحد)
end;
$$;

revoke all on function
  public.sync_subject_program(), public.guard_cohort_subject_delete(),
  public.guard_subject_delete()
  from public, anon, authenticated;
revoke all on function
  public.approve_registration(uuid),
  public.set_subject_cohort(uuid, uuid),
  public.delete_subject(uuid),
  public.doctor_subject_students(uuid)
  from public, anon;
grant execute on function
  public.approve_registration(uuid),
  public.set_subject_cohort(uuid, uuid),
  public.delete_subject(uuid),
  public.doctor_subject_students(uuid)
  to authenticated;

-- علامة المرحلة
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
insert into public.app_meta (key, value) values ('audit_fixes_applied', 'migration-audit-fixes')
on conflict (key) do nothing;

commit;
