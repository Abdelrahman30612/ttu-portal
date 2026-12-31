-- ============================================================================
-- TTU Portal — تحكم كامل في البرامج والفرق والمواد
-- ----------------------------------------------------------------------------
-- شغّل الملف ده مرة واحدة في Supabase SQL Editor على قاعدة بيانات قائمة
-- بعد migration-cohorts.sql وmigration-signup-subjects.sql، وقبل نشر
-- كود الواجهة الجديد. آمن على البيانات الحالية، وإعادة تشغيله آمنة فقط
-- قبل migration-security-fixes.sql: لا يحذف حسابات أو مواد أو محاضرات
-- أو كويزات أو درجات. بعد إصلاحات الأمان الحارس تحت بيوقف إعادة تشغيله
-- عشان ما يرجّعش approve_registration القديمة (اللي ما بتقبلش إعادة
-- النظر في طلب rejected) ولا دوال أقدم من إصلاحات الأمان.
--
-- النموذج الجديد:
--   programs  : البرامج يديرها المسؤول (إضافة/تعديل/حذف).
--   cohorts   : فرق كل برنامج يديرها المسؤول، وليست أربعًا ثابتة.
--   profiles  : program_id + cohort_id للطالب.
--   subjects  : program_id لكل مادة.
--   cohort_subjects: cohort_id + subject_id للمواد الافتراضية.
-- أعمدة program/cohort النصية/الرقمية القديمة تبقى متزامنة تلقائيًا
-- للتوافق الخلفي، لكن IDs هي المرجع الأساسي.
-- الحذف ممنوع عند وجود روابط (طلاب/فرق/مواد/محاضرات/كويزات...) برسالة
-- عربية واضحة، فلا تضيع بيانات مرتبطة بصمت.
-- ============================================================================

-- ⚠️ حارس ترقية: الملف ده مرحلة قبل إصلاحات الأمان. لو قاعدة البيانات
-- وصلت لمرحلة migration-security-fixes.sql (علاماتها: دالة
-- admin_delete_user أو مفتاح seed_applied في app_meta) أو اتعملت من
-- schema.sql الحالي، إعادة تشغيله هترجّع approve_registration القديمة
-- فزرار «قبول بعد إعادة النظر» هيبطل يشتغل، وترجّع دوال أقدم — فبنوقف
-- التنفيذ فورًا برسالة واضحة قبل أي تغيير. (لو حصل وشغّلته قبل الحارس
-- ده، شغّل migration-security-fixes.sql بعده عشان يرجّع الدوال الأحدث.)
-- ملحوظة: مجرد وجود جدول app_meta مش علامة أمان — migration-cohorts.sql
-- بينشئه بمفتاح cohorts_backfill_applied، والقاعدة دي لسه محتاجة الملف
-- ده في سلسلة الترقية، فالحارس بيتحقق من مفتاح seed_applied تحديدًا.
do $$
declare
  v_seed_applied boolean := false;
begin
  if to_regclass('public.app_meta') is not null then
    execute 'select exists (select 1 from public.app_meta where key = ''seed_applied'')'
      into v_seed_applied;
  end if;
  if to_regprocedure('public.admin_delete_user(uuid)') is not null
     or v_seed_applied then
    raise exception 'ممنوع إعادة تشغيل migration-full-control.sql: قاعدة البيانات مترقية لمرحلة إصلاحات الأمان (migration-security-fixes.sql) أو معمولة من schema.sql الحالي، وإعادة تشغيله هترجّع دالة قبول الطلبات القديمة فزرار «قبول بعد إعادة النظر» هيبطل يشتغل. لا تشغّله تاني — قاعدتك محدثة أصلًا، ولو كنت شغّلته بالغلط شغّل migration-security-fixes.sql بعده عشان يرجّع الدوال الأحدث.';
  end if;
end $$;

begin;

-- ----------------------------------------------------------------------------
-- جداول البرامج والفرق
-- ----------------------------------------------------------------------------

create table if not exists public.programs (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 1 and 160),
  faculty_name text check (faculty_name is null or char_length(trim(faculty_name)) between 1 and 160),
  description text not null default '' check (char_length(description) <= 600),
  sort_order int not null default 0 check (sort_order >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.cohorts (
  id uuid primary key default gen_random_uuid(),
  program_id uuid not null,
  name text not null check (char_length(trim(name)) between 1 and 100),
  cohort_number int check (cohort_number is null or cohort_number between 1 and 50),
  sort_order int not null default 0 check (sort_order >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- بذرة أول تشغيل فقط (حتى لا تعود برامج/فرق حذفها المسؤول عند إعادة التشغيل)
insert into public.programs (name, faculty_name, description, sort_order)
select v.name, v.faculty_name, v.description, v.sort_order
from (values
  ('تكنولوجيا الصناعات الخشبية', 'كلية تكنولوجيا الصناعة والطاقة', 'برامج تطبيقية تربط الدراسة بالورش والمعامل وخطوط الإنتاج.', 1),
  ('تكنولوجيا التصنيع الغذائي', 'كلية تكنولوجيا الصناعة والطاقة', 'برامج تطبيقية تربط الدراسة بالورش والمعامل وخطوط الإنتاج.', 2),
  ('تكنولوجيا خدمات السياحة والسفر', 'كلية تكنولوجيا الخدمات الفندقية والسياحية', 'برامج مهنية في الضيافة والسياحة في قلب الأقصر.', 3),
  ('تكنولوجيا الخدمات الفندقية', 'كلية تكنولوجيا الخدمات الفندقية والسياحية', 'برامج مهنية في الضيافة والسياحة في قلب الأقصر.', 4),
  ('تكنولوجيا الأغذية والمشروبات', 'كلية تكنولوجيا الخدمات الفندقية والسياحية', 'برامج مهنية في الضيافة والسياحة في قلب الأقصر.', 5)
) as v(name, faculty_name, description, sort_order)
where not exists (select 1 from public.programs);

-- أي اسم برنامج موجود فعليًا في البيانات القديمة يتحول لبرنامج حقيقي
insert into public.programs (name, sort_order)
select distinct trim(x.program), 100
from (
  select program from public.subjects
  union all select program from public.profiles
  union all select program from public.cohort_subjects
) x
where nullif(trim(coalesce(x.program, '')), '') is not null
  and not exists (
    select 1 from public.programs p
    where lower(trim(p.name)) = lower(trim(x.program))
  );

insert into public.cohorts (program_id, name, cohort_number, sort_order)
select p.id, v.name, v.cohort_number, v.cohort_number
from public.programs p
cross join (values
  ('الفرقة الأولى', 1),
  ('الفرقة الثانية', 2),
  ('الفرقة الثالثة', 3),
  ('الفرقة الرابعة', 4)
) as v(name, cohort_number)
where not exists (select 1 from public.cohorts);

-- ----------------------------------------------------------------------------
-- أعمدة الربط الجديدة وملؤها من البيانات الحالية
-- ----------------------------------------------------------------------------

alter table public.profiles
  add column if not exists program_id uuid,
  add column if not exists cohort_id uuid;
alter table public.subjects
  add column if not exists program_id uuid;
alter table public.cohort_subjects
  add column if not exists cohort_id uuid;

update public.subjects s
set program_id = p.id
from public.programs p
where s.program_id is null
  and lower(trim(p.name)) = lower(trim(s.program));

update public.profiles pr
set program_id = p.id
from public.programs p
where pr.program_id is null
  and pr.program is not null
  and lower(trim(p.name)) = lower(trim(pr.program));

update public.profiles pr
set cohort_id = c.id
from public.cohorts c
where pr.cohort_id is null
  and pr.program_id is not null
  and pr.cohort is not null
  and c.program_id = pr.program_id
  and c.cohort_number = pr.cohort;

update public.cohort_subjects cs
set cohort_id = c.id
from public.cohorts c
join public.programs p on p.id = c.program_id
where cs.cohort_id is null
  and c.cohort_number = cs.cohort
  and lower(trim(p.name)) = lower(trim(cs.program));

-- إزالة قيود القيم الثابتة القديمة (البرامج الخمسة/الفرق 1..4/المستويات)
do $$
declare
  r record;
begin
  for r in
    select con.conname, rel.relname
    from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    join pg_namespace nsp on nsp.oid = rel.relnamespace
    where nsp.nspname = 'public'
      and rel.relname in ('profiles', 'subjects', 'cohort_subjects')
      and con.contype = 'c'
      and (
        pg_get_constraintdef(con.oid) ilike '%تكنولوجيا الصناعات الخشبية%'
        or pg_get_constraintdef(con.oid) ilike '%cohort%'
        or pg_get_constraintdef(con.oid) ilike '%المستوى الأول%'
      )
  loop
    execute format('alter table public.%I drop constraint %I', r.relname, r.conname);
  end loop;
end;
$$;

-- المفتاح الأساسي الجديد لمواد الفرقة هو cohort_id + subject_id.
-- الأعمدة القديمة تبقى للتوافق فقط، فلا يصح أن تمنع إعادة الاستخدام.
do $$
declare
  v_pk text;
begin
  select con.conname into v_pk
  from pg_constraint con
  join pg_class rel on rel.oid = con.conrelid
  join pg_namespace nsp on nsp.oid = rel.relnamespace
  where nsp.nspname = 'public' and rel.relname = 'cohort_subjects'
    and con.contype = 'p';
  if v_pk is not null and pg_get_constraintdef((
       select oid from pg_constraint where conname = v_pk
     )) not ilike '%cohort_id%' then
    execute format('alter table public.cohort_subjects drop constraint %I', v_pk);
    alter table public.cohort_subjects
      add primary key (cohort_id, subject_id);
  end if;
end;
$$;

-- الفرقة المخصصة قد لا يكون لها رقم، فالعمود الرقمي القديم يقبل null
alter table public.cohort_subjects alter column cohort drop not null;
alter table public.subjects alter column program_id set not null;
alter table public.cohort_subjects alter column cohort_id set not null;

-- مفاتيح خارجية مانعة للحذف المتسلسل الصامت
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'cohorts_program_id_fkey') then
    alter table public.cohorts
      add constraint cohorts_program_id_fkey
      foreign key (program_id) references public.programs (id) on delete restrict;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'profiles_program_id_fkey') then
    alter table public.profiles
      add constraint profiles_program_id_fkey
      foreign key (program_id) references public.programs (id) on delete restrict;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'profiles_cohort_id_fkey') then
    alter table public.profiles
      add constraint profiles_cohort_id_fkey
      foreign key (cohort_id) references public.cohorts (id) on delete restrict;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'subjects_program_id_fkey') then
    alter table public.subjects
      add constraint subjects_program_id_fkey
      foreign key (program_id) references public.programs (id) on delete restrict;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'cohort_subjects_cohort_id_fkey') then
    alter table public.cohort_subjects
      add constraint cohort_subjects_cohort_id_fkey
      foreign key (cohort_id) references public.cohorts (id) on delete restrict;
  end if;
end;
$$;

create unique index if not exists idx_programs_name_unique
  on public.programs (lower(trim(name)));
create unique index if not exists idx_cohorts_program_name_unique
  on public.cohorts (program_id, lower(trim(name)));
create unique index if not exists idx_cohorts_program_number_unique
  on public.cohorts (program_id, cohort_number)
  where cohort_number is not null;
create index if not exists idx_cohorts_program_sort
  on public.cohorts (program_id, sort_order, cohort_number);
create index if not exists idx_profiles_program_cohort_ids
  on public.profiles (program_id, cohort_id);
create index if not exists idx_subjects_program_id
  on public.subjects (program_id);
create index if not exists idx_cohort_subjects_cohort_id
  on public.cohort_subjects (cohort_id);

-- ----------------------------------------------------------------------------
-- مزامنة الأعمدة القديمة والتحقق من الترابط
-- ----------------------------------------------------------------------------

create or replace function public.sync_profile_program_cohort()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_program public.programs%rowtype;
  v_cohort public.cohorts%rowtype;
begin
  if new.cohort_id is not null then
    select * into v_cohort from public.cohorts where id = new.cohort_id;
    if not found then raise exception 'الفرقة غير موجودة'; end if;
    if new.program_id is not null and new.program_id <> v_cohort.program_id then
      raise exception 'الفرقة لا تنتمي إلى البرنامج المختار';
    end if;
    new.program_id := v_cohort.program_id;
  elsif new.program_id is null and nullif(trim(coalesce(new.program, '')), '') is not null then
    select * into v_program from public.programs
    where lower(trim(name)) = lower(trim(new.program));
    if not found then raise exception 'البرنامج غير موجود: %', new.program; end if;
    new.program_id := v_program.id;
    if new.cohort is not null then
      select * into v_cohort from public.cohorts
      where program_id = new.program_id and cohort_number = new.cohort;
      if found then new.cohort_id := v_cohort.id; end if;
    end if;
  end if;

  if new.program_id is not null then
    select * into v_program from public.programs where id = new.program_id;
    if not found then raise exception 'البرنامج غير موجود'; end if;
    new.program := v_program.name;
  else
    new.program := null;
  end if;

  if new.cohort_id is not null then
    select * into v_cohort from public.cohorts where id = new.cohort_id;
    new.cohort := v_cohort.cohort_number;
  elsif new.program_id is null then
    new.cohort := null;
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_program_cohort_sync on public.profiles;
create trigger profiles_program_cohort_sync
  before insert or update on public.profiles
  for each row execute function public.sync_profile_program_cohort();

create or replace function public.sync_subject_program()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_program public.programs%rowtype;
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
  if tg_op = 'UPDATE' and old.program_id is distinct from new.program_id and (
    exists (select 1 from public.cohort_subjects where subject_id = old.id)
    or exists (
      select 1 from public.profiles
      where old.id = any (requested_subject_ids)
         or old.id = any (excluded_subject_ids)
    )
  ) then
    raise exception 'لا يمكن نقل المادة لبرنامج آخر وهي مرتبطة بمواد فرقة أو طلبات/استبعادات طلاب — شيل الروابط الأول';
  end if;
  new.program := v_program.name;
  new.level := nullif(trim(coalesce(new.level, '')), '');
  if new.level is null then new.level := 'عام'; end if;
  return new;
end;
$$;

drop trigger if exists subjects_program_sync on public.subjects;
create trigger subjects_program_sync
  before insert or update on public.subjects
  for each row execute function public.sync_subject_program();

create or replace function public.check_cohort_subject_program()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_cohort public.cohorts%rowtype;
  v_program public.programs%rowtype;
begin
  if new.cohort_id is null then
    select c.* into v_cohort
    from public.programs p
    join public.cohorts c on c.program_id = p.id and c.cohort_number = new.cohort
    where lower(trim(p.name)) = lower(trim(coalesce(new.program, '')));
    if not found then raise exception 'الفرقة غير موجودة'; end if;
    new.cohort_id := v_cohort.id;
  else
    select * into v_cohort from public.cohorts where id = new.cohort_id;
    if not found then raise exception 'الفرقة غير موجودة'; end if;
  end if;
  if not exists (
    select 1 from public.subjects s
    where s.id = new.subject_id and s.program_id = v_cohort.program_id
  ) then
    raise exception 'المادة ليست من برنامج هذه الفرقة';
  end if;
  select * into v_program from public.programs where id = v_cohort.program_id;
  new.program := v_program.name;
  new.cohort := v_cohort.cohort_number;
  return new;
end;
$$;

drop trigger if exists cohort_subjects_program_check on public.cohort_subjects;
create trigger cohort_subjects_program_check
  before insert or update on public.cohort_subjects
  for each row execute function public.check_cohort_subject_program();

-- إعادة تسمية البرنامج/الفرقة تنعكس على الأعمدة القديمة المتزامنة
create or replace function public.sync_program_rename()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.name := trim(new.name);
  new.faculty_name := nullif(trim(coalesce(new.faculty_name, '')), '');
  return new;
end;
$$;

drop trigger if exists programs_rename_sync on public.programs;
create trigger programs_rename_sync
  before insert or update on public.programs
  for each row execute function public.sync_program_rename();

create or replace function public.sync_program_rename_after()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.name is distinct from new.name then
    update public.subjects set program = new.name where program_id = new.id;
    update public.profiles set program = new.name where program_id = new.id;
    update public.cohort_subjects cs set program = new.name
    from public.cohorts c
    where cs.cohort_id = c.id and c.program_id = new.id;
  end if;
  return new;
end;
$$;

drop trigger if exists programs_rename_sync_after on public.programs;
create trigger programs_rename_sync_after
  after update on public.programs
  for each row execute function public.sync_program_rename_after();

create or replace function public.guard_cohort_change()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.name := trim(new.name);
  if tg_op = 'UPDATE' and old.program_id is distinct from new.program_id and (
    exists (select 1 from public.profiles where cohort_id = old.id)
    or exists (select 1 from public.cohort_subjects where cohort_id = old.id)
  ) then
    raise exception 'لا يمكن نقل الفرقة لبرنامج آخر وهي مرتبطة بطلاب أو مواد افتراضية — شيل الروابط الأول';
  end if;
  return new;
end;
$$;

drop trigger if exists cohorts_change_guard on public.cohorts;
create trigger cohorts_change_guard
  before insert or update on public.cohorts
  for each row execute function public.guard_cohort_change();

create or replace function public.sync_cohort_number_after()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.cohort_number is distinct from new.cohort_number then
    update public.profiles set cohort = new.cohort_number where cohort_id = new.id;
    update public.cohort_subjects set cohort = new.cohort_number where cohort_id = new.id;
  end if;
  return new;
end;
$$;

drop trigger if exists cohorts_number_sync_after on public.cohorts;
create trigger cohorts_number_sync_after
  after update on public.cohorts
  for each row execute function public.sync_cohort_number_after();

-- ----------------------------------------------------------------------------
-- حماية الحذف عند وجود روابط
-- ----------------------------------------------------------------------------

create or replace function public.guard_program_delete()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_cohorts int; v_subjects int; v_profiles int;
begin
  select count(*) into v_cohorts from public.cohorts where program_id = old.id;
  select count(*) into v_subjects from public.subjects where program_id = old.id;
  select count(*) into v_profiles from public.profiles where program_id = old.id;
  if v_cohorts + v_subjects + v_profiles > 0 then
    raise exception 'لا يمكن حذف البرنامج «%»: مرتبط بـ % فرقة و% مادة و% حساب — انقل أو احذف الروابط الأول',
      old.name, v_cohorts, v_subjects, v_profiles;
  end if;
  return old;
end;
$$;

drop trigger if exists programs_delete_guard on public.programs;
create trigger programs_delete_guard
  before delete on public.programs
  for each row execute function public.guard_program_delete();

create or replace function public.guard_cohort_delete()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_profiles int; v_subjects int;
begin
  select count(*) into v_profiles from public.profiles where cohort_id = old.id;
  select count(*) into v_subjects from public.cohort_subjects where cohort_id = old.id;
  if v_profiles + v_subjects > 0 then
    raise exception 'لا يمكن حذف الفرقة «%»: مرتبطة بـ % حساب و% مادة افتراضية — انقل الطلاب وشيل المواد الافتراضية الأول',
      old.name, v_profiles, v_subjects;
  end if;
  return old;
end;
$$;

drop trigger if exists cohorts_delete_guard on public.cohorts;
create trigger cohorts_delete_guard
  before delete on public.cohorts
  for each row execute function public.guard_cohort_delete();

create or replace function public.guard_subject_delete()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_lectures int; v_quizzes int; v_doctors int; v_students int; v_cohorts int; v_requests int;
begin
  select count(*) into v_lectures from public.lectures where subject_id = old.id;
  select count(*) into v_quizzes from public.quizzes where subject_id = old.id;
  select count(*) into v_doctors from public.doctor_subjects where subject_id = old.id;
  select count(*) into v_students from public.student_subjects where subject_id = old.id;
  select count(*) into v_cohorts from public.cohort_subjects where subject_id = old.id;
  select count(*) into v_requests from public.profiles
  where old.id = any (requested_subject_ids)
     or old.id = any (excluded_subject_ids);
  if v_lectures + v_quizzes + v_doctors + v_students + v_cohorts + v_requests > 0 then
    raise exception 'لا يمكن حذف المادة «%»: مرتبطة بـ % محاضرة و% كويز و% دكتور و% طالب إضافي و% فرقة و% طلب/استبعاد — شيل الروابط الأول',
      old.name, v_lectures, v_quizzes, v_doctors, v_students, v_cohorts, v_requests;
  end if;
  return old;
end;
$$;

drop trigger if exists subjects_delete_guard on public.subjects;
create trigger subjects_delete_guard
  before delete on public.subjects
  for each row execute function public.guard_subject_delete();

drop trigger if exists programs_touch on public.programs;
create trigger programs_touch before update on public.programs
  for each row execute function public.touch_updated_at();
drop trigger if exists cohorts_touch on public.cohorts;
create trigger cohorts_touch before update on public.cohorts
  for each row execute function public.touch_updated_at();

-- ----------------------------------------------------------------------------
-- RLS: البرامج والفرق عامة القراءة (نموذج التسجيل)، والإدارة للمسؤول
-- ----------------------------------------------------------------------------

alter table public.programs enable row level security;
alter table public.cohorts enable row level security;

drop policy if exists programs_select on public.programs;
create policy programs_select on public.programs
  for select to anon, authenticated using (true);
drop policy if exists programs_admin_write on public.programs;
create policy programs_admin_write on public.programs
  for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists cohorts_select on public.cohorts;
create policy cohorts_select on public.cohorts
  for select to anon, authenticated using (true);
drop policy if exists cohorts_admin_write on public.cohorts;
create policy cohorts_admin_write on public.cohorts
  for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

grant select on public.programs, public.cohorts to anon, authenticated;
grant insert, update, delete on public.programs, public.cohorts to authenticated;

-- ----------------------------------------------------------------------------
-- تحديث الدوال والسياسات لاستخدام IDs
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
      join public.cohort_subjects cs on cs.cohort_id = me.cohort_id
      where me.id = auth.uid()
        and cs.subject_id = p_subject_id
        and not (p_subject_id = any (me.excluded_subject_ids))
    )
  ), false)
$$;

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
              and cs.cohort_id = profiles.cohort_id
              and not (ds.subject_id = any (profiles.excluded_subject_ids))
          )
        )
    )
  )
);

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_name text := nullif(trim(coalesce(new.raw_user_meta_data ->> 'name', '')), '');
  v_program_id uuid := null;
  v_cohort_id uuid := null;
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
    select program_id into v_program_id from public.cohorts where id = v_cohort_id;
    if not found then
      v_cohort_id := null;
      v_program_id := null;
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

  if v_program_id is not null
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

create or replace function public.get_cohort_subject_ids(p_cohort_id uuid)
returns table (subject_id uuid)
language sql stable security definer set search_path = public as $$
  select cs.subject_id
  from public.cohort_subjects cs
  where cs.cohort_id = p_cohort_id
$$;

revoke all on function public.get_cohort_subject_ids(uuid) from public;
grant execute on function public.get_cohort_subject_ids(uuid) to anon, authenticated;

-- النسخة القديمة تفضل شغالة للتوافق الخلفي
create or replace function public.get_cohort_subject_ids(p_program text, p_cohort int)
returns table (subject_id uuid)
language sql stable security definer set search_path = public as $$
  select cs.subject_id
  from public.cohort_subjects cs
  join public.cohorts c on c.id = cs.cohort_id
  join public.programs p on p.id = c.program_id
  where p.name = p_program and c.cohort_number = p_cohort
$$;

revoke all on function public.get_cohort_subject_ids(text, int) from public;
grant execute on function public.get_cohort_subject_ids(text, int) to anon, authenticated;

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
  if not found or v_profile.role <> 'student' or v_profile.status <> 'pending' then
    raise exception 'طلب التسجيل غير موجود أو سبق البت فيه';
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

revoke all on function
  public.sync_profile_program_cohort(),
  public.sync_subject_program(),
  public.sync_program_rename(),
  public.sync_program_rename_after(),
  public.sync_cohort_number_after(),
  public.guard_cohort_change(),
  public.guard_program_delete(),
  public.guard_cohort_delete(),
  public.guard_subject_delete(),
  public.check_cohort_subject_program(),
  public.handle_new_user()
  from public, anon, authenticated;
revoke all on function public.enrolled(uuid) from public, anon;
grant execute on function public.enrolled(uuid) to authenticated;
revoke all on function public.approve_registration(uuid) from public, anon;
grant execute on function public.approve_registration(uuid) to authenticated;
revoke all on function public.set_student_subject(uuid, uuid, boolean) from public, anon;
grant execute on function public.set_student_subject(uuid, uuid, boolean) to authenticated;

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

commit;
