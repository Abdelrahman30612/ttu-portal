-- ============================================================================
-- TTU Portal — Migration: الكليتان + مادة لكل فرقة واحدة + فتح الدكتور لمادته
-- ----------------------------------------------------------------------------
-- شغّل الملف ده مرة واحدة في Supabase Dashboard → SQL Editor → Run على
-- قاعدة بيانات قائمة، بعد migration-security-fixes.sql (آخر مرحلة قبلها)
-- وقبل نشر كود الواجهة الجديد. آمن على البيانات الحالية وآمن لإعادة
-- التشغيل: لا يحذف حسابات أو مواد أو محاضرات أو كويزات أو درجات، ولا
-- يلغي استبعادات/مواد إضافية لأي طالب. كل الشغل في transaction واحدة:
-- لو ظهرت رسالة خطأ تحت، مفيش أي تغيير اتحفظ — صلّح السبب وشغّله تاني.
--
-- ترتيب الترقية الكامل (للأمام فقط):
--   migration-cohorts.sql ← migration-signup-subjects.sql
--   ← migration-full-control.sql ← migration-security-fixes.sql
--   ← migration-faculties.sql (الملف ده) ← migration-audit-fixes.sql
--   ← migration-audit2-fixes.sql
--   ← نشر الواجهة الجديدة.
-- ممنوع إعادة تشغيل أي مرحلة أقدم بعد الوصول لمرحلة أحدث (في أول كل
-- ملف قديم حارس بيوقف التنفيذ)، وإعادة تشغيل migration-security-fixes.sql
-- بعد الملف ده ممنوعة كمان بحارس أُضيف في أوله.
--
-- النموذج الجديد:
--   * faculties: كليتان فقط لا غير (slot 1 أو 2 فريد + حارسا إدخال/حذف).
--     المسؤول يعدّل اسم/وصف/ترتيب الكليتين من لوحته، ومفيش إضافة كلية
--     ثالثة ولا حذف أي كلية — لا من الواجهة ولا من SQL عادي.
--   * programs.faculty_id: كل برنامج تابع لكلية من الكليتين إجباريًا،
--     وprograms.faculty_name القديم يفضل متزامنًا تلقائيًا للتوافق.
--     التسجيل بقى: كلية ← برنامج ← فرقة ← مواد الفرقة الافتراضية
--     معلّمة وقابلة للتزويد/الإزالة قبل إرسال الطلب.
--   * subjects.cohort_id: فرقة المادة الوحيدة (من فرق برنامجها).
--     cohort_subjects تفضل مرآة مواد كل فرقة الافتراضية اللي enrolled()
--     وapprove_registration بيشتغلوا عليها، لكن بقى عليها unique على
--     subject_id وحارس: مادة واحدة لا ترتبط بفرقتين أبدًا، وتغيير فرقة
--     المادة يتم من تبويب «المواد» أو قسم مواد الفرق (RPC
--     set_subject_cohort) فينعكس على المرآة تلقائيًا.
--     مواد قديمة بلا أي ربط فرقة تفضل cohort_id = null في المرحلة دي
--     لحد ما المسؤول يحدد فرقتها من تبويب «المواد» (الواجهة بتنبّه
--     بعددها) — مش بنخمّن فرقتها من نص المستوى. (المرحلة اللي بعدها
--     migration-audit-fixes.sql بتخلي الفرقة إجبارية NOT NULL.)
--   * طالب شايل مادة من فرقة تانية: المسؤول يفتحها له من «الدكاترة
--     والطلاب» (مرشحو المواد بقوا كل مواد المنصة)، والدكتور يقدر يفتح
--     مادته هو لطالب معتمد ويغلقها من تبويب «طلاب المادة» في لوحته:
--     بحث آمن بـRPC doctor_search_students (اسم/برنامج/فرقة/حالة فقط،
--     بلا بريد) وقائمة طلاب المادة بـRPC doctor_subject_students،
--     والفتح/الإغلاق بـset_student_subject اللي بقت تقبل المسؤول أو
--     دكتور المادة الممنوحة له فقط. المنطق نفسه: افتراضية مستبعدة
--     تُفتح بإلغاء الاستبعاد، وغير الافتراضية تُفتح كمادة إضافية في
--     student_subjects، والإغلاق عكس ذلك — enrolled/excluded/extra
--     كما هي بلا تغيير في معناها.
--
-- شروط مسبقة بيتأكد منها الملف قبل أي تغيير (وإلا بيوقف برسالة واضحة):
--   * أسماء الكليات في البرامج الحالية (faculty_name) لا تزيد عن كليتين
--     وكل برنامج له اسم كلية — وحّدها من تبويب «البرامج والفرق» الأول
--     لو عندك أكتر من اسمين أو برنامج بلا كلية.
--   * مفيش مادة مربوطة بأكتر من فرقة في cohort_subjects، ولا مادة
--     مربوطة بفرقة من برنامج غير برنامجها — شيل الروابط الزيادة من
--     قسم مواد الفرق وسيب ربطًا واحدًا لكل مادة قبل التشغيل.
-- ============================================================================

-- ⚠️ حارس downgrade: إعادة تشغيل الملف ده بعد migration-audit-fixes.sql
-- أو schema.sql الحالي أو migration-audit2-fixes.sql هترجّع 6 دوال قديمة
-- بصمت وتكسر حذف المواد وفرقتها الإجبارية. بنكشف علامة audit أو
-- subjects.cohort_id NOT NULL ونوقف قبل أي تغيير.
do $$
declare
  v_audit_applied boolean := false;
begin
  if to_regclass('public.app_meta') is not null then
    execute 'select exists (select 1 from public.app_meta '
      || 'where key in (''audit_fixes_applied'', ''audit2_fixes_applied''))'
      into v_audit_applied;
  end if;
  if v_audit_applied
     or to_regprocedure('public.has_my_attempt(uuid)') is not null
     or to_regprocedure('public.has_my_attempt(uuid)') is not null
     or exists (
       select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'subjects'
         and column_name = 'cohort_id' and is_nullable = 'NO'
     ) then
    raise exception 'ممنوع إعادة تشغيل migration-faculties.sql: قاعدة البيانات مترقية لمرحلة أحدث (إصلاحات الاختبار)، وإعادة تشغيله هترجّع دوال قديمة وتكسر حذف المواد. لا تشغّله تاني — للترقية من حالتك شغّل migration-audit2-fixes.sql لو لسه ما اتشغلش، أو راجع README.';
  end if;
end $$;

begin;

-- ----------------------------------------------------------------------------
-- فحوص مسبقة: مرحلة الترقية الصحيحة + بيانات قابلة للترحيل بأمان
-- ----------------------------------------------------------------------------

do $$
declare
  v_faculty_names int;
  v_programs_no_faculty int;
  v_multi_linked int;
  v_cross_program int;
begin
  if to_regclass('public.programs') is null
     or to_regclass('public.cohorts') is null
     or to_regprocedure('public.admin_delete_user(uuid)') is null
     or to_regprocedure('public.set_student_subject(uuid, uuid, boolean)') is null then
    raise exception 'migration-faculties.sql بيشتغل بعد migration-security-fixes.sql: قاعدة البيانات لسه مش واصلة لمرحلة البرامج/الفرق الديناميكية وإصلاحات الأمان. شغّل الـmigrations الناقصة بالترتيب الأول (cohorts ← signup-subjects ← full-control ← security-fixes) وبعدين الملف ده — راجع README.';
  end if;

  -- أسماء كليات البرامج الحالية: كليتان كحد أقصى وكل برنامج له كلية،
  -- وإلا الترحيل هيضطر يدمج/يخمّن — بنوقف ونقول للمسؤول يصلّح الأول.
  -- (لو faculties موجودة أصلًا وكل البرامج مربوطة، الفحص ده بيعدّي.)
  if to_regclass('public.faculties') is null
     or exists (select 1 from information_schema.columns
                where table_schema = 'public' and table_name = 'programs'
                  and column_name = 'faculty_id') is false then
    select count(distinct lower(trim(faculty_name))) into v_faculty_names
    from public.programs
    where nullif(trim(coalesce(faculty_name, '')), '') is not null;
    select count(*) into v_programs_no_faculty
    from public.programs
    where nullif(trim(coalesce(faculty_name, '')), '') is null;
    if v_faculty_names > 2 then
      raise exception 'فيه % اسم كلية مختلف في برامجك الحالية والمنصة فيها كليتان بس: وحّد حقل «الكلية» في تبويب «البرامج والفرق» لاسمين فقط (نفس الاسم بالحرف لبرامج الكلية الواحدة) وبعدين شغّل migration-faculties.sql تاني. مفيش أي تغيير اتحفظ.', v_faculty_names;
    end if;
    if v_programs_no_faculty > 0 and exists (select 1 from public.programs) then
      raise exception 'فيه % برنامج بلا اسم كلية: اكتب اسم كليته (واحدة من الكليتين) في حقل «الكلية» من تبويب «البرامج والفرق» لكل برنامج وبعدين شغّل migration-faculties.sql تاني. مفيش أي تغيير اتحفظ.', v_programs_no_faculty;
    end if;
  end if;

  -- مادة مربوطة بفرقتين أو بفرقة من برنامج تاني: لا نختار عن المسؤول.
  select count(*) into v_multi_linked
  from (
    select subject_id from public.cohort_subjects
    group by subject_id having count(distinct cohort_id) > 1
  ) multi;
  if v_multi_linked > 0 then
    raise exception 'فيه % مادة مربوطة بأكتر من فرقة والمنصة بقت مادة لكل فرقة واحدة: من قسم «مواد كل فرقة الافتراضية» في تبويب «البرامج والفرق» شيل علامة المادة من كل الفرق ما عدا فرقتها الحقيقية، وبعدين شغّل migration-faculties.sql تاني. مفيش أي تغيير اتحفظ.', v_multi_linked;
  end if;

  select count(*) into v_cross_program
  from public.cohort_subjects cs
  join public.cohorts c on c.id = cs.cohort_id
  join public.subjects s on s.id = cs.subject_id
  where s.program_id is distinct from c.program_id;
  if v_cross_program > 0 then
    raise exception 'فيه % ربط مادة بفرقة من برنامج غير برنامج المادة: شيل الروابط دي من قسم مواد الفرق وبعدين شغّل migration-faculties.sql تاني. مفيش أي تغيير اتحفظ.', v_cross_program;
  end if;
end $$;

-- ----------------------------------------------------------------------------
-- جدول الكليتين (اثنتان فقط) + أعمدة الربط
-- ----------------------------------------------------------------------------

create table if not exists public.faculties (
  id uuid primary key default gen_random_uuid(),
  -- slot 1 أو 2 وفريد: مستحيل بنيويًا وجود كلية ثالثة
  slot int not null unique check (slot in (1, 2)),
  name text not null check (char_length(trim(name)) between 1 and 160),
  description text not null default '' check (char_length(description) <= 600),
  sort_order int not null default 0 check (sort_order >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists idx_faculties_name_unique
  on public.faculties (lower(trim(name)));

alter table public.programs add column if not exists faculty_id uuid;
alter table public.subjects add column if not exists cohort_id uuid;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'programs_faculty_id_fk') then
    alter table public.programs
      add constraint programs_faculty_id_fk
      foreign key (faculty_id) references public.faculties (id) on delete restrict;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'subjects_cohort_id_fk') then
    alter table public.subjects
      add constraint subjects_cohort_id_fk
      foreign key (cohort_id) references public.cohorts (id) on delete restrict;
  end if;
end $$;

-- بذرة/ترحيل الكليتين: أسماء كليات البرامج الحالية كما هي (حتى اسمين)،
-- ولو ناقصة كلية تُكمل من الاسمين الافتراضيين للجامعة. إعادة التشغيل
-- لا تضيف ولا تعيد تسمية أي كلية عدّلها المسؤول.
do $$
declare
  v_next_slot int;
  v_default record;
begin
  -- أسماء موجودة في البرامج وغير مربوطة بعد
  for v_default in
    select trim(p.faculty_name) as name, min(p.sort_order) as sort_order
    from public.programs p
    where p.faculty_id is null
      and nullif(trim(coalesce(p.faculty_name, '')), '') is not null
      and not exists (
        select 1 from public.faculties f
        where lower(trim(f.name)) = lower(trim(p.faculty_name))
      )
    group by trim(p.faculty_name), lower(trim(p.faculty_name))
    order by min(p.sort_order), trim(p.faculty_name)
  loop
    select coalesce(max(slot), 0) + 1 into v_next_slot from public.faculties;
    if v_next_slot > 2 then
      raise exception 'المنصة فيها كليتان بس ومفيش مكان لكلية «%»: وحّد أسماء الكليات في برامجك لاسمين فقط وبعدين شغّل الملف تاني. مفيش أي تغيير اتحفظ.', v_default.name;
    end if;
    insert into public.faculties (slot, name, description, sort_order)
    values (v_next_slot, v_default.name, '', v_next_slot)
    on conflict do nothing;
  end loop;

  -- إكمال الكليتين بالافتراضيين لو لسه ناقص (قاعدة بلا برامج أو كلية واحدة)
  for v_default in
    select * from (values
      ('كلية تكنولوجيا الصناعة والطاقة', 'برامج تطبيقية تربط الدراسة بالورش والمعامل وخطوط الإنتاج.'),
      ('كلية تكنولوجيا الخدمات الفندقية والسياحية', 'برامج مهنية في الضيافة والسياحة في قلب الأقصر.')
    ) as d(name, description)
  loop
    exit when (select count(*) from public.faculties) >= 2;
    if not exists (
      select 1 from public.faculties f
      where lower(trim(f.name)) = lower(trim(v_default.name))
    ) then
      select coalesce(max(slot), 0) + 1 into v_next_slot from public.faculties;
      insert into public.faculties (slot, name, description, sort_order)
      values (v_next_slot, v_default.name, v_default.description, v_next_slot)
      on conflict do nothing;
    end if;
  end loop;

  -- ربط البرامج بكلياتها بالاسم الحالي، ومزامنة الاسم القديم
  update public.programs p
  set faculty_id = f.id
  from public.faculties f
  where p.faculty_id is null
    and lower(trim(f.name)) = lower(trim(coalesce(p.faculty_name, '')));

  if exists (select 1 from public.programs where faculty_id is null) then
    raise exception 'فيه برامج لسه بلا كلية مربوطة: اكتب اسم كلية كل برنامج (واحدة من الكليتين) في حقل «الكلية» من تبويب «البرامج والفرق» وبعدين شغّل الملف تاني. مفيش أي تغيير اتحفظ.';
  end if;

  update public.programs p
  set faculty_name = f.name
  from public.faculties f
  where f.id = p.faculty_id
    and p.faculty_name is distinct from f.name;
end $$;

alter table public.programs alter column faculty_id set not null;
create index if not exists idx_programs_faculty_id on public.programs (faculty_id);
create index if not exists idx_subjects_cohort_id on public.subjects (cohort_id);

-- ----------------------------------------------------------------------------
-- فرقة المادة الوحيدة: backfill من الربط الحالي + unique يمنع فرقة ثانية
-- ----------------------------------------------------------------------------

-- تعارض صريح (cohort_id مضبوطة على فرقة والربط على فرقة تانية) بيوقف
-- الترحيل بدل ما يختار واحدة بصمت — بيحصل بس لو اتعدّل يدويًا في SQL.
do $$
begin
  if exists (
    select 1
    from public.subjects s
    join public.cohort_subjects cs on cs.subject_id = s.id
    where s.cohort_id is not null and cs.cohort_id <> s.cohort_id
  ) then
    raise exception 'فيه مواد فرقتها في subjects.cohort_id مختلفة عن ربطها في cohort_subjects: وحّد الربط يدويًا أو شيله وبعدين شغّل الملف تاني. مفيش أي تغيير اتحفظ.';
  end if;
  if exists (
    select 1
    from public.subjects s
    join public.cohorts c on c.id = s.cohort_id
    where c.program_id is distinct from s.program_id
  ) then
    raise exception 'فيه مواد فرقتها من برنامج غير برنامجها: صلّح subjects.cohort_id يدويًا وبعدين شغّل الملف تاني. مفيش أي تغيير اتحفظ.';
  end if;
end $$;

update public.subjects s
set cohort_id = cs.cohort_id
from public.cohort_subjects cs
where cs.subject_id = s.id and s.cohort_id is null;

-- مرآة ناقصة لمادة فرقتها مضبوطة (تعديل يدوي قديم): نكملها
insert into public.cohort_subjects (cohort_id, subject_id, program, cohort)
select s.cohort_id, s.id, p.name, c.cohort_number
from public.subjects s
join public.cohorts c on c.id = s.cohort_id
join public.programs p on p.id = s.program_id
where s.cohort_id is not null
on conflict (cohort_id, subject_id) do nothing;

-- قلب القاعدة: مادة واحدة لا ترتبط بفرقتين أبدًا
drop index if exists public.idx_cohort_subjects_subject;
create unique index if not exists idx_cohort_subjects_subject_unique
  on public.cohort_subjects (subject_id);

-- ----------------------------------------------------------------------------
-- مزامنة وحراس: الكليتان، برنامج↔كلية، مادة↔فرقتها الوحيدة
-- ----------------------------------------------------------------------------

create or replace function public.guard_faculty_insert()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from public.faculties) >= 2 then
    raise exception 'المنصة فيها كليتان ثابتتان بس — مفيش إضافة كلية ثالثة. عدّل اسم/وصف الكليتين الحاليتين من لوحة المسؤول.';
  end if;
  new.name := trim(new.name);
  return new;
end;
$$;

drop trigger if exists faculties_insert_guard on public.faculties;
create trigger faculties_insert_guard
  before insert on public.faculties
  for each row execute function public.guard_faculty_insert();

create or replace function public.guard_faculty_delete()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  raise exception 'الكليتان ثابتتان ومفيش حذف لأي كلية — عدّل اسمها أو وصفها من لوحة المسؤول بدل حذفها.';
end;
$$;

drop trigger if exists faculties_delete_guard on public.faculties;
create trigger faculties_delete_guard
  before delete on public.faculties
  for each row execute function public.guard_faculty_delete();

-- إعادة تسمية الكلية تنعكس على programs.faculty_name المتزامن
create or replace function public.sync_faculty_rename_after()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.name is distinct from new.name then
    update public.programs set faculty_name = new.name where faculty_id = new.id;
  end if;
  return new;
end;
$$;

drop trigger if exists faculties_rename_sync_after on public.faculties;
create trigger faculties_rename_sync_after
  after update on public.faculties
  for each row execute function public.sync_faculty_rename_after();

-- برنامج: كلية إجبارية من الكليتين (بالـid، أو بالاسم للتوافق الخلفي)،
-- وfaculty_name يفضل متزامنًا مع اسم الكلية.
create or replace function public.sync_program_rename()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_faculty public.faculties%rowtype;
begin
  new.name := trim(new.name);
  if new.faculty_id is null and nullif(trim(coalesce(new.faculty_name, '')), '') is not null then
    select * into v_faculty from public.faculties
    where lower(trim(name)) = lower(trim(new.faculty_name));
    if found then new.faculty_id := v_faculty.id; end if;
  end if;
  if new.faculty_id is null then
    raise exception 'لازم تختار كلية البرنامج — المنصة فيها كليتان بس';
  end if;
  select * into v_faculty from public.faculties where id = new.faculty_id;
  if not found then raise exception 'الكلية غير موجودة'; end if;
  new.faculty_name := v_faculty.name;
  return new;
end;
$$;

-- مادة: برنامجها وفرقتها الوحيدة من فرق برنامجها. نقل المادة لبرنامج
-- آخر مسموح بس مع نقل فرقتها لفرقة من البرنامج الجديد في نفس التعديل،
-- وممنوع وهي مختارة في طلبات تسجيل/استبعادات طلاب (زي ما كان).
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
  if new.cohort_id is not null then
    select * into v_cohort from public.cohorts where id = new.cohort_id;
    if not found then raise exception 'الفرقة غير موجودة'; end if;
    if v_cohort.program_id <> new.program_id then
      raise exception 'فرقة المادة لازم تكون من فرق برنامجها — اختر فرقة من برنامج «%»', v_program.name;
    end if;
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

-- مرآة cohort_subjects تتبع subjects.cohort_id تلقائيًا: ربط واحد فقط،
-- هو فرقة المادة الحالية، ويتشال لو فرقتها اتشالت.
create or replace function public.sync_subject_cohort_link()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  delete from public.cohort_subjects
  where subject_id = new.id
    and cohort_id is distinct from new.cohort_id;
  if new.cohort_id is not null then
    insert into public.cohort_subjects (cohort_id, subject_id, program, cohort)
    select new.cohort_id, new.id, p.name, c.cohort_number
    from public.programs p, public.cohorts c
    where p.id = new.program_id and c.id = new.cohort_id
    on conflict (cohort_id, subject_id)
    do update set program = excluded.program, cohort = excluded.cohort;
  end if;
  return new;
end;
$$;

drop trigger if exists subjects_cohort_link_sync on public.subjects;
create trigger subjects_cohort_link_sync
  after insert or update of cohort_id, program_id on public.subjects
  for each row execute function public.sync_subject_cohort_link();

-- ربط مباشر في cohort_subjects لا يقبل إلا فرقة المادة الوحيدة نفسها
create or replace function public.check_cohort_subject_program()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_cohort public.cohorts%rowtype;
  v_program public.programs%rowtype;
  v_subject public.subjects%rowtype;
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
  select * into v_subject from public.subjects where id = new.subject_id;
  if not found then raise exception 'المادة غير موجودة'; end if;
  if v_subject.program_id <> v_cohort.program_id then
    raise exception 'المادة ليست من برنامج هذه الفرقة';
  end if;
  if v_subject.cohort_id is null then
    raise exception 'المادة «%» لسه ما اتحددتش فرقتها — حدد برنامجها وفرقتها من تبويب «المواد» الأول', v_subject.name;
  end if;
  if v_subject.cohort_id <> new.cohort_id then
    raise exception 'المادة «%» مربوطة بفرقة تانية أصلًا ومادة واحدة لفرقة واحدة بس — انقلها من تبويب «المواد» لو عايز تغيّر فرقتها', v_subject.name;
  end if;
  select * into v_program from public.programs where id = v_cohort.program_id;
  new.program := v_program.name;
  new.cohort := v_cohort.cohort_number;
  return new;
end;
$$;

-- فك الربط مباشرة ممنوع وهو لسه فرقة المادة: النقل/الإزالة من تبويب
-- المواد أو RPC set_subject_cohort عشان المرآة تفضل مطابقة دايمًا.
create or replace function public.guard_cohort_subject_delete()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (
    select 1 from public.subjects s
    where s.id = old.subject_id and s.cohort_id = old.cohort_id
  ) then
    raise exception 'لا يمكن فك ربط المادة عن فرقتها مباشرة — انقلها لفرقة تانية أو شيل فرقتها من تبويب «المواد» أو قسم مواد الفرق';
  end if;
  return old;
end;
$$;

drop trigger if exists cohort_subjects_delete_guard on public.cohort_subjects;
create trigger cohort_subjects_delete_guard
  before delete on public.cohort_subjects
  for each row execute function public.guard_cohort_subject_delete();

-- حذف فرقة ممنوع وهي فرقة مواد أو عليها طلاب/مواد افتراضية
create or replace function public.guard_cohort_delete()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_profiles int; v_subjects int; v_owned int;
begin
  select count(*) into v_profiles from public.profiles where cohort_id = old.id;
  select count(*) into v_subjects from public.cohort_subjects where cohort_id = old.id;
  select count(*) into v_owned from public.subjects where cohort_id = old.id;
  if v_profiles + v_subjects + v_owned > 0 then
    raise exception 'لا يمكن حذف الفرقة «%»: مرتبطة بـ % حساب و% مادة فرقتها هي — انقل الطلاب والمواد لفرقة تانية الأول',
      old.name, v_profiles, greatest(v_subjects, v_owned);
  end if;
  return old;
end;
$$;

-- حذف مادة: رابط فرقتها الوحيدة وحده لا يمنع الحذف (بيتشال معاها عبر
-- delete_subject RPC)، لكن أي محاضرات/كويزات/درجات/طلاب/دكاترة يمنع.
create or replace function public.guard_subject_delete()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_lectures int; v_quizzes int; v_doctors int; v_students int; v_requests int; v_attempts int;
begin
  select count(*) into v_lectures from public.lectures where subject_id = old.id;
  select count(*) into v_quizzes from public.quizzes where subject_id = old.id;
  select count(*) into v_doctors from public.doctor_subjects where subject_id = old.id;
  select count(*) into v_students from public.student_subjects where subject_id = old.id;
  select count(*) into v_requests from public.profiles
  where old.id = any (requested_subject_ids)
     or old.id = any (excluded_subject_ids);
  select count(*) into v_attempts
  from public.quiz_attempts a
  join public.quizzes q on q.id = a.quiz_id
  where q.subject_id = old.id;
  if v_lectures + v_quizzes + v_doctors + v_students + v_requests + v_attempts > 0 then
    raise exception 'لا يمكن حذف المادة «%»: مرتبطة بـ % محاضرة و% كويز و% محاولة/درجة طالب و% دكتور و% طالب إضافي و% طلب/استبعاد — شيل الروابط الأول (حذف المادة كان هيمسح درجات الطلاب)',
      old.name, v_lectures, v_quizzes, v_attempts, v_doctors, v_students, v_requests;
  end if;
  return old;
end;
$$;

drop trigger if exists faculties_touch on public.faculties;
create trigger faculties_touch before update on public.faculties
  for each row execute function public.touch_updated_at();

-- ----------------------------------------------------------------------------
-- RLS الكليتين: قراءة عامة (التسجيل/الرئيسية)، تعديل للمسؤول، لا حذف
-- ----------------------------------------------------------------------------

alter table public.faculties enable row level security;
drop policy if exists faculties_select on public.faculties;
create policy faculties_select on public.faculties
  for select to anon, authenticated using (true);
drop policy if exists faculties_admin_insert on public.faculties;
create policy faculties_admin_insert on public.faculties
  for insert to authenticated with check (public.is_admin());
drop policy if exists faculties_admin_update on public.faculties;
create policy faculties_admin_update on public.faculties
  for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
-- لا policy حذف إطلاقًا + حارس الحذف فوق: الكليتان ثابتتان
grant select on public.faculties to anon, authenticated;
grant insert, update on public.faculties to authenticated;
revoke delete on public.faculties from anon, authenticated;

-- ----------------------------------------------------------------------------
-- RPCs: تحديد فرقة المادة، حذف مادة، بحث/قائمة الدكتور، فتح/إغلاق مادة
-- ----------------------------------------------------------------------------

-- المسؤول يحدد فرقة المادة الوحيدة (أو يشيلها بـnull مؤقتًا) من قسم
-- مواد الفرق؛ المرآة cohort_subjects تتحدث بالـtrigger.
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
  select * into v_subject from public.subjects where id = p_subject_id;
  if not found then raise exception 'المادة غير موجودة'; end if;
  if p_cohort_id is not null then
    select * into v_cohort from public.cohorts where id = p_cohort_id;
    if not found then raise exception 'الفرقة غير موجودة'; end if;
    if v_cohort.program_id <> v_subject.program_id then
      raise exception 'فرقة المادة لازم تكون من فرق برنامجها';
    end if;
  end if;
  update public.subjects set cohort_id = p_cohort_id where id = p_subject_id;
end;
$$;

-- حذف مادة في transaction واحدة: فك فرقتها ثم حذفها، ولو فيه روابط
-- تانية الحارس بيوقف وكل حاجة ترجع زي ما كانت.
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
  update public.subjects set cohort_id = null where id = p_subject_id;
  delete from public.subjects where id = p_subject_id;
end;
$$;

-- فتح/إغلاق مادة فعلية لطالب: المسؤول لأي مادة، والدكتور لمادته
-- الممنوحة له فقط ولطالب معتمد. المنطق واحد: (افتراضية − مستبعدة)
-- ∪ إضافية — الفتح يلغي الاستبعاد أو يضيف إضافية، والإغلاق عكسه.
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

-- بحث الدكتور عن طالب معتمد ليفتح له مادته: اسم وبرنامج وفرقة وحالة
-- المادة عنده فقط — بلا بريد أو أي بيانات تانية. البحث بالاسم أو
-- البريد (اللي كتبه الدكتور بنفسه) وحد أقصى 20 نتيجة.
create or replace function public.doctor_search_students(
  p_subject_id uuid,
  p_query text
)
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
declare
  v_query text := trim(coalesce(p_query, ''));
  v_pattern text;
begin
  if not public.teaches(p_subject_id) then
    raise exception 'البحث عن طلاب لمادة للدكتور صاحب المادة فقط';
  end if;
  if char_length(v_query) < 2 then
    raise exception 'اكتب حرفين على الأقل للبحث عن طالب';
  end if;
  v_pattern := '%' || replace(replace(replace(v_query, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  return query
    select p.id, p.name, pr.name, c.name, c.cohort_number,
      (ss.student_id is not null
        or (cs.subject_id is not null
            and not (p_subject_id = any (p.excluded_subject_ids)))),
      cs.subject_id is not null,
      ss.student_id is not null,
      p_subject_id = any (p.excluded_subject_ids)
    from public.profiles p
    left join public.programs pr on pr.id = p.program_id
    left join public.cohorts c on c.id = p.cohort_id
    left join public.student_subjects ss
      on ss.student_id = p.id and ss.subject_id = p_subject_id
    left join public.cohort_subjects cs
      on cs.cohort_id = p.cohort_id and cs.subject_id = p_subject_id
    where p.role = 'student' and p.status = 'approved'
      and (p.name ilike v_pattern escape '\' or p.email ilike v_pattern escape '\')
    order by p.name, p.id
    limit 20;
end;
$$;

-- طلاب مادة الدكتور الفعليون (افتراضية فرقتهم غير المستبعدة + الإضافية
-- المفتوحة لهم) عشان يقدر يغلق المادة لأي واحد فيهم من لوحته.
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

revoke all on function
  public.guard_faculty_insert(), public.guard_faculty_delete(),
  public.sync_faculty_rename_after(), public.sync_subject_cohort_link(),
  public.guard_cohort_subject_delete()
  from public, anon, authenticated;
revoke all on function
  public.set_subject_cohort(uuid, uuid),
  public.delete_subject(uuid),
  public.set_student_subject(uuid, uuid, boolean),
  public.doctor_search_students(uuid, text),
  public.doctor_subject_students(uuid)
  from public, anon;
grant execute on function
  public.set_subject_cohort(uuid, uuid),
  public.delete_subject(uuid),
  public.set_student_subject(uuid, uuid, boolean),
  public.doctor_search_students(uuid, text),
  public.doctor_subject_students(uuid)
  to authenticated;

-- علامة المرحلة (حراس المراحل القديمة بيكشفوا الجداول/الدوال نفسها)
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
insert into public.app_meta (key, value) values ('faculties_applied', 'migration-faculties')
on conflict (key) do nothing;

commit;
