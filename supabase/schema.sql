-- ============================================================================
-- بوابة جامعة طيبة التكنولوجية (TTU Portal) — Supabase schema
-- ----------------------------------------------------------------------------
-- شغّل الملف ده مرة واحدة في Supabase Dashboard → SQL Editor → Run.
-- آمن لإعادة التشغيل (idempotent قدر الإمكان).
--
-- نموذج الأمان:
--   * الحسابات في Supabase Auth (كلمات السر مشفّرة عند Supabase، مش عندنا).
--   * كل حساب له صف في profiles بدور (admin/doctor/student) وحالة
--     (pending/approved/rejected). التسجيل الذاتي للطالب يبدأ pending
--     ولا يرى أي بيانات قبل موافقة المسؤول (RLS).
--   * RLS مفعّلة على كل الجداول: المسؤول يدير الكل، الدكتور مواده فقط،
--     الطالب مواده ودرجاته فقط.
--   * كليتان فقط لا غير (faculties بـslot 1/2 وحراس إدخال/حذف): المسؤول
--     يعدّل اسميهما ووصفيهما من لوحته، ومفيش إضافة كلية ثالثة ولا حذف.
--     كل برنامج تابع لكلية من الكليتين (programs.faculty_id إجباري).
--   * البرامج والفرق يديرها المسؤول بالكامل من لوحته (إضافة/تعديل/حذف)،
--     والفرق داخل كل برنامج ليست أربعًا ثابتة. كل مادة لفرقة واحدة فقط
--     من فرق برنامجها (subjects.cohort_id + unique على
--     cohort_subjects.subject_id وحراس مزامنة)، والمسؤول يحدد مواد كل
--     فرقة من تبويب المواد أو قسم مواد الفرق. الطالب عند التسجيل يختار
--     كليته ثم برنامجه ثم فرقته فتظهر له مواد فرقته الافتراضية معلّمة،
--     ويقدر يزود مواد من برنامجه أو يشيل من الافتراضية؛ اختياره النهائي
--     يظهر للمسؤول، وعند الموافقة يصبح مواده الفعلية بالضبط: (مواد
--     فرقته − المستبعدة في excluded_subject_ids) ∪ الإضافية في
--     student_subjects. المسؤول يقدر يفتح أي مادة (حتى من فرقة تانية)
--     لأي طالب لاحقًا، والدكتور يقدر يفتح مادته الممنوحة له لطالب
--     معتمد ويغلقها من لوحته (بحث آمن بلا بريد).
--     (قاعدة بيانات قائمة؟ شغّل migration-cohorts.sql ثم
--      migration-signup-subjects.sql ثم migration-full-control.sql ثم
--      migration-security-fixes.sql ثم migration-faculties.sql ثم
--      migration-audit-fixes.sql ثم migration-audit2-fixes.sql بالترتيب للأمام فقط بدل الملف ده.)
--   * حذف برنامج/فرقة/مادة ممنوع عند وجود روابط مرتبطة، فلا تضيع
--     حسابات أو محاضرات أو كويزات أو درجات بصمت.
--   * إجابات الكويز الصحيحة (quiz_questions.correct_index) لا تصل للطالب
--     أبدًا: لا توجد policy قراءة للطالب على quiz_questions، والأسئلة
--     تُجلب بـRPC بدون الإجابة، والتصحيح يتم على السيرفر بـRPC submit_quiz.
--   * مفيش service_role key في الواجهة. إنشاء المسؤول للحسابات يتم عبر
--     Edge Function على السيرفر (admin-create-accounts)، والـsignUp من
--     عميل ثانوي fallback بس لو غير منشورة (انظر README).
-- ============================================================================

-- gen_random_uuid() مدمجة في Postgres 13+، لا حاجة لأي extension.

-- ----------------------------------------------------------------------------
-- الجداول
-- ----------------------------------------------------------------------------

-- كليتان فقط: slot 1 أو 2 وفريد، وحراس تحت تمنع الإضافة الثالثة والحذف.
create table if not exists public.faculties (
  id uuid primary key default gen_random_uuid(),
  slot int not null unique check (slot in (1, 2)),
  name text not null check (char_length(trim(name)) between 1 and 160),
  description text not null default '' check (char_length(description) <= 600),
  sort_order int not null default 0 check (sort_order >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.programs (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 1 and 160),
  faculty_id uuid references public.faculties (id) on delete restrict,
  -- اسم الكلية متزامن تلقائيًا من faculties للتوافق الخلفي؛ faculty_id المرجع
  faculty_name text check (faculty_name is null or char_length(trim(faculty_name)) between 1 and 160),
  description text not null default '' check (char_length(description) <= 600),
  sort_order int not null default 0 check (sort_order >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.cohorts (
  id uuid primary key default gen_random_uuid(),
  program_id uuid not null references public.programs (id) on delete restrict,
  name text not null check (char_length(trim(name)) between 1 and 100),
  cohort_number int check (cohort_number is null or cohort_number between 1 and 50),
  sort_order int not null default 0 check (sort_order >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null unique check (email = lower(email) and position('@' in email) > 1 and char_length(email) <= 254),
  name text not null check (char_length(trim(name)) between 1 and 100),
  role text not null default 'student' check (role in ('admin', 'doctor', 'student')),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  program_id uuid references public.programs (id) on delete restrict,
  cohort_id uuid references public.cohorts (id) on delete restrict,
  -- أعمدة قديمة متزامنة تلقائيًا للتوافق الخلفي؛ IDs هي المرجع
  program text,
  cohort int,
  -- المواد النهائية اللي اختارها الطالب عند التسجيل (طلب معلق فقط؛
  -- تُفرّغ عند الموافقة بعد تحويلها لمواد فعلية)
  requested_subject_ids uuid[] not null default '{}'
    check (cardinality(requested_subject_ids) <= 100),
  -- مواد افتراضية من فرقة الطالب استبعدها (هو عند التسجيل أو المسؤول
  -- لاحقًا) فلا تظهر له رغم أنها من مواد فرقته
  excluded_subject_ids uuid[] not null default '{}'
    check (cardinality(excluded_subject_ids) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.subjects (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[A-Z0-9_-]{2,24}$'),
  name text not null check (char_length(trim(name)) between 1 and 160),
  program_id uuid not null references public.programs (id) on delete restrict,
  program text not null,
  -- فرقة المادة الوحيدة (من فرق برنامجها) — إجبارية: مفيش مادة بلا فرقة
  cohort_id uuid not null references public.cohorts (id) on delete restrict,
  level text not null default 'عام' check (char_length(trim(level)) between 1 and 100),
  created_at timestamptz not null default now()
);

create table if not exists public.doctor_subjects (
  doctor_id uuid not null references public.profiles (id) on delete cascade,
  subject_id uuid not null references public.subjects (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (doctor_id, subject_id)
);

-- مواد كل فرقة الافتراضية: مرآة subjects.cohort_id (مادة واحدة لفرقة
-- واحدة فقط — unique على subject_id تحت)، وenrolled() بيشتغل عليها.
create table if not exists public.cohort_subjects (
  cohort_id uuid not null references public.cohorts (id) on delete restrict,
  subject_id uuid not null references public.subjects (id) on delete cascade,
  -- أعمدة قديمة متزامنة تلقائيًا للتوافق الخلفي
  program text not null,
  cohort int,
  created_at timestamptz not null default now(),
  primary key (cohort_id, subject_id)
);

-- مواد إضافية لطالب معين فوق مواد فرقته: زودها هو عند التسجيل أو
-- حددها المسؤول (شايلها من فرقة تانية)، وتظهر له مع مواد فرقته.
create table if not exists public.student_subjects (
  student_id uuid not null references public.profiles (id) on delete cascade,
  subject_id uuid not null references public.subjects (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (student_id, subject_id)
);

create table if not exists public.lectures (
  id uuid primary key default gen_random_uuid(),
  subject_id uuid not null references public.subjects (id) on delete cascade,
  doctor_id uuid references public.profiles (id) on delete set null,
  title text not null check (char_length(trim(title)) between 1 and 160),
  url text not null check (
    char_length(url) <= 2048 and (
      url ~ '^https://(www\.youtube\.com/watch\?v=|youtu\.be/)[A-Za-z0-9_-]{6,20}$'
      or url ~ '^https://drive\.google\.com/file/d/[A-Za-z0-9_-]{10,128}/view$'
    )
  ),
  kind text not null check (kind in ('youtube', 'drive')),
  description text not null default '' check (char_length(description) <= 600),
  lecture_date date not null default current_date
    check (lecture_date >= date '2000-01-01'),
  constraint lectures_kind_url_match check (
    (kind = 'youtube'
      and url ~ '^https://(www\.youtube\.com/watch\?v=|youtu\.be/)[A-Za-z0-9_-]{6,20}$')
    or (kind = 'drive'
      and url ~ '^https://drive\.google\.com/file/d/[A-Za-z0-9_-]{10,128}/view$')
  ),
  created_at timestamptz not null default now()
);

create table if not exists public.quizzes (
  id uuid primary key default gen_random_uuid(),
  subject_id uuid not null references public.subjects (id) on delete cascade,
  doctor_id uuid references public.profiles (id) on delete set null,
  title text not null check (char_length(trim(title)) between 1 and 160),
  due date,
  -- مكررة من الأسئلة لتسهيل العرض على الطالب دون قراءة quiz_questions
  question_count int not null default 0 check (question_count >= 0),
  total_points int not null default 0 check (total_points >= 0),
  created_at timestamptz not null default now()
);

create table if not exists public.quiz_questions (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references public.quizzes (id) on delete cascade,
  position int not null check (position >= 0),
  text text not null check (char_length(trim(text)) between 1 and 500),
  options text[] not null check (cardinality(options) = 4),
  correct_index int not null check (correct_index between 0 and 3),
  points int not null check (points between 1 and 100),
  unique (quiz_id, position)
);

create table if not exists public.quiz_attempts (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references public.quizzes (id) on delete cascade,
  student_id uuid not null references public.profiles (id) on delete cascade,
  answers int[] not null,
  score int not null check (score >= 0),
  total int not null check (total >= 0 and score <= total),
  created_at timestamptz not null default now(),
  unique (quiz_id, student_id)
);

-- أعمدة المراحل الأحدث على قاعدة قديمة قبل أي index/قيد عليها، عشان
-- إعادة تشغيل schema.sql على قاعدة قبل الكليتين ما تفشلش بخطأ غامض
-- (column does not exist) — الترحيل والفحوص الواضحة تحت بعدها.
alter table public.programs add column if not exists faculty_id uuid;
alter table public.programs add column if not exists faculty_name text;
alter table public.programs add column if not exists description text not null default '';
alter table public.programs add column if not exists sort_order int not null default 0;
alter table public.cohorts add column if not exists cohort_number int;
alter table public.cohorts add column if not exists sort_order int not null default 0;
alter table public.profiles add column if not exists program_id uuid;
alter table public.profiles add column if not exists cohort_id uuid;
alter table public.profiles add column if not exists program text;
alter table public.profiles add column if not exists cohort int;
alter table public.profiles add column if not exists requested_subject_ids uuid[] not null default '{}';
alter table public.profiles add column if not exists excluded_subject_ids uuid[] not null default '{}';
alter table public.subjects add column if not exists program_id uuid;
alter table public.subjects add column if not exists program text;
alter table public.subjects add column if not exists cohort_id uuid;
alter table public.subjects add column if not exists level text not null default 'عام';
alter table public.cohort_subjects add column if not exists cohort_id uuid;
alter table public.cohort_subjects add column if not exists program text;
alter table public.cohort_subjects add column if not exists cohort int;
alter table public.lectures add column if not exists kind text not null default 'youtube';
alter table public.lectures add column if not exists description text not null default '';
alter table public.lectures add column if not exists lecture_date date not null default current_date;
alter table public.quizzes add column if not exists question_count int not null default 0;
alter table public.quizzes add column if not exists total_points int not null default 0;

-- قيود فريدة تحتاجها عبارات on conflict تحت على قاعدة قديمة بلا PK كامل
do $$
begin
  if exists (select 1 from public.subjects group by code having count(*) > 1) then
    raise exception 'فيه مواد مكررة الكود في قاعدة البيانات القديمة: وحّد أكواد المواد (كل مادة كود فريد) من تبويب «المواد» وبعدين شغّل schema.sql تاني.';
  end if;
  if exists (select 1 from public.cohort_subjects
             where cohort_id is not null
             group by cohort_id, subject_id having count(*) > 1) then
    raise exception 'فيه روابط فرقة/مادة مكررة في قاعدة البيانات القديمة: شيل التكرار من قسم مواد الفرق وبعدين شغّل schema.sql تاني.';
  end if;
end $$;
create unique index if not exists idx_subjects_code_unique
  on public.subjects (code);
create unique index if not exists idx_cohort_subjects_pair_unique
  on public.cohort_subjects (cohort_id, subject_id);

create index if not exists idx_doctor_subjects_subject on public.doctor_subjects (subject_id);
create index if not exists idx_student_subjects_subject on public.student_subjects (subject_id);
create index if not exists idx_lectures_subject on public.lectures (subject_id, created_at desc);
create index if not exists idx_quizzes_subject on public.quizzes (subject_id, created_at desc);
create index if not exists idx_questions_quiz on public.quiz_questions (quiz_id, position);
create index if not exists idx_attempts_quiz on public.quiz_attempts (quiz_id);
create index if not exists idx_attempts_student on public.quiz_attempts (student_id);
create index if not exists idx_profiles_role_status on public.profiles (role, status);
create unique index if not exists idx_faculties_name_unique
  on public.faculties (lower(trim(name)));
create index if not exists idx_profiles_program_cohort on public.profiles (program, cohort);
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
create index if not exists idx_programs_faculty_id
  on public.programs (faculty_id);
create index if not exists idx_subjects_cohort_id
  on public.subjects (cohort_id);
create index if not exists idx_cohort_subjects_cohort_id
  on public.cohort_subjects (cohort_id);


-- ترحيل آمن عند إعادة التشغيل على قاعدة قبل مرحلة الكليتين (نفس منطق
-- migration-faculties.sql): أسماء كليات البرامج الحالية حتى اسمين تتحول
-- لكليتين مربوطتين، وفرقة كل مادة من ربطها الوحيد الحالي. أكتر من
-- اسمين أو مادة مربوطة بفرقتين بيوقف التنفيذ برسالة واضحة قبل أي تغيير
-- فعلي في البيانات — صلّح من لوحة المسؤول وشغّل الملف تاني.
alter table public.programs add column if not exists faculty_id uuid;
alter table public.subjects add column if not exists cohort_id uuid;

do $$
declare
  v_faculty_names int;
  v_next_slot int;
  v_row record;
begin
  if exists (select 1 from public.programs where faculty_id is null) then
    select count(distinct lower(trim(faculty_name))) into v_faculty_names
    from public.programs
    where faculty_id is null
      and nullif(trim(coalesce(faculty_name, '')), '') is not null;
    if v_faculty_names > 2 then
      raise exception 'فيه % اسم كلية مختلف في برامجك والمنصة فيها كليتان بس: وحّد حقل «الكلية» لاسمين فقط أو شغّل migration-faculties.sql بعد إصلاحها من لوحة المسؤول.', v_faculty_names;
    end if;
    if exists (select 1 from public.programs
               where faculty_id is null
                 and nullif(trim(coalesce(faculty_name, '')), '') is null) then
      raise exception 'فيه برامج بلا اسم كلية: اكتب اسم كلية كل برنامج (واحدة من الكليتين) من تبويب «البرامج والفرق» أو شغّل migration-faculties.sql بعد إصلاحها.';
    end if;
  end if;
  if exists (select 1 from public.cohort_subjects
             group by subject_id having count(distinct cohort_id) > 1) then
    raise exception 'فيه مواد مربوطة بأكتر من فرقة: سيب ربطًا واحدًا لكل مادة من قسم مواد الفرق أو شغّل migration-faculties.sql بعد إصلاحها.';
  end if;

  for v_row in
    select trim(p.faculty_name) as name
    from public.programs p
    where p.faculty_id is null
      and nullif(trim(coalesce(p.faculty_name, '')), '') is not null
      and not exists (select 1 from public.faculties f
                      where lower(trim(f.name)) = lower(trim(p.faculty_name)))
    group by trim(p.faculty_name), lower(trim(p.faculty_name))
    order by min(p.sort_order), trim(p.faculty_name)
  loop
    select coalesce(max(slot), 0) + 1 into v_next_slot from public.faculties;
    if v_next_slot > 2 then
      raise exception 'المنصة فيها كليتان بس ومفيش مكان لكلية «%».', v_row.name;
    end if;
    insert into public.faculties (slot, name, description, sort_order)
    values (v_next_slot, v_row.name, '', v_next_slot)
    on conflict do nothing;
  end loop;

  for v_row in
    select * from (values
      ('كلية تكنولوجيا الصناعة والطاقة', 'برامج تطبيقية تربط الدراسة بالورش والمعامل وخطوط الإنتاج.'),
      ('كلية تكنولوجيا الخدمات الفندقية والسياحية', 'برامج مهنية في الضيافة والسياحة في قلب الأقصر.')
    ) as d(name, description)
  loop
    exit when (select count(*) from public.faculties) >= 2;
    if not exists (select 1 from public.faculties f
                   where lower(trim(f.name)) = lower(trim(v_row.name))) then
      select coalesce(max(slot), 0) + 1 into v_next_slot from public.faculties;
      insert into public.faculties (slot, name, description, sort_order)
      values (v_next_slot, v_row.name, v_row.description, v_next_slot)
      on conflict do nothing;
    end if;
  end loop;

  update public.programs p set faculty_id = f.id
  from public.faculties f
  where p.faculty_id is null
    and lower(trim(f.name)) = lower(trim(coalesce(p.faculty_name, '')));
  update public.programs p set faculty_name = f.name
  from public.faculties f
  where f.id = p.faculty_id and p.faculty_name is distinct from f.name;

  update public.subjects s set cohort_id = cs.cohort_id
  from public.cohort_subjects cs
  where cs.subject_id = s.id and s.cohort_id is null;
  insert into public.cohort_subjects (cohort_id, subject_id, program, cohort)
  select s.cohort_id, s.id, p.name, c.cohort_number
  from public.subjects s
  join public.cohorts c on c.id = s.cohort_id
  join public.programs p on p.id = s.program_id
  where s.cohort_id is not null
  on conflict (cohort_id, subject_id) do nothing;
end $$;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'programs_faculty_id_fk') then
    alter table public.programs
      add constraint programs_faculty_id_fk
      foreign key (faculty_id) references public.faculties (id) on delete restrict;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'cohorts_program_id_fkey') then
    alter table public.cohorts
      add constraint cohorts_program_id_fkey
      foreign key (program_id) references public.programs (id) on delete restrict;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'subjects_cohort_id_fk') then
    alter table public.subjects
      add constraint subjects_cohort_id_fk
      foreign key (cohort_id) references public.cohorts (id) on delete restrict;
  end if;
end $$;

-- كل مادة لازم لها فرقة: لو فيه مواد قديمة لسه بلا فرقة بعد الـbackfill
-- نوقف برسالة واضحة (حدد فرقة كل واحدة من تبويب «المواد» أو قسم مواد
-- الفرق وبعدين شغّل الملف تاني) بدل ما نخمّن فرقتها أو نكسر البيانات.
do $$
declare
  v_unassigned int;
  v_codes text;
begin
  select count(*), string_agg(code, '، ' order by code)
    into v_unassigned, v_codes
  from public.subjects where cohort_id is null;
  if v_unassigned > 0 then
    raise exception 'فيه % مادة لسه بلا فرقة (%): حدد فرقة كل واحدة من تبويب «المواد» أو قسم «مواد كل فرقة الافتراضية» وبعدين شغّل الملف تاني. كل مادة لازم لها فرقة واحدة من فرق برنامجها.', v_unassigned, v_codes;
  end if;
end $$;
alter table public.subjects alter column cohort_id set not null;

alter table public.programs alter column faculty_id set not null;

-- قلب قاعدة «مادة لفرقة واحدة»: مستحيل ربط مادة بفرقتين (بعد فحص
-- الروابط المتعددة فوق عشان رسالة الخطأ تبقى واضحة)
drop index if exists public.idx_cohort_subjects_subject;
create unique index if not exists idx_cohort_subjects_subject_unique
  on public.cohort_subjects (subject_id);

-- مزامنة IDs مع الأعمدة القديمة + التحقق من الترابط + حماية الحذف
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

drop trigger if exists subjects_program_sync on public.subjects;
create trigger subjects_program_sync
  before insert or update on public.subjects
  for each row execute function public.sync_subject_program();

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

drop trigger if exists cohort_subjects_program_check on public.cohort_subjects;
create trigger cohort_subjects_program_check
  before insert or update on public.cohort_subjects
  for each row execute function public.check_cohort_subject_program();

-- إعادة تسمية البرنامج/الفرقة تنعكس على الأعمدة القديمة المتزامنة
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

-- الكليتان ثابتتان: لا كلية ثالثة ولا حذف، وإعادة التسمية تنعكس على البرامج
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

-- مرآة مواد الفرقة تتبع فرقة المادة الوحيدة، وفك الربط مباشرة ممنوع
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

drop trigger if exists cohort_subjects_delete_guard on public.cohort_subjects;
create trigger cohort_subjects_delete_guard
  before delete on public.cohort_subjects
  for each row execute function public.guard_cohort_subject_delete();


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

drop trigger if exists cohorts_delete_guard on public.cohorts;
create trigger cohorts_delete_guard
  before delete on public.cohorts
  for each row execute function public.guard_cohort_delete();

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

drop trigger if exists subjects_delete_guard on public.subjects;
create trigger subjects_delete_guard
  before delete on public.subjects
  for each row execute function public.guard_subject_delete();

-- ----------------------------------------------------------------------------
-- دوال مساعدة للصلاحيات (security definer لتجنّب recursion في RLS)
-- ----------------------------------------------------------------------------

create or replace function public.app_role()
returns text language sql stable security definer set search_path = public as $$
  select role from public.profiles where id = auth.uid() and status = 'approved'
$$;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.app_role() = 'admin', false)
$$;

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

revoke all on function public.app_role(), public.is_admin(), public.teaches(uuid), public.enrolled(uuid) from public, anon;
grant execute on function public.app_role(), public.is_admin(), public.teaches(uuid), public.enrolled(uuid) to authenticated;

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

-- ----------------------------------------------------------------------------
-- إنشاء profile تلقائيًا عند تسجيل حساب في Supabase Auth.
-- دائمًا طالب pending مهما كانت الـmetadata — ترقية الدور/الاعتماد للمسؤول فقط.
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

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists profiles_touch on public.profiles;
create trigger profiles_touch before update on public.profiles
  for each row execute function public.touch_updated_at();

drop trigger if exists faculties_touch on public.faculties;
create trigger faculties_touch before update on public.faculties
  for each row execute function public.touch_updated_at();

drop trigger if exists programs_touch on public.programs;
create trigger programs_touch before update on public.programs
  for each row execute function public.touch_updated_at();
drop trigger if exists cohorts_touch on public.cohorts;
create trigger cohorts_touch before update on public.cohorts
  for each row execute function public.touch_updated_at();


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

-- ----------------------------------------------------------------------------
-- RLS
-- ----------------------------------------------------------------------------

alter table public.faculties enable row level security;
alter table public.programs enable row level security;
alter table public.cohorts enable row level security;
alter table public.profiles enable row level security;
alter table public.subjects enable row level security;
alter table public.doctor_subjects enable row level security;
alter table public.student_subjects enable row level security;
alter table public.cohort_subjects enable row level security;
alter table public.lectures enable row level security;
alter table public.quizzes enable row level security;
alter table public.quiz_questions enable row level security;
alter table public.quiz_attempts enable row level security;

-- faculties: قراءة عامة (الرئيسية والتسجيل)، تعديل الاسم/الوصف للمسؤول
-- فقط، ولا policy حذف إطلاقًا (الكليتان ثابتتان + حارس حذف).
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

-- programs/cohorts: عامة القراءة لنموذج التسجيل، والإدارة للمسؤول فقط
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

-- profiles: صاحب الحساب يرى نفسه (حتى لو pending لعرض حالة الطلب)،
-- المسؤول يرى ويدير الكل. الدكتور لا يقرأ profiles مباشرة (بريده
-- لا يصل للدكتور) — بياناته من RPC visible_profiles_no_email بلا بريد.
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated using (
  id = auth.uid()
  or public.is_admin()
);

-- التعديل (دور/حالة/برنامج/اسم) للمسؤول فقط. لا insert من الواجهة:
-- الـprofile يُنشأ بالـtrigger عند signUp.
drop policy if exists profiles_admin_update on public.profiles;
create policy profiles_admin_update on public.profiles for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists profiles_admin_delete on public.profiles;
create policy profiles_admin_delete on public.profiles for delete to authenticated
  using (public.is_admin() and id <> auth.uid() and role <> 'admin');

-- subjects: قائمة المواد عامة (تظهر في نموذج تسجيل الطالب قبل الدخول)،
-- والإدارة للمسؤول فقط.
drop policy if exists subjects_select on public.subjects;
create policy subjects_select on public.subjects for select to anon, authenticated using (true);

drop policy if exists subjects_admin_write on public.subjects;
create policy subjects_admin_write on public.subjects for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- doctor_subjects / student_subjects: المسؤول يدير، وصاحب العلاقة يرى صفوفه،
-- والدكتور يرى تسجيلات طلاب مواده.
drop policy if exists doctor_subjects_select on public.doctor_subjects;
create policy doctor_subjects_select on public.doctor_subjects for select to authenticated using (
  public.is_admin() or doctor_id = auth.uid()
);

drop policy if exists doctor_subjects_admin_write on public.doctor_subjects;
create policy doctor_subjects_admin_write on public.doctor_subjects for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists student_subjects_select on public.student_subjects;
create policy student_subjects_select on public.student_subjects for select to authenticated using (
  public.is_admin() or student_id = auth.uid() or public.teaches(subject_id)
);

drop policy if exists student_subjects_admin_write on public.student_subjects;
create policy student_subjects_admin_write on public.student_subjects for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- cohort_subjects: يقرأها أي مستخدم معتمد (الطالب يحتاجها لعرض مواد
-- فرقته)، ويديرها المسؤول فقط. نموذج التسجيل قبل الدخول يجيب مواد
-- فرقة معينة بـRPC get_cohort_subject_ids(cohort_id) فقط.
drop policy if exists cohort_subjects_select on public.cohort_subjects;
create policy cohort_subjects_select on public.cohort_subjects for select to authenticated using (
  public.app_role() is not null
);

drop policy if exists cohort_subjects_admin_write on public.cohort_subjects;
create policy cohort_subjects_admin_write on public.cohort_subjects for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- lectures: يراها المسؤول ودكتور المادة وطلابها المسجلون؛ يديرها دكتور المادة.
drop policy if exists lectures_select on public.lectures;
create policy lectures_select on public.lectures for select to authenticated using (
  public.is_admin() or public.teaches(subject_id) or public.enrolled(subject_id)
);

drop policy if exists lectures_doctor_insert on public.lectures;
create policy lectures_doctor_insert on public.lectures for insert to authenticated
  with check (doctor_id = auth.uid() and public.teaches(subject_id));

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

-- quizzes: نفس منطق المحاضرات. الإنشاء الفعلي من الواجهة عبر create_quiz RPC
-- لضمان إدخال الأسئلة والمجاميع في transaction واحدة.
drop policy if exists quizzes_select on public.quizzes;
create policy quizzes_select on public.quizzes for select to authenticated using (
  public.is_admin() or public.teaches(subject_id) or public.enrolled(subject_id)
  or public.has_my_attempt(id)
);
-- لا إنشاء/تعديل مباشر للكويزات: create_quiz/update_quiz بس
drop policy if exists quizzes_doctor_insert on public.quizzes;
drop policy if exists quizzes_doctor_update on public.quizzes;
drop policy if exists quizzes_delete on public.quizzes;
create policy quizzes_delete on public.quizzes for delete to authenticated
  using (
    public.is_admin()
    or (doctor_id = auth.uid() and public.teaches(subject_id))
    or (doctor_id is null and public.teaches(subject_id))
  );

-- quiz_questions: المسؤول ودكتور المادة فقط. لا policy للطالب إطلاقًا —
-- الأسئلة تصل للطالب عبر get_quiz_questions بدون correct_index.
drop policy if exists quiz_questions_select on public.quiz_questions;
create policy quiz_questions_select on public.quiz_questions for select to authenticated using (
  public.is_admin() or exists (
    select 1 from public.quizzes q
    where q.id = quiz_questions.quiz_id and public.teaches(q.subject_id)
  )
);

drop policy if exists quiz_questions_write on public.quiz_questions;
drop policy if exists quiz_questions_delete on public.quiz_questions;
create policy quiz_questions_delete on public.quiz_questions for delete to authenticated
  using (public.is_admin());

-- quiz_attempts: الطالب يرى محاولاته، الدكتور محاولات كويزات مواده،
-- المسؤول الكل. لا insert/update/delete من الواجهة — التسليم عبر submit_quiz.
drop policy if exists quiz_attempts_select on public.quiz_attempts;
create policy quiz_attempts_select on public.quiz_attempts for select to authenticated using (
  student_id = auth.uid()
  or public.is_admin()
  or exists (
    select 1 from public.quizzes q
    where q.id = quiz_attempts.quiz_id and public.teaches(q.subject_id)
  )
);

-- ----------------------------------------------------------------------------
-- RPCs
-- ----------------------------------------------------------------------------

-- مواد فرقة معينة لنموذج التسجيل قبل الدخول (anon) — ids فقط.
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

-- موافقة المسؤول على طلب تسجيل في transaction واحدة: المواد النهائية
-- اللي اختارها الطالب تصبح مواده الفعلية بالضبط.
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

revoke all on function public.approve_registration(uuid) from public, anon;
grant execute on function public.approve_registration(uuid) to authenticated;

-- فتح/إغلاق مادة فعلية لطالب معين (إضافة/إزالة أيا كان مصدر المادة:
-- افتراضية من فرقته أو إضافية من فرقة تانية): المسؤول لأي مادة،
-- والدكتور لمادته الممنوحة له فقط ولطالب معتمد.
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

-- تحديد فرقة المادة الوحيدة (مسؤول، والفرقة إجبارية) + حذف مادة +
-- بحث/قائمة طلاب مادة الدكتور (اسم/برنامج/فرقة/حالة فقط، بلا بريد)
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
  public.set_subject_cohort(uuid, uuid),
  public.delete_subject(uuid),
  public.doctor_search_students(uuid, text),
  public.doctor_subject_students(uuid)
  from public, anon;
grant execute on function
  public.set_subject_cohort(uuid, uuid),
  public.delete_subject(uuid),
  public.doctor_search_students(uuid, text),
  public.doctor_subject_students(uuid)
  to authenticated;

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

revoke all on function public.validate_quiz_payload(text, date, jsonb)
  from public, anon, authenticated;
revoke all on function public.update_quiz(uuid, text, date, jsonb) from public, anon;
grant execute on function public.update_quiz(uuid, text, date, jsonb) to authenticated;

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

revoke all on function public.get_my_quiz_result(uuid) from public, anon;
grant execute on function public.get_my_quiz_result(uuid) to authenticated;


-- أسئلة الكويز للطالب بدون الإجابات الصحيحة.
create or replace function public.get_quiz_questions(p_quiz_id uuid)
returns table (id uuid, "position" int, text text, options text[], points int)
language plpgsql stable security definer set search_path = public as $$
declare
  v_subject uuid;
begin
  select qz.subject_id into v_subject from public.quizzes qz where qz.id = p_quiz_id;
  if v_subject is null then
    raise exception 'الكويز غير موجود';
  end if;
  if not (public.is_admin() or public.teaches(v_subject) or public.enrolled(v_subject)) then
    raise exception 'ليست لديك صلاحية الوصول إلى هذا الكويز';
  end if;
  return query
    select q.id, q.position, q.text, q.options, q.points
    from public.quiz_questions q
    where q.quiz_id = p_quiz_id
    order by q.position, q.id;
end;
$$;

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

-- إنشاء كويز بأسئلته في transaction واحدة (دكتور المادة فقط).
-- p_questions: [{"text": "...", "options": ["أ","ب","ج","د"], "correct": 0, "points": 5}, ...]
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

revoke all on function public.get_quiz_questions(uuid), public.submit_quiz(uuid, int[]), public.create_quiz(uuid, text, date, jsonb) from public, anon;
grant execute on function public.get_quiz_questions(uuid), public.submit_quiz(uuid, int[]), public.create_quiz(uuid, text, date, jsonb) to authenticated;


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

revoke all on function public.admin_delete_user(uuid) from public, anon;
grant execute on function public.admin_delete_user(uuid) to authenticated;


-- صلاحيات الجداول (RLS هي اللي بتحدد الصفوف فعليًا)
grant select on public.faculties, public.programs, public.cohorts, public.subjects to anon, authenticated;
grant insert, update on public.faculties to authenticated;
revoke delete on public.faculties from anon, authenticated;
grant insert, update, delete on public.programs, public.cohorts to authenticated;
grant select, insert, update, delete on
  public.profiles, public.subjects, public.doctor_subjects, public.student_subjects,
  public.cohort_subjects, public.lectures, public.quiz_attempts
  to authenticated;
-- الكويزات وأسئلتها: قراءة وحذف بس من الواجهة، الإنشاء/التعديل بـRPC
revoke insert, update on public.quizzes, public.quiz_questions
  from anon, authenticated;
grant select, delete on public.quizzes, public.quiz_questions to authenticated;
revoke all on function
  public.handle_new_user(), public.touch_updated_at(),
  public.sync_profile_program_cohort(), public.sync_subject_program(),
  public.sync_program_rename(), public.sync_program_rename_after(),
  public.guard_cohort_change(), public.sync_cohort_number_after(),
  public.guard_program_delete(), public.guard_cohort_delete(),
  public.guard_subject_delete(), public.check_cohort_subject_program(),
  public.guard_faculty_insert(), public.guard_faculty_delete(),
  public.sync_faculty_rename_after(), public.sync_subject_cohort_link(),
  public.guard_cohort_subject_delete(),
  public.guard_sort_order(), public.guard_lecture_change(),
  public.guard_quiz_change(), public.guard_quiz_question_change(),
  public.sync_quiz_totals(), public.check_quiz_positions()
  from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Seed: البرامج الخمسة وفرقها الأربع وموادها الابتدائية — أول تركيب فقط.
-- علامة seed_applied في app_meta تمنع إعادة البذرة عند إعادة تشغيل
-- الملف، فلا تعود برامج/فرق/مواد افتراضية حذفها المسؤول، ولا تُلغى
-- استبعادات مواد الطلاب. لو القاعدة فيها بيانات أصلًا (برامج/مواد/
-- حسابات) لا تُبذر أي حاجة وتُسجل العلامة فقط.
-- ----------------------------------------------------------------------------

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

do $seed$
begin
  if exists (select 1 from public.app_meta where key = 'seed_applied') then
    return;
  end if;
  if exists (select 1 from public.programs)
     or exists (select 1 from public.subjects)
     or exists (select 1 from public.profiles)
     or exists (select 1 from public.cohort_subjects) then
    insert into public.app_meta (key, value) values ('seed_applied', 'existing-db')
    on conflict (key) do nothing;
    return;
  end if;

insert into public.programs (name, faculty_name, description, sort_order) values
  ('تكنولوجيا الصناعات الخشبية', 'كلية تكنولوجيا الصناعة والطاقة', 'برامج تطبيقية تربط الدراسة بالورش والمعامل وخطوط الإنتاج.', 1),
  ('تكنولوجيا التصنيع الغذائي', 'كلية تكنولوجيا الصناعة والطاقة', 'برامج تطبيقية تربط الدراسة بالورش والمعامل وخطوط الإنتاج.', 2),
  ('تكنولوجيا خدمات السياحة والسفر', 'كلية تكنولوجيا الخدمات الفندقية والسياحية', 'برامج مهنية في الضيافة والسياحة في قلب الأقصر.', 3),
  ('تكنولوجيا الخدمات الفندقية', 'كلية تكنولوجيا الخدمات الفندقية والسياحية', 'برامج مهنية في الضيافة والسياحة في قلب الأقصر.', 4),
  ('تكنولوجيا الأغذية والمشروبات', 'كلية تكنولوجيا الخدمات الفندقية والسياحية', 'برامج مهنية في الضيافة والسياحة في قلب الأقصر.', 5)
on conflict do nothing;

insert into public.cohorts (program_id, name, cohort_number, sort_order)
select p.id, v.name, v.cohort_number, v.cohort_number
from public.programs p
cross join (values
  ('الفرقة الأولى', 1), ('الفرقة الثانية', 2),
  ('الفرقة الثالثة', 3), ('الفرقة الرابعة', 4)
) as v(name, cohort_number)
on conflict do nothing;

insert into public.subjects (code, name, program_id, program, cohort_id, level)
select v.code, v.name, p.id, p.name, c.id, v.level
from (values
  ('WOOD101', 'مقدمة في تكنولوجيا الأخشاب', 'تكنولوجيا الصناعات الخشبية', 'المستوى الأول'),
  ('WOOD201', 'خواص الأخشاب واختبارات الجودة', 'تكنولوجيا الصناعات الخشبية', 'المستوى الثاني'),
  ('TOUR101', 'مدخل إلى صناعة السياحة', 'تكنولوجيا خدمات السياحة والسفر', 'المستوى الأول'),
  ('FOOD101', 'أساسيات التصنيع الغذائي', 'تكنولوجيا التصنيع الغذائي', 'المستوى الأول'),
  ('HOTEL201', 'إدارة المكاتب الأمامية', 'تكنولوجيا الخدمات الفندقية', 'المستوى الثاني'),
  ('FB301', 'تشغيل الأغذية والمشروبات', 'تكنولوجيا الأغذية والمشروبات', 'المستوى الثالث')
) as v(code, name, program, level)
join public.programs p on p.name = v.program
join public.cohorts c
  on c.program_id = p.id
 and c.cohort_number = case v.level
       when 'المستوى الأول' then 1
       when 'المستوى الثاني' then 2
       when 'المستوى الثالث' then 3
       when 'المستوى الرابع' then 4
     end
on conflict (code) do nothing;

-- مرآة مواد الفرق الابتدائية (اتعملت أصلًا بtrigger مزامنة فرقة المادة)
insert into public.cohort_subjects (cohort_id, subject_id, program, cohort)
select c.id, s.id, p.name, c.cohort_number
from public.subjects s
join public.programs p on p.id = s.program_id
join public.cohorts c
  on c.program_id = p.id
 and c.cohort_number = case s.level
       when 'المستوى الأول' then 1
       when 'المستوى الثاني' then 2
       when 'المستوى الثالث' then 3
       when 'المستوى الرابع' then 4
     end
on conflict do nothing;

  insert into public.app_meta (key, value) values ('seed_applied', 'fresh-install')
  on conflict (key) do nothing;
end;
$seed$;

insert into public.app_meta (key, value) values
  ('faculties_applied', 'schema'),
  ('audit_fixes_applied', 'schema'),
  ('audit2_fixes_applied', 'schema')
on conflict (key) do nothing;

-- ----------------------------------------------------------------------------
-- أول مسؤول (Bootstrap) — خطوات يدوية مرة واحدة:
--   1. أنشئ حسابك من واجهة المنصة («إنشاء حساب طالب») أو من
--      Supabase Dashboard → Authentication → Add user.
--   2. شغّل السطر التالي بعد استبدال الإيميل بإيميلك:
--
-- update public.profiles
-- set role = 'admin', status = 'approved'
-- where email = 'admin@ttu.edu.eg';
--
-- بعدها ادخل المنصة بنفس الحساب وهتلاقي لوحة المسؤول، ومنها تنشئ
-- حسابات الدكاترة والطلاب أو تستوردها من Excel وتوافق على طلبات التسجيل.
-- ----------------------------------------------------------------------------
