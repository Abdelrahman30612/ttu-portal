-- ============================================================================
-- TTU Portal — Migration: الفرق وموادها (Cohorts)
-- ----------------------------------------------------------------------------
-- شغّل الملف ده مرة واحدة في Supabase Dashboard → SQL Editor → Run
-- على قاعدة البيانات الحالية (بعد schema.sql القديم). آمن على البيانات
-- الحالية، وإعادة تشغيله آمنة فقط قبل أي ترقية أحدث منه (backfill مواد
-- الفرق أول مرة فقط بعلامة في app_meta). بعد الترقية لاختيار مواد
-- التسجيل أو البرامج/الفرق الديناميكية أو إصلاحات الأمان، الحارس تحت
-- بيوقف إعادة تشغيله فورًا عشان ما يرجّعش دوال قديمة ويلغي الاستبعادات.
--
-- النموذج:
--   * الفرقة = البرنامج + السنة (1=الأولى … 4=الرابعة).
--   * cohort_subjects: مواد كل فرقة، يديرها المسؤول من لوحته. أي تعديل
--     عليها ينعكس فورًا على كل طلاب الفرقة.
--   * profiles.cohort: فرقة الطالب. الطالب عند التسجيل الذاتي يختار
--     البرنامج والفرقة بس (لا اختيار مواد)، وعند موافقة المسؤول تظهر
--     له مواد فرقته تلقائيًا.
--   * student_subjects تبقى كما هي لكن معناها بقى: مواد إضافية لطالب
--     معين (شايلها من فرقة تانية) يحددها المسؤول، وتظهر له مع مواد فرقته.
--   * المواد الفعلية للطالب = مواد فرقته ∪ مواده الإضافية، ومفروضة
--     على السيرفر في دالة enrolled() وسياسات RLS.
-- ============================================================================

-- ⚠️ حارس ترقية: الملف ده مرحلة قديمة. لو قاعدة البيانات اترقّت بعده
-- (جداول programs/cohorts أو أعمدة/دوال اختيار مواد التسجيل أو إصلاحات
-- الأمان)، إعادة تشغيله هترجّع دوال قديمة وتلغي استبعادات المواد —
-- فبنوقف التنفيذ فورًا برسالة واضحة قبل أي تغيير.
do $$
begin
  if to_regclass('public.programs') is not null
     or to_regclass('public.cohorts') is not null
     or exists (select 1 from information_schema.columns
                where table_schema = 'public' and table_name = 'profiles'
                  and column_name in ('excluded_subject_ids', 'program_id', 'cohort_id'))
     or to_regprocedure('public.approve_registration(uuid)') is not null
     or to_regprocedure('public.admin_delete_user(uuid)') is not null then
    raise exception 'ممنوع إعادة تشغيل migration-cohorts.sql: قاعدة البيانات مترقية لمرحلة أحدث (برامج/فرق ديناميكية أو اختيار مواد التسجيل أو إصلاحات أمان)، وإعادة تشغيله هترجّع دوال قديمة وتلغي استبعادات المواد. لا تشغّله تاني — للترقية من حالتك الحالية شغّل migration-full-control.sql ثم migration-security-fixes.sql، أو راجع README.';
  end if;
end $$;

-- فرقة الطالب (1..4). null للدكاترة والمسؤول والحسابات القديمة قبل التحديد.
alter table public.profiles
  add column if not exists cohort smallint check (cohort between 1 and 4);

-- مواد كل فرقة
create table if not exists public.cohort_subjects (
  program text not null check (program in (
    'تكنولوجيا الصناعات الخشبية',
    'تكنولوجيا التصنيع الغذائي',
    'تكنولوجيا خدمات السياحة والسفر',
    'تكنولوجيا الخدمات الفندقية',
    'تكنولوجيا الأغذية والمشروبات'
  )),
  cohort smallint not null check (cohort between 1 and 4),
  subject_id uuid not null references public.subjects (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (program, cohort, subject_id)
);

create index if not exists idx_cohort_subjects_subject
  on public.cohort_subjects (subject_id);
create index if not exists idx_profiles_program_cohort
  on public.profiles (program, cohort);

-- مادة الفرقة لازم تكون من نفس برنامج الفرقة.
create or replace function public.check_cohort_subject_program()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not exists (
    select 1 from public.subjects s
    where s.id = new.subject_id and s.program = new.program
  ) then
    raise exception 'المادة ليست من برنامج هذه الفرقة';
  end if;
  return new;
end;
$$;

drop trigger if exists cohort_subjects_program_check on public.cohort_subjects;
create trigger cohort_subjects_program_check
  before insert or update on public.cohort_subjects
  for each row execute function public.check_cohort_subject_program();

revoke all on function public.check_cohort_subject_program() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Backfill آمن للبيانات الحالية
-- ----------------------------------------------------------------------------

-- مواد الفرق الابتدائية من مستوى كل مادة الحالي (المستوى الأول = الفرقة الأولى…)
-- أول تشغيل فقط: لو cohort_subjects فيها أي صفوف أصلًا (المسؤول حدد
-- مواد الفرق أو حذف منها) لا نعيد إضافة أي مادة حذفها، وعلامة
-- cohorts_backfill_applied في app_meta تمنع إعادة البذرة حتى لو حذف
-- المسؤول كل المواد الافتراضية لاحقًا.
create table if not exists public.app_meta (
  key text primary key,
  value text not null default '',
  created_at timestamptz not null default now()
);
alter table public.app_meta enable row level security;
do $backfill$
begin
  if exists (select 1 from public.app_meta where key = 'cohorts_backfill_applied') then
    return;
  end if;
  if not exists (select 1 from public.cohort_subjects) then
    insert into public.cohort_subjects (program, cohort, subject_id)
    select s.program,
           case s.level
             when 'المستوى الأول' then 1
             when 'المستوى الثاني' then 2
             when 'المستوى الثالث' then 3
             when 'المستوى الرابع' then 4
           end,
           s.id
    from public.subjects s
    where s.level in ('المستوى الأول', 'المستوى الثاني', 'المستوى الثالث', 'المستوى الرابع')
    on conflict do nothing;
  end if;
  insert into public.app_meta (key, value)
  values ('cohorts_backfill_applied', 'done')
  on conflict (key) do nothing;
end;
$backfill$;

-- فرقة الطلاب الحاليين تُستنتج من مستوى أغلب موادهم المسجلة (لو لسه فاضية)
update public.profiles p
set cohort = sub.c
from (
  select ss.student_id,
         mode() within group (order by case s.level
           when 'المستوى الأول' then 1
           when 'المستوى الثاني' then 2
           when 'المستوى الثالث' then 3
           when 'المستوى الرابع' then 4
         end) as c
  from public.student_subjects ss
  join public.subjects s on s.id = ss.subject_id
  group by ss.student_id
) sub
where p.id = sub.student_id
  and p.role = 'student'
  and p.cohort is null;

-- ----------------------------------------------------------------------------
-- الصلاحيات: المواد الفعلية = مواد الفرقة ∪ المواد الإضافية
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
      where me.id = auth.uid() and cs.subject_id = p_subject_id
    )
  ), false)
$$;

revoke all on function public.enrolled(uuid) from public, anon;
grant execute on function public.enrolled(uuid) to authenticated;

-- التسجيل الذاتي: الطالب يختار البرنامج والفرقة بس — لا مواد.
-- الـtrigger يفرض طالب pending دائمًا مهما كانت الـmetadata.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_name text := nullif(trim(coalesce(new.raw_user_meta_data ->> 'name', '')), '');
  v_program text := nullif(trim(coalesce(new.raw_user_meta_data ->> 'program', '')), '');
  v_cohort smallint := null;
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
  insert into public.profiles (id, email, name, role, status, program, cohort, requested_subject_ids)
  values (
    new.id,
    lower(new.email),
    left(coalesce(v_name, split_part(new.email, '@', 1)), 100),
    'student',
    'pending',
    v_program,
    v_cohort,
    '{}'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

revoke all on function public.handle_new_user() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- RLS
-- ----------------------------------------------------------------------------

alter table public.cohort_subjects enable row level security;

-- مواد الفرق يقرأها أي مستخدم معتمد (الطالب يحتاجها لعرض مواده)،
-- ويديرها المسؤول فقط.
drop policy if exists cohort_subjects_select on public.cohort_subjects;
create policy cohort_subjects_select on public.cohort_subjects for select to authenticated using (
  public.app_role() is not null
);

drop policy if exists cohort_subjects_admin_write on public.cohort_subjects;
create policy cohort_subjects_admin_write on public.cohort_subjects for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

grant select, insert, update, delete on public.cohort_subjects to authenticated;

-- الدكتور يرى طلاب مواده سواء المادة من فرقتهم أو مادة إضافية شايلينها.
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
          )
        )
    )
  )
);
