import React, { useCallback, useEffect, useRef, useState } from 'react';
import './styles.css';
import { supabase, isSupabaseConfigured } from './supabaseClient';

/*
 * بوابة TTU على Supabase (منصة حقيقية، لا localStorage):
 * - الحسابات في Supabase Auth، والبيانات في Postgres مع RLS صارمة
 *   (انظر supabase/schema.sql).
 * - الطالب يسجل ذاتيًا بحالة pending: يختار برنامجه وفرقته فتظهر له
 *   مواد فرقته الافتراضية معلّمة، ويقدر يزود مواد من برنامجه أو يشيل
 *   من الافتراضية. اختياره النهائي يظهر للمسؤول، ولا يدخل قبل موافقته؛
 *   عند الموافقة تصبح المواد المختارة مواده الفعلية بالضبط.
 * - كليتان فقط (faculties) يعدّل المسؤول اسميهما/وصفيهما ولا يضيف
 *   ثالثة ولا يحذف، وكل برنامج تابع لكلية منهما. التسجيل: كلية ←
 *   برنامج ← فرقة ← مواد الفرقة الافتراضية قابلة للتزويد/الإزالة.
 * - البرامج والفرق ديناميكية من جدولي programs/cohorts (المسؤول يديرها
 *   CRUD من لوحته)، وكل مادة لفرقة واحدة فقط من فرق برنامجها
 *   (subjects.cohort_id + unique في cohort_subjects)، والمسؤول يحدد
 *   مواد كل فرقة ويقدر يفتح أي مادة (حتى من فرقة تانية) لأي طالب،
 *   والدكتور يقدر يفتح مادته الممنوحة له لطالب معتمد ويغلقها من لوحته
 *   (بحث آمن بـRPC بلا بريد).
 * - الدكتور يرى مواده فقط، والطالب مواده ودرجاته فقط.
 * - إجابات الكويز الصحيحة لا تصل للطالب: الأسئلة تُجلب بـRPC بدون
 *   الإجابة، والتصحيح على السيرفر بـRPC submit_quiz.
 * - إنشاء المسؤول للحسابات (يدوي/Excel) عبر Edge Function على السيرفر
 *   فقط (admin-create-accounts بـservice_role هناك فقط) فبيشتغل حتى لو
 *   CAPTCHA مفعّل. لا يوجد مسار احتياطي signUp من الواجهة: لو فشلت
 *   الـFunction تظهر رسالة «انشر الدالة أو اتأكد من الاتصال».
 *   لا يوجد service_role key في الواجهة إطلاقًا.
 */

type Role = 'admin' | 'doctor' | 'student';
type Status = 'pending' | 'approved' | 'rejected';
type Faculty = { id: string; name: string; description: string; sortOrder: number; slot: number };
type Program = { id: string; name: string; facultyId?: string; facultyName: string; description: string; sortOrder: number };
type Cohort = { id: string; programId: string; name: string; cohortNumber?: number; sortOrder: number };
type User = { id: string; name: string; email: string; role: Role; status: Status; programId?: string; cohortId?: string; program?: string; cohort?: number; cohortName?: string; subjectIds: string[]; extraSubjectIds: string[]; excludedSubjectIds: string[] };
type Subject = { id: string; code: string; name: string; programId?: string; program: string; cohortId?: string; level: string };
type Lecture = { id: string; subjectId: string; doctorId: string; title: string; url: string; kind: 'youtube' | 'drive' | 'link'; date: string; desc: string };
type Question = { text: string; options: string[]; correct: number; points: number };
type Quiz = { id: string; subjectId: string; doctorId: string; title: string; due: string; questions: Question[]; questionCount: number; totalPoints: number };
type Attempt = { id: string; quizId: string; studentId: string; answers: number[]; score: number; total: number; at: string };
type CohortSubject = { cohortId?: string; programId?: string; program?: string; cohort?: number; subjectId: string };
type RegistrationRequest = { id: string; name: string; email: string; programId?: string; cohortId?: string; program?: string; cohort?: number; cohortName?: string; subjectIds: string[]; createdAt: string };
type DB = { faculties: Faculty[]; programs: Program[]; cohorts: Cohort[]; users: User[]; subjects: Subject[]; cohortSubjects: CohortSubject[]; lectures: Lecture[]; quizzes: Quiz[]; attempts: Attempt[]; registrationRequests: RegistrationRequest[]; rejectedRequests: RegistrationRequest[]; unapprovedDoctors: User[] };
type ImportRow = { row: number; name: string; email: string; role: 'doctor' | 'student'; password: string; generated: boolean; subjectCodes: string[]; subjectIds: string[]; programId?: string; cohortId?: string; programName?: string; cohortName?: string; cohort?: number };
type ImportError = { row: number; email: string; reason: string };
type ProgramInput = { name: string; facultyId: string; description: string; sortOrder: number };
type FacultyInput = { name: string; description: string; sortOrder: number };
type CohortInput = { programId: string; name: string; cohortNumber?: number; sortOrder: number };
type SubjectInput = { code: string; name: string; programId: string; cohortId: string; level: string };
type QuizResultRow = { position: number; text: string; options: string[]; studentAnswer: number; correctIndex: number; points: number; earnedPoints: number };
type CreateAccountInput = { row?: number; name: string; email: string; password: string; role: 'doctor' | 'student'; programId?: string; cohortId?: string; subjectIds?: string[] };
type CreateAccountResult = { ok: boolean; partial?: boolean; uncertain?: boolean; reason?: string };

// طالب مرشح لفتح مادة الدكتور له (RPC بلا بريد: اسم/برنامج/فرقة/حالة فقط)
type StudentCandidate = { studentId: string; name: string; programName?: string; cohortName?: string; cohortNumber?: number; enrolled: boolean; isDefault: boolean; isExtra: boolean; isExcluded: boolean };

type Actions = {
  toggleAssign: (user: User, subjectId: string) => Promise<boolean>;
  toggleCohortSubject: (cohortId: string, subjectId: string, has: boolean) => Promise<boolean>;
  setStudentCohort: (student: User, programId: string, cohortId: string) => Promise<boolean>;
  approveRequest: (req: RegistrationRequest) => Promise<boolean>;
  rejectRequest: (req: RegistrationRequest) => Promise<boolean>;
  createAccount: (input: { name: string; email: string; password: string; role: 'doctor' | 'student'; programId?: string; cohortId?: string }) => Promise<{ ok: boolean }>;
  importAccounts: (rows: ImportRow[], onProgress: (done: number, total: number) => void) => Promise<{ created: ImportRow[]; partial: (ImportRow & { note: string })[]; uncertain: (ImportRow & { note: string })[]; failed: ImportError[] }>;
  restoreRequest: (req: RegistrationRequest) => Promise<boolean>;
  deleteUser: (id: string) => Promise<boolean>;
  addProgram: (input: ProgramInput) => Promise<boolean>;
  updateProgram: (id: string, input: ProgramInput) => Promise<boolean>;
  deleteProgram: (id: string) => Promise<boolean>;
  addCohort: (input: CohortInput) => Promise<boolean>;
  updateCohort: (id: string, input: CohortInput) => Promise<boolean>;
  deleteCohort: (id: string) => Promise<boolean>;
  addSubject: (input: SubjectInput) => Promise<boolean>;
  updateSubject: (id: string, input: SubjectInput) => Promise<boolean>;
  deleteSubject: (id: string) => Promise<boolean>;
  addLecture: (input: { subjectId: string; title: string; url: string; kind: 'youtube' | 'drive'; desc: string }) => Promise<boolean>;
  updateLecture: (id: string, input: { title: string; url: string; kind: 'youtube' | 'drive'; desc: string }) => Promise<boolean>;
  deleteLecture: (id: string) => Promise<boolean>;
  createQuiz: (input: { subjectId: string; title: string; due: string; questions: Question[] }) => Promise<boolean>;
  updateQuiz: (id: string, input: { title: string; due: string; questions: Question[] }) => Promise<boolean>;
  setDoctorStatus: (id: string, status: Status) => Promise<boolean>;
  deleteQuiz: (id: string) => Promise<boolean>;
  updateFaculty: (id: string, input: FacultyInput) => Promise<boolean>;
  searchStudentsForSubject: (subjectId: string, query: string) => Promise<StudentCandidate[]>;
  doctorSubjectStudents: (subjectId: string) => Promise<StudentCandidate[]>;
  doctorSetStudentSubject: (studentId: string, subjectId: string, enrolled: boolean) => Promise<boolean>;
  getQuizQuestions: (quizId: string) => Promise<Question[]>;
  getMyQuizResult: (quizId: string) => Promise<QuizResultRow[]>;
  submitQuiz: (quizId: string, answers: number[]) => Promise<{ score: number; total: number }>;
};

// وضع معاينة محلي للتطوير فقط (?demo=admin|doctor|student|register|login|home
// واختياريًا &tab=...): بيانات تجريبية غنية داخل App لالتقاط سكرينات كل
// الشاشات والتبويبات دون Supabase. import.meta.env.DEV تبقى false في
// production build فيُحذف الوضع وبياناته من الـbundle نهائيًا.
type DemoMode = 'admin' | 'doctor' | 'student' | 'register' | 'login' | 'home';
const DEMO_MODE: DemoMode | null = import.meta.env.DEV
  ? (() => {
      try {
        const value = new URLSearchParams(window.location.search).get('demo');
        return value && ['admin', 'doctor', 'student', 'register', 'login', 'home'].includes(value)
          ? value as DemoMode : null;
      } catch { return null; }
    })()
  : null;
const DEMO_TAB: string | null = import.meta.env.DEV
  ? (() => { try { return new URLSearchParams(window.location.search).get('tab'); } catch { return null; } })()
  : null;

const ORDINALS = ['الأولى', 'الثانية', 'الثالثة', 'الرابعة', 'الخامسة', 'السادسة', 'السابعة', 'الثامنة', 'التاسعة', 'العاشرة'];
const cohortLabel = (c?: number) => c ? `الفرقة ${ORDINALS[c - 1] || c}` : 'فرقة غير محددة';
const displayCohortName = (name?: string, cohortNumber?: number) => {
  const n = (name || '').trim();
  if (!n) return cohortLabel(cohortNumber);
  if (/^(الفرقة|فرقة)\s/.test(n)) return n;
  if (ORDINALS.includes(n)) return `الفرقة ${n}`;
  return n;
};
// تطبيع للمقارنة والبحث: أرقام عربية، همزات، ة/ه، ى/ي، تشكيل وتطويل
const normalizeText = (value: unknown) => String(value ?? '')
  .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
  .replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
  .replace(/[\u064B-\u0652\u0640]/g, '')
  .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
  .trim().toLowerCase().replace(/\s+/g, ' ');
const sortFaculties = (list: Faculty[]) => [...list].sort((a, b) => a.sortOrder - b.sortOrder || a.slot - b.slot || a.name.localeCompare(b.name, 'ar'));
const sortPrograms = (list: Program[]) => [...list].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'ar'));
const programsOfFaculty = (programs: Program[], facultyId?: string) =>
  sortPrograms(programs.filter(p => facultyId && p.facultyId === facultyId));
const facultyNameOf = (db: DB, program?: Program) =>
  db.faculties.find(f => f.id === program?.facultyId)?.name || program?.facultyName || '';
const cohortNameOf = (db: DB, cohortId?: string) => {
  const cohort = db.cohorts.find(c => c.id === cohortId);
  return cohort ? displayCohortName(cohort.name, cohort.cohortNumber) : '';
};
// «برنامج · فرقة» لمادة (فرقتها الوحيدة) أو تنبيه لو لسه بلا فرقة
const subjectPlaceLabel = (db: DB, subject: Subject) =>
  `${subject.program} · ${subject.cohortId ? cohortNameOf(db, subject.cohortId) || 'فرقة غير معروفة' : 'لسه بلا فرقة'}`;
const sortCohorts = (list: Cohort[]) => [...list].sort((a, b) => a.sortOrder - b.sortOrder || (a.cohortNumber ?? 999) - (b.cohortNumber ?? 999) || a.name.localeCompare(b.name, 'ar'));
const cohortsOf = (cohorts: Cohort[], programId?: string) => sortCohorts(cohorts.filter(c => c.programId === programId));
const emptyDb: DB = { faculties: [], programs: [], cohorts: [], users: [], subjects: [], cohortSubjects: [], lectures: [], quizzes: [], attempts: [], registrationRequests: [], rejectedRequests: [], unapprovedDoctors: [] };
// تاريخ اليوم بتوقيت القاهرة (آخر موعد الكويز لا يُحسب بـUTC فيفضل مفتوحًا لفجر مصر)
const cairoToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const dueLabel = (due: string) => due ? `آخر موعد ${due} (بتوقيت القاهرة)` : '';

const LIMITS = { name: 100, email: 254, password: 128, title: 160, desc: 600, url: 2048, code: 24, question: 500, option: 200, questions: 50 };
// تنظيف النص: محارف تحكم واتجاه (bidi) ونصف surrogate يتيم يتشالوا،
// والقصّ على الحد هنا للعرض بس — المدخلات المهمة (اسم/بريد/كود مادة)
// بتترفض صراحة لو أطول من حدها قبل ما توصل هنا، مش بتتقصّ بصمت.
const cleanText = (value: unknown, max: number) => typeof value === 'string'
  ? value
    .replace(/[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/g, ' ')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .trim().slice(0, max)
  : '';
const rawTooLong = (value: unknown, max: number) =>
  typeof value === 'string' && value.trim().length > max;
const validEmail = (value: string) => value.length <= LIMITS.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const csvCell = (value: unknown) => {
  let text = String(value ?? '');
  // prevent spreadsheet formula injection — بما فيها مسافات/تابات بادئة
  // قبل =+-@ (الجداول بتتجاهلها وتنفّذ الصيغة) وBOM بادئ
  if (/^[\s\uFEFF\u200B-\u200D\u2060]*[=+\-@]/.test(text) || /^[\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
};
// ملف CSV لExcel العربي: BOM + سطر sep=, عشان الأعمدة ما تلزقش في عمود واحد
const csvBlob = (rows: string[][]) => new Blob(
  ['\uFEFFsep=,\n' + rows.map(r => r.map(csvCell).join(',')).join('\n')],
  { type: 'text/csv;charset=utf-8' });
// اسم ملف آمن: بلا نصف surrogate ولا محارف تحكم، وقصّ بنقاط الكود
const safeFileName = (base: string, fallback: string) => {
  const cleaned = [...base.replace(/[\u0000-\u001F\u007F\\/:*?"<>|]/g, ' ')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')]
    .slice(0, 80).join('').trim();
  return cleaned || fallback;
};
// تاريخ ISO بتوقيت Africa/Cairo (لا UTC — محاولة فجر مصر كانت بتتسجل
// بتاريخ اليوم اللي قبله)
const cairoDate = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? (iso || '').slice(0, 10)
    : new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
};

export function detectVideo(rawUrl: string): { kind: Lecture['kind']; embed: string; canonical: string } {
  const invalid = { kind: 'link' as const, embed: '', canonical: '' };
  if (!rawUrl || rawUrl.length > LIMITS.url) return invalid;
  let url: URL;
  try { url = new URL(rawUrl.trim()); } catch { return invalid; }
  // Only HTTPS links on the exact official hosts are accepted. This rejects
  // javascript:, data:, look-alike hosts, embedded credentials and odd ports.
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return invalid;
  const host = url.hostname.toLowerCase();
  if (['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(host)) {
    const parts = url.pathname.split('/').filter(Boolean);
    const id = url.pathname === '/watch' ? url.searchParams.get('v') : (parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live') ? parts[1] : null;
    if (id && /^[A-Za-z0-9_-]{6,20}$/.test(id)) return { kind: 'youtube', embed: `https://www.youtube-nocookie.com/embed/${id}`, canonical: `https://www.youtube.com/watch?v=${id}` };
  }
  if (host === 'youtu.be') {
    const id = url.pathname.split('/').filter(Boolean)[0];
    if (id && /^[A-Za-z0-9_-]{6,20}$/.test(id)) return { kind: 'youtube', embed: `https://www.youtube-nocookie.com/embed/${id}`, canonical: `https://www.youtube.com/watch?v=${id}` };
  }
  if (host === 'drive.google.com') {
    const parts = url.pathname.split('/').filter(Boolean);
    const id = parts[0] === 'file' && parts[1] === 'd' ? parts[2] : url.pathname === '/open' ? url.searchParams.get('id') : null;
    if (id && /^[A-Za-z0-9_-]{10,128}$/.test(id)) return { kind: 'drive', embed: `https://drive.google.com/file/d/${id}/preview`, canonical: `https://drive.google.com/file/d/${id}/view` };
  }
  return invalid;
}

/* ---------------- تحميل البيانات من Supabase (RLS تحدد ما يصل لكل دور) ---------------- */

// Supabase/PostgREST يرجع 1000 صف كحد أقصى افتراضيًا بصمت — نجلب كل
// القوائم الكبيرة بصفحات range متتالية حتى لا تختفي بيانات بلا خطأ.
// كل استعلام مرتب ترتيبًا ثابتًا فريدًا (order('id') أو عمودا جدول الربط)
// وإلا ممكن صفوف تتكرر أو تقع بين الصفحات بعد 1000 صف.
// حجم الصفحة أقل من سقف PostgREST (1000) عمدًا، والتقدّم بعدد الصفوف
// الراجعة فعليًا: لو السيرفر قصّ الصفحة لأقل من المطلوب ما نقعش في
// فجوة صامتة بين الصفحات.
const PAGE_SIZE = 500;
async function fetchAllRows(build: (from: number, to: number) => any): Promise<any[]> {
  const rows: any[] = [];
  for (let from = 0; ; ) {
    const { data, error } = await build(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    const page = data || [];
    rows.push(...page);
    if (page.length < PAGE_SIZE) return rows;
    from += page.length;
  }
}

async function fetchCatalog(): Promise<{ faculties: Faculty[]; programs: Program[]; cohorts: Cohort[]; subjects: Subject[] }> {
  if (!supabase) return { faculties: [], programs: [], cohorts: [], subjects: [] };
  const mapCohorts = (rows: any[]): Cohort[] => sortCohorts(rows.map((r: any) => ({
    id: r.id, programId: r.program_id, name: r.name,
    cohortNumber: r.cohort_number ?? undefined, sortOrder: r.sort_order ?? 0,
  })));
  // فهارس Map بدل find داخل كل صف (فلترة تربيعية مع كبر القوائم)
  const programIndex = (programs: Program[]) => ({
    byId: new Map(programs.map(p => [p.id, p])),
    byName: new Map(programs.map(p => [normalizeText(p.name), p])),
  });
  try {
    const [facultyRows, programRows, cohortRows, subjectRows] = await Promise.all([
      fetchAllRows((from, to) => supabase!.from('faculties').select('id, slot, name, description, sort_order').order('sort_order').order('slot').order('id').range(from, to)),
      fetchAllRows((from, to) => supabase!.from('programs').select('id, name, faculty_id, faculty_name, description, sort_order').order('sort_order').order('name').order('id').range(from, to)),
      fetchAllRows((from, to) => supabase!.from('cohorts').select('id, program_id, name, cohort_number, sort_order').order('sort_order').order('cohort_number').order('name').order('id').range(from, to)),
      fetchAllRows((from, to) => supabase!.from('subjects').select('id, code, name, program, program_id, cohort_id, level').order('created_at').order('id').range(from, to)),
    ]);
    const faculties: Faculty[] = sortFaculties(facultyRows.map((r: any) => ({
      id: r.id, slot: r.slot, name: r.name, description: r.description || '', sortOrder: r.sort_order ?? 0,
    })));
    const facultyById = new Map(faculties.map(f => [f.id, f]));
    const programs: Program[] = sortPrograms(programRows.map((r: any) => ({
      id: r.id, name: r.name, facultyId: r.faculty_id || undefined,
      facultyName: facultyById.get(r.faculty_id)?.name || r.faculty_name || '',
      description: r.description || '', sortOrder: r.sort_order ?? 0,
    })));
    const progIdx = programIndex(programs);
    const subjects: Subject[] = subjectRows.map((r: any) => ({
      id: r.id, code: r.code, name: r.name, level: r.level,
      programId: r.program_id || progIdx.byName.get(normalizeText(r.program))?.id,
      program: progIdx.byId.get(r.program_id)?.name || r.program || 'برنامج غير محدد',
      cohortId: r.cohort_id || undefined,
    }));
    return { faculties, programs, cohorts: mapCohorts(cohortRows), subjects };
  } catch (e: any) {
    // واجهة جديدة قبل تشغيل migration-faculties.sql: لا نكسر الموقع،
    // نشتق الكليتين من أسماء faculty_name الحالية لحد ما الـmigration يشتغل.
    if (!/faculties|faculty_id|cohort_id|schema cache|does not exist/i.test(e?.message || '')) throw e;
    const [programRows, cohortRows, subjectRows] = await Promise.all([
      fetchAllRows((from, to) => supabase!.from('programs').select('id, name, faculty_name, description, sort_order').order('sort_order').order('name').order('id').range(from, to)),
      fetchAllRows((from, to) => supabase!.from('cohorts').select('id, program_id, name, cohort_number, sort_order').order('sort_order').order('cohort_number').order('name').order('id').range(from, to)),
      fetchAllRows((from, to) => supabase!.from('subjects').select('id, code, name, program, program_id, level').order('created_at').order('id').range(from, to)),
    ]);
    const facultyNames = [...new Map(programRows
      .map((r: any) => (r.faculty_name || '').trim())
      .filter(Boolean)
      .map((name: string) => [normalizeText(name), name])).values()];
    const faculties: Faculty[] = facultyNames.map((name, i) => ({
      id: `legacy-faculty-${i + 1}`, slot: i + 1, name, description: '', sortOrder: i + 1,
    }));
    const facultyByName = new Map(faculties.map(f => [normalizeText(f.name), f]));
    const programs: Program[] = sortPrograms(programRows.map((r: any) => ({
      id: r.id, name: r.name,
      facultyId: facultyByName.get(normalizeText(r.faculty_name))?.id,
      facultyName: r.faculty_name || '', description: r.description || '', sortOrder: r.sort_order ?? 0,
    })));
    const progIdx = programIndex(programs);
    const subjects: Subject[] = subjectRows.map((r: any) => ({
      id: r.id, code: r.code, name: r.name, level: r.level,
      programId: r.program_id || progIdx.byName.get(normalizeText(r.program))?.id,
      program: progIdx.byId.get(r.program_id)?.name || r.program || 'برنامج غير محدد',
    }));
    return { faculties, programs, cohorts: mapCohorts(cohortRows), subjects };
  }
}

async function fetchDb(me: User): Promise<DB> {
  if (!supabase) return emptyDb;
  // الدكتور لا يقرأ profiles مباشرة (بريد الطلاب ما يوصلهوش): بياناته
  // من RPC بلا بريد. لو الـmigration لسه ما اتشغلش نرجع للقراءة
  // المباشرة مؤقتًا بدل ما اللوحة تكسر — شغّل migration-audit2-fixes.
  const loadProfiles = async (): Promise<any[]> => {
    if (me.role === 'doctor') {
      const { data, error } = await supabase!.rpc('visible_profiles_no_email');
      if (!error && Array.isArray(data)) return data;
      console.warn('visible_profiles_no_email غير متاحة — شغّل supabase/migration-audit2-fixes.sql', error?.message);
    }
    return fetchAllRows((from, to) => supabase!.from('profiles').select('id, email, name, role, status, program, cohort, program_id, cohort_id, requested_subject_ids, excluded_subject_ids, created_at').order('created_at').order('id').range(from, to));
  };
  const [catalog, profileRows, doctorSubjectRows, studentSubjectRows, cohortSubjectRows, lectureRows, quizRows, attemptRows, questionRows] = await Promise.all([
    fetchCatalog(),
    loadProfiles(),
    fetchAllRows((from, to) => supabase!.from('doctor_subjects').select('doctor_id, subject_id').order('doctor_id').order('subject_id').range(from, to)),
    fetchAllRows((from, to) => supabase!.from('student_subjects').select('student_id, subject_id').order('student_id').order('subject_id').range(from, to)),
    fetchAllRows((from, to) => supabase!.from('cohort_subjects').select('program, cohort, cohort_id, subject_id').order('cohort_id').order('program').order('cohort').order('subject_id').range(from, to)),
    fetchAllRows((from, to) => supabase!.from('lectures').select('id, subject_id, doctor_id, title, url, kind, description, lecture_date').order('created_at', { ascending: false }).order('id').range(from, to)),
    fetchAllRows((from, to) => supabase!.from('quizzes').select('id, subject_id, doctor_id, title, due, question_count, total_points').order('created_at', { ascending: false }).order('id').range(from, to)),
    fetchAllRows((from, to) => supabase!.from('quiz_attempts').select('id, quiz_id, student_id, answers, score, total, created_at').order('created_at', { ascending: false }).order('id').range(from, to)),
    // الطالب لا يقرأ quiz_questions أصلًا (RLS) — أسئلته تأتي بـRPC بدون الإجابات.
    me.role === 'student'
      ? Promise.resolve([] as any[])
      : fetchAllRows((from, to) => supabase!.from('quiz_questions').select('id, quiz_id, position, text, options, correct_index, points').order('quiz_id').order('position').order('id').range(from, to)),
  ]);
  const { faculties, programs, cohorts, subjects } = catalog;
  // فهارس Map لتجميع المواد: كانت كل عملية بحث/فلترة داخل كل مستخدم
  // (تربيعية مع عدد الطلاب × الروابط) — دلوقتي تجميع خطي مرة واحدة.
  const programById = new Map(programs.map(p => [p.id, p]));
  const programByName = new Map(programs.map(p => [normalizeText(p.name), p]));
  const cohortById = new Map(cohorts.map(c => [c.id, c]));
  const cohortByProgramNumber = new Map<string, Cohort>();
  const cohortByProgramNameNumber = new Map<string, Cohort>();
  for (const c of cohorts) {
    if (c.cohortNumber == null) continue;
    const byProgram = `${c.programId}|${c.cohortNumber}`;
    if (!cohortByProgramNumber.has(byProgram)) cohortByProgramNumber.set(byProgram, c);
    const byName = `${normalizeText(programById.get(c.programId)?.name)}|${c.cohortNumber}`;
    if (!cohortByProgramNameNumber.has(byName)) cohortByProgramNameNumber.set(byName, c);
  }
  const cohortSubjects: CohortSubject[] = cohortSubjectRows
    .map((r: any) => ({
      cohortId: r.cohort_id || undefined,
      programId: cohortById.get(r.cohort_id)?.programId
        || programByName.get(normalizeText(r.program))?.id,
      program: r.program || undefined, cohort: r.cohort ?? undefined, subjectId: r.subject_id,
    }));
  const groupIds = (rows: any[], key: string) => {
    const map = new Map<string, string[]>();
    for (const r of rows) {
      const list = map.get(r[key]) || [];
      list.push(r.subject_id);
      map.set(r[key], list);
    }
    return map;
  };
  const extraByStudent = groupIds(studentSubjectRows, 'student_id');
  const subjectsByDoctor = groupIds(doctorSubjectRows, 'doctor_id');
  const defaultsByCohortId = new Map<string, string[]>();
  const legacyDefaultsByName = new Map<string, string[]>(); // بلا cohort_id: برنامج مطبّع|رقم
  const legacyDefaultsExact = new Map<string, string[]>(); // بلا cohort_id: اسم حرفي|رقم
  for (const cs of cohortSubjects) {
    const push = (map: Map<string, string[]>, k: string) => {
      const list = map.get(k) || []; list.push(cs.subjectId); map.set(k, list);
    };
    if (cs.cohortId) push(defaultsByCohortId, cs.cohortId);
    else {
      push(legacyDefaultsByName, `${normalizeText(cs.program)}|${cs.cohort}`);
      push(legacyDefaultsExact, `${cs.program}|${cs.cohort}`);
    }
  }
  const extraIdsOf = (userId: string) => extraByStudent.get(userId) || [];
  const effectiveCohortOf = (p: any) => cohortById.get(p.cohort_id)
    || (p.cohort == null ? undefined
      : p.program_id
        ? cohortByProgramNumber.get(`${p.program_id}|${p.cohort}`)
        : cohortByProgramNameNumber.get(`${normalizeText(p.program)}|${p.cohort}`));
  // مواد الطالب الفعلية = (مواد فرقته − المستبعدة) ∪ مواده الإضافية
  const subjectIdsOf = (p: any) => {
    if (p.role === 'doctor') return subjectsByDoctor.get(p.id) || [];
    if (p.role !== 'student') return [];
    const eff = effectiveCohortOf(p);
    const defaults = eff
      ? [...(defaultsByCohortId.get(eff.id) || []),
         ...(legacyDefaultsByName.get(
           `${normalizeText(programById.get(eff.programId)?.name)}|${eff.cohortNumber}`) || [])]
      : legacyDefaultsExact.get(`${p.program}|${p.cohort}`) || [];
    const excluded = new Set<string>(p.excluded_subject_ids || []);
    return [...new Set([
      ...defaults.filter(id => !excluded.has(id)),
      ...extraIdsOf(p.id),
    ])];
  };
  const displayOf = (p: any) => {
    const cohort = effectiveCohortOf(p);
    const program = programById.get(p.program_id) || (cohort ? programById.get(cohort.programId) : undefined);
    return {
      programId: p.program_id || cohort?.programId || programByName.get(normalizeText(p.program))?.id,
      cohortId: cohort?.id || p.cohort_id || undefined,
      program: program?.name || p.program || undefined,
      cohort: cohort?.cohortNumber ?? p.cohort ?? undefined,
      cohortName: p.role === 'student' || cohort || p.cohort ? displayCohortName(cohort?.name, cohort?.cohortNumber ?? p.cohort ?? undefined) : undefined,
    };
  };
  const allProfiles = profileRows;
  const users: User[] = allProfiles
    .filter((p: any) => p.status === 'approved')
    .map((p: any) => ({ id: p.id, name: p.name, email: p.email, role: p.role, status: p.status, ...displayOf(p), subjectIds: subjectIdsOf(p), extraSubjectIds: p.role === 'student' ? extraIdsOf(p.id) : [], excludedSubjectIds: p.role === 'student' ? (p.excluded_subject_ids || []) : [] }));
  const toRequest = (p: any): RegistrationRequest => ({ id: p.id, name: p.name, email: p.email, ...displayOf(p), subjectIds: p.requested_subject_ids || [], createdAt: (p.created_at || '').slice(0, 10) });
  const registrationRequests: RegistrationRequest[] = allProfiles
    .filter((p: any) => p.status === 'pending' && p.role === 'student').map(toRequest);
  // الطلبات المرفوضة تبقى ظاهرة للمسؤول لإعادة النظر/القبول، لا تختفي
  const rejectedRequests: RegistrationRequest[] = allProfiles
    .filter((p: any) => p.status === 'rejected' && p.role === 'student').map(toRequest);
  // دكاترة pending/rejected: كانوا بيختفوا من عند المسؤول خالص
  const unapprovedDoctors: User[] = allProfiles
    .filter((p: any) => p.status !== 'approved' && p.role === 'doctor')
    .map((p: any) => ({ id: p.id, name: p.name, email: p.email, role: p.role, status: p.status, ...displayOf(p), subjectIds: subjectIdsOf(p), extraSubjectIds: [], excludedSubjectIds: [] }));
  const questionsByQuiz = new Map<string, Question[]>();
  for (const q of questionRows) {
    const list = questionsByQuiz.get(q.quiz_id) || [];
    list.push({ text: q.text, options: q.options, correct: q.correct_index, points: q.points });
    questionsByQuiz.set(q.quiz_id, list);
  }
  return {
    faculties, programs, cohorts, users, subjects, cohortSubjects,
    lectures: lectureRows.map((l: any) => ({ id: l.id, subjectId: l.subject_id, doctorId: l.doctor_id || '', title: l.title, url: l.url, kind: l.kind, date: l.lecture_date || '', desc: l.description || '' })),
    quizzes: quizRows.map((q: any) => ({
      id: q.id, subjectId: q.subject_id, doctorId: q.doctor_id || '', title: q.title, due: q.due || '',
      questions: questionsByQuiz.get(q.id) || [],
      questionCount: q.question_count ?? (questionsByQuiz.get(q.id)?.length || 0),
      totalPoints: q.total_points ?? (questionsByQuiz.get(q.id) || []).reduce((a: number, x: Question) => a + x.points, 0),
    })),
    attempts: attemptRows.map((a: any) => ({ id: a.id, quizId: a.quiz_id, studentId: a.student_id, answers: a.answers || [], score: a.score, total: a.total, at: cairoDate(a.created_at || '') })),
    registrationRequests, rejectedRequests, unapprovedDoctors,
  };
}

export default function App() {
  // معاينة محلية DEV فقط (انظر DEMO_MODE فوق) — لا Supabase ولا جلسات
  if (DEMO_MODE) return <DemoApp mode={DEMO_MODE} />;
  return <RealApp />;
}

function RealApp() {
  const [db, setDb] = useState<DB>(emptyDb);
  const [authUserId, setAuthUserId] = useState<string | null>(null);
  const [profile, setProfile] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(isSupabaseConfigured);
  const [view, setView] = useState<'home' | 'login' | 'dash'>('home');
  // علامة استرجاع تعيش في sessionStorage: تحديث الصفحة أثناء الاسترجاع
  // (بعد ما Supabase استهلك رابط البريد ومسح الـhash) لا يحرم الحساب —
  // خصوصًا pending/rejected — من شاشة تعيين كلمة سر جديدة.
  const [passwordRecovery, setPasswordRecoveryState] = useState(() => {
    try {
      if (/(?:^|[#&?])type=recovery(?:&|$)/.test(window.location.hash + window.location.search)) {
        sessionStorage.setItem('ttu-password-recovery', '1');
        return true;
      }
      return sessionStorage.getItem('ttu-password-recovery') === '1';
    } catch { return false; }
  });
  // رابط استرجاع منتهٍ/مستخدم: Supabase بيرجع error_code في الرابط —
  // نعرض رسالة واضحة بدل فشل صامت يرجّع لشاشة الدخول من غير تفسير
  const [recoveryError, setRecoveryError] = useState(() => {
    try {
      const params = new URLSearchParams(
        (window.location.hash.replace(/^#/, '') + '&' + window.location.search.replace(/^\?/, '')));
      const code = params.get('error_code') || '';
      const desc = params.get('error_description') || '';
      if (code === 'otp_expired' || /expired|invalid.*link/i.test(desc)) {
        return 'رابط استرجاع كلمة السر منتهي أو اتستخدم قبل كده — اطلب رابطًا جديدًا من «نسيت كلمة السر؟» تحت.';
      }
      if (code || params.get('error')) {
        return 'رابط الاسترجاع ما اشتغلش — اطلب رابطًا جديدًا من «نسيت كلمة السر؟» تحت.';
      }
      return '';
    } catch { return ''; }
  });
  const setPasswordRecovery = useCallback((on: boolean) => {
    setPasswordRecoveryState(on);
    try {
      if (on) sessionStorage.setItem('ttu-password-recovery', '1');
      else sessionStorage.removeItem('ttu-password-recovery');
    } catch { /* التخزين المحلي غير متاح — الحالة في الذاكرة تكفي */ }
  }, []);
  const [catalogLoading, setCatalogLoading] = useState(isSupabaseConfigured);
  const [catalogError, setCatalogError] = useState('');
  const [toast, setToast] = useState('');
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const say = useCallback((m: string) => {
    setToast(m);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 4000);
  }, []);
  const [dbError, setDbError] = useState('');
  const [dbReloadNonce, setDbReloadNonce] = useState(0);
  const [homeExplicit, setHomeExplicit] = useState(false);

  // البرامج والفرق والمواد عامة (تظهر في الرئيسية وتسجيل الطالب قبل الدخول)
  const loadCatalog = useCallback(async () => {
    if (!supabase) { setCatalogLoading(false); return; }
    setCatalogLoading(true); setCatalogError('');
    try {
      const catalog = await fetchCatalog();
      setDb(d => ({ ...d, ...catalog }));
    } catch (e: any) {
      setCatalogError('تعذر تحميل البرامج والفرق والمواد: ' + (e?.message || e));
    } finally { setCatalogLoading(false); }
  }, []);
  useEffect(() => { loadCatalog(); }, [loadCatalog]);

  useEffect(() => {
    if (!supabase) { setAuthLoading(false); return; }
    supabase.auth.getSession()
      .then(({ data, error }) => {
        if (error) throw error;
        setAuthUserId(data.session?.user.id ?? null);
        // علامة استرجاع عالقة من غير جلسة (رابط منتهي/تاب قديم) ما
        // تحبسش دخولًا عاديًا بعد كده في شاشة تعيين كلمة سر
        if (!data.session) setPasswordRecovery(false);
      })
      .catch((e: any) => {
        setAuthUserId(null);
        setPasswordRecovery(false);
        say('تعذر التحقق من جلسة الدخول: ' + (e?.message || e) + ' — حدّث الصفحة وحاول تاني');
      });
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      setAuthUserId(session?.user.id ?? null);
      if (event === 'PASSWORD_RECOVERY') {
        // شاشة تعيين كلمة سر جديدة تظهر قبل أي شاشة تانية — حتى لو الحساب
        // pending/rejected، عشان يقدر يكمل الاسترجاع فعلًا.
        setPasswordRecovery(true);
        setView('dash');
      }
    });
    return () => sub.subscription.unsubscribe();
  }, [say, setPasswordRecovery]);

  // تحديث البيانات بعد أي عملية: فشله لا يكسر العملية ولا يعلّق الأزرار —
  // نعرض رسالة ونبقي البيانات الحالية، والعملية نفسها تكون نجحت أصلًا.
  const refreshSeq = useRef(0);
  const refresh = useCallback(async (p: User | null = profile) => {
    if (!supabase || !p || p.status !== 'approved') return;
    const seq = ++refreshSeq.current;
    try {
      const fresh = await fetchDb(p);
      // تحديث أقدم وصل متأخر ما يغطيش على تحديث أحدث
      if (seq === refreshSeq.current) { setDb(fresh); setDbError(''); }
    } catch (e: any) {
      if (seq === refreshSeq.current)
        say('العملية تمت، لكن تعذر تحديث العرض: ' + (e?.message || e) + ' — حدّث الصفحة');
    }
  }, [profile, say]);

  useEffect(() => {
    if (!supabase) return;
    if (!authUserId) { setProfile(null); setAuthLoading(false); return; }
    let cancelled = false;
    (async () => {
      setAuthLoading(true);
      const { data, error } = await supabase.from('profiles')
        .select('id, email, name, role, status, program, cohort, program_id, cohort_id').eq('id', authUserId).maybeSingle();
      if (cancelled) return;
      if (error || !data) {
        setProfile(null); setAuthLoading(false);
        say('حسابك مش مكتمل في المنصة — تواصل مع مسؤول النظام');
        return;
      }
      const p: User = { id: data.id, name: data.name, email: data.email, role: data.role, status: data.status, programId: data.program_id || undefined, cohortId: data.cohort_id || undefined, program: data.program || undefined, cohort: data.cohort || undefined, subjectIds: [], extraSubjectIds: [], excludedSubjectIds: [] };
      setProfile(p);
      if (p.status === 'approved') {
        try { const fresh = await fetchDb(p); if (!cancelled) { setDb(fresh); setDbError(''); } }
        catch (e: any) {
          if (!cancelled) setDbError('تعذر تحميل بيانات المنصة: ' + (e?.message || e));
        }
      }
      if (!cancelled) setAuthLoading(false);
    })();
    return () => { cancelled = true; };
  }, [authUserId, say, dbReloadNonce]);

  const me: User | null = profile && profile.status === 'approved'
    ? { ...profile, ...(db.users.find(u => u.id === profile.id) || {}),
        subjectIds: db.users.find(u => u.id === profile.id)?.subjectIds || [],
        extraSubjectIds: db.users.find(u => u.id === profile.id)?.extraSubjectIds || [],
        excludedSubjectIds: db.users.find(u => u.id === profile.id)?.excludedSubjectIds || [] }
    : null;

  const logout = async () => {
    setPasswordRecovery(false);
    // فشل signOut (شبكة/سيرفر) لا يعلّق الواجهة في حالة دخول: نجرب
    // الخروج المحلي كاحتياط، ونصفّر الحالة دائمًا في finally.
    let signOutFailed = false;
    try {
      const { error } = await supabase?.auth.signOut() ?? { error: null };
      if (error) throw error;
    } catch {
      try {
        const { error: localError } = await supabase?.auth.signOut({ scope: 'local' }) ?? { error: null };
        if (localError) signOutFailed = true;
      } catch { signOutFailed = true; }
    } finally {
      setAuthUserId(null);
      setProfile(null);
      setDb(d => ({ ...emptyDb, faculties: d.faculties, programs: d.programs, cohorts: d.cohorts, subjects: d.subjects }));
      setView('home');
    }
    if (signOutFailed) say('اتقفلت الجلسة من المتصفح ده، لكن تعذر تأكيد الخروج من السيرفر — لو رجعت لقيت نفسك داخل، حدّث الصفحة وسجّل خروج تاني');
  };

  const fail = (e: any) => { say('حصل خطأ: ' + (e?.message || e)); return false; };
  // دالة/جدول مرحلة الكليتين لسه مش موجودين: رسالة واضحة بدل خطأ خام
  const facultiesMigrationMissing = (e: any) =>
    /set_subject_cohort|delete_subject|doctor_search_students|doctor_subject_students|faculties|schema cache|function.*does not exist/i.test(e?.message || '');
  const failFacultiesMigration = () => {
    say('الميزة دي تحتاج تشغيل supabase/migration-faculties.sql في Supabase الأول — لم يتغير أي شيء');
    return false;
  };

  // إنشاء دفعة حسابات عبر Edge Function على السيرفر فقط (بتتحقق إن
  // المستدعي مسؤول معتمد وبتنشئ بـservice_role هناك، فبتشتغل حتى لو
  // CAPTCHA مفعّل). لا يوجد مسار احتياطي signUp من الواجهة إطلاقًا:
  // خطأ 404 لما الدالة تكون غير منشورة مش بيبان للمتصفح أصلًا حسب
  // توثيق Supabase، فأي فشل في الاستدعاء أو رد ناقص معناه حالة الدفعة
  // الحالية غير مؤكدة (ممكن تكون اتعملت على السيرفر والرد ضاع) —
  // بنعلّمها uncertain عشان كلمات السر المتولدة تفضل في تقرير
  // الاستيراد مع «راجع الحساب»، والدفعات اللي لسه ما اتبعتتش فشل مؤكد
  // لأنها لم تُحاول أصلًا. لا إعادة محاولة تلقائية عشان ما تتكررش حسابات.
  const createAccountsBatch = async (
    inputs: CreateAccountInput[],
    onProgress?: (done: number, total: number) => void,
  ): Promise<{ results: CreateAccountResult[] }> => {
    if (!supabase) return { results: inputs.map(() => ({ ok: false, reason: 'إعدادات Supabase ناقصة' })) };
    const results: CreateAccountResult[] = new Array(inputs.length);
    const CHUNK = 50;
    let done = 0;
    for (let start = 0; start < inputs.length; start += CHUNK) {
      const chunk = inputs.slice(start, start + CHUNK);
      let data: any = null;
      let error: any = null;
      try {
        ({ data, error } = await supabase.functions.invoke('admin-create-accounts', {
          body: { accounts: chunk },
        }));
      } catch (e: any) {
        error = e;
      }
      const rows = !error && Array.isArray(data?.results) ? data.results : null;
      if (error || !rows || rows.length !== chunk.length) {
        // تصنيف أدق: رد HTTP واضح (الدالة مش منشورة 404، جلسة/صلاحية
        // 401/403، طلب غلط 400، حد معدل 429) = فشل مؤكد ما اتعملش فيه
        // حساب. غير المؤكد بس لما الرد يضيع فعلًا (شبكة/مهلة/5xx).
        let status = 0;
        let serverMsg = '';
        try {
          const ctx = error?.context;
          if (ctx && typeof ctx === 'object') {
            status = typeof ctx.status === 'number' ? ctx.status : 0;
            if (typeof ctx.clone === 'function') {
              const body = await ctx.clone().json().catch(() => null);
              serverMsg = body?.error || '';
            }
          }
        } catch { /* نصنّف من غير تفاصيل */ }
        if (error && [400, 401, 403, 404, 429].includes(status)) {
          const reason = status === 404
            ? 'دالة إنشاء الحسابات (admin-create-accounts) مش منشورة على السيرفر — انشرها الأول (راجع README) وبعدين أعد المحاولة؛ ما اتعملش أي حساب'
            : status === 401 || status === 403
              ? 'جلسة المسؤول غير صالحة أو صلاحياتها ناقصة — سجل خروج ودخول تاني؛ ما اتعملش أي حساب'
              : status === 429
                ? 'طلبات كتير على السيرفر دلوقتي — استنى شوية وأعد المحاولة؛ ما اتعملش أي حساب في الدفعة دي'
                : 'السيرفر رفض طلب إنشاء الحسابات: ' + (serverMsg || error.message || 'طلب غير صالح');
          for (let i = start; i < inputs.length; i++) {
            results[i] = { ok: false, reason: i < start + chunk.length ? reason
              : 'لم يُحاول إنشاء الحساب لأن دفعة سابقة فشلت — صلّح السبب ثم أعد الاستيراد' };
            onProgress?.(i + 1, inputs.length);
          }
          return { results };
        }
        const detail = serverMsg || (error ? (error.message || String(error)) : 'رد Edge Function غير مكتمل');
        const uncertainReason = 'تعذر التأكد من إنشاء الحساب عبر Edge Function (admin-create-accounts): '
          + detail + ' — انشر الدالة أو اتأكد من الاتصال، وراجع الحساب قبل إعادة الاستيراد؛ '
          + 'كلمة السر المتولدة محفوظة في التقرير';
        for (let i = start; i < start + chunk.length; i++) {
          results[i] = { ok: false, uncertain: true, reason: uncertainReason };
          onProgress?.(i + 1, inputs.length);
        }
        for (let i = start + chunk.length; i < inputs.length; i++) {
          results[i] = { ok: false, reason: 'لم يُحاول إنشاء الحساب لأن دفعة سابقة فشلت — انشر الدالة أو اتأكد من الاتصال ثم أعد الاستيراد' };
          onProgress?.(i + 1, inputs.length);
        }
        return { results };
      }
      rows.forEach((r: any, j: number) => {
        results[start + j] = r?.status === 'created'
          ? { ok: true }
          : r?.status === 'partial'
            ? { ok: false, partial: true, reason: r.reason || 'اتعمل الحساب جزئيًا' }
            : { ok: false, reason: r?.reason || 'تعذر إنشاء الحساب' };
      });
      done += chunk.length;
      onProgress?.(done, inputs.length);
    }
    return { results };
  };

  const actions: Actions = {
    toggleAssign: async (user, subjectId) => {
      if (!supabase) return false;
      if (user.role === 'student') {
        // تعديل مادة فعلية أيا كان مصدرها (افتراضية/إضافية) على السيرفر.
        const { error } = await supabase.rpc('set_student_subject', {
          p_student_id: user.id, p_subject_id: subjectId,
          p_enrolled: !user.subjectIds.includes(subjectId),
        });
        if (error) return fail(error);
        await refresh(); return true;
      }
      const has = user.subjectIds.includes(subjectId);
      if (has) {
        const { error, count } = await supabase.from('doctor_subjects')
          .delete({ count: 'exact' }).eq('doctor_id', user.id).eq('subject_id', subjectId);
        if (error) return fail(error);
        if (!count) { say('صلاحية الدكتور على المادة لم تعد موجودة — حدّث الصفحة'); await refresh(); return false; }
      } else {
        const { error } = await supabase.from('doctor_subjects')
          .insert({ doctor_id: user.id, subject_id: subjectId });
        if (error) return fail(error);
      }
      await refresh(); return true;
    },
    toggleCohortSubject: async (cohortId, subjectId, has) => {
      if (!supabase) return false;
      const subject = db.subjects.find(x => x.id === subjectId);
      // مادة لفرقة واحدة فقط: اللي مربوطة بفرقة تانية لا تُسرق من هنا،
      // نقلها من تبويب «المواد» صراحة.
      if (subject?.cohortId && subject.cohortId !== cohortId) {
        say(`المادة «${subject.name}» مربوطة بـ${cohortNameOf(db, subject.cohortId)} أصلًا — انقلها من تبويب «المواد» لو عايز تغيّر فرقتها`);
        return false;
      }
      // كل مادة لازم لها فرقة: شيل العلامة لا يصفّر فرقتها — النقل
      // لفرقة تانية من تبويب «المواد»، أو حذف المادة نفسها.
      if (has) {
        say(`المادة «${subject?.name || ''}» لازم تفضل مربوطة بفرقة — انقلها لفرقة تانية من تبويب «المواد» أو احذف المادة نفسها`);
        return false;
      }
      const { error } = await supabase.rpc('set_subject_cohort', {
        p_subject_id: subjectId, p_cohort_id: cohortId,
      });
      if (error) return facultiesMigrationMissing(error) ? failFacultiesMigration() : fail(error);
      await refresh(); return true;
    },
    setStudentCohort: async (student, programId, cohortId) => {
      if (!supabase) return false;
      const program = db.programs.find(p => p.id === programId);
      const cohort = db.cohorts.find(c => c.id === cohortId && c.programId === programId);
      if (!program || !cohort) { say('اختر فرقة تابعة للبرنامج المختار'); return false; }
      // تغيير البرنامج/الفرقة يصفّر استبعادات الفرقة القديمة؛ المواد
      // الإضافية الشايلها تفضل كما هي ويعدّلها المسؤول من نفس المكان.
      const { error, count } = await supabase.from('profiles')
        .update({ program_id: program.id, cohort_id: cohort.id, program: program.name, cohort: cohort.cohortNumber ?? null, excluded_subject_ids: [] }, { count: 'exact' }).eq('id', student.id);
      if (error) return fail(error);
      if (!count) { say('الطالب لم يعد موجودًا أو لا صلاحية لتعديله — لم يتغير أي شيء، حدّث الصفحة'); await refresh(); return false; }
      await refresh(); return true;
    },
    approveRequest: async (req) => {
      if (!supabase) return false;
      // الموافقة على السيرفر في transaction واحدة: المواد النهائية اللي
      // اختارها الطالب تصبح مواده الفعلية بالضبط.
      const { error } = await supabase.rpc('approve_registration', { p_student_id: req.id });
      if (error) return fail(error);
      await refresh(); return true;
    },
    rejectRequest: async (req) => {
      if (!supabase) return false;
      const { error, count } = await supabase.from('profiles')
        .update({ status: 'rejected' }, { count: 'exact' }).eq('id', req.id).eq('status', 'pending');
      if (error) return fail(error);
      if (!count) { say('الطلب لم يعد معلقًا — حدّث الصفحة'); await refresh(); return false; }
      await refresh(); return true;
    },
    restoreRequest: async (req) => {
      if (!supabase) return false;
      const { error, count } = await supabase.from('profiles')
        .update({ status: 'pending' }, { count: 'exact' }).eq('id', req.id).eq('status', 'rejected');
      if (error) return fail(error);
      if (!count) { say('الطلب لم يعد مرفوضًا — حدّث الصفحة'); await refresh(); return false; }
      await refresh(); return true;
    },
    createAccount: async (input) => {
      const { results } = await createAccountsBatch([input]);
      const res = results[0] || { ok: false, reason: 'تعذر إنشاء الحساب' };
      // جزئي/غير مؤكد: الحساب ممكن يكون اتعمل — حدّث العرض عشان يبان
      if (res.ok || res.partial || res.uncertain) await refresh();
      if (!res.ok) { say(res.reason || 'تعذر إنشاء الحساب'); return { ok: false }; }
      return { ok: true };
    },
    importAccounts: async (rows, onProgress) => {
      const created: ImportRow[] = []; const partial: (ImportRow & { note: string })[] = [];
      const uncertain: (ImportRow & { note: string })[] = []; const failed: ImportError[] = [];
      const { results } = await createAccountsBatch(
        rows.map(r => ({ row: r.row, name: r.name, email: r.email, password: r.password, role: r.role, programId: r.programId, cohortId: r.cohortId, subjectIds: r.subjectIds })),
        onProgress,
      );
      rows.forEach((r, i) => {
        const res = results[i] || { ok: false, reason: 'تعذر إنشاء الحساب' };
        if (res.ok) created.push(r);
        // نجاح جزئي: الحساب اتعمل فعلًا — نحتفظ بالصف وكلمة السر
        // المتولدة في التقرير بدل ما تضيع ويتحسب فشلًا كاملًا.
        else if (res.partial) partial.push({ ...r, note: res.reason || 'اتعمل الحساب جزئيًا' });
        // فشل غير مؤكد (النت قطع/الرد ضاع): الحساب ممكن يكون اتعمل على
        // السيرفر، فنحتفظ بالصف كله وكلمة سره المتولدة في التقرير مع
        // «راجع الحساب» بدل ما تضيع وإعادة الاستيراد تقول الإيميل مسجل.
        else if (res.uncertain) uncertain.push({ ...r, note: res.reason || 'راجع الحساب قبل إعادة الاستيراد' });
        else failed.push({ row: r.row, email: r.email, reason: res.reason || 'تعذر إنشاء الحساب' });
      });
      await refresh();
      return { created, partial, uncertain, failed };
    },
    deleteUser: async (id) => {
      if (!supabase) return false;
      // RPC تحذف حساب الدخول نفسه من auth.users فيتحرر البريد لإعادة
      // التسجيل (حذف الـprofile وحده كان يسيب حساب الدخول محجوزًا).
      const { error } = await supabase.rpc('admin_delete_user', { p_user_id: id });
      if (error) {
        if (/admin_delete_user|function.*does not exist|schema cache/i.test(error.message || '')) {
          say('حذف حساب الدخول يحتاج تشغيل migration-security-fixes.sql في Supabase الأول — لم يُحذف أي شيء');
          return false;
        }
        return fail(error);
      }
      await refresh(); return true;
    },
    addProgram: async (input) => {
      if (!supabase) return false;
      const faculty = db.faculties.find(f => f.id === input.facultyId);
      if (!faculty) { say('اختر كلية البرنامج — المنصة فيها كليتان بس'); return false; }
      const { error } = await supabase.from('programs').insert({
        name: input.name, faculty_id: faculty.id, faculty_name: faculty.name,
        description: input.description, sort_order: input.sortOrder,
      });
      if (error) return fail(error);
      await refresh(); return true;
    },
    updateProgram: async (id, input) => {
      if (!supabase) return false;
      const faculty = db.faculties.find(f => f.id === input.facultyId);
      if (!faculty) { say('اختر كلية البرنامج — المنصة فيها كليتان بس'); return false; }
      const { error, count } = await supabase.from('programs').update({
        name: input.name, faculty_id: faculty.id, faculty_name: faculty.name,
        description: input.description, sort_order: input.sortOrder,
      }, { count: 'exact' }).eq('id', id);
      if (error) return fail(error);
      if (!count) { say('البرنامج لم يعد موجودًا أو لا صلاحية لتعديله — لم يتغير أي شيء، حدّث الصفحة'); await refresh(); return false; }
      await refresh(); return true;
    },
    deleteProgram: async (id) => {
      if (!supabase) return false;
      const { error, count } = await supabase.from('programs').delete({ count: 'exact' }).eq('id', id);
      if (error) return fail(error);
      if (!count) { say('البرنامج لم يعد موجودًا أو لا صلاحية لحذفه — لم يُحذف أي شيء، حدّث الصفحة'); await refresh(); return false; }
      await refresh(); return true;
    },
    addCohort: async (input) => {
      if (!supabase) return false;
      const { error } = await supabase.from('cohorts').insert({
        program_id: input.programId, name: input.name,
        cohort_number: input.cohortNumber ?? null, sort_order: input.sortOrder,
      });
      if (error) return fail(error);
      await refresh(); return true;
    },
    updateCohort: async (id, input) => {
      if (!supabase) return false;
      const { error, count } = await supabase.from('cohorts').update({
        program_id: input.programId, name: input.name,
        cohort_number: input.cohortNumber ?? null, sort_order: input.sortOrder,
      }, { count: 'exact' }).eq('id', id);
      if (error) return fail(error);
      if (!count) { say('الفرقة لم تعد موجودة أو لا صلاحية لتعديلها — لم يتغير أي شيء، حدّث الصفحة'); await refresh(); return false; }
      await refresh(); return true;
    },
    deleteCohort: async (id) => {
      if (!supabase) return false;
      const { error, count } = await supabase.from('cohorts').delete({ count: 'exact' }).eq('id', id);
      if (error) return fail(error);
      if (!count) { say('الفرقة لم يعد موجودًا أو لا صلاحية لحذفه — لم يُحذف أي شيء، حدّث الصفحة'); await refresh(); return false; }
      await refresh(); return true;
    },
    addSubject: async (input) => {
      if (!supabase) return false;
      const program = db.programs.find(p => p.id === input.programId);
      if (!program) { say('اختر برنامج المادة'); return false; }
      const cohort = db.cohorts.find(c => c.id === input.cohortId && c.programId === program.id);
      if (!cohort) { say('اختر فرقة المادة من فرق برنامجها — كل مادة لفرقة واحدة فقط'); return false; }
      const { error } = await supabase.from('subjects').insert({
        code: input.code, name: input.name, level: input.level,
        program_id: program.id, program: program.name, cohort_id: cohort.id,
      });
      if (error) return fail(error);
      await refresh(); return true;
    },
    updateSubject: async (id, input) => {
      if (!supabase) return false;
      const program = db.programs.find(p => p.id === input.programId);
      if (!program) { say('اختر برنامج المادة'); return false; }
      const cohort = db.cohorts.find(c => c.id === input.cohortId && c.programId === program.id);
      if (!cohort) { say('اختر فرقة المادة من فرق برنامجها — كل مادة لفرقة واحدة فقط'); return false; }
      const { error, count } = await supabase.from('subjects').update({
        code: input.code, name: input.name, level: input.level,
        program_id: program.id, program: program.name, cohort_id: cohort.id,
      }, { count: 'exact' }).eq('id', id);
      if (error) return fail(error);
      if (!count) { say('المادة لم تعد موجودة أو لا صلاحية لتعديلها — لم يتغير أي شيء، حدّث الصفحة'); await refresh(); return false; }
      await refresh(); return true;
    },
    deleteSubject: async (id) => {
      if (!supabase) return false;
      // RPC تفك فرقة المادة ثم تحذفها في transaction واحدة، ولو فيه
      // روابط تانية (محاضرات/درجات/طلاب) الحارس بيوقف وكل حاجة ترجع.
      const { error } = await supabase.rpc('delete_subject', { p_subject_id: id });
      if (error) return facultiesMigrationMissing(error) ? failFacultiesMigration() : fail(error);
      await refresh(); return true;
    },
    updateFaculty: async (id, input) => {
      if (!supabase) return false;
      // تعديل فقط: لا إضافة كلية ثالثة ولا حذف (مفروض في DB كمان)
      const { error, count } = await supabase.from('faculties').update({
        name: input.name, description: input.description, sort_order: input.sortOrder,
      }, { count: 'exact' }).eq('id', id);
      if (error) return facultiesMigrationMissing(error) ? failFacultiesMigration() : fail(error);
      if (!count) { say('الكلية لم تعد موجودة أو لا صلاحية لتعديلها — لم يتغير أي شيء، حدّث الصفحة'); await refresh(); return false; }
      await refresh(); return true;
    },
    searchStudentsForSubject: async (subjectId, query) => {
      if (!supabase) throw new Error('إعدادات Supabase ناقصة');
      const { data, error } = await supabase.rpc('doctor_search_students', {
        p_subject_id: subjectId, p_query: query,
      });
      if (error) throw new Error(facultiesMigrationMissing(error)
        ? 'بحث الدكتور عن طالب يحتاج تشغيل supabase/migration-faculties.sql في Supabase الأول'
        : error.message);
      return (data || []).map((r: any) => ({
        studentId: r.student_id, name: r.name,
        programName: r.program_name || undefined,
        cohortName: r.cohort_name || undefined, cohortNumber: r.cohort_number ?? undefined,
        enrolled: !!r.enrolled, isDefault: !!r.is_default,
        isExtra: !!r.is_extra, isExcluded: !!r.is_excluded,
      }));
    },
    doctorSubjectStudents: async (subjectId) => {
      if (!supabase) throw new Error('إعدادات Supabase ناقصة');
      // تصفح كامل بترتيب ثابت (name, id) في الـRPC — القائمة ما تنقطعش
      // عند 1000/2000 طالب بصمت
      let data: any[];
      try {
        data = await fetchAllRows((from, to) =>
          supabase!.rpc('doctor_subject_students', { p_subject_id: subjectId }).range(from, to));
      } catch (error: any) {
        throw new Error(facultiesMigrationMissing(error)
          ? 'قائمة طلاب المادة تحتاج تشغيل supabase/migration-faculties.sql في Supabase الأول'
          : error.message);
      }
      return (data || []).map((r: any) => ({
        studentId: r.student_id, name: r.name,
        programName: r.program_name || undefined,
        cohortName: r.cohort_name || undefined, cohortNumber: r.cohort_number ?? undefined,
        enrolled: !!r.enrolled, isDefault: !!r.is_default,
        isExtra: !!r.is_extra, isExcluded: !!r.is_excluded,
      }));
    },
    doctorSetStudentSubject: async (studentId, subjectId, enrolled) => {
      if (!supabase) return false;
      // نفس RPC المسؤول: السيرفر يقبل المسؤول أو دكتور المادة فقط
      const { error } = await supabase.rpc('set_student_subject', {
        p_student_id: studentId, p_subject_id: subjectId, p_enrolled: enrolled,
      });
      if (error) return fail(error);
      await refresh(); return true;
    },
    addLecture: async (input) => {
      if (!supabase || !me) return false;
      const { error } = await supabase.from('lectures').insert({
        subject_id: input.subjectId, doctor_id: me.id, title: input.title,
        url: input.url, kind: input.kind, description: input.desc,
      });
      if (error) return fail(error);
      await refresh(); return true;
    },
    deleteLecture: async (id) => {
      if (!supabase) return false;
      const { error, count } = await supabase.from('lectures').delete({ count: 'exact' }).eq('id', id);
      if (error) return fail(error);
      if (!count) { say('المحاضرة لم يعد موجودًا أو لا صلاحية لحذفه — لم يُحذف أي شيء، حدّث الصفحة'); await refresh(); return false; }
      await refresh(); return true;
    },
    updateLecture: async (id, input) => {
      if (!supabase) return false;
      const { error, count } = await supabase.from('lectures').update({
        title: input.title, url: input.url, kind: input.kind, description: input.desc,
      }, { count: 'exact' }).eq('id', id);
      if (error) return fail(error);
      if (!count) { say('المحاضرة لم تعد موجودة أو مش محاضرتك — لم يتغير أي شيء، حدّث الصفحة'); await refresh(); return false; }
      await refresh(); return true;
    },
    setDoctorStatus: async (id, status) => {
      if (!supabase) return false;
      const { error, count } = await supabase.from('profiles')
        .update({ status }, { count: 'exact' }).eq('id', id).eq('role', 'doctor');
      if (error) return fail(error);
      if (!count) { say('حساب الدكتور لم يعد موجودًا — حدّث الصفحة'); await refresh(); return false; }
      await refresh(); return true;
    },
    createQuiz: async (input) => {
      if (!supabase) return false;
      const { error } = await supabase.rpc('create_quiz', {
        p_subject_id: input.subjectId, p_title: input.title,
        p_due: input.due || null, p_questions: input.questions,
      });
      if (error) return fail(error);
      await refresh(); return true;
    },
    updateQuiz: async (id, input) => {
      if (!supabase) return false;
      const { error } = await supabase.rpc('update_quiz', {
        p_quiz_id: id, p_title: input.title,
        p_due: input.due || null, p_questions: input.questions,
      });
      if (error) {
        if (/update_quiz|function.*does not exist|schema cache/i.test(error.message || '')) {
          say('تعديل الكويز يحتاج تشغيل supabase/migration-audit2-fixes.sql في Supabase الأول — لم يتغير أي شيء');
          return false;
        }
        return fail(error);
      }
      await refresh(); return true;
    },
    deleteQuiz: async (id) => {
      if (!supabase) return false;
      const { error, count } = await supabase.from('quizzes').delete({ count: 'exact' }).eq('id', id);
      if (error) return fail(error);
      if (!count) { say('الكويز لم يعد موجودًا أو لا صلاحية لحذفه — لم يُحذف أي شيء، حدّث الصفحة'); await refresh(); return false; }
      await refresh(); return true;
    },
    getMyQuizResult: async (quizId) => {
      if (!supabase) throw new Error('إعدادات Supabase ناقصة');
      // RPC ترجع نتيجة صاحب المحاولة فقط، وبعد التسليم فقط
      const { data, error } = await supabase.rpc('get_my_quiz_result', { p_quiz_id: quizId });
      if (error) throw error;
      return (data || []).map((r: any) => ({
        position: r.position, text: r.text, options: r.options || [],
        studentAnswer: r.student_answer, correctIndex: r.correct_index,
        points: r.points, earnedPoints: r.earned_points,
      })).sort((a: QuizResultRow, b: QuizResultRow) => a.position - b.position);
    },
    getQuizQuestions: async (quizId) => {
      if (!supabase) throw new Error('إعدادات Supabase ناقصة');
      const { data, error } = await supabase.rpc('get_quiz_questions', { p_quiz_id: quizId });
      if (error) throw error;
      return (data || []).map((q: any) => ({ text: q.text, options: q.options, correct: -1, points: q.points }));
    },
    submitQuiz: async (quizId, answers) => {
      if (!supabase) throw new Error('إعدادات Supabase ناقصة');
      const { data, error } = await supabase.rpc('submit_quiz', { p_quiz_id: quizId, p_answers: answers });
      if (error) {
        // ممكن التسليم يكون تم فعلًا والخطأ في الرد/الشبكة — نتحقق من
        // وجود محاولة مسجلة قبل إعلان الفشل حتى لا يظن الطالب إنه ما سلمش.
        try {
          const { data: mine } = await supabase.from('quiz_attempts')
            .select('score, total').eq('quiz_id', quizId).eq('student_id', me?.id || '').maybeSingle();
          if (mine) { await refresh(); return { score: mine.score, total: mine.total }; }
        } catch { /* نكمل للخطأ الأصلي */ }
        throw error;
      }
      const row = Array.isArray(data) ? data[0] : data;
      await refresh();
      return { score: row.score, total: row.total };
    },
  };

  return <div className="appShell">
    <div className="topbar"><div className="wrap"><span>جامعة حكومية تكنولوجية — مدينة طيبة الجديدة، الأقصر</span><span dir="ltr">THEBES TECHNOLOGICAL UNIVERSITY</span></div></div>
    <header className="header"><div className="wrap head">
      <a className="brand" href="#" onClick={e => { e.preventDefault(); setHomeExplicit(!me); setView(me ? 'dash' : 'home'); }}><img src="/ttu-emblem.png" alt="شعار الجامعة" /><span><b>جامعة طيبة التكنولوجية</b><small>THEBES TECHNOLOGICAL UNIVERSITY · TTU</small></span></a>
      <nav>
        <a href="#" onClick={e => { e.preventDefault(); setHomeExplicit(true); setView('home'); }}>الرئيسية</a>
        {me ? <><span className="who">{me.name} · {me.role === 'admin' ? 'مسؤول' : me.role === 'doctor' ? 'دكتور' : 'طالب'}</span>
          <button className="btn small" onClick={() => { setHomeExplicit(false); setView('dash'); }}>لوحتي</button>
          <button className="btn small ghost" onClick={logout}>تسجيل الخروج</button></>
        : authUserId ? <><button className="btn small" onClick={() => { setHomeExplicit(false); setView('dash'); }}>حالة حسابي</button>
          <button className="btn small ghost" onClick={logout}>تسجيل الخروج</button></>
        : <button className="btn small" onClick={() => setView('login')}>دخول البوابة</button>}
      </nav>
    </div></header>

    {recoveryError && !(passwordRecovery && authUserId) &&
      <div className="wrap" style={{ paddingTop: 18 }}>
        <p className="err" role="alert">{recoveryError}</p>
      </div>}
    {!isSupabaseConfigured ? <SetupNotice />
      : passwordRecovery && authUserId ? <main className="wrap loginWrap"><div className="loginCard">
          <img src="/ttu-emblem.png" alt="" className="loginLogo" />
          <h2>تعيين كلمة سر جديدة</h2>
          <p className="muted">اكتب كلمة سر جديدة لحسابك{profile ? ` (${profile.email})` : ''} وبعدها كمّل دخولك بيها.</p>
          <ChangePassword say={say} defaultOpen onDone={() => { setPasswordRecovery(false); setView('dash'); }} />
          <button className="btn full ghost" onClick={logout}>تسجيل الخروج</button>
        </div></main>
      : profile && profile.status !== 'approved' && !homeExplicit
        ? <PendingNotice profile={profile} logout={logout} />
      : view === 'home' ? <Home goLogin={() => { setHomeExplicit(false); setView(me || authUserId ? 'dash' : 'login'); }} faculties={db.faculties} programs={db.programs} catalogLoading={catalogLoading} catalogError={catalogError} onRetryCatalog={loadCatalog} />
      : authLoading ? <main className="wrap loginWrap"><div className="loginCard"><h2>جاري التحميل…</h2><p className="muted">بنجهز حسابك وبياناتك</p></div></main>
      : profile && profile.status !== 'approved' ? <PendingNotice profile={profile} logout={logout} />
      : me && dbError ? <main className="wrap loginWrap"><div className="loginCard">
          <h2>تعذر تحميل البيانات</h2>
          <p className="err" role="alert">{dbError}</p>
          <button className="btn full" onClick={() => setDbReloadNonce(n => n + 1)}>إعادة المحاولة</button>
          <button className="btn full ghost" onClick={logout}>تسجيل الخروج</button>
        </div></main>
      : view === 'login' && !me ? <Login say={say} faculties={db.faculties} programs={db.programs} cohorts={db.cohorts} subjects={db.subjects} catalogLoading={catalogLoading} catalogError={catalogError} onRetryCatalog={loadCatalog} onAuthed={() => setView('dash')} />
      : me ? <><ChangePassword say={say} />{(me.role === 'admin'
          ? <Admin db={db} actions={actions} me={me} say={say} />
          : me.role === 'doctor'
            ? <Doctor db={db} actions={actions} me={me} say={say} />
            : <Student db={db} actions={actions} me={me} say={say} />)}</>
      : <Login say={say} faculties={db.faculties} programs={db.programs} cohorts={db.cohorts} subjects={db.subjects} catalogLoading={catalogLoading} catalogError={catalogError} onRetryCatalog={loadCatalog} onAuthed={() => setView('dash')} />}

    <SiteFooter />
    {toast && <div className="toast">{toast}</div>}
  </div>;
}

// فوتر واحد لكل الصفحات بنفس الشكل والحجم، وسطر التوقيع تحت خالص:
// اسم عبدالرحمن رابط LinkedIn يفتح في تاب جديد.
function SiteFooter() {
  return <footer><div className="wrap foot">
    <div className="brand light"><img src="/ttu-emblem.png" alt="" /><span><b>جامعة طيبة التكنولوجية</b><small>THEBES TECHNOLOGICAL UNIVERSITY</small></span></div>
    <p>منطقة الجامعات — مدينة طيبة الجديدة، محافظة الأقصر، مصر</p>
    <p className="note">بوابة تعلم غير رسمية لأغراض العرض والتطوير، ولا تمثل الموقع الرسمي للجامعة.</p>
    <p className="creditLine">Created by <a href="https://www.linkedin.com/in/abdelrahman-%D9%90mustafa/" target="_blank" rel="noreferrer">Abdelrahman</a></p>
  </div></footer>;
}

function SetupNotice() {
  return <main className="wrap loginWrap"><div className="loginCard">
    <img src="/ttu-emblem.png" alt="" className="loginLogo" />
    <h2>إعداد المنصة لسه ما اكتملش</h2>
    <p className="muted">المنصة شغالة على Supabase، ولسه ما اتضبطتش مفاتيح الربط. عشان تشتغل:</p>
    <ol style={{ textAlign: 'right', lineHeight: 2 }}>
      <li>اعمل مشروع على <span dir="ltr">supabase.com</span> وشغّل ملف <span dir="ltr">supabase/schema.sql</span> في SQL Editor.</li>
      <li>من Project Settings → API انسخ Project URL والـanon key.</li>
      <li>حطهم في متغيرات البيئة: <span dir="ltr">VITE_SUPABASE_URL</span> و<span dir="ltr">VITE_SUPABASE_ANON_KEY</span> (في Vercel أو ملف <span dir="ltr">.env.local</span>) ثم أعد النشر.</li>
    </ol>
    <p className="muted loginNote">الـanon key آمن للنشر في الواجهة لأن الحماية بـRLS على السيرفر. ممنوع وضع service_role key في الواجهة أبدًا.</p>
  </div></main>;
}

function PendingNotice({ profile, logout }: { profile: User; logout: () => void }) {
  return <main className="wrap loginWrap"><div className="loginCard">
    <img src="/ttu-emblem.png" alt="" className="loginLogo" />
    {profile.status === 'pending' ? <>
      <h2>طلبك قيد المراجعة</h2>
      <p className="muted">أهلًا {profile.name}، طلب إنشاء حسابك وصل لمسؤول النظام ولسه قيد المراجعة. مش هتقدر تدخل المنصة غير بعد الموافقة على الطلب — جرّب تسجيل الدخول بعدها بنفس البريد وكلمة السر.</p>
    </> : <>
      <h2>الطلب اترفض</h2>
      <p className="muted">طلب إنشاء حسابك اترفض من مسؤول النظام. لو شايف إن ده خطأ، تواصل مع إدارة الجامعة.</p>
    </>}
    <button className="btn full" onClick={logout}>تسجيل الخروج</button>
  </div></main>;
}

function Home({ goLogin, faculties, programs, catalogLoading, catalogError, onRetryCatalog }: {
  goLogin: () => void; faculties: Faculty[]; programs: Program[];
  catalogLoading: boolean; catalogError: string; onRetryCatalog: () => void;
}) {
  // الكليتان الثابتتان وبرامج كل واحدة؛ برنامج بلا كلية مربوطة (قبل
  // migration الكليتين) يظهر في مجموعة احتياطية بدل ما يختفي.
  const groups: { faculty: Faculty | null; programs: Program[] }[] =
    sortFaculties(faculties).map(faculty => ({
      faculty, programs: programsOfFaculty(programs, faculty.id),
    }));
  const ungrouped = sortPrograms(programs.filter(program =>
    !faculties.some(f => f.id === program.facultyId)));
  if (ungrouped.length) groups.push({ faculty: null, programs: ungrouped });
  const facultyCount = faculties.length || groups.length;
  return <>
    <section className="hero"><div className="wrap heroGrid">
      <div><p className="eyebrow">تعليم تكنولوجي تطبيقي · 60% تدريب عملي</p>
        <h1>بوابة جامعة طيبة التكنولوجية</h1>
        <p className="lead">منصة واحدة للجامعة: محاضرات بالفيديو، كويزات ودرجات، ولوحات متابعة للمسؤول والدكاترة والطلاب — كلٌّ حسب صلاحياته.</p>
        <div className="actions"><button className="btn" onClick={goLogin}>دخول البوابة</button><a className="btn ghost" href="#faculties">اكتشف البرامج</a></div></div>
      <div className="logoCard"><img src="/ttu-logo.png" alt="شعار جامعة طيبة التكنولوجية" /></div>
    </div></section>
    <section className="stats"><div className="wrap statGrid">
      {[[catalogLoading ? '…' : String(facultyCount), facultyCount === 1 ? 'كلية' : facultyCount === 2 ? 'كليتان' : 'كليات'],
        [catalogLoading ? '…' : String(programs.length), programs.length === 1 ? 'برنامج تكنولوجي' : programs.length === 2 ? 'برنامجان تكنولوجيان' : 'برامج تكنولوجية'],
        ['60%', 'تدريب عملي'], ['2022', 'بدء الدراسة']].map(([n, l]) => <div key={l}><b>{n}</b><span>{l}</span></div>)}
    </div></section>
    <main className="wrap">
      <section className="section"><h2>عن الجامعة</h2><div className="rule" />
        <p className="about">جامعة طيبة التكنولوجية جامعة حكومية مصرية بمدينة طيبة الجديدة بمحافظة الأقصر، تنتهج التعليم والتدريب التطبيقي المرتبط بسوق العمل، ويحصل الطالب على الدبلوم العالي التكنولوجي ثم البكالوريوس التكنولوجي في تخصصه.</p></section>
      <section id="faculties" className="section"><h2>الكليات والبرامج</h2><div className="rule" />
        {catalogLoading
          ? <p className="empty">جاري تحميل الكليات والبرامج…</p>
          : catalogError
            ? <div className="empty"><p className="err">{catalogError}</p>
                <button className="btn small ghost" onClick={onRetryCatalog}>إعادة المحاولة</button></div>
            : programs.length === 0
              ? <p className="empty">لسه مفيش برامج مسجلة في المنصة.</p>
              : <div className="grid2">{groups.map(({ faculty, programs: facultyPrograms }) =>
                  <article className="card" key={faculty?.id || 'ungrouped'}>
                    <h3>{faculty?.name || 'برامج الجامعة'}</h3>
                    {faculty?.description && <p className="muted">{faculty.description}</p>}
                    <p className="muted">{facultyPrograms.length} {facultyPrograms.length === 1 ? 'برنامج' : 'برامج'}</p>
                    {facultyPrograms.length === 0
                      ? <p className="muted">لسه مفيش برامج مسجلة في الكلية دي.</p>
                      : <ul>{facultyPrograms.map(program => <li key={program.id}>
                          <button onClick={goLogin}>{program.name}
                            {program.description && <small className="programDesc">{program.description}</small>}
                          </button></li>)}</ul>}
                  </article>)}</div>}</section>
      <section className="section"><h2>بوابة التعلم</h2><div className="rule" />
        <div className="grid3">
          {[['🎓 للطالب', 'موادك ومحاضراتها بالفيديو، الكويزات، ودرجاتك أولًا بأول.'],
            ['👨‍🏫 للدكتور', 'داش بورد موادك فقط: ارفع محاضرات يوتيوب أو درايف، اعمل كويزات، وتابع درجات طلابك.'],
            ['🛡️ للمسؤول', 'إدارة الكليتين والبرامج والفرق والدكاترة والمواد والطلاب، ومنح صلاحيات المواد لكل دكتور.']].map(([t, d]) =>
            <article className="item" key={t}><h3>{t}</h3><p className="muted">{d}</p></article>)}
        </div>
        <div className="actions" style={{ paddingBottom: 64 }}><button className="btn" onClick={goLogin}>تسجيل الدخول</button></div>
      </section>
    </main>
  </>;
}


/* ---------------- CAPTCHA (hCaptcha / Turnstile) ----------------
 * اختياري بالكامل: يشتغل بس لو site key موجود في env وقت البناء:
 *   VITE_TURNSTILE_SITE_KEY=...        (Cloudflare Turnstile)
 *   VITE_HCAPTCHA_SITE_KEY=...         (hCaptcha)
 * أو VITE_CAPTCHA_SITE_KEY + VITE_CAPTCHA_PROVIDER=turnstile|hcaptcha.
 * من غير مفتاح مفيش widget ولا token، والدخول والتسجيل يشتغلوا زي ما هما.
 * التوكن بيتبعت لـSupabase Auth (captchaToken) في الدخول والتسجيل
 * واسترجاع كلمة السر، ولازم نفس المزود ومفاتيحه يتفعّلوا في لوحة
 * Supabase (Authentication → Bot and Abuse Protection) وإلا Supabase
 * هيتجاهل التوكن. التوكن استعمال واحد: بنعيد رسم الـwidget بعد كل محاولة.
 */
const captchaConfig = (() => {
  const env = import.meta.env as Record<string, string | undefined>;
  const turnstileKey = env.VITE_TURNSTILE_SITE_KEY?.trim();
  const hcaptchaKey = env.VITE_HCAPTCHA_SITE_KEY?.trim();
  const genericKey = env.VITE_CAPTCHA_SITE_KEY?.trim();
  const genericProvider = env.VITE_CAPTCHA_PROVIDER?.trim().toLowerCase();
  if (turnstileKey) return { provider: 'turnstile' as const, siteKey: turnstileKey };
  if (hcaptchaKey) return { provider: 'hcaptcha' as const, siteKey: hcaptchaKey };
  if (genericKey && (genericProvider === 'turnstile' || genericProvider === 'hcaptcha'))
    return { provider: genericProvider, siteKey: genericKey };
  return null;
})();
// إعداد CAPTCHA ناقص/غلط ما يبقاش صامت: تحذير console وواجهة
const captchaConfigWarning = (() => {
  const env = import.meta.env as Record<string, string | undefined>;
  const hasTurnstile = !!env.VITE_TURNSTILE_SITE_KEY?.trim();
  const hasHcaptcha = !!env.VITE_HCAPTCHA_SITE_KEY?.trim();
  const genericKey = env.VITE_CAPTCHA_SITE_KEY?.trim();
  const genericProvider = env.VITE_CAPTCHA_PROVIDER?.trim().toLowerCase();
  let warning = '';
  if (hasTurnstile && hasHcaptcha)
    warning = 'إعداد CAPTCHA: فيه مفتاحا Turnstile وhCaptcha معًا — هيتستخدم Turnstile. شيل واحد منهم من متغيرات البيئة.';
  else if (genericKey && genericProvider !== 'turnstile' && genericProvider !== 'hcaptcha')
    warning = 'إعداد CAPTCHA غلط: VITE_CAPTCHA_SITE_KEY موجود لكن VITE_CAPTCHA_PROVIDER لازم يكون turnstile أو hcaptcha — التحقق الأمني مش شغال دلوقتي.';
  else if (!genericKey && genericProvider)
    warning = 'إعداد CAPTCHA ناقص: VITE_CAPTCHA_PROVIDER مضبوط من غير VITE_CAPTCHA_SITE_KEY — التحقق الأمني مش شغال دلوقتي.';
  if (warning) console.warn(warning);
  return warning;
})();

function Captcha({ onToken }: { onToken: (token: string) => void }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [loadErr, setLoadErr] = useState('');
  const [retryNonce, setRetryNonce] = useState(0);
  useEffect(() => {
    if (!captchaConfig || !boxRef.current) return;
    const { provider, siteKey } = captchaConfig;
    const w = window as any;
    let widgetId: any = null;
    let cancelled = false;
    let timeout: ReturnType<typeof setTimeout> | null = null;
    const failLoad = () => {
      if (!cancelled) setLoadErr('تعذر تحميل التحقق الأمني — اتأكد من الاتصال ودوس «إعادة محاولة التحقق»');
    };
    const render = () => {
      if (cancelled || !boxRef.current) return;
      const api = provider === 'turnstile' ? w.turnstile : w.hcaptcha;
      if (!api?.render) { failLoad(); return; }
      try {
        widgetId = api.render(boxRef.current, {
          sitekey: siteKey,
          callback: (token: string) => { setLoadErr(''); onToken(token); },
          'expired-callback': () => onToken(''),
          'error-callback': () => { onToken(''); setLoadErr('التحقق الأمني فشل — حاول تاني'); },
        });
        setLoadErr('');
        if (timeout) clearTimeout(timeout);
      } catch { failLoad(); }
    };
    const src = provider === 'turnstile'
      ? 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
      : 'https://js.hcaptcha.com/1/api.js?render=explicit';
    // فشل تحميل api.js ما يعلّقش الشاشة للأبد: مهلة + إعادة محاولة
    timeout = setTimeout(() => {
      const api = provider === 'turnstile' ? w.turnstile : w.hcaptcha;
      if (!api?.render) failLoad();
    }, 12000);
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${src}"]`);
    if (existing && retryNonce === 0) {
      if ((provider === 'turnstile' ? w.turnstile : w.hcaptcha)?.render) render();
      else {
        existing.addEventListener('load', render, { once: true });
        existing.addEventListener('error', failLoad, { once: true });
      }
    } else {
      // إعادة المحاولة: شيل أي script فاشل وحمّل من جديد
      existing?.remove();
      const script = document.createElement('script');
      script.src = src; script.async = true; script.defer = true;
      script.onload = render;
      script.onerror = failLoad;
      document.head.appendChild(script);
    }
    return () => {
      cancelled = true;
      if (timeout) clearTimeout(timeout);
      const api = provider === 'turnstile' ? w.turnstile : w.hcaptcha;
      try { if (widgetId != null && api?.remove) api.remove(widgetId); } catch { /* تنظيف فقط */ }
      onToken('');
    };
    // onToken ثابت عمليًا (setState) — إعادة الرسم بمفتاح key أو retryNonce
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retryNonce]);
  if (!captchaConfig) {
    return captchaConfigWarning
      ? <p className="err" role="alert">{captchaConfigWarning}</p> : null;
  }
  return <div className="captchaBox">
    <div ref={boxRef} className="captchaWidget" />
    {captchaConfigWarning && <p className="err" role="alert">{captchaConfigWarning}</p>}
    {loadErr && <>
      <p className="err" role="alert">{loadErr}</p>
      <button type="button" className="mini"
        onClick={() => { setLoadErr(''); setRetryNonce(n => n + 1); }}>
        إعادة محاولة التحقق</button>
    </>}
  </div>;
}

// حد محاولات محلي في الواجهة (حماية إضافية ضد الإغراق من نفس المتصفح؛
// الحماية الحقيقية: Confirm email + CAPTCHA من إعدادات Supabase — README)
const attemptMemory = new Map<string, number[]>();
const readAttempts = (key: string, windowMs: number): number[] => {
  const now = Date.now();
  let raw: number[] = [];
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || '[]');
    raw = Array.isArray(parsed) ? parsed.filter((ts: unknown) => typeof ts === 'number') : [];
  } catch {
    raw = attemptMemory.get(key) || [];
  }
  // طوابع مستقبلية (ساعة جهاز غلط/تلاعب) تترمي، والقديمة تتنضف
  return raw.filter(ts => ts <= now && now - ts < windowMs);
};
const writeAttempts = (key: string, list: number[]) => {
  attemptMemory.set(key, list);
  try { localStorage.setItem(key, JSON.stringify(list)); }
  catch { /* الذاكرة الاحتياطية شغالة — الحد مش fail-open */ }
};
const attemptGateCheck = (key: string, max: number, windowMs: number) =>
  readAttempts(key, windowMs).length < max;
const attemptGateRecord = (key: string, windowMs: number) =>
  writeAttempts(key, [...readAttempts(key, windowMs), Date.now()]);
const attemptGateClear = (key: string) => writeAttempts(key, []);
const attemptGate = (key: string, max: number, windowMs: number) => {
  if (!attemptGateCheck(key, max, windowMs)) return false;
  attemptGateRecord(key, windowMs);
  return true;
};

function ChangePassword({ say, defaultOpen = false, onDone, demo: demoProp = false }: {
  say: (m: string) => void; defaultOpen?: boolean; onDone?: () => void; demo?: boolean;
}) {
  const demo = import.meta.env.DEV && demoProp; // معاينة DEV فقط
  const [open, setOpen] = useState(defaultOpen);
  const [password, setPassword] = useState(''); const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (password.length < 8 || password.length > LIMITS.password) { setErr('كلمة السر لازم من 8 إلى 128 حرفًا'); return; }
    if (password !== confirm) { setErr('كلمة السر وتأكيدها مش متطابقين'); return; }
    if (demo) { // معاينة محلية: لا Supabase
      setPassword(''); setConfirm(''); setOpen(false);
      say('وضع معاينة: اتغيرت كلمة السر (تجريبي)');
      onDone?.();
      return;
    }
    if (!supabase) return;
    setBusy(true); setErr('');
    try {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) { setErr('تعذر تغيير كلمة السر: ' + error.message); return; }
      setPassword(''); setConfirm(''); setOpen(false);
      say('اتغيرت كلمة السر بنجاح');
      onDone?.();
    } catch (e: any) { setErr('تعذر تغيير كلمة السر: ' + (e?.message || e)); }
    finally { setBusy(false); }
  };
  return <div className="wrap" style={{ paddingTop: 18 }}>
    {!defaultOpen && <button type="button" className="mini" onClick={() => setOpen(o => !o)}>
      {open ? 'إغلاق تغيير كلمة السر' : '🔑 تغيير كلمة السر'}</button>}
    {open && <form className="formCard" style={{ marginTop: 12 }} onSubmit={submit} noValidate>
      <h3>تغيير كلمة السر</h3>
      <div className="formGrid">
        <label>كلمة السر الجديدة<input dir="ltr" type="password" autoComplete="new-password" minLength={8} maxLength={LIMITS.password} value={password} onChange={e => setPassword(e.target.value)} required /></label>
        <label>تأكيد كلمة السر الجديدة<input dir="ltr" type="password" autoComplete="new-password" minLength={8} maxLength={LIMITS.password} value={confirm} onChange={e => setConfirm(e.target.value)} required /></label>
      </div>
      {err && <p className="err" role="alert">{err}</p>}
      <button className="btn" disabled={busy}>{busy ? 'جاري التغيير…' : 'حفظ كلمة السر الجديدة'}</button>
    </form>}
  </div>;
}

function Login({ say, faculties, programs, cohorts, subjects, catalogLoading, catalogError, onRetryCatalog, onAuthed, demo: demoProp }: {
  say: (m: string) => void; faculties: Faculty[]; programs: Program[]; cohorts: Cohort[]; subjects: Subject[];
  catalogLoading: boolean; catalogError: string; onRetryCatalog: () => void; onAuthed: () => void;
  // معاينة DEV فقط: مواد الفرق محليًا وكل الإرسال تجريبي بلا Supabase
  demo?: { cohortSubjects: CohortSubject[]; initialMode: 'login' | 'register' };
}) {
  const demo = import.meta.env.DEV ? demoProp : undefined; // معاينة DEV فقط
  const [mode, setMode] = useState<'login' | 'register' | 'forgot'>(demo?.initialMode || 'login');
  const [honeypot, setHoneypot] = useState('');
  const [forgotDone, setForgotDone] = useState(false);
  const [email, setEmail] = useState(''); const [password, setPassword] = useState(''); const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [captchaToken, setCaptchaToken] = useState('');
  const [captchaNonce, setCaptchaNonce] = useState(0);
  // التوكن استعمال واحد: بعد كل محاولة نصفّره ونعيد رسم الـwidget
  const resetCaptcha = () => { setCaptchaToken(''); setCaptchaNonce(n => n + 1); };
  const captchaMissing = () => !!captchaConfig && !captchaToken;
  const [reg, setReg] = useState({ name: '', email: '', password: '', confirm: '', facultyId: '', programId: '', cohortId: '' });
  const [regErr, setRegErr] = useState(''); const [regDone, setRegDone] = useState(false);
  // مواد الفرقة الافتراضية (من السيرفر) واختيار الطالب النهائي بعد التعديل
  const [defaultSubjectIds, setDefaultSubjectIds] = useState<string[]>([]);
  const [selectedSubjectIds, setSelectedSubjectIds] = useState<string[]>([]);
  const [subjectsLoading, setSubjectsLoading] = useState(false);
  const [subjectsErr, setSubjectsErr] = useState('');
  const [subjectsNonce, setSubjectsNonce] = useState(0);

  const selectedFaculty = faculties.find(f => f.id === reg.facultyId);
  const facultyPrograms = programsOfFaculty(programs, reg.facultyId);
  const selectedProgram = facultyPrograms.find(p => p.id === reg.programId);
  const programCohorts = cohortsOf(cohorts, reg.programId);
  const selectedCohort = programCohorts.find(c => c.id === reg.cohortId);

  useEffect(() => {
    if (demo) {
      setSubjectsLoading(false);
      if (!reg.cohortId || !selectedCohort) {
        setDefaultSubjectIds([]); setSelectedSubjectIds([]); setSubjectsErr('');
        return;
      }
      const ids = demo.cohortSubjects.filter(cs => cs.cohortId === reg.cohortId).map(cs => cs.subjectId);
      setDefaultSubjectIds(ids); setSelectedSubjectIds(ids); setSubjectsErr('');
      return;
    }
    if (!supabase || !reg.cohortId || !selectedCohort) {
      setSubjectsLoading(false);
      setDefaultSubjectIds([]); setSelectedSubjectIds([]); setSubjectsErr('');
      return;
    }
    let cancelled = false;
    setSubjectsLoading(true); setSubjectsErr('');
    Promise.race([
      Promise.resolve(supabase.rpc('get_cohort_subject_ids', { p_cohort_id: reg.cohortId })),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('timeout')), 15000)),
    ])
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) {
          setDefaultSubjectIds([]); setSelectedSubjectIds([]);
          setSubjectsErr('تعذر تحميل مواد فرقتك الافتراضية — جرّب تاني');
          return;
        }
        const ids = (data || []).map((r: any) =>
          (typeof r === 'string' ? r : r.subject_id || r.get_cohort_subject_ids) as string).filter(Boolean);
        setDefaultSubjectIds(ids);
        setSelectedSubjectIds(ids); // الافتراضية معلّمة، والطالب يزود أو يشيل
      })
      .catch(() => {
        if (cancelled) return;
        setDefaultSubjectIds([]); setSelectedSubjectIds([]);
        setSubjectsErr('تعذر تحميل مواد فرقتك الافتراضية — جرّب تاني');
      })
      .finally(() => { if (!cancelled) setSubjectsLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reg.cohortId, selectedCohort?.id, subjectsNonce]);

  const programSubjects = subjects
    .filter(sub => sub.programId ? sub.programId === reg.programId
      : !!selectedProgram && normalizeText(sub.program) === normalizeText(selectedProgram.name))
    .sort((a, b) =>
      Number(defaultSubjectIds.includes(b.id)) - Number(defaultSubjectIds.includes(a.id))
      || (cohorts.find(c => c.id === a.cohortId)?.sortOrder ?? 999)
        - (cohorts.find(c => c.id === b.cohortId)?.sortOrder ?? 999)
      || a.level.localeCompare(b.level, 'ar', { numeric: true }) || a.code.localeCompare(b.code, 'en', { numeric: true }));
  const toggleRegSubject = (id: string) =>
    setSelectedSubjectIds(ids => ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (demo) { say('وضع معاينة: تسجيل دخول تجريبي'); onAuthed(); return; }
    if (!supabase || busy) return;
    const normalized = email.trim().toLowerCase();
    if (!password) { setErr('اكتب كلمة السر'); return; }
    if (!validEmail(normalized) || password.length > LIMITS.password) { setErr('بيانات الدخول غير صحيحة'); return; }
    if (captchaMissing()) { setErr('أكمل التحقق الأمني الأول'); return; }
    // الحد على المحاولات الفاشلة بس — الدخول الناجح ما يتحسبش ويصفّر العداد
    if (!attemptGateCheck('ttu-login-attempts', 10, 15 * 60 * 1000)) { setErr('محاولات دخول فاشلة كتير — استنى شوية وحاول تاني'); return; }
    setBusy(true); setErr('');
    let error: any = null;
    try { ({ error } = await supabase.auth.signInWithPassword({ email: normalized, password, options: captchaToken ? { captchaToken } : undefined })); }
    catch (e: any) { error = e; }
    finally { setBusy(false); resetCaptcha(); }
    if (error) {
      attemptGateRecord('ttu-login-attempts', 15 * 60 * 1000);
      // رسالة عامة واحدة لكل أخطاء الدخول (بما فيها email not
      // confirmed) عشان ما تكشفش وجود الحساب من عدمه.
      setErr('بيانات الدخول غير صحيحة');
      return;
    }
    attemptGateClear('ttu-login-attempts');
    onAuthed();
  };

  const submitForgot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (demo) { setForgotDone(true); return; }
    if (!supabase || busy) return;
    const normalized = email.trim().toLowerCase();
    if (!validEmail(normalized)) { setErr('اكتب بريدًا إلكترونيًا صحيحًا'); return; }
    if (captchaMissing()) { setErr('أكمل التحقق الأمني الأول'); return; }
    if (!attemptGate('ttu-reset-attempts', 5, 60 * 60 * 1000)) { setErr('طلبات استرجاع كتير — استنى شوية وحاول تاني'); return; }
    setBusy(true); setErr('');
    try {
      // رسالة عامة دائمًا: لا نؤكد وجود الحساب من عدمه
      await supabase.auth.resetPasswordForEmail(normalized, {
        redirectTo: window.location.origin + window.location.pathname,
        ...(captchaToken ? { captchaToken } : {}),
      });
    } catch { /* نفس الرسالة العامة */ }
    finally { setBusy(false); resetCaptcha(); }
    setForgotDone(true);
  };

  const submitRegistration = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!demo && !supabase) return;
    // لقطة ثابتة من الاختيار الحالي وقت الإرسال
    const program = selectedProgram; const cohort = selectedCohort;
    const name = cleanText(reg.name, LIMITS.name);
    const regEmail = reg.email.trim().toLowerCase();
    if (rawTooLong(reg.name, LIMITS.name)) { setRegErr('الاسم أطول من 100 حرف — اختصره'); return; }
    if (!name) { setRegErr('اكتب اسمك بالكامل'); return; }
    if (!validEmail(regEmail)) { setRegErr('اكتب بريدًا إلكترونيًا صحيحًا'); return; }
    if (reg.password.length < 8 || reg.password.length > LIMITS.password) { setRegErr('كلمة السر لازم من 8 إلى 128 حرفًا'); return; }
    if (reg.password !== reg.confirm) { setRegErr('كلمة السر وتأكيدها مش متطابقين'); return; }
    if (!selectedFaculty) { setRegErr('اختر كليتك الأول'); return; }
    if (!program) { setRegErr('اختر برنامجك من برامج كليتك'); return; }
    if (!cohort) { setRegErr(programCohorts.length ? 'اختر فرقتك من فرق برنامجك' : 'برنامجك لسه مفيهوش فرق مسجلة — تواصل مع مسؤول النظام'); return; }
    if (subjectsLoading) { setRegErr('استنى تحميل مواد فرقتك الافتراضية'); return; }
    if (subjectsErr) { setRegErr(subjectsErr); return; }
    const finalSubjectIds = selectedSubjectIds.filter(id => programSubjects.some(sub => sub.id === id));
    if (!finalSubjectIds.length) { setRegErr('اختار مادة واحدة على الأقل — مواد فرقتك الافتراضية معلّمة وتقدر تزود أو تشيل منها'); return; }
    if (finalSubjectIds.length > 100) { setRegErr('اخترت أكتر من 100 مادة وهو الحد الأقصى — شيل مواد لحد 100 مادة'); return; }
    if (demo) { // معاينة محلية: نفس شاشة النجاح بلا إرسال فعلي
      setRegDone(true);
      setReg({ name: '', email: '', password: '', confirm: '', facultyId: '', programId: '', cohortId: '' });
      setDefaultSubjectIds([]); setSelectedSubjectIds([]);
      say('وضع معاينة: اتبعت طلب إنشاء الحساب للمسؤول (تجريبي)');
      return;
    }
    // honeypot: حقل مخفي لا يملأه إنسان — لو اتملأ نتظاهر بالنجاح ونرمي الطلب
    if (honeypot) { setRegDone(true); return; }
    if (captchaMissing()) { setRegErr('أكمل التحقق الأمني الأول'); return; }
    if (!attemptGate('ttu-register-attempts', 5, 60 * 60 * 1000)) { setRegErr('طلبات تسجيل كتير من المتصفح ده — استنى شوية وحاول تاني'); return; }
    setBusy(true); setRegErr('');
    let data: any = null; let error: any = null;
    // finally تحت بيصفّر busy ويعيد رسم CAPTCHA مهما حصل استثناء في
    // أي خطوة، فالزر ما يعلّقش على «جاري إرسال الطلب…» أبدًا.
    try {
    try {
      ({ data, error } = await supabase!.auth.signUp({
      email: regEmail,
      password: reg.password,
      options: { ...(captchaToken ? { captchaToken } : {}), data: {
        name,
        program_id: program.id, cohort_id: cohort.id,
        program: program.name, cohort: cohort.cohortNumber ?? null,
        subject_ids: finalSubjectIds,
      } },
      }));
    } catch (e: any) { error = e; }
    // تجربة واحدة متطابقة للبريد الجديد والمسجل أصلًا: نفس شاشة النجاح
    // العامة ونفس التنبيه وتصفير النموذج، فلا نكشف هل البريد عندنا أم لا.
    // (مع إيقاف Confirm email، Supabase بيرجع خطأ «already registered»
    // للبريد الموجود ونجاحًا للجديد — بنعامل الاتنين بنفس الشكل هنا.
    // الحل الجذري في README: تشغيل Confirm email أو endpoint على السيرفر.)
    const finishRegistration = () => {
      setBusy(false); setRegDone(true);
      setReg({ name: '', email: '', password: '', confirm: '', facultyId: '', programId: '', cohortId: '' });
      setDefaultSubjectIds([]); setSelectedSubjectIds([]);
      say('اتبعت طلب إنشاء الحساب للمسؤول');
    };
    if (error) {
      if (error.code === 'user_already_exists'
        || /already registered|already exists|user already/i.test(error.message || '')) {
        finishRegistration();
        return;
      }
      setBusy(false);
      setRegErr(/rate limit|too many/i.test(error.message || '')
        ? 'طلبات كتير دلوقتي — استنى شوية وحاول تاني'
        : 'تعذر إتمام الطلب بالبيانات دي — راجعها وحاول تاني');
      return;
    }
    if (data.user?.identities && data.user.identities.length === 0) {
      // بريد له حساب/طلب قائم (وضع Confirm email): نفس الشاشة العامة
      finishRegistration();
      return;
    }
    // الحساب اتعمل بحالة pending؛ اقفل أي جلسة تلقائية عشان ما يدخلش قبل الموافقة.
    try { if (data.session) await supabase!.auth.signOut(); } catch { /* الطلب وصل أصلًا */ }
    finishRegistration();
    } finally { setBusy(false); resetCaptcha(); }
  };

  return <main className="wrap loginWrap">
    <div className={mode === 'register' ? 'loginCard registerCard' : 'loginCard'}>
      <img src="/ttu-emblem.png" alt="" className="loginLogo" />
      <h2>{mode === 'login' ? 'دخول بوابة التعلم' : mode === 'forgot' ? 'استرجاع كلمة السر' : 'إنشاء حساب طالب'}</h2>
      <p className="muted">{mode === 'login' ? 'للمسؤول والدكاترة والطلاب' : mode === 'forgot' ? 'هنبعت رابط تعيين كلمة سر جديدة لبريدك لو له حساب عندنا' : 'سجّل بنفسك، ومسؤول النظام يوافق على طلبك فيُنشأ الحساب'}</p>
      <div className="authToggle" role="tablist" aria-label="الدخول أو إنشاء حساب">
        <button type="button" role="tab" aria-selected={mode === 'login'} className={mode === 'login' ? 'on' : ''}
          onClick={() => { setMode('login'); setRegDone(false); }}>تسجيل الدخول</button>
        <button type="button" role="tab" aria-selected={mode === 'register'} className={mode === 'register' ? 'on' : ''}
          onClick={() => setMode('register')}>إنشاء حساب طالب</button>
      </div>
      {mode === 'forgot' ? (
        forgotDone ? <div className="regSuccess" role="status">
          <p className="ok">لو البريد ده له حساب عندنا، هيوصله رابط تعيين كلمة سر جديدة.</p>
          <p>افتح الرابط من بريدك وعيّن كلمة سر جديدة، وبعدها سجّل دخولك بيها.</p>
          <button type="button" className="btn full" onClick={() => { setMode('login'); setForgotDone(false); }}>رجوع لتسجيل الدخول</button>
        </div> : <form className="authForm" onSubmit={submitForgot} noValidate>
          <label>البريد الإلكتروني<input dir="ltr" type="email" autoComplete="email" maxLength={LIMITS.email} value={email} onChange={e => setEmail(e.target.value)} required /></label>
          {err && <p className="err" role="alert">{err}</p>}
          {!demo && <React.Fragment key={`forgot-${captchaNonce}`}><Captcha onToken={setCaptchaToken} /></React.Fragment>}
          <button className="btn full" disabled={busy}>{busy ? 'جاري الإرسال…' : 'إرسال رابط الاسترجاع'}</button>
          <button type="button" className="mini" onClick={() => setMode('login')}>رجوع لتسجيل الدخول</button>
        </form>
      ) : mode === 'login' ? (
        <form className="authForm" onSubmit={submit} noValidate>
          <label>البريد الجامعي<input dir="ltr" type="email" autoComplete="username" maxLength={LIMITS.email} value={email} onChange={e => setEmail(e.target.value)} required /></label>
          <label>كلمة السر<input dir="ltr" type="password" autoComplete="current-password" maxLength={LIMITS.password} value={password} onChange={e => setPassword(e.target.value)} required /></label>
          {err && <p className="err" role="alert">{err}</p>}
          {!demo && <React.Fragment key={`login-${captchaNonce}`}><Captcha onToken={setCaptchaToken} /></React.Fragment>}
          <button className="btn full" disabled={busy}>{busy ? 'جاري الدخول…' : 'دخول'}</button>
          <button type="button" className="mini" onClick={() => { setMode('forgot'); setErr(''); }}>نسيت كلمة السر؟</button>
          <p className="muted loginNote">الطالب يقدر يعمل حساب بنفسه من «إنشاء حساب طالب» وبعد موافقة مسؤول النظام يقدر يدخل. حسابات الدكاترة ينشئها المسؤول أو يستوردها من Excel.</p>
        </form>
      ) : regDone ? (
        <div className="regSuccess" role="status">
          <p className="ok">✅ اتبعت طلب إنشاء حسابك لمسؤول النظام.</p>
          <p>مش هتقدر تدخل المنصة غير بعد ما المسؤول يوافق على الطلب. جرّب تسجيل الدخول بعد الموافقة بنفس البريد وكلمة السر.</p>
          <button type="button" className="btn full" onClick={() => { setMode('login'); setRegDone(false); }}>رجوع لتسجيل الدخول</button>
        </div>
      ) : (
        <form className="authForm" onSubmit={submitRegistration} noValidate>
          <label className="honeypot" aria-hidden="true">سيب الحقل ده فاضي
            <input tabIndex={-1} autoComplete="off" value={honeypot} onChange={e => setHoneypot(e.target.value)} /></label>
          <label>الاسم بالكامل<input autoComplete="name" maxLength={LIMITS.name} value={reg.name} onChange={e => setReg({ ...reg, name: e.target.value })} required /></label>
          <label>البريد الإلكتروني<input dir="ltr" type="email" autoComplete="email" maxLength={LIMITS.email} value={reg.email} onChange={e => setReg({ ...reg, email: e.target.value })} required /></label>
          <label>كلمة السر<input dir="ltr" type="password" autoComplete="new-password" minLength={8} maxLength={LIMITS.password} value={reg.password} onChange={e => setReg({ ...reg, password: e.target.value })} required /></label>
          <label>تأكيد كلمة السر<input dir="ltr" type="password" autoComplete="new-password" minLength={8} maxLength={LIMITS.password} value={reg.confirm} onChange={e => setReg({ ...reg, confirm: e.target.value })} required /></label>
          {catalogLoading
            ? <p className="muted">جاري تحميل البرامج والفرق…</p>
            : catalogError
              ? <><p className="err" role="alert">{catalogError}</p>
                  <button type="button" className="mini" onClick={onRetryCatalog}>إعادة تحميل البرامج والفرق</button></>
              : faculties.length === 0 || programs.length === 0
                ? <p className="err" role="alert">لسه مفيش كليات وبرامج مسجلة في المنصة — تواصل مع مسؤول النظام.</p>
                : <>
          <label>الكلية<select value={reg.facultyId} disabled={busy}
            onChange={e => setReg({ ...reg, facultyId: e.target.value, programId: '', cohortId: '' })} required>
            <option value="">اختر كليتك</option>
            {sortFaculties(faculties).map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select></label>
          <label>البرنامج<select value={reg.programId} disabled={busy || !reg.facultyId || facultyPrograms.length === 0}
            onChange={e => setReg({ ...reg, programId: e.target.value, cohortId: '' })} required>
            <option value="">{!reg.facultyId ? 'اختر الكلية الأول' : facultyPrograms.length ? 'اختر برنامجك' : 'لا توجد برامج لهذه الكلية بعد'}</option>
            {facultyPrograms.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select></label>
          {reg.facultyId && facultyPrograms.length === 0 &&
            <p className="err" role="alert">كليتك لسه مفيهاش برامج مسجلة — تواصل مع مسؤول النظام قبل إرسال الطلب.</p>}
          <label>الفرقة<select value={reg.cohortId} disabled={busy || !reg.programId || programCohorts.length === 0}
            onChange={e => setReg({ ...reg, cohortId: e.target.value })} required>
            <option value="">{!reg.programId ? 'اختر البرنامج الأول' : programCohorts.length ? 'اختر فرقتك' : 'لا توجد فرق لهذا البرنامج بعد'}</option>
            {programCohorts.map(c => <option key={c.id} value={c.id}>{displayCohortName(c.name, c.cohortNumber)}</option>)}
          </select></label>
          {reg.programId && programCohorts.length === 0 &&
            <p className="err" role="alert">برنامجك لسه مفيهوش فرق مسجلة — تواصل مع مسؤول النظام قبل إرسال الطلب.</p>}
          {selectedFaculty && selectedProgram && selectedCohort && (
            <fieldset className="regSubjects">
              <legend>موادك — {selectedFaculty.name} · {selectedProgram.name} · مواد {displayCohortName(selectedCohort.name, selectedCohort.cohortNumber)} الافتراضية معلّمة</legend>
              {subjectsLoading
                ? <p className="muted">جاري تحميل مواد فرقتك الافتراضية…</p>
                : subjectsErr
                  ? <><p className="err" role="alert">{subjectsErr}</p>
                      <button type="button" className="mini" onClick={() => setSubjectsNonce(n => n + 1)}>إعادة المحاولة</button></>
                  : programSubjects.length === 0
                    ? <p className="muted">لسه مفيش مواد متسجلة لبرنامجك — تواصل مع مسؤول النظام.</p>
                    : <>
                        <p className="muted">دي مواد فرقتك الافتراضية معلّمة جاهزة. تقدر <b>تزود</b> مواد تانية من برنامجك (حتى لو مادة فرقة تانية، مكتوب جنبها فرقتها) أو <b>تشيل</b> من الافتراضية، واختيارك النهائي هيروح لمسؤول النظام مع طلبك.</p>
                        <div className="checkGrid">{programSubjects.map(sub => {
                          const isDefault = defaultSubjectIds.includes(sub.id);
                          const checked = selectedSubjectIds.includes(sub.id);
                          return <label key={sub.id} className="check">
                            <input type="checkbox" checked={checked} onChange={() => toggleRegSubject(sub.id)} />
                            <span>{sub.name} <small>({sub.code} · {sub.level})</small>
                              <span className="subjectBadge">{isDefault
                                ? 'افتراضية لفرقتك'
                                : sub.cohortId && sub.cohortId !== selectedCohort.id
                                  ? `مادة ${displayCohortName(cohorts.find(c => c.id === sub.cohortId)?.name, cohorts.find(c => c.id === sub.cohortId)?.cohortNumber)} — إضافية`
                                  : 'إضافية'}</span></span>
                          </label>;
                        })}</div>
                        <p className="muted">اخترت {selectedSubjectIds.length} مادة
                          {defaultSubjectIds.some(id => !selectedSubjectIds.includes(id)) &&
                            ` · شلت من الافتراضية: ${defaultSubjectIds.filter(id => !selectedSubjectIds.includes(id)).map(id => subjects.find(sub => sub.id === id)?.name).filter(Boolean).join('، ')}`}
                          {selectedSubjectIds.some(id => !defaultSubjectIds.includes(id)) &&
                            ` · زودت: ${selectedSubjectIds.filter(id => !defaultSubjectIds.includes(id)).map(id => subjects.find(sub => sub.id === id)?.name).filter(Boolean).join('، ')}`}
                        </p>
                      </>}
            </fieldset>
          )}
          </>}
          {regErr && <p className="err" role="alert">{regErr}</p>}
          {!demo && <React.Fragment key={`register-${captchaNonce}`}><Captcha onToken={setCaptchaToken} /></React.Fragment>}
          <button className="btn full" disabled={busy || catalogLoading || !!catalogError || faculties.length === 0 || programs.length === 0}>{busy ? 'جاري إرسال الطلب…' : 'إرسال طلب إنشاء الحساب'}</button>
          <p className="muted loginNote">الطلب بيروح لمسؤول النظام للمراجعة، والحساب بيُفعّل وتقدر تدخل بعد الموافقة بس. التسجيل الذاتي للطلاب فقط؛ الدكاترة حساباتهم من المسؤول.</p>
        </form>
      )}
    </div>
  </main>;
}

// تبويبات الداش بورد: نفس الأسماء، وكل تبويب له وصف قصير تحته وحالة
// نشطة واضحة (خلفية عنابية + شريط ذهبي) عشان مكانك يبقى معروف دايمًا.
function Tabs({ tabs, tab, setTab }: { tabs: [string, string, string?][]; tab: string; setTab: (t: string) => void }) {
  return <div className="tabs" role="tablist">{tabs.map(([id, label, desc]) =>
    <button key={id} type="button" role="tab" aria-selected={tab === id}
      className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>
      <span className="tabLabel">{label}</span>
      {desc && <span className="tabDesc">{desc}</span>}
    </button>)}</div>;
}
function Stat({ n, l }: { n: React.ReactNode; l: string }) { return <div className="statBox"><b>{n}</b><span>{l}</span></div>; }

/* ---------------- Admin ---------------- */
function Admin({ db, actions, me, say, initialTab }: { db: DB; actions: Actions; me: User; say: (m: string) => void; initialTab?: string | null }) {
  const [tab, setTab] = useState(
    initialTab && ['overview', 'requests', 'programs', 'assign', 'users', 'import', 'subjects', 'content'].includes(initialTab)
      ? initialTab : 'overview');
  const doctors = db.users.filter(u => u.role === 'doctor');
  const students = db.users.filter(u => u.role === 'student');
  const [assignSearch, setAssignSearch] = useState('');
  const [assignBusy, setAssignBusy] = useState<Set<string>>(new Set());
  const [importVisited, setImportVisited] = useState(initialTab === 'import');
  // حارس سباق checkbox: نفس (مستخدم، مادة) ما يتبعتش مرتين أثناء الحفظ
  const toggleAssign = async (user: User, subjectId: string) => {
    const key = `${user.id}:${subjectId}`;
    if (assignBusy.has(key)) return;
    setAssignBusy(prev => new Set(prev).add(key));
    try {
      if (await actions.toggleAssign(user, subjectId)) say('اتحدثت الصلاحيات');
    } finally {
      setAssignBusy(prev => { const next = new Set(prev); next.delete(key); return next; });
    }
  };
  const doctorsBySubject = new Map<string, string[]>();
  for (const doc of doctors) for (const sid of doc.subjectIds) {
    const list = doctorsBySubject.get(sid) || [];
    list.push(doc.name);
    doctorsBySubject.set(sid, list);
  }
  const programById = new Map(db.programs.map(pr => [pr.id, pr]));
  const assignQuery = normalizeText(assignSearch);
  const assignDoctors = doctors.filter(doc => !assignQuery
    || normalizeText(`${doc.name} ${doc.email}`).includes(assignQuery)
    || db.subjects.some(sub => normalizeText(`${sub.name} ${sub.code}`).includes(assignQuery)));
  const assignSubjects = db.subjects.filter(sub => !assignQuery
    || normalizeText(`${sub.name} ${sub.code} ${sub.program}`).includes(assignQuery)
    || doctors.some(doc => normalizeText(`${doc.name} ${doc.email}`).includes(assignQuery)));

  return <main className="wrap dash">
    <h2>لوحة المسؤول</h2><div className="rule" />
    <Tabs tab={tab} setTab={t => { if (t === 'import') setImportVisited(true); setTab(t); }} tabs={[
      ['overview', 'نظرة عامة', 'أعداد المنصة وتوزيع المواد'],
      ['requests', `طلبات التسجيل (${db.registrationRequests.length})`, 'موافقة أو رفض طلبات الطلاب'],
      ['programs', 'الكليات والبرامج والفرق', 'الكليتان ومواد كل فرقة'],
      ['assign', 'صلاحيات الدكاترة', 'منح مواد كل دكتور وسحبها'],
      ['users', 'الدكاترة والطلاب', 'الحسابات ومواد كل طالب'],
      ['import', 'استيراد حسابات Excel', 'إنشاء حسابات دفعة واحدة'],
      ['subjects', 'المواد', 'برنامج وفرقة كل مادة'],
      ['content', 'المحاضرات والكويزات', 'كل المحتوى وإدارته'],
    ]} />
    {tab === 'overview' && <>
      <div className="statRow">
        <Stat n={db.faculties.length} l="كلية" /><Stat n={db.programs.length} l="برنامج" /><Stat n={db.cohorts.length} l="فرقة" />
        <Stat n={doctors.length} l="دكتور" /><Stat n={students.length} l="طالب" /><Stat n={db.subjects.length} l="مادة" />
        <Stat n={db.registrationRequests.length} l="طلب تسجيل معلق" /><Stat n={db.lectures.length} l="محاضرة" /><Stat n={db.quizzes.length} l="كويز" /><Stat n={db.attempts.length} l="محاولة كويز" />
      </div>
      <h3>توزيع المواد على الدكاترة</h3>
      <div className="tableWrap"><table><thead><tr><th>المادة</th><th>الكلية</th><th>البرنامج</th><th>الفرقة</th><th>الدكتور المسؤول</th></tr></thead>
        <tbody>{db.subjects.map(s => <tr key={s.id}><td>{s.name} <small>({s.code})</small></td>
          <td>{facultyNameOf(db, programById.get(s.programId || '')) || '—'}</td><td>{s.program}</td>
          <td>{s.cohortId ? cohortNameOf(db, s.cohortId) : <span className="err">لسه بلا فرقة</span>}</td>
          <td>{(doctorsBySubject.get(s.id) || []).join('، ') || <span className="err">غير مُسندة</span>}</td></tr>)}</tbody></table></div>
    </>}
    {tab === 'requests' && <RegistrationRequestsAdmin db={db} actions={actions} say={say} />}
    {tab === 'programs' && <ProgramsAdmin db={db} actions={actions} say={say} />}
    {tab === 'assign' && <>
      <p className="muted">علّم على المادة لمنحها للدكتور، وشيل العلامة لسحبها. الدكتور لا يرى إلا مواده الممنوحة.</p>
      <div className="tableTools" style={{ gridTemplateColumns: '1fr' }}>
        <label>بحث في الصلاحيات<input value={assignSearch}
          onChange={e => setAssignSearch(e.target.value)}
          placeholder="باسم الدكتور أو بريده أو اسم المادة أو كودها" /></label>
      </div>
      {doctors.length === 0 && <p className="empty">لسه مفيش دكاترة — ضيفهم من تبويب «الدكاترة والطلاب» أو استوردهم من Excel.</p>}
      {doctors.length > 0 && assignDoctors.length === 0 &&
        <p className="empty">مفيش دكتور أو مادة مطابقة للبحث.</p>}
      {assignDoctors.slice(0, 20).map(doc => <article className="card" key={doc.id} style={{ marginBottom: 18 }}>
        <h3>{doc.name}</h3><p className="muted" dir="ltr">{doc.email}</p>
        <div className="checkGrid">{assignSubjects.slice(0, 100).map(s => <label key={s.id} className="check">
          <input type="checkbox" checked={doc.subjectIds.includes(s.id)}
            disabled={assignBusy.has(`${doc.id}:${s.id}`)}
            onChange={() => toggleAssign(doc, s.id)} />
          {s.name} <small>({subjectPlaceLabel(db, s)})</small></label>)}</div>
        {assignSubjects.length > 100 &&
          <p className="muted">المعاينة تعرض أول 100 مادة — ابحث باسم المادة أو كودها للوصول لباقي المواد.</p>}
      </article>)}
      {assignDoctors.length > 20 &&
        <p className="muted">المعاينة تعرض أول 20 دكتورًا من {assignDoctors.length} — ابحث بالاسم للوصول لباقي الدكاترة.</p>}
    </>}
    {tab === 'users' && <UsersAdmin db={db} actions={actions} say={say} toggleEnroll={toggleAssign} assignBusy={assignBusy} />}
    {/* الاستيراد يفضل مركّبًا بعد أول زيارة عشان تقرير كلمات السر
        المتولدة ما يضيعش بتنقل التبويبات */}
    {(tab === 'import' || importVisited) &&
      <div style={{ display: tab === 'import' ? undefined : 'none' }}>
        <BulkImport db={db} actions={actions} say={say} />
      </div>}
    {tab === 'subjects' && <SubjectsAdmin db={db} actions={actions} say={say} />}
    {tab === 'content' && <ContentAdmin db={db} actions={actions} say={say} />}
  </main>;
}

function ConfirmDelete({ title, counts, blockedHint, busy, onConfirm, onCancel }: {
  title: string; counts: [string, number][]; blockedHint: string; busy?: boolean;
  onConfirm: () => void; onCancel: () => void;
}) {
  const total = counts.reduce((a, [, n]) => a + n, 0);
  const blocked = total > 0;
  return <div className="confirmBox" role="alertdialog" aria-label={title}>
    <p><b>{title}</b></p>
    <ul className="linkCounts">
      {counts.map(([label, n]) => <li key={label}>{label}: <b>{n}</b></li>)}
    </ul>
    {blocked
      ? <p className="err">الحذف ممنوع دلوقتي عشان فيه روابط ({total}). {blockedHint}</p>
      : <p className="muted">مفيش أي روابط، والحذف نهائي ومش هيتراجع عنه.</p>}
    <div className="rowActions">
      <button type="button" className="mini danger" disabled={blocked || busy} onClick={onConfirm}>
        {busy ? 'جاري الحذف…' : blocked ? 'الحذف ممنوع لوجود روابط' : 'تأكيد الحذف النهائي'}</button>
      <button type="button" className="mini" disabled={busy} onClick={onCancel}>إلغاء</button>
    </div>
  </div>;
}

function FacultyEditCard({ faculty, actions, say }: { key?: string; faculty: Faculty; actions: Actions; say: (m: string) => void }) {
  const [form, setForm] = useState({
    name: faculty.name, description: faculty.description, sortOrder: String(faculty.sortOrder),
  });
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const name = cleanText(form.name, LIMITS.title);
    const description = cleanText(form.description, LIMITS.desc);
    const sortOrder = Number(form.sortOrder);
    if (!name || !Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 1000000) {
      say('اكتب اسم الكلية وترتيب عرض صحيح من صفر إلى مليون'); return;
    }
    setBusy(true);
    let ok = false;
    try { ok = await actions.updateFaculty(faculty.id, { name, description, sortOrder }); }
    catch (err: any) { say('تعذر الحفظ: ' + (err?.message || err)); }
    finally { setBusy(false); }
    if (ok) say(`اتعدلت ${name} — برامجها وتسجيل الطلاب هيظهروا بالاسم الجديد`);
  };
  return <form className="formCard" onSubmit={submit}>
    <h3>{faculty.name}</h3>
    <div className="formGrid">
      <label>اسم الكلية<input maxLength={LIMITS.title} value={form.name} disabled={busy}
        onChange={e => setForm({ ...form, name: e.target.value })} required /></label>
      <label>ترتيب العرض<input type="number" min={0} max={1000000} step={1} value={form.sortOrder} disabled={busy}
        onChange={e => setForm({ ...form, sortOrder: e.target.value })} required /></label>
      <label>وصف الكلية<textarea maxLength={LIMITS.desc} rows={2} value={form.description} disabled={busy}
        onChange={e => setForm({ ...form, description: e.target.value })} /></label>
    </div>
    <button className="btn" disabled={busy}>{busy ? 'جاري الحفظ…' : 'حفظ تعديل الكلية'}</button>
  </form>;
}

function ProgramsAdmin({ db, actions, say }: { db: DB; actions: Actions; say: (m: string) => void }) {
  const [programForm, setProgramForm] = useState({ id: '', name: '', facultyId: '', description: '', sortOrder: '0' });
  const [cohortForm, setCohortForm] = useState({ id: '', programId: '', name: '', cohortNumber: '', sortOrder: '0' });
  const [defaultsFacultyId, setDefaultsFacultyId] = useState('');
  const [defaultsProgramId, setDefaultsProgramId] = useState('');
  const [defaultsCohortId, setDefaultsCohortId] = useState('');
  const [confirm, setConfirm] = useState<{ kind: 'program' | 'cohort'; id: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // الأعداد تشمل الطلبات المرفوضة كمان: حساباتها لسه موجودة وبريدها
  // محجوز، فحذف البرنامج/الفرقة لازم يتحسب عليها (DB بتمنع أصلًا).
  // العدّادات تطابق حراس DB: أي حساب (طالب أو دكتور له program/cohort)
  // + الطلبات المعلقة والمرفوضة، ومواد الفرقة من subjects.cohort_id
  // ومرآة cohort_subjects معًا (المرآة الناقصة ما تخفيش مادة)
  const studentsOfProgram = (programId: string) =>
    db.users.filter(u => u.programId === programId).length
    + db.unapprovedDoctors.filter(u => u.programId === programId).length
    + db.registrationRequests.filter(r => r.programId === programId).length
    + db.rejectedRequests.filter(r => r.programId === programId).length;
  const studentsOfCohort = (cohortId: string) =>
    db.users.filter(u => u.cohortId === cohortId).length
    + db.unapprovedDoctors.filter(u => u.cohortId === cohortId).length
    + db.registrationRequests.filter(r => r.cohortId === cohortId).length
    + db.rejectedRequests.filter(r => r.cohortId === cohortId).length;
  const defaultsOfCohort = (cohortId: string) => new Set([
    ...db.subjects.filter(sub => sub.cohortId === cohortId).map(sub => sub.id),
    ...db.cohortSubjects.filter(cs => cs.cohortId === cohortId).map(cs => cs.subjectId),
  ]).size;
  const programCounts = (program: Program): [string, number][] => [
    ['فرق', db.cohorts.filter(c => c.programId === program.id).length],
    ['مواد', db.subjects.filter(s => s.programId === program.id).length],
    ['حسابات وطلبات تسجيل', studentsOfProgram(program.id)],
  ];
  const cohortCounts = (cohort: Cohort): [string, number][] => [
    ['طلاب وطلبات تسجيل', studentsOfCohort(cohort.id)],
    ['مواد فرقتها هي', defaultsOfCohort(cohort.id)],
  ];

  const submitProgram = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const name = cleanText(programForm.name, LIMITS.title);
    const faculty = db.faculties.find(f => f.id === programForm.facultyId);
    const description = cleanText(programForm.description, LIMITS.desc);
    const sortOrder = Number(programForm.sortOrder);
    if (!name || !Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 1000000) { say('اكتب اسم البرنامج وترتيب عرض صحيح من صفر إلى مليون'); return; }
    if (!faculty) { say('اختر كلية البرنامج — المنصة فيها كليتان بس'); return; }
    if (db.programs.some(p => p.id !== programForm.id && normalizeText(p.name) === normalizeText(name))) {
      say('فيه برنامج بنفس الاسم بالفعل'); return;
    }
    setBusy(true);
    const input = { name, facultyId: faculty.id, description, sortOrder };
    let ok = false;
    try { ok = programForm.id ? await actions.updateProgram(programForm.id, input) : await actions.addProgram(input); }
    catch (e: any) { say('تعذر الحفظ: ' + (e?.message || e)); }
    finally { setBusy(false); }
    if (ok) {
      say(programForm.id ? `اتعدل برنامج ${name}` : `اتضاف برنامج ${name} — ضيف فرقه من تحت`);
      setProgramForm({ id: '', name: '', facultyId: '', description: '', sortOrder: '0' });
    }
  };

  const submitCohort = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const name = cleanText(cohortForm.name, LIMITS.name);
    const cohortNumber = cohortForm.cohortNumber.trim() === '' ? undefined : Number(cohortForm.cohortNumber);
    const sortOrder = Number(cohortForm.sortOrder);
    if (!cohortForm.programId || !db.programs.some(p => p.id === cohortForm.programId)) { say('اختر برنامج الفرقة'); return; }
    if (!name || !Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 1000000 || (cohortNumber !== undefined && (!Number.isInteger(cohortNumber) || cohortNumber < 1 || cohortNumber > 50))) {
      say('اكتب اسم الفرقة، ورقمها لو موجود لازم يكون من 1 إلى 50، وترتيب عرض من صفر إلى مليون'); return;
    }
    const siblings = db.cohorts.filter(c => c.programId === cohortForm.programId && c.id !== cohortForm.id);
    if (siblings.some(c => normalizeText(c.name) === normalizeText(name))) { say('فيه فرقة بنفس الاسم في البرنامج ده'); return; }
    if (cohortNumber !== undefined && siblings.some(c => c.cohortNumber === cohortNumber)) { say('فيه فرقة بنفس الرقم في البرنامج ده'); return; }
    setBusy(true);
    const input = { programId: cohortForm.programId, name, cohortNumber, sortOrder };
    let ok = false;
    try { ok = cohortForm.id ? await actions.updateCohort(cohortForm.id, input) : await actions.addCohort(input); }
    catch (e: any) { say('تعذر الحفظ: ' + (e?.message || e)); }
    finally { setBusy(false); }
    if (ok) {
      say(cohortForm.id ? `اتعدلت ${displayCohortName(name, cohortNumber)}` : `اتضافت ${displayCohortName(name, cohortNumber)}`);
      setCohortForm({ id: '', programId: '', name: '', cohortNumber: '', sortOrder: '0' });
    }
  };

  const removeProgram = async (program: Program) => {
    if (busy) return;
    setBusy(true);
    let ok = false;
    try { ok = await actions.deleteProgram(program.id); }
    catch (e: any) { say('تعذر الحذف: ' + (e?.message || e)); }
    finally { setBusy(false); }
    if (ok) { setConfirm(prev => prev?.id === program.id ? null : prev); say(`اتحذف برنامج ${program.name}`); }
  };
  const removeCohort = async (cohort: Cohort) => {
    if (busy) return;
    setBusy(true);
    let ok = false;
    try { ok = await actions.deleteCohort(cohort.id); }
    catch (e: any) { say('تعذر الحذف: ' + (e?.message || e)); }
    finally { setBusy(false); }
    if (ok) {
      setConfirm(prev => prev?.id === cohort.id ? null : prev);
      if (defaultsCohortId === cohort.id) setDefaultsCohortId('');
      say(`اتحذفت ${displayCohortName(cohort.name, cohort.cohortNumber)}`);
    }
  };

  const defaultsPrograms = programsOfFaculty(db.programs, defaultsFacultyId);
  const defaultsProgram = defaultsPrograms.find(p => p.id === defaultsProgramId);
  const defaultsCohorts = cohortsOf(db.cohorts, defaultsProgramId);
  const defaultsCohort = defaultsCohorts.find(c => c.id === defaultsCohortId);
  const defaultsSubjects = db.subjects
    .filter(s => s.programId === defaultsProgramId)
    .sort((a, b) =>
      (db.cohorts.find(c => c.id === a.cohortId)?.sortOrder ?? 999)
        - (db.cohorts.find(c => c.id === b.cohortId)?.sortOrder ?? 999)
      || a.code.localeCompare(b.code, 'en', { numeric: true }));
  const defaultsIds = defaultsCohort
    ? db.subjects.filter(s => s.cohortId === defaultsCohort.id).map(s => s.id) : [];
  const [defaultsBusy, setDefaultsBusy] = useState<Set<string>>(new Set());
  const toggleDefault = async (subjectId: string) => {
    if (!defaultsCohort || !defaultsProgram || defaultsBusy.has(subjectId)) return;
    const cohortId = defaultsCohort.id;
    setDefaultsBusy(prev => new Set(prev).add(subjectId));
    try {
      if (await actions.toggleCohortSubject(cohortId, subjectId, defaultsIds.includes(subjectId)))
        say(`اتحدثت مواد ${displayCohortName(defaultsCohort.name, defaultsCohort.cohortNumber)} — ${defaultsProgram.name}`);
    } finally {
      setDefaultsBusy(prev => { const next = new Set(prev); next.delete(subjectId); return next; });
    }
  };

  return <>
    <p className="muted">الكليتان ثابتتان: عدّل اسميهما ووصفيهما من هنا، ومفيش إضافة كلية ثالثة ولا حذف أي كلية. البرامج والفرق ديناميكية بالكامل: ضيف أو عدّل أو احذف، وكل برنامج تابع لكلية من الكليتين، وكل التغييرات تنعكس على الرئيسية وتسجيل الطلاب (كلية ← برنامج ← فرقة) والاستيراد. الحذف ممنوع لو فيه روابط، وهيظهر لك عدد كل رابط قبل أي حذف.</p>

    <h3>الكليتان ({db.faculties.length})</h3>
    {db.faculties.length === 0
      ? <p className="empty">الكليتان لسه ما اتسجلوش — شغّل supabase/migration-faculties.sql في Supabase الأول.</p>
      : <div className="grid2">{sortFaculties(db.faculties).map(faculty =>
          <FacultyEditCard key={`${faculty.id}-${faculty.name}-${faculty.description}-${faculty.sortOrder}`}
            faculty={faculty} actions={actions} say={say} />)}</div>}

    <form className="formCard" onSubmit={submitProgram}>
      <h3>{programForm.id ? 'تعديل برنامج' : 'إضافة برنامج'}</h3>
      <div className="formGrid">
        <label>اسم البرنامج<input maxLength={LIMITS.title} value={programForm.name} disabled={busy}
          onChange={e => setProgramForm({ ...programForm, name: e.target.value })} required /></label>
        <label>الكلية<select value={programForm.facultyId} disabled={busy} required
          onChange={e => setProgramForm({ ...programForm, facultyId: e.target.value })}>
          <option value="">اختر كلية البرنامج</option>
          {sortFaculties(db.faculties).map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select></label>
        <label>وصف البرنامج<textarea maxLength={LIMITS.desc} rows={2} value={programForm.description} disabled={busy}
          onChange={e => setProgramForm({ ...programForm, description: e.target.value })} /></label>
        <label>ترتيب العرض<input type="number" min={0} max={1000000} step={1} value={programForm.sortOrder} disabled={busy}
          onChange={e => setProgramForm({ ...programForm, sortOrder: e.target.value })} required /></label>
      </div>
      {db.faculties.length === 0 && <p className="err">الكليتان لسه ما اتسجلوش — شغّل supabase/migration-faculties.sql في Supabase الأول.</p>}
      <div className="rowActions">
        <button className="btn" disabled={busy || db.faculties.length === 0}>{busy ? 'جاري الحفظ…' : programForm.id ? 'حفظ تعديل البرنامج' : 'إضافة البرنامج'}</button>
        {programForm.id && <button type="button" className="mini" disabled={busy}
          onClick={() => setProgramForm({ id: '', name: '', facultyId: '', description: '', sortOrder: '0' })}>إلغاء التعديل</button>}
      </div>
    </form>

    <h3>البرامج ({db.programs.length})</h3>
    {db.programs.length === 0
      ? <p className="empty">لسه مفيش برامج — ضيف أول برنامج من فوق.</p>
      : <div className="tableWrap"><table>
          <thead><tr><th>البرنامج</th><th>الكلية</th><th>الوصف</th><th>الترتيب</th><th>فرق</th><th>مواد</th><th>طلاب وطلبات</th><th>إجراءات</th></tr></thead>
          <tbody>{sortPrograms(db.programs).map(program => <React.Fragment key={program.id}>
            <tr><td><b>{program.name}</b></td><td>{facultyNameOf(db, program) || '—'}</td><td>{program.description || '—'}</td>
              <td>{program.sortOrder}</td>
              <td>{db.cohorts.filter(c => c.programId === program.id).length}</td>
              <td>{db.subjects.filter(s => s.programId === program.id).length}</td>
              <td>{studentsOfProgram(program.id)}</td>
              <td><div className="rowActions">
                <button className="mini" onClick={() => { setProgramForm({ id: program.id, name: program.name, facultyId: program.facultyId || '', description: program.description, sortOrder: String(program.sortOrder) }); setConfirm(null); }}>تعديل</button>
                <button className="mini danger" onClick={() => setConfirm({ kind: 'program', id: program.id })}>حذف</button>
              </div></td></tr>
            {confirm?.kind === 'program' && confirm.id === program.id &&
              <tr className="expandedRow"><td colSpan={8}>
                <ConfirmDelete title={`حذف برنامج «${program.name}»؟`} counts={programCounts(program)}
                  blockedHint="انقل أو احذف فرقه ومواده وطلابه الأول، وبعدين احذفه."
                  busy={busy} onConfirm={() => removeProgram(program)} onCancel={() => setConfirm(null)} />
              </td></tr>}
          </React.Fragment>)}</tbody></table></div>}

    <form className="formCard" onSubmit={submitCohort}>
      <h3>{cohortForm.id ? 'تعديل فرقة' : 'إضافة فرقة'}</h3>
      <div className="formGrid">
        <label>البرنامج<select value={cohortForm.programId} disabled={busy}
          onChange={e => setCohortForm({ ...cohortForm, programId: e.target.value })} required>
          <option value="">اختر البرنامج</option>
          {sortPrograms(db.programs).map(p => <option key={p.id} value={p.id}>{p.name} — {facultyNameOf(db, p)}</option>)}
        </select></label>
        <label>اسم الفرقة<input maxLength={LIMITS.name} value={cohortForm.name} disabled={busy}
          onChange={e => setCohortForm({ ...cohortForm, name: e.target.value })} required
          placeholder="الأولى أو اسم مخصص" /></label>
        <label>رقم الفرقة (اختياري)<input type="number" min={1} max={50} step={1} value={cohortForm.cohortNumber} disabled={busy}
          onChange={e => setCohortForm({ ...cohortForm, cohortNumber: e.target.value })}
          placeholder="سيبه فاضي لو الفرقة ملهاش رقم" /></label>
        <label>ترتيب العرض<input type="number" min={0} max={1000000} step={1} value={cohortForm.sortOrder} disabled={busy}
          onChange={e => setCohortForm({ ...cohortForm, sortOrder: e.target.value })} required /></label>
      </div>
      <div className="rowActions">
        <button className="btn" disabled={busy || db.programs.length === 0}>{busy ? 'جاري الحفظ…' : cohortForm.id ? 'حفظ تعديل الفرقة' : 'إضافة الفرقة'}</button>
        {cohortForm.id && <button type="button" className="mini" disabled={busy}
          onClick={() => setCohortForm({ id: '', programId: '', name: '', cohortNumber: '', sortOrder: '0' })}>إلغاء التعديل</button>}
      </div>
      {db.programs.length === 0 && <p className="muted">ضيف برنامج الأول عشان تقدر تضيف فرقه.</p>}
    </form>

    <h3>الفرق ({db.cohorts.length})</h3>
    {db.cohorts.length === 0
      ? <p className="empty">لسه مفيش فرق — ضيف فرق كل برنامج من فوق.</p>
      : <div className="tableWrap"><table>
          <thead><tr><th>الفرقة</th><th>البرنامج</th><th>الرقم</th><th>الترتيب</th><th>طلاب وطلبات</th><th>مواد افتراضية</th><th>إجراءات</th></tr></thead>
          <tbody>{sortPrograms(db.programs).flatMap(program => cohortsOf(db.cohorts, program.id).map(cohort =>
            <React.Fragment key={cohort.id}>
              <tr><td><b>{displayCohortName(cohort.name, cohort.cohortNumber)}</b></td><td>{program.name}</td>
                <td>{cohort.cohortNumber ?? '—'}</td><td>{cohort.sortOrder}</td>
                <td>{studentsOfCohort(cohort.id)}</td><td>{defaultsOfCohort(cohort.id)}</td>
                <td><div className="rowActions">
                  <button className="mini" onClick={() => { setCohortForm({ id: cohort.id, programId: cohort.programId, name: cohort.name, cohortNumber: cohort.cohortNumber != null ? String(cohort.cohortNumber) : '', sortOrder: String(cohort.sortOrder) }); setConfirm(null); }}>تعديل</button>
                  <button className="mini danger" onClick={() => setConfirm({ kind: 'cohort', id: cohort.id })}>حذف</button>
                </div></td></tr>
              {confirm?.kind === 'cohort' && confirm.id === cohort.id &&
                <tr className="expandedRow"><td colSpan={7}>
                  <ConfirmDelete title={`حذف ${displayCohortName(cohort.name, cohort.cohortNumber)} من برنامج «${program.name}»؟`}
                    counts={cohortCounts(cohort)}
                    blockedHint="انقل حساباتها لفرقة تانية، وانقل موادها لفرقة تانية من تبويب «المواد» أو احذف المواد نفسها الأول."
                    busy={busy} onConfirm={() => removeCohort(cohort)} onCancel={() => setConfirm(null)} />
                </td></tr>}
            </React.Fragment>))}</tbody></table></div>}

    <h3>مواد كل فرقة الافتراضية</h3>
    <p className="muted">اختر الكلية وبعدين البرنامج وبعدين فرقة من فرقه وعلّم على موادها. كل مادة لفرقة واحدة فقط: المادة المربوطة بفرقة تانية ظاهرة معلّمة بفرقتها ومقفولة هنا (انقلها من تبويب «المواد» لو عايز تغيّر فرقتها)، والمادة القديمة اللي لسه بلا فرقة علّم عليها فتبقى مادة الفرقة دي، لكن مادة الفرقة نفسها ما ينفعش تشيل علامتها وتبقى بلا فرقة — كل مادة لازم لها فرقة، فنقلها لفرقة تانية من تبويب «المواد» أو احذف المادة نفسها. دي المواد اللي بتظهر معلّمة للطالب الجديد عند التسجيل ويقدر يزود أو يشيل منها قبل إرسال طلبه، وأي تعديل هنا ينعكس على طلاب الفرقة (ما عدا مادة طالب استبعدها).</p>
    <div className="formGrid" style={{ marginBottom: 18 }}>
      <label>الكلية<select value={defaultsFacultyId}
        onChange={e => { setDefaultsFacultyId(e.target.value); setDefaultsProgramId(''); setDefaultsCohortId(''); }}>
        <option value="">اختر الكلية</option>
        {sortFaculties(db.faculties).map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
      </select></label>
      <label>البرنامج<select value={defaultsProgramId} disabled={!defaultsFacultyId || defaultsPrograms.length === 0}
        onChange={e => { setDefaultsProgramId(e.target.value); setDefaultsCohortId(''); }}>
        <option value="">{!defaultsFacultyId ? 'اختر الكلية الأول' : defaultsPrograms.length ? 'اختر البرنامج' : 'لا توجد برامج لهذه الكلية'}</option>
        {defaultsPrograms.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select></label>
      <label>الفرقة<select value={defaultsCohortId} disabled={!defaultsProgramId || defaultsCohorts.length === 0}
        onChange={e => setDefaultsCohortId(e.target.value)}>
        <option value="">{!defaultsProgramId ? 'اختر البرنامج الأول' : defaultsCohorts.length ? 'اختر الفرقة' : 'لا توجد فرق لهذا البرنامج'}</option>
        {defaultsCohorts.map(c => <option key={c.id} value={c.id}>{displayCohortName(c.name, c.cohortNumber)}</option>)}
      </select></label>
    </div>
    {!defaultsFacultyId
      ? <p className="empty">اختر كلية وبرنامج وفرقة عشان تحدد موادها الافتراضية.</p>
      : !defaultsProgram
        ? <p className="empty">اختر برنامج من برامج الكلية دي.</p>
        : defaultsCohorts.length === 0
          ? <p className="empty">البرنامج ده لسه مفيهوش فرق — ضيف فرقة له من فوق الأول.</p>
          : !defaultsCohort
            ? <p className="empty">اختر فرقة من فرق «{defaultsProgram.name}».</p>
            : <article className="card">
                <h3>{displayCohortName(defaultsCohort.name, defaultsCohort.cohortNumber)} — {defaultsProgram.name}</h3>
                <p className="muted">{defaultsIds.length} مادة محددة للفرقة · {studentsOfCohort(defaultsCohort.id)} طالب وطلب مسجل فيها</p>
                {defaultsSubjects.length === 0
                  ? <p className="empty">لسه مفيش مواد للبرنامج ده — ضيفها من تبويب «المواد» الأول.</p>
                  : <div className="checkGrid">{defaultsSubjects.map(subject => {
                      const own = subject.cohortId === defaultsCohort.id;
                      const other = !!subject.cohortId && !own;
                      return <label key={subject.id} className="check">
                        <input type="checkbox" checked={own}
                          disabled={other || defaultsBusy.has(subject.id)}
                          onChange={() => toggleDefault(subject.id)} />
                        <span>{subject.name} <small>({subject.code} · {subject.level})</small>
                          <span className="subjectBadge">{own
                            ? 'مادة هذه الفرقة'
                            : other
                              ? `مادة ${cohortNameOf(db, subject.cohortId)} — مقفولة هنا`
                              : 'لسه بلا فرقة — علّم لتحديدها هنا'}</span></span>
                      </label>;
                    })}</div>}
              </article>}

    <h3 style={{ marginTop: 24 }}>ملخص الفرق وموادها</h3>
    {db.cohorts.length === 0
      ? <p className="empty">مفيش فرق لعرض ملخصها.</p>
      : <div className="tableWrap"><table>
          <thead><tr><th>الكلية</th><th>البرنامج</th><th>الفرقة</th><th>مواد افتراضية</th><th>طلاب وطلبات</th></tr></thead>
          <tbody>{sortPrograms(db.programs).flatMap(program => cohortsOf(db.cohorts, program.id).map(cohort =>
            <tr key={cohort.id}><td>{facultyNameOf(db, program) || '—'}</td><td>{program.name}</td><td>{displayCohortName(cohort.name, cohort.cohortNumber)}</td>
              <td>{defaultsOfCohort(cohort.id)} مادة</td><td>{studentsOfCohort(cohort.id)}</td></tr>))}</tbody></table></div>}
  </>;
}

function RegistrationRequestsAdmin({ db, actions, say }: { db: DB; actions: Actions; say: (m: string) => void }) {
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const run = async (req: RegistrationRequest, fn: () => Promise<boolean>, doneMsg: string) => {
    if (busyIds.has(req.id)) return;
    setBusyIds(prev => new Set(prev).add(req.id));
    try { if (await fn()) say(doneMsg); }
    finally {
      setBusyIds(prev => { const next = new Set(prev); next.delete(req.id); return next; });
    }
  };
  const approve = (req: RegistrationRequest) => run(req, () => actions.approveRequest(req), `اتوافق على طلب ${req.name} واتفعّل حسابه`);
  const reject = (req: RegistrationRequest) => run(req, () => actions.rejectRequest(req), `اترفض طلب ${req.name} — هيفضل ظاهر تحت في المرفوضة لإعادة النظر`);
  const restore = (req: RegistrationRequest) => run(req, () => actions.restoreRequest(req), `رجع طلب ${req.name} للمعلقة لإعادة النظر`);
  // حذف الطلب نهائيًا (معلق أو مرفوض) عبر admin_delete_user: بيحذف
  // حساب الدخول نفسه فيتحرر البريد لإعادة التسجيل.
  const remove = async (req: RegistrationRequest) => {
    if (busyIds.has(req.id)) return;
    setBusyIds(prev => new Set(prev).add(req.id));
    try {
      if (await actions.deleteUser(req.id)) {
        // اقفل تأكيد الطلب ده بس، مش تأكيد طلب تاني مفتوح
        setConfirmDeleteId(prev => prev === req.id ? null : prev);
        say(`اتحذف طلب ${req.name} وحساب دخوله — البريد بقى متاحًا للتسجيل من جديد`);
      }
    } finally {
      setBusyIds(prev => { const next = new Set(prev); next.delete(req.id); return next; });
    }
  };
  const requestRow = (r: RegistrationRequest, rejected: boolean) => {
        const defaults = db.cohortSubjects.filter(cs => r.cohortId ? cs.cohortId === r.cohortId : (!cs.cohortId && cs.program === r.program && cs.cohort === r.cohort)).map(cs => cs.subjectId);
        const chosen = r.subjectIds.length ? r.subjectIds : defaults;
        const nameOf = (id: string) => db.subjects.find(s => s.id === id)?.name;
        const added = chosen.filter(id => !defaults.includes(id)).map(nameOf).filter(Boolean);
        const removed = defaults.filter(id => !chosen.includes(id)).map(nameOf).filter(Boolean);
        const chosenExisting = chosen.filter(id => nameOf(id));
        const missingChosen = chosen.length - chosenExisting.length;
        const approveBlocked = !r.programId || !r.cohortId
          || chosenExisting.length === 0;
        return <React.Fragment key={r.id}><tr>
        <td><b>{r.name}</b></td><td dir="ltr">{r.email}</td>
        <td>{facultyNameOf(db, db.programs.find(p => p.id === r.programId)) || 'كلية غير محددة'} · {r.program || 'غير محدد'} · {r.cohortName || cohortLabel(r.cohort)}</td>
        <td>{chosenExisting.map(nameOf).filter(Boolean).join('، ') || 'لا مواد صالحة للموافقة'}
          {added.length > 0 && <><br /><small>زود على الافتراضية: {added.join('، ')}</small></>}
          {removed.length > 0 && <><br /><small>شال من الافتراضية: {removed.join('، ')}</small></>}
          {!r.subjectIds.length && defaults.length > 0 && <><br /><small>(طلب قبل اختيار المواد — هياخد افتراضية فرقته)</small></>}
          {missingChosen > 0 && <><br /><small className="err">⚠️ {missingChosen} مادة مختارة اتحذفت أو اتنقلت من برنامجه</small></>}
          {(!r.programId || !r.cohortId) &&
            <><br /><small className="err">⚠️ الطلب ناقص {!r.programId ? 'البرنامج' : 'الفرقة'} — الموافقة مقفولة والنظام مش هيخمّن؛ ارفضه أو احذفه وخلي الطالب يسجل من جديد</small></>}
          {r.programId && r.cohortId && chosenExisting.length === 0 &&
            <><br /><small className="err">⚠️ الموافقة هتفعّله بصفر مواد فهي مقفولة — حدد مواد فرقته الأول أو ارفض الطلب</small></>}</td>
        <td>{r.createdAt || '—'}</td>
        <td><div className="reqActions">
          <button className="btn small" disabled={busyIds.has(r.id) || approveBlocked}
            title={approveBlocked ? 'الطلب ناقص برنامج/فرقة/مواد صالحة — راجع التحذير جنب مواده' : undefined}
            onClick={() => approve(r)}>{rejected ? 'قبول بعد إعادة النظر' : 'موافقة وتفعيل الحساب'}</button>
          {rejected
            ? <button className="mini" disabled={busyIds.has(r.id)} onClick={() => restore(r)}>إرجاع للمعلقة</button>
            : <button className="mini danger" disabled={busyIds.has(r.id)} onClick={() => reject(r)}>رفض</button>}
          <button className="mini danger" disabled={busyIds.has(r.id)} onClick={() => setConfirmDeleteId(r.id)}>حذف الطلب</button>
        </div></td></tr>
        {confirmDeleteId === r.id &&
          <tr className="expandedRow"><td colSpan={6}>
            <div className="confirmBox" role="alertdialog" aria-label={`حذف طلب ${r.name}`}>
              <p><b>حذف طلب «{r.name}» ({rejected ? 'المرفوض' : 'المعلق'}) نهائيًا؟</b></p>
              <p className="err">هيتحذف الطلب وحساب دخوله نفسه (<span dir="ltr">{r.email}</span>)، والبريد هيبقى متاحًا للتسجيل من جديد. الحذف نهائي ومش هيتراجع عنه.</p>
              <div className="rowActions">
                <button className="mini danger" disabled={busyIds.has(r.id)} onClick={() => remove(r)}>
                  {busyIds.has(r.id) ? 'جاري الحذف…' : 'تأكيد حذف الطلب وحساب الدخول'}</button>
                <button className="mini" disabled={busyIds.has(r.id)} onClick={() => setConfirmDeleteId(null)}>إلغاء</button>
              </div>
            </div>
          </td></tr>}
        </React.Fragment>;
  };
  const head = <thead><tr><th>الطالب</th><th>البريد</th><th>الكلية والبرنامج والفرقة</th><th>المواد النهائية اللي اختارها</th><th>تاريخ الطلب</th><th>القرار</th></tr></thead>;
  return <>
    <h3>طلبات معلقة ({db.registrationRequests.length})</h3>
    {!db.registrationRequests.length
      ? <p className="empty">مفيش طلبات تسجيل معلقة. لما طالب يعمل حساب بنفسه هيظهر طلبه هنا للموافقة أو الرفض.</p>
      : <>
    <p className="muted">الطالب مش بيقدر يدخل غير بعد موافقتك، والموافقة بتفعّل حسابه وتصبح المواد النهائية اللي اختارها هي مواده الفعلية بالضبط.</p>
    <div className="tableWrap"><table>{head}
      <tbody>{db.registrationRequests.map(r => requestRow(r, false))}</tbody></table></div>
    </>}
    <h3>طلبات مرفوضة ({db.rejectedRequests.length})</h3>
    {!db.rejectedRequests.length
      ? <p className="empty">مفيش طلبات مرفوضة.</p>
      : <>
    <p className="muted">المرفوضة ما بتختفيش: تقدر تقبلها بعد إعادة النظر أو ترجعها للمعلقة، أو تحذف الطلب نهائيًا فيتحرر بريده. نفس زر الحذف موجود للمعلقة.</p>
    <div className="tableWrap"><table>{head}
      <tbody>{db.rejectedRequests.map(r => requestRow(r, true))}</tbody></table></div>
    </>}
  </>;
}

function generatePassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  return 'TTU-' + [...bytes].map(b => alphabet[b % alphabet.length]).join('');
}
function downloadFile(name: string, blob: Blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  // اسم فريد بوقت التنزيل عشان تقرير جديد ما يلخبطش مع تقرير قديم
  const dot = name.lastIndexOf('.');
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  a.download = dot > 0 ? `${name.slice(0, dot)}-${stamp}${name.slice(dot)}` : `${name}-${stamp}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

// قارئ CSV بسيط وآمن (بديل مكتبة xlsx ذات الثغرات): يدعم الاقتباس
// والفواصل داخل الحقول وBOM وCRLF.
function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, '');
  // فاصلة منقوطة شائعة في Excel العربي/الأوروبي: نكشفها من أول سطر
  const firstLine = src.split(/\r?\n/, 1)[0] || '';
  const semis = (firstLine.match(/;/g) || []).length;
  const commas = (firstLine.match(/,/g) || []).length;
  const delimiter = semis > commas ? ';' : ',';
  const rows: string[][] = []; let row: string[] = []; let cell = ''; let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === delimiter) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); cell = ''; rows.push(row); row = [];
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  // الصفوف الفاضية تفضل مكانها عشان أرقام الصفوف في الأخطاء ما تنزاحش
  while (rows.length && !rows[rows.length - 1].some(c => c.trim() !== '')) rows.pop();
  return rows;
}

// قراءة CSV بترميزه الحقيقي: UTF-16 (Excel بيصدّره كده أحيانًا) أو UTF-8
async function readCsvFile(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xFF && bytes[1] === 0xFE)
    return new TextDecoder('utf-16le').decode(buffer);
  if (bytes[0] === 0xFE && bytes[1] === 0xFF)
    return new TextDecoder('utf-16be').decode(buffer);
  // UTF-16 من غير BOM: أصفار كتير في المواضع الفردية/الزوجية
  const sample = bytes.slice(0, 200);
  const oddZeros = sample.filter((b, i) => i % 2 === 1 && b === 0).length;
  const evenZeros = sample.filter((b, i) => i % 2 === 0 && b === 0).length;
  if (oddZeros > sample.length / 4) return new TextDecoder('utf-16le').decode(buffer);
  if (evenZeros > sample.length / 4) return new TextDecoder('utf-16be').decode(buffer);
  return new TextDecoder('utf-8').decode(buffer);
}

function BulkImport({ db, actions, say }: { db: DB; actions: Actions; say: (m: string) => void }) {
  const [valid, setValid] = useState<ImportRow[]>([]);
  const [errors, setErrors] = useState<ImportError[]>([]);
  const [fileName, setFileName] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [sheetWarning, setSheetWarning] = useState('');
  const [done, setDone] = useState<ImportRow[] | null>(null);
  const [partial, setPartial] = useState<(ImportRow & { note: string })[]>([]);
  const [uncertain, setUncertain] = useState<(ImportRow & { note: string })[]>([]);

  const [templateBusy, setTemplateBusy] = useState(false);
  const downloadTemplate = async () => {
    if (templateBusy) return;
    setTemplateBusy(true);
    try {
    const { default: writeExcelFile } = await import('write-excel-file/browser');
    const exampleProgram = sortPrograms(db.programs)[0];
    const exampleCohort = exampleProgram ? cohortsOf(db.cohorts, exampleProgram.id)[0] : undefined;
    const exampleSubject = exampleProgram ? db.subjects.find(s => s.programId === exampleProgram.id) : undefined;
    const doctorCodes = db.subjects.slice(0, 2).map(s => s.code).join(', ');
    const rows = [
      ['الاسم', 'الإيميل', 'الدور', 'البرنامج', 'الفرقة', 'كلمة السر', 'المواد'],
      ['د. مثال للدكتور', 'doctor.example@ttu.edu.eg', 'دكتور', '', '', '', doctorCodes],
      ['مثال للطالب', 'student.example@ttu.edu.eg', 'طالب', exampleProgram?.name || 'اسم البرنامج كما في المنصة',
        exampleCohort ? displayCohortName(exampleCohort.name, exampleCohort.cohortNumber) : 'الأولى', '', exampleSubject?.code || ''],
    ];
    const blob = await writeExcelFile(
      rows.map(r => r.map(value => ({ value }))),
      { columns: [{ width: 28 }, { width: 38 }, { width: 14 }, { width: 34 }, { width: 16 }, { width: 18 }, { width: 30 }] },
    ).toBlob();
    downloadFile('قالب-حسابات-TTU.xlsx', blob);
    } catch (e: any) {
      say('تعذر تجهيز قالب Excel: ' + (e?.message || e));
    } finally { setTemplateBusy(false); }
  };

  // تحذير قبل قفل التاب/الصفحة لو فيه تقرير كلمات سر متولدة لسه ما اتنزّلش
  useEffect(() => {
    const hasReport = !!(done?.length || partial.length || uncertain.length);
    if (!hasReport) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [done, partial, uncertain]);

  const parseFile = async (file: File) => {
    setDone(null); setPartial([]); setUncertain([]); setValid([]); setErrors([]); setSheetWarning(''); setFileName(file.name);
    if (!/\.(xlsx|csv)$/i.test(file.name)) { say('الملف لازم يكون Excel بصيغة xlsx أو CSV'); return; }
    if (file.size > 2 * 1024 * 1024) { say('حجم الملف أكبر من 2 ميجا'); return; }
    setBusy(true);
    try {
      const raw: unknown[][] = /\.csv$/i.test(file.name)
        ? parseCsv(await readCsvFile(file))
        : await (async () => {
            const { default: readXlsxFile } = await import('read-excel-file/browser');
            const sheets = await readXlsxFile(file);
            if (sheets.length > 1) {
              setSheetWarning(`الملف فيه ${sheets.length} ورقة (${sheets.map(sh => sh.sheet).join('، ')}) — هنقرأ أول ورقة بس «${sheets[0].sheet}» وباقي الورق هيتجاهل. لو الحسابات في ورقة تانية انقلها للأولى.`);
            }
            return (sheets[0]?.data || []) as unknown[][];
          })();
      const dataRows = raw.slice(1).filter(cells =>
        cells.some(c => String(c ?? '').trim() !== ''));
      if (raw.length < 2 || dataRows.length === 0) { say('الشيت فاضي أو مفيهوش صفوف بيانات'); return; }
      if (dataRows.length > 1000) { say('الحد الأقصى 1000 حساب في المرة الواحدة'); return; }
      const norm = (v: unknown) => normalizeText(v).replace(/[\s_-]+/g, '');
      const aliases: Record<string, string[]> = {
        name: ['الاسم', 'الاسمبالكامل', 'اسمطالب', 'اسمالطالب', 'اسمالدكتور', 'name', 'fullname', 'studentname'],
        email: ['الإيميل', 'الايميل', 'البريد', 'البريدالجامعي', 'البريدالإلكتروني', 'البريدالالكتروني', 'email', 'mail', 'emailaddress'],
        role: ['الدور', 'الصفة', 'role', 'type', 'النوع'],
        program: ['البرنامج', 'البرنامجالدراسي', 'التخصص', 'القسم', 'program', 'programname', 'department'],
        cohort: ['الفرقة', 'الفرقه', 'الفرقةالدراسية', 'المستوى', 'الصف', 'cohort', 'year', 'السنة', 'السنه', 'level'],
        password: ['كلمةالسر', 'كلمهالسر', 'كلمةالمرور', 'كلمهالمرور', 'password', 'pass'],
        subjects: ['المواد', 'المقررات', 'أكوادالمواد', 'اكوادالمواد', 'أكوادالمقررات', 'اكوادالمقررات', 'subjects', 'codes', 'subjectcodes', 'courses'],
      };
      const header = (raw[0] || []).map(norm);
      const col: Record<string, number> = {};
      for (const [key, names] of Object.entries(aliases)) col[key] = header.findIndex(h => names.map(norm).includes(h));
      if (col.name < 0 || col.email < 0 || col.role < 0) { say('الشيت لازم يحتوي أعمدة: الاسم، الإيميل، الدور'); return; }
      const existing = new Set([
        ...db.users.map(u => u.email.toLowerCase()),
        ...db.registrationRequests.map(r => r.email.toLowerCase()),
        ...db.rejectedRequests.map(r => r.email.toLowerCase()),
      ]);
      const seen = new Set<string>();
      const byCode = new Map<string, Subject>(db.subjects.map(s => [s.code.toUpperCase(), s]));
      const ordinalOf: Record<string, number> = {};
      ORDINALS.forEach((word, i) => { ordinalOf[normalizeText(word)] = i + 1; });
      ['الأول', 'الثاني', 'الثالث', 'الرابع', 'الخامس', 'السادس', 'السابع', 'الثامن', 'التاسع', 'العاشر']
        .forEach((word, i) => { ordinalOf[normalizeText(word)] = i + 1; });
      // صيغ من غير «ال» ومختصرة: أولى/تانية/تالتة/رابعة...
      [['أولى', 1], ['اولى', 1], ['تانية', 2], ['ثانية', 2], ['تالتة', 3],
       ['ثالثة', 3], ['رابعة', 4], ['خامسة', 5], ['سادسة', 6], ['سابعة', 7],
       ['تامنة', 8], ['ثامنة', 8], ['تاسعة', 9], ['عاشرة', 10]]
        .forEach(([word, n]) => { ordinalOf[normalizeText(word as string)] = n as number; });
      // مطابقة فرقة داخل برنامج: الاسم الدقيق، «الفرقة»+الاسم، ترتيبي (الأولى/الفرقة الأولى)، أو رقم (1/١)
      const matchCohort = (program: Program, rawValue: string): { cohort?: Cohort; error?: string } => {
        const candidates = cohortsOf(db.cohorts, program.id);
        if (!candidates.length) return { error: `برنامج «${program.name}» مفيهوش أي فرق مسجلة — ضيف فرقه من تبويب «الكليات والبرامج والفرق» الأول` };
        const value = normalizeText(rawValue);
        if (!value) {
          return candidates.length === 1
            ? { cohort: candidates[0] }
            : { error: `حدد فرقة الطالب في عمود «الفرقة» (فرق ${program.name}: ${candidates.map(c => displayCohortName(c.name, c.cohortNumber)).join('، ')})` };
        }
        const stripped = value
          .replace(/^(الفرقه|فرقه|السنه|سنه|العام|عام|المستوي|مستوي)\s+/, '')
          .replace(/^ال/, '');
        const number = /^\d+$/.test(stripped) ? Number(stripped) : ordinalOf[stripped];
        const matches = candidates.filter(c => {
          const name = normalizeText(c.name);
          return name === value || name === stripped || `الفرقه ${name}` === value
            || (number !== undefined && c.cohortNumber === number);
        });
        const unique = [...new Map(matches.map(c => [c.id, c])).values()];
        if (unique.length === 1) return { cohort: unique[0] };
        if (unique.length > 1) return { error: `الفرقة «${rawValue.trim()}» غامضة في برنامج «${program.name}» وبتطابق أكتر من فرقة — اكتب اسم الفرقة الدقيق` };
        return { error: `الفرقة «${rawValue.trim()}» مش موجودة في برنامج «${program.name}» (المتاح: ${candidates.map(c => displayCohortName(c.name, c.cohortNumber)).join('، ')})` };
      };
      const ok: ImportRow[] = []; const bad: ImportError[] = [];
      raw.slice(1).forEach((cells, i) => {
        const rowNo = i + 2;
        const get = (key: string) => col[key] >= 0 ? String(cells[col[key]] ?? '') : '';
        if (!cells.some(c => String(c ?? '').trim())) return;
        const nameRaw = get('name');
        const emailRaw = get('email');
        const name = cleanText(nameRaw, LIMITS.name);
        const email = cleanText(emailRaw, LIMITS.email).toLowerCase();
        const roleRaw = normalizeText(get('role'));
        const role = ['دكتور', 'دكتوره', 'doctor', 'استاذ', 'استاذه', 'معيد', 'معيده'].includes(roleRaw) ? 'doctor' as const
          : ['طالب', 'طالبه', 'student'].includes(roleRaw) ? 'student' as const : null;
        // كلمة سر الشيت زي ما هي بمسافاتها — القصّ كان بيغيّرها بصمت
        const passwordRaw = get('password');
        const rawCodes = get('subjects').split(/[,;|،\s]+/).filter(Boolean);
        const codes = [...new Set(rawCodes.map(c => cleanText(c, LIMITS.code).toUpperCase()).filter(Boolean))];
        const programRaw = get('program').trim();
        const cohortRaw = get('cohort').trim();
        const fail = (reason: string) => bad.push({ row: rowNo, email: email || '—', reason });
        if (rawTooLong(nameRaw, LIMITS.name)) return fail('الاسم أطول من 100 حرف — اختصره بدل ما يتقصّ بصمت');
        if (!name) return fail('الاسم فاضي');
        if (rawTooLong(emailRaw, LIMITS.email)) return fail('الإيميل أطول من 254 حرفًا — راجعه، مش هيتقصّ بصمت');
        if (!validEmail(email)) return fail('إيميل غير صالح');
        if (existing.has(email)) return fail('الإيميل مسجل بالفعل أو له طلب قائم');
        if (seen.has(email)) return fail('إيميل مكرر داخل الشيت');
        if (!role) return fail('الدور لازم يكون دكتور أو طالب');
        if (passwordRaw && (passwordRaw.length < 8 || passwordRaw.length > LIMITS.password)) return fail('كلمة السر لازم من 8 إلى 128 حرفًا أو تترك فاضية');
        if (rawCodes.some(c => c.length > LIMITS.code)) return fail('فيه كود مادة أطول من 24 حرفًا — راجعه، مش هيتقصّ بصمت');
        if (codes.length > 100) return fail('عدد المواد أكبر من الحد المسموح (100)');
        const unknown = codes.filter(c => !byCode.has(c));
        if (unknown.length) return fail(`أكواد مواد غير موجودة: ${unknown.join('، ')}`);
        const subjects = codes.map(c => byCode.get(c)!);
        // الدكتور لا يحتاج برنامج ولا فرقة
        if (role === 'doctor') {
          seen.add(email);
          ok.push({ row: rowNo, name, email, role, password: passwordRaw || generatePassword(), generated: !passwordRaw,
            subjectCodes: codes, subjectIds: subjects.map(s => s.id) });
          return;
        }
        // برنامج الطالب: بالاسم من عمود «البرنامج»، أو مستنتج لو كل أكواد مواده من برنامج واحد
        let program: Program | undefined;
        if (programRaw) {
          const matches = db.programs.filter(p => normalizeText(p.name) === normalizeText(programRaw));
          if (!matches.length) return fail(`البرنامج «${programRaw}» غير موجود في المنصة (المتاح: ${sortPrograms(db.programs).map(p => p.name).join('، ') || 'لا توجد برامج'})`);
          if (matches.length > 1) return fail(`اسم البرنامج «${programRaw}» غامض وبيطابق أكتر من برنامج`);
          program = matches[0];
        } else if (subjects.length) {
          const programIds = [...new Set(subjects.map(s => s.programId).filter(Boolean))] as string[];
          if (subjects.some(s => !s.programId)) return fail('فيه مادة من أكواد الطالب مش مربوطة ببرنامج — اكتب البرنامج في عمود «البرنامج»');
          if (programIds.length > 1) return fail('أكواد مواد الطالب من أكتر من برنامج فمش واضح برنامجه — اكتبه في عمود «البرنامج»');
          program = db.programs.find(p => p.id === programIds[0]);
          if (!program) return fail('تعذر استنتاج برنامج الطالب من أكواد مواده — اكتبه في عمود «البرنامج»');
        } else {
          return fail('حدد برنامج الطالب في عمود «البرنامج» (أو اكتب أكواد مواد من برنامج واحد عشان نستنتجه)');
        }
        const matched = matchCohort(program, cohortRaw);
        if (!matched.cohort) return fail(matched.error || 'فرقة الطالب غير محددة');
        seen.add(email);
        ok.push({ row: rowNo, name, email, role, password: passwordRaw || generatePassword(), generated: !passwordRaw,
          subjectCodes: codes, subjectIds: subjects.map(s => s.id),
          programId: program.id, cohortId: matched.cohort.id,
          programName: program.name, cohortName: displayCohortName(matched.cohort.name, matched.cohort.cohortNumber),
          cohort: matched.cohort.cohortNumber });
      });
      setValid(ok); setErrors(bad);
      say(`اتقرأ الشيت: ${ok.length} صف سليم و${bad.length} خطأ`);
    } catch {
      say('تعذر قراءة الملف — اتأكد إنه Excel أو CSV سليم');
    } finally { setBusy(false); }
  };

  const createAll = async () => {
    if (!valid.length || busy) return;
    setBusy(true); setProgress(`جاري إنشاء الحسابات… 0 / ${valid.length}`);
    try {
      const { created, partial: partialRows, uncertain: uncertainRows, failed } = await actions.importAccounts(valid, (doneCount, total) =>
        setProgress(`جاري إنشاء الحسابات… ${doneCount} / ${total}`));
      setDone(created); setPartial(partialRows); setUncertain(uncertainRows); setValid([]);
      if (failed.length) setErrors(prev => [...prev, ...failed]);
      say(created.length || partialRows.length || uncertainRows.length
        ? `اتعمل ${created.length} حساب${partialRows.length ? ` و${partialRows.length} جزئيًا` : ''}${uncertainRows.length ? ` و${uncertainRows.length} حالتهم غير مؤكدة — راجع الحساب (كلمات سرهم المتولدة في التقرير)` : ''}`
        : 'ما اتعملش أي حساب — راجع الأخطاء');
    } catch (e: any) {
      say('تعذر إكمال الاستيراد: ' + (e?.message || e));
    } finally { setBusy(false); setProgress(''); }
  };

  const downloadReport = () => {
    if (!done) return;
    const rows = [['الاسم', 'الإيميل', 'الدور', 'البرنامج', 'الفرقة', 'كلمة السر', 'المواد', 'الحالة'],
      ...done.map(r => [r.name, r.email, r.role === 'doctor' ? 'دكتور' : 'طالب', r.programName || '', r.cohortName || '', r.generated ? r.password : 'كما في الشيت', r.subjectCodes.join('، '), 'تم الإنشاء']),
      ...partial.map(r => [r.name, r.email, r.role === 'doctor' ? 'دكتور' : 'طالب', r.programName || '', r.cohortName || '', r.generated ? r.password : 'كما في الشيت', r.subjectCodes.join('، '), `جزئي — الحساب اتعمل: ${r.note}`]),
      ...uncertain.map(r => [r.name, r.email, r.role === 'doctor' ? 'دكتور' : 'طالب', r.programName || '', r.cohortName || '', r.generated ? r.password : 'كما في الشيت', r.subjectCodes.join('، '), `غير مؤكد — راجع الحساب: ${r.note}`]),
      ...errors.map(e => ['', e.email, '', '', '', '', '', `خطأ صف ${e.row}: ${e.reason}`])];
    downloadFile('تقرير-إنشاء-حسابات-TTU.csv', csvBlob(rows));
  };

  return <div className="formCard">
    <h3>إنشاء حسابات دفعة واحدة من Excel</h3>
    <p className="muted">إنشاء الحسابات من هنا بواسطة المسؤول. ارفع شيت <b dir="ltr">.xlsx</b> أو <b dir="ltr">.csv</b> (حتى 2 ميجا و1000 صف) بأعمدة: الاسم، الإيميل، الدور (دكتور/طالب)، <b>البرنامج</b> (للطالب: اسم البرنامج كما في المنصة، أو سيبه فاضي وهنستنتجه لو كل أكواد مواده من برنامج واحد)، <b>الفرقة</b> (للطالب: اسم الفرقة الدقيق أو «الفرقة الأولى» أو «الأولى» أو رقمها 1/١)، كلمة السر (اختيارية وتتولد تلقائيًا لو فاضية)، المواد (أكواد مفصولة بفاصلة — للدكتور مواده، وللطالب مواد إضافية شايلها فوق مواد فرقته). الدكتور لا يحتاج برنامج ولا فرقة. الحسابات بتتعمل على Supabase واحدًا ورا التاني، فالدفعات الكبيرة بتاخد وقتها.</p>
    <div className="actions" style={{ marginTop: 0 }}>
      <button className="btn ghost" disabled={templateBusy} onClick={downloadTemplate}>{templateBusy ? 'جاري تجهيز القالب…' : 'تنزيل قالب Excel جاهز'}</button>
      <label className="btn fileBtn">{busy ? 'جاري العمل…' : 'رفع شيت الحسابات'}
        <input type="file" accept=".xlsx,.csv" hidden disabled={busy}
          onChange={e => { const f = e.target.files?.[0]; if (f) parseFile(f); e.target.value = ''; }} />
      </label>
    </div>
    {fileName && <p className="muted">الملف: <span dir="ltr">{fileName}</span></p>}
    {sheetWarning && <p className="err" role="alert">⚠️ {sheetWarning}</p>}
    {progress && <p className="muted" role="status">{progress}</p>}
    {(valid.length > 0 || errors.length > 0) && <>
      <div className="importSummary">
        <span className="ok">✅ {valid.length} صف سليم جاهز للإنشاء</span>
        <span className={errors.length ? 'err' : 'ok'}>{errors.length ? `⚠️ ${errors.length} خطأ هيتخطى` : 'بدون أخطاء'}</span>
      </div>
      {valid.length > 0 && <div className="tableWrap"><table>
        <thead><tr><th>صف</th><th>الاسم</th><th>الإيميل</th><th>الدور</th><th>البرنامج</th><th>الفرقة</th><th>المواد</th><th>كلمة السر</th></tr></thead>
        <tbody>{valid.slice(0, 50).map(r => <tr key={r.row}><td>{r.row}</td><td>{r.name}</td><td dir="ltr">{r.email}</td>
          <td>{r.role === 'doctor' ? 'دكتور' : 'طالب'}</td><td>{r.programName || '—'}</td><td>{r.cohortName || '—'}</td>
          <td dir="ltr">{r.subjectCodes.join(', ') || '—'}</td>
          <td>{r.generated ? 'هتتولد تلقائيًا' : 'من الشيت'}</td></tr>)}</tbody></table></div>}
      {valid.length > 50 && <p className="muted">المعاينة تعرض أول 50 صفًا، والإنشاء يشمل الكل.</p>}
      {errors.length > 0 && <div className="tableWrap"><table>
        <thead><tr><th>صف</th><th>الإيميل</th><th>سبب التخطي</th></tr></thead>
        <tbody>{errors.slice(0, 50).map((e, i) => <tr key={i}><td>{e.row}</td><td dir="ltr">{e.email}</td><td className="err">{e.reason}</td></tr>)}</tbody></table></div>}
      {errors.length > 50 && <p className="muted">المعاينة تعرض أول 50 خطأ من {errors.length} — كل الأخطاء هتظهر في تقرير الإنشاء.</p>}
      <button className="btn" disabled={!valid.length || busy} onClick={createAll}>{busy ? 'جاري الإنشاء…' : `إنشاء ${valid.length} حساب مرة واحدة`}</button>
    </>}
    {done && <div className="importDone">
      <p className={done.length ? 'ok' : 'err'}>{done.length ? `✅ اتعمل ${done.length} حساب واتربطت موادهم` : 'ما اتأكدش إنشاء أي حساب'}{partial.length ? `، و${partial.length} حساب اتعمل جزئيًا (راجع حالتهم في التقرير — كلمات السر المتولدة محفوظة فيه)` : ''}{uncertain.length ? `، و${uncertain.length} حساب حالتهم غير مؤكدة — راجع الحساب قبل إعادة الاستيراد (كلمات السر المتولدة محفوظة في التقرير)` : ''}. نزّل التقرير فيه الإيميلات وكلمات السر المتولدة لتوزيعها.</p>
      {uncertain.length > 0 && <div className="tableWrap"><table>
        <thead><tr><th>صف</th><th>الاسم</th><th>الإيميل</th><th>الحالة</th></tr></thead>
        <tbody>{uncertain.map(r => <tr key={r.row}><td>{r.row}</td><td>{r.name}</td><td dir="ltr">{r.email}</td>
          <td className="err">غير مؤكد — راجع الحساب: {r.note}</td></tr>)}</tbody></table></div>}
      <button className="btn ghost" onClick={downloadReport}>تنزيل تقرير الإنشاء CSV</button>
    </div>}
  </div>;
}

function UsersAdmin({ db, actions, say, toggleEnroll, assignBusy }: { db: DB; actions: Actions; say: (m: string) => void; toggleEnroll: (user: User, subjectId: string) => void; assignBusy?: Set<string> }) {
  // لا اختيار افتراضي لأي برنامج/فرقة: المسؤول يختار صراحة، والفرقة من فرق البرنامج المختار فقط
  const [form, setForm] = useState({ name: '', email: '', password: '', confirm: '', role: 'doctor' as Role, facultyId: '', programId: '', cohortId: '' });
  const [doctorFacultyId, setDoctorFacultyId] = useState('');
  const [doctorProgramId, setDoctorProgramId] = useState('');
  const [doctorCohortId, setDoctorCohortId] = useState('');
  const [orphanId, setOrphanId] = useState('');
  const [orphanBusy, setOrphanBusy] = useState(false);
  const [doctorStatusBusy, setDoctorStatusBusy] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [doctorSearch, setDoctorSearch] = useState('');
  const [studentSearch, setStudentSearch] = useState('');
  const [filterFacultyId, setFilterFacultyId] = useState('');
  const [filterProgramId, setFilterProgramId] = useState('');
  const [subjectSearch, setSubjectSearch] = useState('');
  const [filterCohortId, setFilterCohortId] = useState('');
  const [expandedStudentId, setExpandedStudentId] = useState<string | null>(null);
  // مسودة تعديل برنامج/فرقة الطالب: محلية فقط، ولا تُحفظ إلا بزر الحفظ الصريح
  const [draft, setDraft] = useState<{ studentId: string; facultyId: string; programId: string; cohortId: string } | null>(null);
  const [savingDraft, setSavingDraft] = useState(false);
  const [confirmDeleteUserId, setConfirmDeleteUserId] = useState<string | null>(null);
  const [deletingUser, setDeletingUser] = useState(false);

  const formPrograms = programsOfFaculty(db.programs, form.facultyId);
  const formCohorts = cohortsOf(db.cohorts, form.programId);
  const subjectById = new Map(db.subjects.map(sub => [sub.id, sub]));
  const programById = new Map(db.programs.map(pr => [pr.id, pr]));
  const cohortById = new Map(db.cohorts.map(c => [c.id, c]));
  const subjectNames = (u: User) => u.subjectIds
    .map(id => subjectById.get(id)).filter(Boolean)
    .map(s => `${s!.name} (${s!.code})`).join('، ');
  const matchesSearch = (u: User, query: string) => {
    const q = normalizeText(query);
    if (!q) return true;
    return normalizeText(`${u.name} ${u.email} ${subjectNames(u)} ${u.program || ''} ${u.cohortName || ''}`).includes(q);
  };

  const doctors = db.users.filter(u => u.role === 'doctor');
  const students = db.users.filter(u => u.role === 'student');
  // فلتر الدكاترة بالكلية/البرنامج/الفرقة مشتق من موادهم الممنوحة
  const doctorMatchesPlace = (u: User) => {
    if (!doctorFacultyId && !doctorProgramId && !doctorCohortId) return true;
    return u.subjectIds.some(sid => {
      const sub = subjectById.get(sid);
      if (!sub) return false;
      if (doctorCohortId && sub.cohortId !== doctorCohortId) return false;
      if (doctorProgramId && sub.programId !== doctorProgramId) return false;
      if (doctorFacultyId && programById.get(sub.programId || '')?.facultyId !== doctorFacultyId) return false;
      return true;
    });
  };
  const visibleDoctors = doctors.filter(u =>
    matchesSearch(u, doctorSearch) && doctorMatchesPlace(u));
  const doctorFilterPrograms = doctorFacultyId
    ? programsOfFaculty(db.programs, doctorFacultyId) : sortPrograms(db.programs);
  const doctorFilterCohorts = doctorProgramId
    ? cohortsOf(db.cohorts, doctorProgramId)
    : doctorFacultyId
      ? sortCohorts(db.cohorts.filter(c =>
          programById.get(c.programId)?.facultyId === doctorFacultyId))
      : sortCohorts(db.cohorts);
  const filterPrograms = filterFacultyId ? programsOfFaculty(db.programs, filterFacultyId) : sortPrograms(db.programs);
  // فلتر الفرقة مقيد بالبرنامج المختار، أو ببرامج الكلية المختارة لو
  // لسه مفيش برنامج — مش كل فرق المنصة.
  const filterCohorts = filterProgramId
    ? cohortsOf(db.cohorts, filterProgramId)
    : filterFacultyId
      ? sortCohorts(db.cohorts.filter(c =>
          programById.get(c.programId)?.facultyId === filterFacultyId))
      : sortCohorts(db.cohorts);
  const visibleStudents = students.filter(u =>
    matchesSearch(u, studentSearch)
    && (!filterFacultyId || programById.get(u.programId || '')?.facultyId === filterFacultyId)
    && (!filterProgramId || u.programId === filterProgramId)
    && (!filterCohortId || u.cohortId === filterCohortId));

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    // لقطة ثابتة من الاختيار الحالي وقت الإرسال
    const snapshot = { ...form };
    const name = cleanText(snapshot.name, LIMITS.name), email = snapshot.email.trim().toLowerCase();
    if (rawTooLong(snapshot.name, LIMITS.name)) { say('الاسم أطول من 100 حرف — اختصره بدل ما يتقصّ بصمت'); return; }
    if (rawTooLong(snapshot.email, LIMITS.email)) { say('البريد أطول من 254 حرفًا — راجعه، مش هيتقصّ بصمت'); return; }
    if (!name || !validEmail(email) || snapshot.password.length < 8 || snapshot.password.length > LIMITS.password || !['doctor', 'student'].includes(snapshot.role)) { say('راجع الاسم والبريد وكلمة سر لا تقل عن 8 أحرف'); return; }
    if (snapshot.password !== snapshot.confirm) { say('كلمة السر وتأكيدها مش متطابقين'); return; }
    if (snapshot.role === 'student') {
      const program = db.programs.find(p => p.id === snapshot.programId && p.facultyId === snapshot.facultyId);
      const cohort = db.cohorts.find(c => c.id === snapshot.cohortId && c.programId === snapshot.programId);
      if (!snapshot.facultyId) { say('اختر كلية الطالب صراحة — مفيش كلية افتراضية'); return; }
      if (!program) { say('اختر برنامج الطالب من برامج كليته صراحة — مفيش برنامج افتراضي'); return; }
      if (!cohort) { say(`اختر فرقة الطالب من فرق «${program.name}» صراحة — مفيش فرقة افتراضية`); return; }
    }
    if (db.users.some(u => u.email === email) || db.registrationRequests.some(r => r.email === email) || db.rejectedRequests.some(r => r.email === email)) { say('البريد مستخدم بالفعل أو له طلب قائم (معلق أو مرفوض) — احذف الطلب من تبويب «طلبات التسجيل» لو عايز تحرر البريد'); return; }
    setBusy(true);
    let ok = false;
    try {
      const res = await actions.createAccount({
        name, email, password: snapshot.password, role: snapshot.role as 'doctor' | 'student',
        programId: snapshot.role === 'student' ? snapshot.programId : undefined,
        cohortId: snapshot.role === 'student' ? snapshot.cohortId : undefined,
      });
      ok = res.ok;
    }
    catch (e: any) { say('تعذر إنشاء الحساب: ' + (e?.message || e)); }
    finally { setBusy(false); }
    if (ok) {
      // تصفير كامل بما فيه البرنامج والفرقة عشان مفيش اختيار قديم يتسرب لحساب جديد
      setForm({ name: '', email: '', password: '', confirm: '', role: snapshot.role, facultyId: '', programId: '', cohortId: '' });
      say('اتضاف الحساب واتفعّل');
    }
  };

  const remove = async (u: User) => {
    if (deletingUser) return;
    setDeletingUser(true);
    let ok = false;
    try { ok = await actions.deleteUser(u.id); }
    catch (e: any) { say('تعذر حذف الحساب: ' + (e?.message || e)); }
    finally { setDeletingUser(false); }
    if (ok) { setConfirmDeleteUserId(prev => prev === u.id ? null : prev); say(`اتحذف حساب ${u.name} وحساب دخوله — البريد بقى متاحًا للتسجيل من جديد`); }
  };

  const toggleExpand = (st: User) => {
    if (expandedStudentId === st.id) { setExpandedStudentId(null); setDraft(null); return; }
    setExpandedStudentId(st.id);
    setSubjectSearch('');
    // المسودة تبدأ من بيانات الطالب المخزنة نفسها، بلا أي fallback
    setDraft({
      studentId: st.id,
      facultyId: db.programs.find(pr => pr.id === st.programId)?.facultyId || '',
      programId: st.programId || '', cohortId: st.cohortId || '',
    });
  };
  const saveDraft = async (st: User) => {
    if (!draft || draft.studentId !== st.id || savingDraft) return;
    const program = db.programs.find(p => p.id === draft.programId);
    const cohort = db.cohorts.find(c => c.id === draft.cohortId && c.programId === draft.programId);
    if (!program || !cohort) { say('اختر برنامجًا وفرقة تابعة له قبل الحفظ'); return; }
    setSavingDraft(true);
    let ok = false;
    try { ok = await actions.setStudentCohort(st, program.id, cohort.id); }
    catch (e: any) { say('تعذر الحفظ: ' + (e?.message || e)); }
    finally { setSavingDraft(false); }
    if (ok) say(`اتحفظت فرقة ${st.name}: ${program.name} · ${displayCohortName(cohort.name, cohort.cohortNumber)}`);
  };

  const deleteConfirmRow = (u: User, colSpan: number) => {
    const attemptCount = u.role === 'student' ? db.attempts.filter(a => a.studentId === u.id).length : 0;
    // محاضرات/كويزات الدكتور لا تُحذف معاه: تبقى يتيمة «بدون دكتور»
    const orphanLectures = u.role === 'doctor' ? db.lectures.filter(l => l.doctorId === u.id).length : 0;
    const orphanQuizzes = u.role === 'doctor' ? db.quizzes.filter(q => q.doctorId === u.id).length : 0;
    return confirmDeleteUserId === u.id && (
    <tr className="expandedRow"><td colSpan={colSpan}>
      <div className="confirmBox" role="alertdialog" aria-label={`حذف حساب ${u.name}`}>
        <p><b>حذف حساب {u.role === 'doctor' ? 'الدكتور' : 'الطالب'} «{u.name}»؟</b></p>
        <ul className="linkCounts">
          <li>البريد: <b dir="ltr">{u.email}</b></li>
          {u.role === 'student' && <li>البرنامج والفرقة: <b>{u.program || 'غير محدد'} · {u.cohortName || 'فرقة غير محددة'}</b></li>}
          <li>مواد مرتبطة: <b>{u.subjectIds.length}</b></li>
          {u.role === 'student' && <li>محاولات كويز ودرجاتها هتتحذف نهائيًا مع الحساب: <b>{attemptCount}</b></li>}
          {u.role === 'doctor' && <li>محاضراته هتبقى يتيمة «بدون دكتور»: <b>{orphanLectures}</b></li>}
          {u.role === 'doctor' && <li>كويزاته هتبقى يتيمة «بدون دكتور» (بدرجات طلابها): <b>{orphanQuizzes}</b></li>}
        </ul>
        <p className="err">الحذف نهائي من المنصة ومش هيتراجع عنه{u.role === 'student' ? `، وبيشمل حذف ${attemptCount} محاولة كويز بدرجاتها وإجاباتها` : ''}{u.role === 'doctor' && (orphanLectures + orphanQuizzes > 0) ? `، و${orphanLectures} محاضرة و${orphanQuizzes} كويز هيبقوا بلا دكتور — تقدر تلاقيهم وتحذفهم من تبويب «المحاضرات والكويزات» بفلتر «بدون دكتور»` : ''}.</p>
        <div className="rowActions">
          <button className="mini danger" disabled={deletingUser} onClick={() => remove(u)}>
            {deletingUser ? 'جاري الحذف…' : 'تأكيد حذف الحساب نهائيًا'}</button>
          <button className="mini" disabled={deletingUser} onClick={() => setConfirmDeleteUserId(null)}>إلغاء</button>
        </div>
      </div>
    </td></tr>
    );
  };

  return <>
    <p className="muted">إضافة الحسابات يدويًا أو من تبويب «استيراد حسابات Excel» بواسطة المسؤول، وطلبات إنشاء حسابات الطلاب الذاتية تظهر في تبويب «طلبات التسجيل» لموافقتك.</p>
    <form className="formCard" onSubmit={add}><h3>إضافة حساب</h3>
      <div className="formGrid">
        <label>الاسم<input maxLength={LIMITS.name} value={form.name} disabled={busy} onChange={e => setForm({ ...form, name: e.target.value })} required /></label>
        <label>البريد<input dir="ltr" type="email" autoComplete="off" maxLength={LIMITS.email} value={form.email} disabled={busy} onChange={e => setForm({ ...form, email: e.target.value })} required /></label>
        <label>كلمة السر<input dir="ltr" type="password" autoComplete="new-password" minLength={8} maxLength={LIMITS.password} value={form.password} disabled={busy} onChange={e => setForm({ ...form, password: e.target.value })} required /></label>
        <label>تأكيد كلمة السر<input dir="ltr" type="password" autoComplete="new-password" minLength={8} maxLength={LIMITS.password} value={form.confirm} disabled={busy} onChange={e => setForm({ ...form, confirm: e.target.value })} required /></label>
        <label>الدور<select value={form.role} disabled={busy} onChange={e => setForm({ ...form, role: e.target.value as Role, facultyId: '', programId: '', cohortId: '' })}>
          <option value="doctor">دكتور</option><option value="student">طالب</option></select></label>
        {form.role === 'student' && <label>الكلية<select value={form.facultyId} disabled={busy} required
          onChange={e => setForm({ ...form, facultyId: e.target.value, programId: '', cohortId: '' })}>
          <option value="">اختر كلية الطالب</option>
          {sortFaculties(db.faculties).map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select></label>}
        {form.role === 'student' && <label>البرنامج<select value={form.programId} required
          disabled={busy || !form.facultyId || formPrograms.length === 0}
          onChange={e => setForm({ ...form, programId: e.target.value, cohortId: '' })}>
          <option value="">{!form.facultyId ? 'اختر الكلية الأول' : formPrograms.length ? 'اختر برنامج الطالب' : 'لا توجد برامج لهذه الكلية'}</option>
          {formPrograms.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select></label>}
        {form.role === 'student' && <label>الفرقة<select value={form.cohortId} required
          disabled={busy || !form.programId || formCohorts.length === 0}
          onChange={e => setForm({ ...form, cohortId: e.target.value })}>
          <option value="">{!form.programId ? 'اختر البرنامج الأول' : formCohorts.length ? 'اختر فرقة الطالب' : 'لا توجد فرق لهذا البرنامج'}</option>
          {formCohorts.map(c => <option key={c.id} value={c.id}>{displayCohortName(c.name, c.cohortNumber)}</option>)}
        </select></label>}
      </div>
      {form.role === 'student' && db.programs.length === 0 &&
        <p className="err">لسه مفيش برامج — ضيف برنامج وفرقه من تبويب «الكليات والبرامج والفرق» الأول.</p>}
      {form.role === 'student' && form.facultyId && formPrograms.length === 0 &&
        <p className="err">الكلية المختارة مفيهاش برامج — ضيف برنامج لها من تبويب «الكليات والبرامج والفرق» الأول.</p>}
      {form.role === 'student' && form.programId && formCohorts.length === 0 &&
        <p className="err">البرنامج المختار مفيهوش فرق — ضيف فرقة له من تبويب «الكليات والبرامج والفرق» الأول.</p>}
      <button className="btn" disabled={busy}>{busy ? 'جاري الإضافة…' : 'إضافة'}</button></form>

    {db.unapprovedDoctors.length > 0 && <>
      <h3>دكاترة غير معتمدين ({db.unapprovedDoctors.length})</h3>
      <p className="muted">حسابات دكاترة حالتها معلقة أو مرفوضة — كانت بتختفي من اللوحة. اعتمد أو ارفض أو احذف من هنا.</p>
      <div className="tableWrap"><table>
        <thead><tr><th>الاسم</th><th>البريد</th><th>الحالة</th><th>إجراءات</th></tr></thead>
        <tbody>{db.unapprovedDoctors.map(u => <tr key={u.id}>
          <td><b>{u.name}</b></td><td dir="ltr">{u.email}</td>
          <td>{u.status === 'pending' ? 'معلق' : 'مرفوض'}</td>
          <td><div className="rowActions">
            <button className="mini" disabled={doctorStatusBusy.has(u.id)}
              onClick={async () => {
                if (doctorStatusBusy.has(u.id)) return;
                setDoctorStatusBusy(prev => new Set(prev).add(u.id));
                try {
                  if (await actions.setDoctorStatus(u.id, 'approved'))
                    say(`اتعتمد حساب الدكتور ${u.name}`);
                } finally {
                  setDoctorStatusBusy(prev => { const n = new Set(prev); n.delete(u.id); return n; });
                }
              }}>اعتماد</button>
            {u.status === 'pending' &&
              <button className="mini danger" disabled={doctorStatusBusy.has(u.id)}
                onClick={async () => {
                  if (doctorStatusBusy.has(u.id)) return;
                  setDoctorStatusBusy(prev => new Set(prev).add(u.id));
                  try {
                    if (await actions.setDoctorStatus(u.id, 'rejected'))
                      say(`اترفض حساب الدكتور ${u.name}`);
                  } finally {
                    setDoctorStatusBusy(prev => { const n = new Set(prev); n.delete(u.id); return n; });
                  }
                }}>رفض</button>}
            <button className="mini danger" onClick={() => setConfirmDeleteUserId(u.id)}>حذف</button>
          </div></td></tr>)}</tbody></table></div>
      <div className="tableWrap"><table><tbody>
        {db.unapprovedDoctors.map(u => <React.Fragment key={`del-${u.id}`}>{deleteConfirmRow(u, 4)}</React.Fragment>)}
      </tbody></table></div>
    </>}

    <h3>الدكاترة ({visibleDoctors.length} من {doctors.length})</h3>
    <div className="tableTools">
      <label>بحث في الدكاترة<input value={doctorSearch} onChange={e => setDoctorSearch(e.target.value)}
        placeholder="بالاسم أو الإيميل أو المادة" /></label>
      <label>فلتر الكلية (من مواده)<select value={doctorFacultyId}
        onChange={e => { setDoctorFacultyId(e.target.value); setDoctorProgramId(''); setDoctorCohortId(''); }}>
        <option value="">كل الكليات</option>
        {sortFaculties(db.faculties).map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
      </select></label>
      <label>فلتر البرنامج (من مواده)<select value={doctorProgramId}
        onChange={e => { setDoctorProgramId(e.target.value); setDoctorCohortId(''); }}>
        <option value="">كل البرامج</option>
        {doctorFilterPrograms.map(pr => <option key={pr.id} value={pr.id}>{pr.name}</option>)}
      </select></label>
      <label>فلتر الفرقة (من مواده)<select value={doctorCohortId}
        onChange={e => setDoctorCohortId(e.target.value)}>
        <option value="">كل الفرق</option>
        {doctorFilterCohorts.map(c => <option key={c.id} value={c.id}>
          {displayCohortName(c.name, c.cohortNumber)}
          {!doctorProgramId ? ` — ${programById.get(c.programId)?.name || ''}` : ''}
        </option>)}
      </select></label>
    </div>
    {doctors.length === 0
      ? <p className="empty">لسه مفيش دكاترة.</p>
      : visibleDoctors.length === 0
        ? <p className="empty">مفيش دكتور مطابق للبحث.</p>
        : <div className="tableWrap"><table>
            <thead><tr><th>الاسم</th><th>البريد</th><th>مواده</th><th>إجراءات</th></tr></thead>
            <tbody>{visibleDoctors.map(u => <React.Fragment key={u.id}>
              <tr><td><b>{u.name}</b></td><td dir="ltr">{u.email}</td>
                <td className="subjectNames">{subjectNames(u) || '—'}</td>
                <td><button className="mini danger" onClick={() => setConfirmDeleteUserId(u.id)}>حذف</button></td></tr>
              {deleteConfirmRow(u, 4)}
            </React.Fragment>)}</tbody></table></div>}

    <h3>الطلاب ({visibleStudents.length} من {students.length})</h3>
    <div className="tableTools">
      <label>بحث في الطلاب<input value={studentSearch} onChange={e => setStudentSearch(e.target.value)}
        placeholder="بالاسم أو الإيميل أو المادة" /></label>
      <label>فلتر الكلية<select value={filterFacultyId}
        onChange={e => { setFilterFacultyId(e.target.value); setFilterProgramId(''); setFilterCohortId(''); }}>
        <option value="">كل الكليات</option>
        {sortFaculties(db.faculties).map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
      </select></label>
      <label>فلتر البرنامج<select value={filterProgramId}
        onChange={e => { setFilterProgramId(e.target.value); setFilterCohortId(''); }}>
        <option value="">كل البرامج</option>
        {filterPrograms.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select></label>
      <label>فلتر الفرقة<select value={filterCohortId} onChange={e => setFilterCohortId(e.target.value)}>
        <option value="">كل الفرق</option>
        {filterCohorts.map(c => <option key={c.id} value={c.id}>
          {displayCohortName(c.name, c.cohortNumber)}
          {!filterProgramId ? ` — ${db.programs.find(p => p.id === c.programId)?.name || ''}` : ''}
        </option>)}
      </select></label>
    </div>
    {students.length === 0
      ? <p className="empty">لسه مفيش طلاب.</p>
      : visibleStudents.length === 0
        ? <p className="empty">مفيش طالب مطابق للبحث والفلاتر.</p>
        : <div className="tableWrap"><table>
            <thead><tr><th>الاسم</th><th>البريد</th><th>البرنامج</th><th>الفرقة</th><th>مواده المسجلة</th><th>إجراءات</th></tr></thead>
            <tbody>{visibleStudents.map(st => {
              const expanded = expandedStudentId === st.id;
              const cohortIds = db.cohortSubjects
                .filter(cs => st.cohortId ? cs.cohortId === st.cohortId : (!cs.cohortId && cs.program === st.program && cs.cohort === st.cohort))
                .map(cs => cs.subjectId);
              // المسؤول يقدر يفتح أي مادة في المنصة للطالب — حتى مادة
              // فرقة تانية أو برنامج/كلية تانية — فالمرشحون كل المواد.
              const subjectQuery = normalizeText(subjectSearch);
              const candidates = [...db.subjects]
                .sort((a, b) =>
                  Number(b.programId === st.programId) - Number(a.programId === st.programId)
                  || a.program.localeCompare(b.program, 'ar')
                  || (cohortById.get(a.cohortId || '')?.sortOrder ?? 999)
                    - (cohortById.get(b.cohortId || '')?.sortOrder ?? 999)
                  || a.code.localeCompare(b.code, 'en', { numeric: true }))
                .filter(subject => !subjectQuery
                  || normalizeText(`${subject.name} ${subject.code} ${subject.program} ${cohortNameOf(db, subject.cohortId)}`).includes(subjectQuery));
              const draftCohorts = draft && draft.studentId === st.id ? cohortsOf(db.cohorts, draft.programId) : [];
              const draftChanged = !!draft && draft.studentId === st.id
                && (draft.programId !== (st.programId || '') || draft.cohortId !== (st.cohortId || ''));
              const draftValid = !!draft && draft.studentId === st.id && !!draft.programId
                && draftCohorts.some(c => c.id === draft.cohortId);
              return <React.Fragment key={st.id}>
                <tr><td><b>{st.name}</b></td><td dir="ltr">{st.email}</td>
                  <td>{st.program || 'غير محدد'}
                    <br /><small>{facultyNameOf(db, db.programs.find(pr => pr.id === st.programId)) || 'كلية غير محددة'}</small></td>
                  <td>{st.cohortName || 'فرقة غير محددة'}</td>
                  <td className="subjectNames">{st.subjectIds.length ? `${st.subjectIds.length} مادة: ${subjectNames(st)}` : '—'}</td>
                  <td><div className="rowActions">
                    <button className="mini" onClick={() => toggleExpand(st)}>{expanded ? 'إغلاق التعديل' : 'تعديل الفرقة والمواد'}</button>
                    <button className="mini danger" onClick={() => setConfirmDeleteUserId(st.id)}>حذف</button>
                  </div></td></tr>
                {deleteConfirmRow(st, 6)}
                {expanded && draft && draft.studentId === st.id &&
                  <tr className="expandedRow"><td colSpan={6}>
                    <p className="muted">تعديل برنامج/فرقة <b>{st.name}</b> — تغيير الاختيارات هنا لا يحفظ شيئًا، الحفظ بزر «حفظ البرنامج والفرقة» فقط. الحفظ يصفّر استبعادات الفرقة القديمة ومواده الإضافية تفضل كما هي.</p>
                    <div className="formGrid" style={{ margin: '12px 0' }}>
                      <label>الكلية<select value={draft.facultyId} disabled={savingDraft}
                        onChange={e => setDraft({ studentId: st.id, facultyId: e.target.value, programId: '', cohortId: '' })}>
                        <option value="">اختر الكلية</option>
                        {sortFaculties(db.faculties).map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                      </select></label>
                      <label>البرنامج<select value={draft.programId}
                        disabled={savingDraft || !draft.facultyId}
                        onChange={e => setDraft({ ...draft, programId: e.target.value, cohortId: '' })}>
                        <option value="">{!draft.facultyId ? 'اختر الكلية الأول' : 'اختر البرنامج'}</option>
                        {programsOfFaculty(db.programs, draft.facultyId).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                      </select></label>
                      <label>الفرقة<select value={draft.cohortId} disabled={savingDraft || !draft.programId || draftCohorts.length === 0}
                        onChange={e => setDraft({ ...draft, cohortId: e.target.value })}>
                        <option value="">{!draft.programId ? 'اختر البرنامج الأول' : draftCohorts.length ? 'اختر الفرقة' : 'لا توجد فرق لهذا البرنامج'}</option>
                        {draftCohorts.map(c => <option key={c.id} value={c.id}>{displayCohortName(c.name, c.cohortNumber)}</option>)}
                      </select></label>
                    </div>
                    <div className="rowActions" style={{ marginBottom: 16 }}>
                      <button className="btn small" disabled={!draftChanged || !draftValid || savingDraft}
                        onClick={() => saveDraft(st)}>
                        {savingDraft ? 'جاري الحفظ…' : draftChanged ? 'حفظ البرنامج والفرقة' : 'لا تغيير للحفظ'}</button>
                      {draftChanged && <button className="mini" disabled={savingDraft}
                        onClick={() => setDraft({ studentId: st.id, facultyId: db.programs.find(pr => pr.id === st.programId)?.facultyId || '', programId: st.programId || '', cohortId: st.cohortId || '' })}>
                        تراجع عن التغيير</button>}
                    </div>
                    <p className="muted" style={{ marginBottom: 6 }}>مواده الفعلية ({st.subjectIds.length} مادة — علّم أو شيل العلامة للتعديل). تقدر تفتح له أي مادة في المنصة، حتى لو مادة فرقة تانية أو برنامج تاني، وهتظهر له كمادة إضافية مفتوحة:</p>
                    <div className="tableTools" style={{ gridTemplateColumns: '1fr' }}>
                      <label>بحث في كل المواد<input value={subjectSearch}
                        onChange={e => setSubjectSearch(e.target.value)}
                        placeholder="باسم المادة أو كودها أو برنامجها أو فرقتها" /></label>
                    </div>
                    {candidates.length === 0
                      ? <p className="empty">مفيش مادة مطابقة للبحث.</p>
                      : <div className="checkGrid">{candidates.map(subject => {
                          const isDefault = cohortIds.includes(subject.id);
                          const checked = st.subjectIds.includes(subject.id);
                          const isExtra = st.extraSubjectIds.includes(subject.id);
                          return <label key={subject.id} className="check">
                            <input type="checkbox" checked={checked}
                              disabled={assignBusy?.has(`${st.id}:${subject.id}`)}
                              onChange={() => toggleEnroll(st, subject.id)} />
                            <span>{subject.name} <small>({subject.code} · {subjectPlaceLabel(db, subject)})</small>
                              <span className="subjectBadge">{isDefault
                                ? (checked ? 'افتراضية لفرقته' : 'افتراضية مستبعدة')
                                : isExtra
                                  ? 'إضافية مفتوحة له'
                                  : subject.cohortId && subject.cohortId !== st.cohortId
                                    ? `مادة ${cohortNameOf(db, subject.cohortId)} — افتحها له من هنا`
                                    : 'إضافية'}</span></span>
                          </label>;
                        })}</div>}
                  </td></tr>}
              </React.Fragment>;
            })}</tbody></table></div>}

    <form className="formCard" onSubmit={async e => {
      e.preventDefault();
      const id = orphanId.trim();
      if (orphanBusy) return;
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
        say('اكتب معرّف حساب الدخول اليتيم (UUID) من لوحة Supabase'); return;
      }
      setOrphanBusy(true);
      try {
        if (await actions.deleteUser(id)) {
          setOrphanId('');
          say('اتنضّف حساب الدخول اليتيم واتحرر بريده');
        }
      } finally { setOrphanBusy(false); }
    }}>
      <h3>تنظيف حساب دخول يتيم</h3>
      <p className="muted">لو حساب اتعمل في Supabase Auth وفشل إنشاء ملفه، بريده بيفضل محجوزًا ومش بيظهر في الجداول. هات معرّفه (UUID) من Supabase Dashboard ← Authentication ← Users والصقه هنا لحذف حساب دخوله وتحرير بريده. حسابك وحسابات المسؤولين محميون من الحذف.</p>
      <div className="formGrid">
        <label>معرّف الحساب اليتيم<input dir="ltr" value={orphanId} disabled={orphanBusy}
          onChange={e => setOrphanId(e.target.value)} placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" /></label>
      </div>
      <button className="btn ghost" disabled={orphanBusy}>
        {orphanBusy ? 'جاري التنظيف…' : 'حذف حساب الدخول اليتيم'}</button>
    </form>
  </>;
}

function SubjectsAdmin({ db, actions, say }: { db: DB; actions: Actions; say: (m: string) => void }) {
  const [form, setForm] = useState({ id: '', code: '', name: '', facultyId: '', programId: '', cohortId: '', level: '' });
  const [busy, setBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [filterFacultyId, setFilterFacultyId] = useState('');
  const [filterProgramId, setFilterProgramId] = useState('');
  const levels = [...new Set(db.subjects.map(s => s.level).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'ar'));
  const formPrograms = programsOfFaculty(db.programs, form.facultyId);
  const formCohorts = cohortsOf(db.cohorts, form.programId);
  const unassigned = db.subjects.filter(subject => !subject.cohortId);
  const query = normalizeText(search);
  const cohortById = new Map(db.cohorts.map(c => [c.id, c]));
  const programById = new Map(db.programs.map(pr => [pr.id, pr]));
  const quizSubjectById = new Map(db.quizzes.map(q => [q.id, q.subjectId]));
  const visibleSubjects = [...db.subjects]
    .sort((a, b) =>
      a.program.localeCompare(b.program, 'ar')
      || (cohortById.get(a.cohortId || '')?.sortOrder ?? 999)
        - (cohortById.get(b.cohortId || '')?.sortOrder ?? 999)
      || a.level.localeCompare(b.level, 'ar', { numeric: true })
      || a.code.localeCompare(b.code, 'en', { numeric: true }))
    .filter(subject =>
      (!filterFacultyId || programById.get(subject.programId || '')?.facultyId === filterFacultyId)
      && (!filterProgramId || subject.programId === filterProgramId)
      && (!query || normalizeText(`${subject.name} ${subject.code} ${subject.program} ${cohortNameOf(db, subject.cohortId)}`).includes(query)));

  // عدّادات بلا عدّ مزدوج وتطابق حارس DB: الطالب الفعلي (مادة ظاهرة له)
  // بس هو المانع؛ المستبعدها/طلب مختارها بتتنضّف مراجعهم عند الحذف
  const subjectCounts = (subject: Subject): [string, number][] => [
    ['محاضرات', db.lectures.filter(l => l.subjectId === subject.id).length],
    ['كويزات', db.quizzes.filter(q => q.subjectId === subject.id).length],
    ['دكاترة مسندة لهم', db.users.filter(u => u.role === 'doctor' && u.subjectIds.includes(subject.id)).length],
    ['طلاب فعليون فيها', db.users.filter(u => u.role === 'student'
      && u.subjectIds.includes(subject.id)).length],
    ['محاولات ودرجات طلاب', db.attempts.filter(a => quizSubjectById.get(a.quizId) === subject.id).length],
  ];

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const snapshot = { ...form };
    if (rawTooLong(snapshot.name, LIMITS.title)) { say('اسم المادة أطول من 160 حرفًا — اختصره بدل ما يتقصّ بصمت'); return; }
    if (rawTooLong(snapshot.code, LIMITS.code)) { say('كود المادة أطول من 24 حرفًا — اختصره بدل ما يتقصّ بصمت'); return; }
    const name = cleanText(snapshot.name, LIMITS.title);
    const code = cleanText(snapshot.code, LIMITS.code).toUpperCase();
    const level = cleanText(snapshot.level, 100);
    if (!name || !/^[A-Z0-9_-]{2,24}$/.test(code)) { say('راجع اسم المادة وكودها؛ الكود من حرفين إلى 24 حرفًا وأرقام وشرطات'); return; }
    if (db.subjects.some(s => s.id !== snapshot.id && s.code === code)) { say('كود المادة مستخدم في مادة تانية'); return; }
    const program = db.programs.find(p => p.id === snapshot.programId && p.facultyId === snapshot.facultyId);
    if (!snapshot.facultyId) { say('اختر كلية المادة صراحة'); return; }
    if (!program) { say('اختر برنامج المادة من برامج كليتها صراحة'); return; }
    const cohort = db.cohorts.find(c => c.id === snapshot.cohortId && c.programId === program.id);
    if (!cohort) { say('اختر فرقة المادة من فرق برنامجها — كل مادة لفرقة واحدة فقط'); return; }
    if (!level) { say('اكتب مستوى المادة (نص حر، أو اختر من المستويات الحالية)'); return; }
    setBusy(true);
    const input = { code, name, programId: program.id, cohortId: cohort.id, level };
    let ok = false;
    try { ok = snapshot.id ? await actions.updateSubject(snapshot.id, input) : await actions.addSubject(input); }
    catch (err: any) { say('تعذر الحفظ: ' + (err?.message || err)); }
    finally { setBusy(false); }
    if (ok) {
      setForm({ id: '', code: '', name: '', facultyId: '', programId: '', cohortId: '', level: '' });
      say(snapshot.id
        ? `اتعدلت مادة ${name} — فرقتها ${displayCohortName(cohort.name, cohort.cohortNumber)} في ${program.name}`
        : `اتضافت المادة ل${displayCohortName(cohort.name, cohort.cohortNumber)} في ${program.name} — امنحها لدكتور من تبويب الصلاحيات`);
    }
  };
  const remove = async (subject: Subject) => {
    if (busy) return;
    setBusy(true);
    let ok = false;
    try { ok = await actions.deleteSubject(subject.id); }
    catch (err: any) { say('تعذر الحذف: ' + (err?.message || err)); }
    finally { setBusy(false); }
    if (ok) { setConfirmDeleteId(prev => prev === subject.id ? null : prev); say(`اتحذفت مادة ${subject.name}`); }
  };

  return <>
    <p className="muted">كل مادة لفرقة واحدة فقط: حدد كليتها وبرنامجها وفرقتها من هنا، ومواد الفرقة الافتراضية هي موادها دي بالضبط. نقل مادة لفرقة تانية يتم بتعديلها هنا صراحة، ومفيش مادة ترتبط بفرقتين (مفروض في قاعدة البيانات).</p>
    {unassigned.length > 0 &&
      <p className="err" role="alert">⚠️ فيه {unassigned.length} مادة لسه بلا فرقة ({unassigned.map(x => x.name).join('، ')}) — عدّل كل واحدة وحدد برنامجها وفرقتها عشان تظهر في مواد فرقتها الافتراضية.</p>}
    <form className="formCard" onSubmit={submit}><h3>{form.id ? 'تعديل مادة' : 'إضافة مادة'}</h3>
      <div className="formGrid">
        <label>اسم المادة<input value={form.name} disabled={busy}
          onChange={e => setForm({ ...form, name: e.target.value })} required /></label>
        <label>الكود<input dir="ltr" value={form.code} disabled={busy}
          onChange={e => setForm({ ...form, code: e.target.value })} required /></label>
        <label>الكلية<select value={form.facultyId} disabled={busy} required
          onChange={e => setForm({ ...form, facultyId: e.target.value, programId: '', cohortId: '' })}>
          <option value="">اختر كلية المادة</option>
          {sortFaculties(db.faculties).map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select></label>
        <label>البرنامج<select value={form.programId} required
          disabled={busy || !form.facultyId || formPrograms.length === 0}
          onChange={e => setForm({ ...form, programId: e.target.value, cohortId: '' })}>
          <option value="">{!form.facultyId ? 'اختر الكلية الأول' : formPrograms.length ? 'اختر برنامج المادة' : 'لا توجد برامج لهذه الكلية'}</option>
          {formPrograms.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select></label>
        <label>الفرقة<select value={form.cohortId} required
          disabled={busy || !form.programId || formCohorts.length === 0}
          onChange={e => {
            const cohort = formCohorts.find(c => c.id === e.target.value);
            setForm({
              ...form, cohortId: e.target.value,
              // المستوى يتبع الفرقة دايمًا عند تغييرها
              level: cohort?.cohortNumber
                ? `المستوى ${ORDINALS[cohort.cohortNumber - 1] || cohort.cohortNumber}`
                : form.level,
            });
          }}>
          <option value="">{!form.programId ? 'اختر البرنامج الأول' : formCohorts.length ? 'اختر فرقة المادة' : 'لا توجد فرق لهذا البرنامج'}</option>
          {formCohorts.map(c => <option key={c.id} value={c.id}>{displayCohortName(c.name, c.cohortNumber)}</option>)}
        </select></label>
        <label>المستوى<input maxLength={100} value={form.level} disabled={busy} list="subject-levels"
          onChange={e => setForm({ ...form, level: e.target.value })} required
          placeholder="اكتب المستوى أو اختر من الحالي" /></label>
        <datalist id="subject-levels">{levels.map(level => <option key={level} value={level} />)}</datalist>
      </div>
      {db.faculties.length === 0 && <p className="err">الكليتان لسه ما اتسجلوش — شغّل supabase/migration-faculties.sql في Supabase الأول.</p>}
      {form.facultyId && formPrograms.length === 0 && <p className="err">الكلية المختارة مفيهاش برامج — ضيف برنامج لها من تبويب «الكليات والبرامج والفرق» الأول.</p>}
      {form.programId && formCohorts.length === 0 && <p className="err">البرنامج المختار مفيهوش فرق — ضيف فرقة له من تبويب «الكليات والبرامج والفرق» الأول.</p>}
      <div className="rowActions">
        <button className="btn" disabled={busy || db.faculties.length === 0}>
          {busy ? 'جاري الحفظ…' : form.id ? 'حفظ تعديل المادة' : 'إضافة المادة'}</button>
        {form.id && <button type="button" className="mini" disabled={busy}
          onClick={() => setForm({ id: '', code: '', name: '', facultyId: '', programId: '', cohortId: '', level: '' })}>إلغاء التعديل</button>}
      </div></form>
    <div className="tableTools">
      <label>بحث في المواد<input value={search} onChange={e => setSearch(e.target.value)}
        placeholder="بالاسم أو الكود أو البرنامج أو الفرقة" /></label>
      <label>فلتر الكلية<select value={filterFacultyId}
        onChange={e => { setFilterFacultyId(e.target.value); setFilterProgramId(''); }}>
        <option value="">كل الكليات</option>
        {sortFaculties(db.faculties).map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
      </select></label>
      <label>فلتر البرنامج<select value={filterProgramId} onChange={e => setFilterProgramId(e.target.value)}>
        <option value="">كل البرامج</option>
        {(filterFacultyId ? programsOfFaculty(db.programs, filterFacultyId) : sortPrograms(db.programs))
          .map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select></label>
    </div>
    {db.subjects.length === 0
      ? <p className="empty">لسه مفيش مواد.</p>
      : visibleSubjects.length === 0
        ? <p className="empty">مفيش مادة مطابقة للبحث والفلاتر.</p>
        : <div className="tableWrap"><table>
            <thead><tr><th>المادة</th><th>الكود</th><th>الكلية</th><th>البرنامج</th><th>الفرقة</th><th>المستوى</th><th>إجراءات</th></tr></thead>
            <tbody>{visibleSubjects.map(subject => <React.Fragment key={subject.id}>
              <tr><td><b>{subject.name}</b></td><td dir="ltr">{subject.code}</td>
                <td>{facultyNameOf(db, programById.get(subject.programId || '')) || '—'}</td>
                <td>{subject.program}</td>
                <td>{subject.cohortId ? cohortNameOf(db, subject.cohortId) : <span className="err">لسه بلا فرقة</span>}</td>
                <td>{subject.level}</td>
                <td><div className="rowActions">
                  <button className="mini" onClick={() => {
                    setForm({
                      id: subject.id, code: subject.code, name: subject.name,
                      facultyId: programById.get(subject.programId || '')?.facultyId || '',
                      programId: subject.programId || '', cohortId: subject.cohortId || '',
                      level: subject.level,
                    });
                    setConfirmDeleteId(null);
                  }}>تعديل</button>
                  <button className="mini danger" onClick={() => setConfirmDeleteId(subject.id)}>حذف</button>
                </div></td></tr>
              {confirmDeleteId === subject.id &&
                <tr className="expandedRow"><td colSpan={7}>
                  <ConfirmDelete title={`حذف مادة «${subject.name}» (${subject.code})؟`} counts={subjectCounts(subject)}
                    blockedHint="احذف محاضراتها وكويزاتها الأول، وشيلها من صلاحيات الدكاترة، وانقل طلاب فرقتها الفعليين أو اقفلها عنهم. رابط فرقتها وحده لا يمنع الحذف، ومراجع الطلبات/الاستبعادات بتتنضّف تلقائيًا."
                    busy={busy} onConfirm={() => remove(subject)} onCancel={() => setConfirmDeleteId(null)} />
                </td></tr>}
            </React.Fragment>)}</tbody></table></div>}
  </>;
}

function ContentAdmin({ db, actions, say }: { db: DB; actions: Actions; say: (m: string) => void }) {
  const [search, setSearch] = useState('');
  const [subjectFilter, setSubjectFilter] = useState('');
  const [confirm, setConfirm] = useState<{ kind: 'lecture' | 'quiz'; id: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const subjectById = new Map(db.subjects.map(sub => [sub.id, sub]));
  const userById = new Map(db.users.map(u => [u.id, u]));
  const attemptCountByQuiz = new Map<string, number>();
  for (const a of db.attempts)
    attemptCountByQuiz.set(a.quizId, (attemptCountByQuiz.get(a.quizId) || 0) + 1);
  const subjectOf = (id: string) => subjectById.get(id);
  const doctorOf = (id: string) => userById.get(id);
  const [editingLectureId, setEditingLectureId] = useState<string | null>(null);
  const hasOrphans = db.lectures.some(l => !subjectOf(l.subjectId)) || db.quizzes.some(q => !subjectOf(q.subjectId));
  const hasNoDoctor = db.lectures.some(l => !doctorOf(l.doctorId)) || db.quizzes.some(q => !doctorOf(q.doctorId));
  const matches = (title: string, subjectId: string, doctorId: string) => {
    if (subjectFilter === '__orphan__' ? !!subjectOf(subjectId)
      : subjectFilter === '__no_doctor__' ? !!doctorOf(doctorId)
      : subjectFilter && subjectId !== subjectFilter) return false;
    const q = normalizeText(search);
    if (!q) return true;
    return normalizeText(`${title} ${subjectOf(subjectId)?.name || 'مادة محذوفة غير مرتبطة'} ${subjectOf(subjectId)?.code || ''} ${doctorOf(doctorId)?.name || 'بدون دكتور دكتور غير موجود يتيمة'}`).includes(q);
  };
  const lectures = db.lectures.filter(l => matches(l.title, l.subjectId, l.doctorId));
  const quizzes = db.quizzes.filter(q => matches(q.title, q.subjectId, q.doctorId));
  const removeLecture = async (lecture: Lecture) => {
    if (busy) return;
    setBusy(true);
    let ok = false;
    try { ok = await actions.deleteLecture(lecture.id); }
    catch (e: any) { say('تعذر الحذف: ' + (e?.message || e)); }
    finally { setBusy(false); }
    if (ok) { setConfirm(prev => prev?.id === lecture.id ? null : prev); say(`اتحذفت محاضرة «${lecture.title}»`); }
  };
  const removeQuiz = async (quiz: Quiz) => {
    if (busy) return;
    setBusy(true);
    let ok = false;
    try { ok = await actions.deleteQuiz(quiz.id); }
    catch (e: any) { say('تعذر الحذف: ' + (e?.message || e)); }
    finally { setBusy(false); }
    if (ok) { setConfirm(prev => prev?.id === quiz.id ? null : prev); say(`اتحذف كويز «${quiz.title}» ودرجاته`); }
  };
  return <>
    <p className="muted">كل المحاضرات والكويزات في المنصة، بما فيها اليتيمة اللي مادتها أو دكتورها مش موجودين. ابحث بالعنوان أو المادة أو الدكتور، وفلتر بالمادة، واحذف بتأكيد واضح.</p>
    <div className="tableTools">
      <label>بحث<input value={search} onChange={e => setSearch(e.target.value)}
        placeholder="بعنوان المحاضرة/الكويز أو المادة أو الدكتور أو «بدون دكتور»" /></label>
      <label>فلتر المادة<select value={subjectFilter} onChange={e => setSubjectFilter(e.target.value)}>
        <option value="">كل المواد</option>
        {hasOrphans && <option value="__orphan__">بدون مادة (يتيمة)</option>}
        {hasNoDoctor && <option value="__no_doctor__">بدون دكتور (يتيمة)</option>}
        {db.subjects.map(s => <option key={s.id} value={s.id}>{s.name} ({s.code}) — {subjectPlaceLabel(db, s)}</option>)}
      </select></label>
    </div>

    <h3>المحاضرات ({lectures.length} من {db.lectures.length})</h3>
    {db.lectures.length === 0
      ? <p className="empty">لسه مفيش محاضرات.</p>
      : lectures.length === 0
        ? <p className="empty">مفيش محاضرة مطابقة للبحث والفلتر.</p>
        : <div className="tableWrap"><table>
            <thead><tr><th>المحاضرة</th><th>المادة</th><th>الدكتور</th><th>النوع</th><th>التاريخ</th><th>إجراءات</th></tr></thead>
            <tbody>{lectures.map(lecture => <React.Fragment key={lecture.id}>
              <tr><td><b>{lecture.title}</b>{lecture.desc && <><br /><small>{lecture.desc}</small></>}</td>
                <td>{subjectOf(lecture.subjectId) ? `${subjectOf(lecture.subjectId)!.name} (${subjectOf(lecture.subjectId)!.code})` : <span className="err">مادة محذوفة/غير مرتبطة</span>}</td>
                <td>{doctorOf(lecture.doctorId)?.name || 'دكتور غير موجود'}</td>
                <td>{lecture.kind === 'youtube' ? 'YouTube' : lecture.kind === 'drive' ? 'Google Drive' : 'رابط'}</td>
                <td>{lecture.date || '—'}</td>
                <td><div className="rowActions">
                  {detectVideo(lecture.url).kind !== 'link'
                    ? <a className="mini" href={detectVideo(lecture.url).canonical} target="_blank" rel="noreferrer">فتح الرابط</a>
                    : <span className="err">رابط غير صالح</span>}
                  <button className="mini" onClick={() => setEditingLectureId(
                    editingLectureId === lecture.id ? null : lecture.id)}>تعديل</button>
                  <button className="mini danger" onClick={() => setConfirm({ kind: 'lecture', id: lecture.id })}>حذف</button>
                </div></td></tr>
              {editingLectureId === lecture.id &&
                <tr className="expandedRow"><td colSpan={6}>
                  <EditLectureForm lecture={lecture} actions={actions} say={say}
                    done={() => setEditingLectureId(null)} />
                </td></tr>}
              {confirm?.kind === 'lecture' && confirm.id === lecture.id &&
                <tr className="expandedRow"><td colSpan={6}>
                  <div className="confirmBox" role="alertdialog" aria-label={`حذف محاضرة ${lecture.title}`}>
                    <p><b>حذف محاضرة «{lecture.title}»؟</b></p>
                    <p className="err">الحذف نهائي وهتختفي من عند الطلاب فورًا.</p>
                    <div className="rowActions">
                      <button className="mini danger" disabled={busy} onClick={() => removeLecture(lecture)}>
                        {busy ? 'جاري الحذف…' : 'تأكيد حذف المحاضرة نهائيًا'}</button>
                      <button className="mini" disabled={busy} onClick={() => setConfirm(null)}>إلغاء</button>
                    </div>
                  </div>
                </td></tr>}
            </React.Fragment>)}</tbody></table></div>}

    <h3>الكويزات ({quizzes.length} من {db.quizzes.length})</h3>
    {db.quizzes.length === 0
      ? <p className="empty">لسه مفيش كويزات.</p>
      : quizzes.length === 0
        ? <p className="empty">مفيش كويز مطابق للبحث والفلتر.</p>
        : <div className="tableWrap"><table>
            <thead><tr><th>الكويز</th><th>المادة</th><th>الدكتور</th><th>آخر موعد</th><th>أسئلة</th><th>محاولات الطلاب</th><th>إجراءات</th></tr></thead>
            <tbody>{quizzes.map(quiz => {
              const attempts = attemptCountByQuiz.get(quiz.id) || 0;
              return <React.Fragment key={quiz.id}>
                <tr><td><b>{quiz.title}</b></td>
                  <td>{subjectOf(quiz.subjectId) ? `${subjectOf(quiz.subjectId)!.name} (${subjectOf(quiz.subjectId)!.code})` : <span className="err">مادة محذوفة/غير مرتبطة</span>}</td>
                  <td>{doctorOf(quiz.doctorId)?.name || 'دكتور غير موجود'}</td>
                  <td>{quiz.due || '—'}</td><td>{quiz.questionCount} ({quiz.totalPoints} درجة)</td><td>{attempts}</td>
                  <td><button className="mini danger" onClick={() => setConfirm({ kind: 'quiz', id: quiz.id })}>حذف</button></td></tr>
                {confirm?.kind === 'quiz' && confirm.id === quiz.id &&
                  <tr className="expandedRow"><td colSpan={7}>
                    <div className="confirmBox" role="alertdialog" aria-label={`حذف كويز ${quiz.title}`}>
                      <p><b>حذف كويز «{quiz.title}»؟</b></p>
                      <ul className="linkCounts">
                        <li>أسئلة: <b>{quiz.questionCount}</b></li>
                        <li>محاولات ودرجات طلاب هتتحذف معاه: <b>{attempts}</b></li>
                      </ul>
                      <p className="err">الحذف نهائي وبيشمل الأسئلة ودرجات الطلاب، ومش هيتراجع عنه.</p>
                      <div className="rowActions">
                        <button className="mini danger" disabled={busy} onClick={() => removeQuiz(quiz)}>
                          {busy ? 'جاري الحذف…' : 'تأكيد حذف الكويز نهائيًا'}</button>
                        <button className="mini" disabled={busy} onClick={() => setConfirm(null)}>إلغاء</button>
                      </div>
                    </div>
                  </td></tr>}
              </React.Fragment>;
            })}</tbody></table></div>}
  </>;
}

function Doctor({ db, actions, me, say, initialTab }: { db: DB; actions: Actions; me: User; say: (m: string) => void; initialTab?: string | null }) {
  const mySubjects = db.subjects.filter(s => me.subjectIds.includes(s.id));
  const [tab, setTab] = useState(
    initialTab && ['subjects', 'addLecture', 'quizzes', 'newQuiz', 'students'].includes(initialTab)
      ? initialTab : 'subjects');
  const [subjectId, setSubjectId] = useState(mySubjects[0]?.id || '');
  const subject = mySubjects.find(s => s.id === subjectId) || mySubjects[0];
  return <main className="wrap dash">
    <h2>داش بورد {me.name}</h2><div className="rule" />
    {mySubjects.length === 0
      ? <p className="empty">لسه ما اتمنحتش أي مادة — اطلب من مسؤول النظام يمنحك موادك.</p>
      : <>
        <div className="statRow">
          <Stat n={mySubjects.length} l="مادة ممنوحة لي" />
          <Stat n={db.lectures.filter(l => me.subjectIds.includes(l.subjectId)).length} l="محاضرة" />
          <Stat n={db.quizzes.filter(q => me.subjectIds.includes(q.subjectId)).length} l="كويز" />
          <Stat n={db.attempts.filter(a => db.quizzes.find(q => q.id === a.quizId && me.subjectIds.includes(q.subjectId))).length} l="محاولة طالب" />
        </div>
        <label className="subjectPick">المادة
          <select value={subject?.id} onChange={e => setSubjectId(e.target.value)}>
            {mySubjects.map(s => <option key={s.id} value={s.id}>{s.name} ({s.code}) — {subjectPlaceLabel(db, s)}</option>)}
          </select></label>
        <Tabs tab={tab} setTab={setTab} tabs={[
          ['subjects', 'محاضرات المادة', 'محاضرات المادة المختارة'],
          ['addLecture', 'إضافة محاضرة', 'يوتيوب أو جوجل درايف'],
          ['quizzes', 'الكويزات والدرجات', 'درجات الطلاب وإجاباتهم'],
          ['newQuiz', 'كويز جديد', 'أسئلة اختيار من متعدد'],
          ['students', 'طلاب المادة', 'فتح المادة لطالب أو إغلاقها'],
        ]} />
        {subject && tab === 'subjects' && <LectureList db={db} me={me} subjectId={subject.id} canDelete actions={actions} say={say} />}
        {subject && tab === 'addLecture' && <AddLecture key={subject.id} subject={subject} actions={actions} say={say} done={() => setTab('subjects')} />}
        {subject && tab === 'quizzes' && <DoctorQuizzes db={db} actions={actions} me={me} subject={subject} say={say} />}
        {subject && tab === 'newQuiz' && <QuizBuilder key={subject.id} subject={subject} actions={actions} say={say} done={() => setTab('quizzes')} />}
        {subject && tab === 'students' && <DoctorStudents key={subject.id} db={db} actions={actions} subject={subject} say={say} />}
      </>}
  </main>;
}

// طلاب مادة الدكتور: قائمة المسجلين فعليًا + بحث آمن عن طالب معتمد
// (حتى لو من فرقة تانية) لفتح المادة له أو إغلاقها عنه. البحث والقائمة
// بـRPC على السيرفر ويرجعان اسم/برنامج/فرقة/حالة فقط — بلا بريد.
function DoctorStudents({ db, actions, subject, say }: {
  key?: string; db: DB; actions: Actions; subject: Subject; say: (m: string) => void;
}) {
  const [roster, setRoster] = useState<StudentCandidate[] | null>(null);
  const [rosterErr, setRosterErr] = useState('');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<StudentCandidate[] | null>(null);
  const [searchErr, setSearchErr] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);

  const loadRoster = React.useCallback(async () => {
    try {
      setRoster(await actions.doctorSubjectStudents(subject.id));
      setRosterErr('');
    } catch (e: any) {
      setRosterErr('تعذر تحميل طلاب المادة: ' + (e?.message || e));
    }
    // actions تتجدد كل render؛ التحميل مقصود عند تغيّر المادة فقط
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subject.id]);
  useEffect(() => { loadRoster(); }, [loadRoster]);

  const search = async (e: React.FormEvent) => {
    e.preventDefault();
    if (searching) return;
    if (query.trim().length < 2) { setSearchErr('اكتب حرفين على الأقل من اسم الطالب أو بريده'); return; }
    setSearching(true); setSearchErr('');
    try { setResults(await actions.searchStudentsForSubject(subject.id, query.trim())); }
    catch (err: any) { setResults(null); setSearchErr(err?.message || 'تعذر البحث عن طالب'); }
    finally { setSearching(false); }
  };

  const toggle = async (candidate: StudentCandidate) => {
    if (busyId) return;
    setBusyId(candidate.studentId);
    let ok = false;
    try { ok = await actions.doctorSetStudentSubject(candidate.studentId, subject.id, !candidate.enrolled); }
    catch (err: any) { say('تعذر التعديل: ' + (err?.message || err)); }
    finally { setBusyId(null); }
    if (ok) {
      say(candidate.enrolled
        ? `اتقفلت مادة «${subject.name}» عن ${candidate.name}`
        : `اتفتحت مادة «${subject.name}» لـ${candidate.name} — هتظهر له في مواده`);
      setResults(prev => prev?.map(r => r.studentId === candidate.studentId
        ? { ...r, enrolled: !r.enrolled, isExtra: !r.enrolled && !r.isDefault, isExcluded: r.enrolled && r.isDefault }
        : r) || prev);
      loadRoster();
    }
  };

  const placeOf = (c: StudentCandidate) =>
    `${c.programName || 'برنامج غير محدد'} · ${c.cohortName ? displayCohortName(c.cohortName, c.cohortNumber) : 'فرقة غير محددة'}`;
  const statusOf = (c: StudentCandidate) => c.enrolled
    ? (c.isDefault ? 'مسجل — مادة افتراضية لفرقته' : 'مسجل — مادة إضافية مفتوحة له')
    : c.isExcluded
      ? 'مش مسجل — مادة افتراضية مستبعدة عنده'
      : 'مش مسجل في المادة دي';
  const candidateRow = (c: StudentCandidate) => <tr key={c.studentId}>
    <td><b>{c.name}</b> <small dir="ltr">#{c.studentId.slice(0, 8)}</small></td>
    <td>{placeOf(c)}</td>
    <td><span className="subjectBadge">{statusOf(c)}</span></td>
    <td><button type="button" className={c.enrolled ? 'mini danger' : 'mini'}
      disabled={!!busyId} onClick={() => toggle(c)}>
      {busyId === c.studentId ? 'جاري التنفيذ…' : c.enrolled ? 'إغلاق المادة عنه' : 'فتح المادة له'}</button></td>
  </tr>;
  const head = <thead><tr><th>الطالب</th><th>البرنامج والفرقة</th><th>حالته في المادة</th><th>إجراء</th></tr></thead>;

  return <>
    <p className="muted">مادة «{subject.name}» ({subjectPlaceLabel(db, subject)}). تقدر تفتحها لأي طالب معتمد حتى لو من فرقة تانية فتظهر له كمادة إضافية بمحاضراتها وكويزاتها، وتقفلها عن أي طالب مسجل فيها. البحث بالاسم أو البريد وبيعرض الاسم والبرنامج والفرقة والحالة بس.</p>
    <form className="formCard" onSubmit={search}>
      <h3>فتح المادة لطالب</h3>
      <div className="formGrid">
        <label>ابحث عن طالب معتمد<input value={query} onChange={e => setQuery(e.target.value)}
          placeholder="اسم الطالب أو بريده (حرفان على الأقل)" /></label>
      </div>
      {searchErr && <p className="err" role="alert">{searchErr}</p>}
      <button className="btn" disabled={searching}>{searching ? 'جاري البحث…' : 'بحث'}</button>
      {results && (results.length === 0
        ? <p className="empty">مفيش طالب معتمد مطابق للبحث ده.</p>
        : <div className="tableWrap" style={{ marginTop: 18 }}><table>{head}
            <tbody>{results.map(candidateRow)}</tbody></table></div>)}
    </form>
    <h3>طلاب المادة المسجلون{roster ? ` (${roster.length})` : ''}</h3>
    {rosterErr
      ? <><p className="err" role="alert">{rosterErr}</p>
          <button type="button" className="mini" onClick={loadRoster}>إعادة المحاولة</button></>
      : roster === null
        ? <p className="empty">جاري تحميل طلاب المادة…</p>
        : roster.length === 0
          ? <p className="empty">لسه مفيش طلاب مسجلين في المادة دي — افتحها لطالب من البحث فوق.</p>
          : <div className="tableWrap"><table>{head}
              <tbody>{roster.map(candidateRow)}</tbody></table></div>}
  </>;
}

function LectureList({ db, me, subjectId, canDelete, actions, say }: { db: DB; me: User; subjectId: string; canDelete?: boolean; actions?: Actions; say?: (m: string) => void }) {
  const allowed = me.role === 'admin' || me.subjectIds.includes(subjectId);
  const isManager = !!canDelete && me.role !== 'student';
  const lectures = allowed
    ? db.lectures.filter(l => l.subjectId === subjectId
        && (isManager || detectVideo(l.url).kind !== 'link'))
    : [];
  const [playing, setPlaying] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  if (!allowed) return <p className="empty">ليست لديك صلاحية الوصول إلى هذه المادة.</p>;
  if (!lectures.length) return <p className="empty">لا توجد محاضرات بعد في هذه المادة.</p>;
  return <div className="grid2">{lectures.map(l => {
    const video = detectVideo(l.url);
    const mine = me.role === 'admin' || !l.doctorId || l.doctorId === me.id;
    return <article className="item" key={l.id}>
    <span className="tag">{video.kind === 'youtube' ? '▶ YouTube' : video.kind === 'drive' ? '📁 Google Drive' : '⚠️ رابط غير صالح'}</span>
    <h3>{l.title}</h3><p className="muted">{l.desc}</p><p className="muted">{l.date}</p>
    {video.kind === 'link'
      ? <p className="err">رابط المحاضرة غير صالح ومش ظاهر للطلاب — عدّله برابط YouTube أو Google Drive رسمي.</p>
      : playing === l.id
        ? <div className="player"><iframe src={video.embed} title={l.title} loading="lazy" referrerPolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-same-origin allow-presentation" allow="accelerometer; autoplay; encrypted-media; picture-in-picture" allowFullScreen /></div>
        : <button className="btn small" onClick={() => setPlaying(l.id)}>تشغيل المحاضرة</button>}
    {canDelete && actions && !mine &&
      <p className="muted">محاضرة زميل في نفس المادة — تعديلها وحذفها لصاحبها أو المسؤول.</p>}
    {canDelete && actions && mine && (confirmDeleteId === l.id
      ? <span className="rowActions" style={{ marginTop: 12 }}>
          <span className="err">حذف «{l.title}» نهائيًا؟</span>
          <button className="mini danger" disabled={deletingId === l.id} onClick={async () => {
            if (deletingId) return;
            setDeletingId(l.id);
            try {
              if (await actions.deleteLecture(l.id)) { setConfirmDeleteId(null); say?.('اتحذفت المحاضرة'); }
            } finally { setDeletingId(null); }
          }}>{deletingId === l.id ? 'جاري الحذف…' : 'تأكيد الحذف'}</button>
          <button className="mini" disabled={deletingId === l.id}
            onClick={() => setConfirmDeleteId(null)}>إلغاء</button>
        </span>
      : <span className="rowActions" style={{ marginTop: 12 }}>
          <button className="mini" onClick={() => setEditingId(editingId === l.id ? null : l.id)}>
            {editingId === l.id ? 'إغلاق التعديل' : 'تعديل المحاضرة'}</button>
          <button className="mini danger" onClick={() => setConfirmDeleteId(l.id)}>حذف</button>
        </span>)}
    {editingId === l.id && actions && say &&
      <EditLectureForm lecture={l} actions={actions} say={say}
        done={() => setEditingId(null)} />}
  </article>;
  })}</div>;
}

function EditLectureForm({ lecture, actions, say, done }: {
  lecture: Lecture; actions: Actions; say: (m: string) => void; done: () => void;
}) {
  const [title, setTitle] = useState(lecture.title);
  const [url, setUrl] = useState(lecture.url);
  const [desc, setDesc] = useState(lecture.desc);
  const [busy, setBusy] = useState(false);
  const detected = url ? detectVideo(url) : null;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const video = detectVideo(url);
    if (rawTooLong(title, LIMITS.title) || rawTooLong(desc, LIMITS.desc)) {
      say('العنوان أو الوصف أطول من الحد المسموح — اختصره بدل ما يتقصّ بصمت'); return;
    }
    const cleanTitle = cleanText(title, LIMITS.title);
    const cleanDesc = cleanText(desc, LIMITS.desc);
    if (!cleanTitle || video.kind === 'link') {
      say('راجع العنوان؛ اللينك لازم يكون YouTube أو Google Drive رسميًا بـHTTPS'); return;
    }
    setBusy(true);
    let ok = false;
    try {
      ok = await actions.updateLecture(lecture.id, {
        title: cleanTitle, url: video.canonical, kind: video.kind, desc: cleanDesc,
      });
    } catch (err: any) { say('تعذر حفظ التعديل: ' + (err?.message || err)); }
    finally { setBusy(false); }
    if (ok) { say('اتعدلت المحاضرة'); done(); }
  };
  return <form className="formCard" style={{ marginTop: 16 }} onSubmit={submit}>
    <h3>تعديل محاضرة «{lecture.title}»</h3>
    <div className="formGrid">
      <label>عنوان المحاضرة<input value={title} disabled={busy}
        onChange={e => setTitle(e.target.value)} required /></label>
      <label>لينك الفيديو (YouTube أو Google Drive)<input dir="ltr" type="url"
        maxLength={LIMITS.url} value={url} disabled={busy}
        onChange={e => setUrl(e.target.value)} required /></label>
      <label>وصف مختصر<input value={desc} disabled={busy}
        onChange={e => setDesc(e.target.value)} /></label>
    </div>
    {detected && detected.kind === 'link' &&
      <p className="err">⚠️ اللينك ده مش يوتيوب ولا درايف رسمي</p>}
    <div className="rowActions">
      <button className="btn small" disabled={busy}>{busy ? 'جاري الحفظ…' : 'حفظ تعديل المحاضرة'}</button>
      <button type="button" className="mini" disabled={busy} onClick={done}>إلغاء</button>
    </div>
  </form>;
}

function AddLecture({ subject, actions, say, done }: { key?: string; subject: Subject; actions: Actions; say: (m: string) => void; done: () => void }) {
  const [title, setTitle] = useState(''); const [url, setUrl] = useState(''); const [desc, setDesc] = useState('');
  const [busy, setBusy] = useState(false);
  const detected = url ? detectVideo(url) : null;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const video = detectVideo(url);
    if (rawTooLong(title, LIMITS.title) || rawTooLong(desc, LIMITS.desc)) {
      say('العنوان أو الوصف أطول من الحد المسموح — اختصره بدل ما يتقصّ بصمت'); return;
    }
    const cleanTitle = cleanText(title, LIMITS.title), cleanDesc = cleanText(desc, LIMITS.desc);
    if (!cleanTitle || video.kind === 'link') { say('راجع العنوان؛ اللينك لازم يكون YouTube أو Google Drive رسميًا بـHTTPS'); return; }
    setBusy(true);
    let ok = false;
    try { ok = await actions.addLecture({ subjectId: subject.id, title: cleanTitle, url: video.canonical, kind: video.kind, desc: cleanDesc }); }
    catch (e: any) { say('تعذر نشر المحاضرة: ' + (e?.message || e)); }
    finally { setBusy(false); }
    if (ok) { say('اتضافت المحاضرة وظهرت للطلاب'); done(); }
  };
  return <form className="formCard" onSubmit={submit}><h3>محاضرة جديدة — {subject.name}</h3>
    <div className="formGrid">
      <label>عنوان المحاضرة<input maxLength={LIMITS.title} value={title} onChange={e => setTitle(e.target.value)} required placeholder="المحاضرة الثالثة: …" /></label>
      <label>لينك الفيديو (YouTube أو Google Drive)<input dir="ltr" type="url" maxLength={LIMITS.url} value={url} onChange={e => setUrl(e.target.value)} required placeholder="https://www.youtube.com/watch?v=… أو https://drive.google.com/file/d/…" /></label>
      <label>وصف مختصر<input maxLength={LIMITS.desc} value={desc} onChange={e => setDesc(e.target.value)} /></label>
    </div>
    {detected && <p className={detected.kind === 'link' ? 'err' : 'ok'}>
      {detected.kind === 'youtube' ? '✅ اتعرف عليه: فيديو YouTube — هيتعرض في مشغل داخل الموقع'
        : detected.kind === 'drive' ? '✅ اتعرف عليه: فيديو Google Drive — هيتعرض في مشغل داخل الموقع (اتأكد إن مشاركة الملف مفتوحة)'
        : '⚠️ اللينك ده مش يوتيوب ولا درايف'}</p>}
    {detected && detected.kind !== 'link' && <div className="player"><iframe src={detected.embed} title="معاينة" loading="lazy" referrerPolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-same-origin allow-presentation" allowFullScreen /></div>}
    <button className="btn" disabled={busy}>{busy ? 'جاري النشر…' : 'نشر المحاضرة للطلاب'}</button></form>;
}

function QuizBuilder({ subject, actions, say, done, editing }: {
  key?: string; subject: Subject; actions: Actions; say: (m: string) => void; done: () => void;
  editing?: Quiz;
}) {
  const [title, setTitle] = useState(editing?.title || '');
  const [due, setDue] = useState(editing?.due || '');
  const [questions, setQuestions] = useState<Question[]>(
    editing?.questions.length
      ? editing.questions.map(q => ({ ...q, options: [...q.options] }))
      : [{ text: '', options: ['', '', '', ''], correct: 0, points: 1 }]);
  const [busy, setBusy] = useState(false);
  const setQ = (i: number, patch: Partial<Question>) => setQuestions(qs => qs.map((q, j) => j === i ? { ...q, ...patch } : q));
  const total = questions.reduce((a, q) => a + (Number(q.points) || 0), 0);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (rawTooLong(title, LIMITS.title)
        || questions.some(q => rawTooLong(q.text, LIMITS.question)
          || q.options.some(o => rawTooLong(o, LIMITS.option)))) {
      say('فيه عنوان أو سؤال أو اختيار أطول من الحد المسموح — اختصره بدل ما يتقصّ بصمت'); return;
    }
    const cleanTitle = cleanText(title, LIMITS.title);
    const cleanQuestions = questions.map(q => ({ text: cleanText(q.text, LIMITS.question), options: q.options.map(o => cleanText(o, LIMITS.option)), correct: q.correct, points: Number(q.points) }));
    if (!cleanTitle) { say('اكتب عنوان الكويز'); return; }
    if (due) {
      const parsed = new Date(`${due}T00:00:00Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(due) || Number.isNaN(parsed.getTime())
          || parsed.toISOString().slice(0, 10) !== due) {
        say('آخر موعد للكويز تاريخ غير حقيقي — اختر تاريخًا صحيحًا'); return;
      }
      if (due < cairoToday()) {
        say('آخر موعد للكويز في الماضي بتوقيت القاهرة — اختر تاريخًا من النهاردة لقدام'); return;
      }
    }
    if (!cleanQuestions.length || cleanQuestions.length > LIMITS.questions) {
      say('عدد أسئلة الكويز لازم من 1 إلى 50 سؤالًا'); return;
    }
    for (const [i, q] of cleanQuestions.entries()) {
      if (!q.text) { say(`اكتب نص السؤال ${i + 1}`); return; }
      if (q.options.length !== 4 || q.options.some(o => !o)) {
        say(`السؤال ${i + 1} لازم له 4 اختيارات مكتوبة`); return;
      }
      if (new Set(q.options.map(o => normalizeText(o))).size !== 4) {
        say(`اختيارات السؤال ${i + 1} مكررة — اكتب 4 اختيارات مختلفة`); return;
      }
      if (!Number.isInteger(q.correct) || q.correct < 0 || q.correct > 3) {
        say(`حدد الإجابة الصحيحة للسؤال ${i + 1}`); return;
      }
      if (!Number.isInteger(q.points) || q.points < 1 || q.points > 100) {
        say(`درجة السؤال ${i + 1} لازم تكون عددًا صحيحًا من 1 إلى 100 (من غير كسور)`); return;
      }
    }
    setBusy(true);
    let ok = false;
    try {
      ok = editing
        ? await actions.updateQuiz(editing.id, { title: cleanTitle, due, questions: cleanQuestions })
        : await actions.createQuiz({ subjectId: subject.id, title: cleanTitle, due, questions: cleanQuestions });
    } catch (e: any) { say('تعذر حفظ الكويز: ' + (e?.message || e)); }
    finally { setBusy(false); }
    if (ok) { say(editing ? 'اتعدل الكويز' : 'اتنشر الكويز للطلاب'); done(); }
  };
  return <form className="formCard" onSubmit={submit}><h3>{editing ? `تعديل كويز «${editing.title}»` : `كويز جديد — ${subject.name}`}</h3>
    {editing && <p className="muted">التعديل متاح قبل أول محاولة طالب بس — بعد أول تسليم الكويز بيتجمّد عشان الدرجات ما تتغيرش.</p>}
    <div className="formGrid">
      <label>عنوان الكويز<input maxLength={LIMITS.title} value={title} onChange={e => setTitle(e.target.value)} required /></label>
      <label>آخر موعد (بتوقيت القاهرة، لحد آخر اليوم)<input type="date" min={cairoToday()} value={due} onChange={e => setDue(e.target.value)} /></label>
    </div>
    {questions.map((q, i) => <fieldset className="qBox" key={i}><legend>سؤال {i + 1}</legend>
      <label>نص السؤال<input maxLength={LIMITS.question} value={q.text} onChange={e => setQ(i, { text: e.target.value })} required /></label>
      <div className="formGrid">{q.options.map((o, j) => <label key={j}>اختيار {j + 1}
        <input maxLength={LIMITS.option} value={o} onChange={e => setQ(i, { options: q.options.map((x, k) => k === j ? e.target.value : x) })} required /></label>)}</div>
      <div className="formGrid">
        <label>الإجابة الصحيحة<select value={q.correct} onChange={e => setQ(i, { correct: Number(e.target.value) })}>
          {q.options.map((_, j) => <option key={j} value={j}>اختيار {j + 1}</option>)}</select></label>
        <label>درجة السؤال<input type="number" min={1} max={100} step={1} value={q.points} onChange={e => setQ(i, { points: Number(e.target.value) })} /></label>
      </div>
      {questions.length > 1 && <button type="button" className="mini danger" onClick={() => setQuestions(qs => qs.filter((_, j) => j !== i))}>حذف السؤال</button>}
    </fieldset>)}
    <div className="actions">
      <button type="button" className="btn ghost" disabled={questions.length >= LIMITS.questions} onClick={() => setQuestions(qs => qs.length >= LIMITS.questions ? qs : [...qs, { text: '', options: ['', '', '', ''], correct: 0, points: 1 }])}>+ سؤال</button>
      <button className="btn" disabled={busy}>{busy ? 'جاري الحفظ…' : editing ? `حفظ تعديل الكويز (المجموع ${total} درجة)` : `نشر الكويز (المجموع ${total} درجة)`}</button>
      {editing && <button type="button" className="btn ghost" disabled={busy} onClick={done}>إلغاء التعديل</button>}
    </div></form>;
}

function DoctorQuizzes({ db, actions, me, subject, say }: { db: DB; actions: Actions; me: User; subject: Subject; say: (m: string) => void }) {
  const [selectedAttempt, setSelectedAttempt] = useState<string | null>(null);
  const [confirmDeleteQuizId, setConfirmDeleteQuizId] = useState<string | null>(null);
  const [editingQuizId, setEditingQuizId] = useState<string | null>(null);
  const [deletingQuizId, setDeletingQuizId] = useState<string | null>(null);
  const allowed = me.role === 'doctor' && me.subjectIds.includes(subject.id);
  const quizzes = allowed ? db.quizzes.filter(q => q.subjectId === subject.id) : [];
  const userById = new Map(db.users.map(u => [u.id, u]));
  const attemptsByQuiz = new Map<string, Attempt[]>();
  for (const a of db.attempts) {
    const list = attemptsByQuiz.get(a.quizId) || [];
    list.push(a);
    attemptsByQuiz.set(a.quizId, list);
  }
  const studentName = (a: Attempt) =>
    userById.get(a.studentId)?.name || `طالب #${a.studentId.slice(0, 8)}`;
  const exportCsv = (quiz: Quiz) => {
    // بلا عمود بريد: بريد الطلاب ما يوصلش للدكتور لا في الواجهة ولا التصدير
    const rows = [['الطالب', 'الدرجة', 'من', 'التاريخ'],
      ...(attemptsByQuiz.get(quiz.id) || []).map(a =>
        [studentName(a), String(a.score), String(a.total), a.at])];
    downloadFile(
      `${safeFileName(quiz.title.replace(/[^\p{L}\p{N} _-]/gu, ''), 'quiz')}-درجات.csv`,
      csvBlob(rows));
  };
  if (!allowed) return <p className="empty">ليست لديك صلاحية الوصول إلى درجات هذه المادة.</p>;
  if (!quizzes.length) return <p className="empty">لا توجد كويزات بعد — اعمل أول كويز من تبويب «كويز جديد».</p>;
  return <>{quizzes.map(quiz => {
    const attempts = attemptsByQuiz.get(quiz.id) || [];
    const avg = attempts.length ? (attempts.reduce((x, a) => x + a.score, 0) / attempts.length).toFixed(1) : '—';
    return <article className="card" key={quiz.id} style={{ marginBottom: 20 }}>
      <h3>{quiz.title}</h3>
      <p className="muted">{quiz.questionCount} سؤال · المجموع {quiz.totalPoints} درجة{quiz.due ? ` · ${dueLabel(quiz.due)}` : ''} · حلّه {attempts.length} طالب · المتوسط {avg}{attempts.length ? ' · دوس على اسم الطالب لعرض إجاباته' : ''}</p>
      {attempts.length
        ? <><div className="tableWrap"><table><thead><tr><th>الطالب</th><th>الدرجة</th><th>النسبة</th><th>التاريخ</th></tr></thead>
          <tbody>{attempts.map(a => <tr key={a.id}>
            <td><button className="studentLink" title="عرض إجابات الطالب"
              onClick={() => setSelectedAttempt(selectedAttempt === a.id ? null : a.id)}>
              {studentName(a)} 👁</button></td>
            <td><b>{a.score}</b> / {a.total}</td><td>{a.total ? Math.round(a.score / a.total * 100) : 0}%</td><td>{a.at}</td></tr>)}</tbody></table></div>
      {attempts.filter(a => a.id === selectedAttempt).map(a => {
        const student = userById.get(a.studentId);
        return <div className="answersBox" key={a.id}>
          <div className="answersHead">
            <h4>إجابات {student?.name || studentName(a)} — {quiz.title}</h4>
            <span className="tag">الإجمالي: {a.score} / {a.total} ({a.total ? Math.round(a.score / a.total * 100) : 0}%)</span>
            <button className="mini" onClick={() => setSelectedAttempt(null)}>إغلاق</button>
          </div>
          {quiz.questions.map((q, i) => {
            const picked = a.answers[i];
            const right = picked === q.correct;
            return <div className={`answerRow ${right ? 'right' : 'wrong'}`} key={i}>
              <p><b>سؤال {i + 1}:</b> {q.text} <span className="tag">{right ? q.points : 0} / {q.points} درجة</span></p>
              <p>{right ? '✅' : '❌'} إجابة الطالب: <b>{q.options[picked] ?? 'بدون إجابة'}</b></p>
              {!right && <p className="ok">الإجابة الصحيحة: <b>{q.options[q.correct]}</b></p>}
            </div>;
          })}
        </div>;
      })}</>
        : <p className="muted">لسه محدش حل الكويز.</p>}
      {editingQuizId === quiz.id &&
        <QuizBuilder key={quiz.id} subject={subject} actions={actions} say={say}
          editing={quiz} done={() => setEditingQuizId(null)} />}
      <div className="actions">
        <button className="btn small ghost" onClick={() => exportCsv(quiz)}>تصدير الدرجات CSV</button>
        {attempts.length === 0 && quiz.doctorId === me.id
          ? <button className="btn small ghost"
              onClick={() => setEditingQuizId(editingQuizId === quiz.id ? null : quiz.id)}>
              {editingQuizId === quiz.id ? 'إغلاق التعديل' : 'تعديل الكويز'}</button>
          : attempts.length > 0
            ? <span className="muted">الكويز اتجمّد بعد أول محاولة — تعديله مقفول عشان الدرجات ما تتغيرش</span>
            : <span className="muted">كويز زميل في نفس المادة — تعديله لصاحبه أو المسؤول</span>}
        {confirmDeleteQuizId === quiz.id
          ? <span className="rowActions">
              <span className="err">حذف «{quiz.title}» نهائيًا مع {attempts.length} محاولة ودرجاتها؟</span>
              <button className="mini danger" disabled={deletingQuizId === quiz.id} onClick={async () => {
                if (deletingQuizId) return;
                setDeletingQuizId(quiz.id);
                try {
                  if (await actions.deleteQuiz(quiz.id)) { setConfirmDeleteQuizId(null); say('اتحذف الكويز ودرجاته'); }
                } finally { setDeletingQuizId(null); }
              }}>{deletingQuizId === quiz.id ? 'جاري الحذف…' : 'تأكيد الحذف'}</button>
              <button className="mini" disabled={deletingQuizId === quiz.id}
                onClick={() => setConfirmDeleteQuizId(null)}>إلغاء</button>
            </span>
          : <button className="mini danger" onClick={() => setConfirmDeleteQuizId(quiz.id)}>حذف الكويز</button>}
      </div>
    </article>;
  })}</>;
}

/* ---------------- Student ---------------- */
function Student({ db, actions, me, say, initialTab }: { db: DB; actions: Actions; me: User; say: (m: string) => void; initialTab?: string | null }) {
  const mySubjects = db.subjects.filter(s => me.subjectIds.includes(s.id));
  const [tab, setTab] = useState(
    initialTab && ['subjects', 'quizzes', 'grades'].includes(initialTab) ? initialTab : 'subjects');
  const [subjectId, setSubjectId] = useState(mySubjects[0]?.id || '');
  const [taking, setTaking] = useState<string | null>(null);
  const [expandedAttemptId, setExpandedAttemptId] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, QuizResultRow[]>>({});
  const [resultLoading, setResultLoading] = useState<string | null>(null);
  const [resultError, setResultError] = useState<Record<string, string>>({});
  const subject = mySubjects.find(s => s.id === subjectId) || mySubjects[0];
  const myAttempts = db.attempts.filter(a => a.studentId === me.id);

  // إجابات الطالب والإجابة الصحيحة ودرجة كل سؤال — بعد التسليم فقط، عبر RPC صاحب المحاولة
  const loadResult = async (attempt: Attempt) => {
    if (results[attempt.quizId] || resultLoading === attempt.quizId) return;
    setResultLoading(attempt.quizId);
    setResultError(prev => ({ ...prev, [attempt.quizId]: '' }));
    try {
      const rows = await actions.getMyQuizResult(attempt.quizId);
      setResults(prev => ({ ...prev, [attempt.quizId]: rows }));
    } catch (e: any) {
      setResultError(prev => ({ ...prev, [attempt.quizId]: 'تعذر تحميل تفاصيل إجاباتك: ' + (e?.message || e) }));
    } finally { setResultLoading(null); }
  };
  const toggleResult = (attempt: Attempt) => {
    if (expandedAttemptId === attempt.id) { setExpandedAttemptId(null); return; }
    setExpandedAttemptId(attempt.id);
    loadResult(attempt);
  };
  const resultBox = (attempt: Attempt) => {
    const quiz = db.quizzes.find(q => q.id === attempt.quizId);
    const rows = results[attempt.quizId];
    return <div className="answersBox">
      <div className="answersHead">
        <h4>إجاباتي — {quiz?.title || 'الكويز'}</h4>
        <span className="tag">الإجمالي: {attempt.score} / {attempt.total} ({attempt.total ? Math.round(attempt.score / attempt.total * 100) : 0}%)</span>
        <button className="mini" onClick={() => setExpandedAttemptId(null)}>إغلاق</button>
      </div>
      {resultLoading === attempt.quizId
        ? <p className="muted">جاري تحميل إجاباتك ودرجة كل سؤال…</p>
        : resultError[attempt.quizId]
          ? <><p className="err" role="alert">{resultError[attempt.quizId]}</p>
              <button className="mini" onClick={() => loadResult(attempt)}>إعادة المحاولة</button></>
          : !rows || rows.length === 0
            ? <p className="muted">لسه مفيش تفاصيل إجابات متاحة للكويز ده.</p>
            : rows.map((row, index) => {
                const right = row.studentAnswer === row.correctIndex;
                return <div className={`answerRow ${right ? 'right' : 'wrong'}`} key={row.position}>
                  <p><b>سؤال {index + 1}:</b> {row.text} <span className="tag">{row.earnedPoints} / {row.points} درجة</span></p>
                  <p>{right ? '✅' : '❌'} إجابتك: <b>{row.options[row.studentAnswer] ?? 'بدون إجابة'}</b></p>
                  {!right && <p className="ok">الإجابة الصحيحة: <b>{row.options[row.correctIndex] ?? '—'}</b></p>}
                </div>;
              })}
    </div>;
  };

  return <main className="wrap dash">
    <h2>أهلًا {me.name}</h2><div className="rule" />
    <p className="muted">{facultyNameOf(db, db.programs.find(pr => pr.id === me.programId)) || 'كلية غير محددة'} · {me.program || 'برنامج غير محدد'} · {me.cohortName || cohortLabel(me.cohort)}</p>
    <>
        <div className="statRow">
          <Stat n={mySubjects.length} l="مادة مسجلة" />
          <Stat n={db.lectures.filter(l => me.subjectIds.includes(l.subjectId)).length} l="محاضرة متاحة" />
          <Stat n={myAttempts.length} l="كويز حلّيته" />
          <Stat n={myAttempts.length ? Math.round(myAttempts.reduce((a, x) => a + (x.total ? x.score / x.total : 0), 0) / myAttempts.length * 100) + '%' : '—'} l="متوسط درجاتي" />
        </div>
        <Tabs tab={tab} setTab={setTab} tabs={[
          ['subjects', 'موادي ومحاضراتي', 'محاضرات كل مادة بالفيديو'],
          ['quizzes', 'الكويزات', 'حل الكويزات قبل آخر موعد'],
          ['grades', 'درجاتي وإجاباتي', 'درجتك وتفاصيل كل سؤال'],
        ]} />
        {tab === 'subjects' && (mySubjects.length === 0
          ? <p className="empty">{!me.programId || !me.cohortId
              ? 'حسابك لسه مش مربوط ببرنامج وفرقة — تواصل مع مسؤول النظام عشان يحددهم لك.'
              : 'لسه مفيش مواد مفتوحة لحسابك — مواد فرقتك ممكن تكون لسه ما اتحددتش أو اتقفلت عنك. تواصل مع مسؤول النظام أو دكتور المادة.'}
              درجاتك السابقة موجودة في تبويب «درجاتي وإجاباتي».</p>
          : <>
          <div className="subjectChips">{mySubjects.map(s =>
            <button key={s.id} className={subject?.id === s.id ? 'on' : ''} onClick={() => setSubjectId(s.id)}>
              {s.name}
              {s.cohortId && me.cohortId && s.cohortId !== me.cohortId &&
                <span className="subjectBadge">مفتوحة من {cohortNameOf(db, s.cohortId)}</span>}
            </button>)}</div>
          {subject && <LectureList db={db} me={me} subjectId={subject.id} />}
        </>)}
        {tab === 'quizzes' && (taking
          ? <TakeQuiz db={db} actions={actions} me={me} quizId={taking} say={say}
              back={() => setTaking(null)}
              done={() => { setTaking(null); setTab('grades'); }} />
          : db.quizzes.filter(q => me.subjectIds.includes(q.subjectId)).length === 0
            ? <p className="empty">{mySubjects.length === 0
                ? 'لسه مفيش مواد مفتوحة لحسابك، فمفيش كويزات متاحة — تواصل مع مسؤول النظام.'
                : 'لسه مفيش كويزات في موادك — هتظهر هنا أول ما دكتور المادة ينشر كويز.'}</p>
          : <div className="grid2">{db.quizzes.filter(q => me.subjectIds.includes(q.subjectId)).map(quiz => {
            const done = myAttempts.find(a => a.quizId === quiz.id);
            const subj = db.subjects.find(s => s.id === quiz.subjectId);
            const overdue = quiz.due && quiz.due < cairoToday();
            return <article className="item" key={quiz.id}>
              <span className="tag">{subj?.name}{subj?.cohortId && me.cohortId && subj.cohortId !== me.cohortId ? ` · مفتوحة من ${cohortNameOf(db, subj.cohortId)}` : ''}</span><h3>{quiz.title}</h3>
              <p className="muted">{quiz.questionCount} سؤال · {quiz.totalPoints} درجة{quiz.due ? ` · ${dueLabel(quiz.due)}` : ''}</p>
              {done
                ? <><p className="ok">✅ حلّيته — درجتك {done.score} / {done.total}</p>
                    <button className="btn small ghost" onClick={() => { setTab('grades'); toggleResult(done); }}>عرض إجاباتي ودرجة كل سؤال</button></>
                : quiz.questionCount === 0
                  ? <p className="err">الكويز ده لسه بلا أسئلة — تواصل مع دكتور المادة</p>
                  : overdue
                    ? <p className="err">انتهى موعد تسليم الكويز ده</p>
                    : <button className="btn small" onClick={() => setTaking(quiz.id)}>ابدأ الكويز</button>}
            </article>;
          })}</div>)}
        {tab === 'grades' && (myAttempts.length
          ? <div className="tableWrap"><table><thead><tr><th>الكويز</th><th>المادة</th><th>الدرجة</th><th>النسبة</th><th>التاريخ</th><th>إجاباتي</th></tr></thead>
            <tbody>{myAttempts.map(a => { const quiz = db.quizzes.find(q => q.id === a.quizId); return <React.Fragment key={a.id}>
              <tr>
                <td>{quiz?.title || 'كويز مادة مقفولة'}</td><td>{db.subjects.find(s => s.id === quiz?.subjectId)?.name || 'مادة مقفولة حاليًا'}</td>
                <td><b>{a.score}</b> / {a.total}</td><td>{a.total ? Math.round(a.score / a.total * 100) : 0}%</td><td>{a.at}</td>
                <td><button className="mini" onClick={() => toggleResult(a)}>
                  {expandedAttemptId === a.id ? 'إخفاء الإجابات' : 'عرض إجاباتي 👁'}</button></td></tr>
              {expandedAttemptId === a.id && <tr className="expandedRow"><td colSpan={6}>{resultBox(a)}</td></tr>}
            </React.Fragment>; })}</tbody></table></div>
          : <p className="empty">لسه ما حلّيتش كويزات.</p>)}
    </>
  </main>;
}

function TakeQuiz({ db, actions, me, quizId, say, done, back }: { db: DB; actions: Actions; me: User; quizId: string; say: (m: string) => void; done: () => void; back?: () => void }) {
  const quiz = db.quizzes.find(q => q.id === quizId);
  const [questions, setQuestions] = useState<Question[] | null>(null);
  const [answers, setAnswers] = useState<number[]>([]);
  const [loadErr, setLoadErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let cancelled = false;
    actions.getQuizQuestions(quizId)
      .then(qs => { if (!cancelled) { setQuestions(qs); setAnswers(qs.map(() => -1)); } })
      .catch((e: any) => { if (!cancelled) setLoadErr(e?.message || 'تعذر تحميل أسئلة الكويز'); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quizId]);
  const backBtn = back
    ? <p style={{ textAlign: 'center' }}>
        <button type="button" className="mini" onClick={back}>← رجوع لقائمة الكويزات</button>
      </p> : null;
  if (!quiz || me.role !== 'student' || !me.subjectIds.includes(quiz.subjectId))
    return <><p className="empty">الكويز غير متاح لحسابك.</p>{backBtn}</>;
  if (db.attempts.some(a => a.quizId === quiz.id && a.studentId === me.id))
    return <><p className="empty">سبق أن سلّمت هذا الكويز، ولا يمكن حله مرة أخرى.</p>{backBtn}</>;
  if (quiz.due && quiz.due < cairoToday())
    return <><p className="empty">انتهى موعد تسليم هذا الكويز (بتوقيت القاهرة).</p>{backBtn}</>;
  if (loadErr) return <><p className="empty">تعذر تحميل الكويز: {loadErr}</p>{backBtn}</>;
  if (!questions) return <><p className="empty">جاري تحميل أسئلة الكويز…</p>{backBtn}</>;
  if (questions.length === 0)
    return <><p className="empty">الكويز ده لسه بلا أسئلة — تواصل مع دكتور المادة.</p>{backBtn}</>;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (answers.some(a => a < 0)) { say('جاوب على كل الأسئلة الأول'); return; }
    setBusy(true);
    try {
      const { score, total } = await actions.submitQuiz(quiz.id, answers);
      say(`اتسلم الكويز — درجتك ${score} / ${total}`);
      done();
    } catch (err: any) {
      say('تعذر تسليم الكويز: ' + (err?.message || err));
    } finally { setBusy(false); }
  };
  return <form className="formCard" onSubmit={submit}>
    {back && <button type="button" className="mini" disabled={busy} onClick={back}
      style={{ marginBottom: 12 }}>← رجوع لقائمة الكويزات من غير تسليم</button>}
    <h3>{quiz.title}</h3>
    {questions.map((q, i) => <fieldset className="qBox" key={i}>
      <legend>سؤال {i + 1} · {q.points} درجة</legend><p><b>{q.text}</b></p>
      {q.options.map((o, j) => <label key={j} className="check block">
        <input type="radio" name={`q${i}`} checked={answers[i] === j}
          onChange={() => setAnswers(a => a.map((x, k) => k === i ? j : x))} /> {o}</label>)}
    </fieldset>)}
    <button className="btn" disabled={busy}>{busy ? 'جاري التسليم والتصحيح…' : 'تسليم الكويز'}</button></form>;
}

/* ---------------- وضع معاينة محلي (DEV فقط) ----------------
 * ?demo=admin|doctor|student|register|login|home (+ &tab= اختياري)
 * بيانات تجريبية غنية داخل App لالتقاط سكرينات كل الشاشات والتبويبات
 * دون Supabase أو جلسات. DEMO_MODE تبقى null في production build
 * (import.meta.env.DEV = false) فيُحذف هذا القسم من الـbundle.
 * كل الإجراءات محلية على state: نفس منطق enrolled/excluded/extra
 * ومادة لفرقة واحدة وكليتان ثابتتان، بلا أي اتصال بالشبكة.
 */

const DEMO_YOUTUBE = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ';
const DEMO_DRIVE = 'https://drive.google.com/file/d/1TTUDemoLectureFileIdForPreviewOnly/view';

// اشتقاق العرض من المصدر الواحد: مواد الفرقة من subjects.cohortId،
// ومواد الطالب الفعلية = (افتراضية فرقته − المستبعدة) ∪ الإضافية.
function computeDemoDb(db: DB): DB {
  const faculties = sortFaculties(db.faculties);
  const programs = sortPrograms(db.programs.map(program => ({
    ...program,
    facultyName: faculties.find(f => f.id === program.facultyId)?.name || program.facultyName,
  })));
  const subjects = db.subjects.map(subject => ({
    ...subject,
    program: programs.find(pr => pr.id === subject.programId)?.name || subject.program,
  }));
  const cohortSubjects: CohortSubject[] = subjects
    .filter(subject => subject.cohortId)
    .map(subject => ({
      cohortId: subject.cohortId,
      programId: subject.programId,
      program: subject.program,
      cohort: db.cohorts.find(c => c.id === subject.cohortId)?.cohortNumber,
      subjectId: subject.id,
    }));
  const users = db.users.map(user => {
    const program = programs.find(pr => pr.id === user.programId);
    const cohort = db.cohorts.find(c => c.id === user.cohortId);
    const base = {
      ...user,
      program: program?.name || user.program,
      cohort: cohort?.cohortNumber ?? user.cohort,
      cohortName: cohort ? displayCohortName(cohort.name, cohort.cohortNumber) : user.cohortName,
    };
    if (user.role !== 'student') return base;
    const defaults = cohortSubjects
      .filter(cs => cs.cohortId === user.cohortId)
      .map(cs => cs.subjectId)
      .filter(id => !user.excludedSubjectIds.includes(id));
    return { ...base, subjectIds: [...new Set([...defaults, ...user.extraSubjectIds])] };
  });
  const decorateRequest = (r: RegistrationRequest): RegistrationRequest => {
    const program = programs.find(pr => pr.id === r.programId);
    const cohort = db.cohorts.find(c => c.id === r.cohortId);
    return {
      ...r, program: program?.name || r.program,
      cohort: cohort?.cohortNumber ?? r.cohort,
      cohortName: cohort ? displayCohortName(cohort.name, cohort.cohortNumber) : r.cohortName,
    };
  };
  return {
    ...db, faculties, programs, subjects, cohortSubjects, users,
    registrationRequests: db.registrationRequests.map(decorateRequest),
    rejectedRequests: db.rejectedRequests.map(decorateRequest),
  };
}

function makeDemoDb(): DB {
  const faculties: Faculty[] = [
    { id: 'demo-faculty-industry', slot: 1, name: 'كلية تكنولوجيا الصناعة والطاقة', description: 'برامج تطبيقية تربط الدراسة بالورش والمعامل وخطوط الإنتاج.', sortOrder: 1 },
    { id: 'demo-faculty-tourism', slot: 2, name: 'كلية تكنولوجيا الخدمات الفندقية والسياحية', description: 'برامج مهنية في الضيافة والسياحة في قلب الأقصر.', sortOrder: 2 },
  ];
  const programDefs: [string, string, number][] = [
    ['demo-program-wood', 'تكنولوجيا الصناعات الخشبية', 0],
    ['demo-program-foodtech', 'تكنولوجيا التصنيع الغذائي', 0],
    ['demo-program-tour', 'تكنولوجيا خدمات السياحة والسفر', 1],
    ['demo-program-hotel', 'تكنولوجيا الخدمات الفندقية', 1],
    ['demo-program-fb', 'تكنولوجيا الأغذية والمشروبات', 1],
  ];
  const programs: Program[] = programDefs.map(([id, name, facultyIndex], i) => ({
    id, name, facultyId: faculties[facultyIndex].id,
    facultyName: faculties[facultyIndex].name,
    description: faculties[facultyIndex].description, sortOrder: i + 1,
  }));
  const cohorts: Cohort[] = programs.flatMap(program =>
    [1, 2, 3, 4].map(n => ({
      id: `${program.id}-cohort-${n}`, programId: program.id,
      name: `الفرقة ${ORDINALS[n - 1]}`, cohortNumber: n, sortOrder: n,
    })));
  const cohortId = (programIndex: number, n: number) => `${programs[programIndex].id}-cohort-${n}`;
  // [code, name, programIndex, cohortNumber] — كل مادة لفرقة واحدة فقط
  const subjectDefs: [string, string, number, number][] = [
    ['WOOD101', 'مقدمة في تكنولوجيا الأخشاب', 0, 1],
    ['WOOD102', 'الرسم الهندسي والورش', 0, 1],
    ['WOOD201', 'خواص الأخشاب واختبارات الجودة', 0, 2],
    ['WOOD202', 'مواد وتشطيبات الأثاث', 0, 2],
    ['WOOD301', 'تصميم الأثاث الحديث', 0, 3],
    ['WOOD401', 'مشروع التخرج التطبيقي', 0, 4],
    ['FOOD101', 'أساسيات التصنيع الغذائي', 1, 1],
    ['FOOD102', 'كيمياء الأغذية', 1, 1],
    ['FOOD201', 'حفظ وتعبئة الأغذية', 1, 2],
    ['FOOD301', 'الجودة وسلامة الغذاء', 1, 3],
    ['TOUR101', 'مدخل إلى صناعة السياحة', 2, 1],
    ['TOUR102', 'الجغرافيا السياحية', 2, 1],
    ['TOUR201', 'الإرشاد السياحي', 2, 2],
    ['TOUR301', 'إدارة الرحلات والفعاليات', 2, 3],
    ['HOTEL101', 'أساسيات الضيافة الفندقية', 3, 1],
    ['HOTEL102', 'خدمة العملاء في الفنادق', 3, 1],
    ['HOTEL201', 'إدارة المكاتب الأمامية', 3, 2],
    ['HOTEL301', 'إدارة المنشآت الفندقية', 3, 3],
    ['FB101', 'أساسيات الأغذية والمشروبات', 4, 1],
    ['FB201', 'تشغيل المطاعم', 4, 2],
    ['FB301', 'إدارة المطاعم والكافيهات', 4, 3],
  ];
  const subjects: Subject[] = subjectDefs.map(([code, name, programIndex, n]) => ({
    id: `demo-subject-${code.toLowerCase()}`, code, name,
    programId: programs[programIndex].id, program: programs[programIndex].name,
    cohortId: cohortId(programIndex, n), level: `المستوى ${ORDINALS[n - 1]}`,
  }));
  const subjectId = (code: string) => `demo-subject-${code.toLowerCase()}`;
  const user = (partial: Partial<User> & Pick<User, 'id' | 'name' | 'email' | 'role'>): User => ({
    status: 'approved', subjectIds: [], extraSubjectIds: [], excludedSubjectIds: [], ...partial,
  });
  const users: User[] = [
    user({ id: 'demo-admin', name: 'مسؤول النظام', email: 'admin@ttu.edu.eg', role: 'admin' }),
    user({ id: 'demo-doctor-ahmed', name: 'د. أحمد سامي', email: 'ahmed.samy@ttu.edu.eg', role: 'doctor',
      subjectIds: ['WOOD101', 'WOOD201', 'WOOD202', 'TOUR101'].map(subjectId) }),
    user({ id: 'demo-doctor-mona', name: 'د. منى خالد', email: 'mona.khaled@ttu.edu.eg', role: 'doctor',
      subjectIds: ['FOOD101', 'FOOD201', 'HOTEL201'].map(subjectId) }),
    user({ id: 'demo-doctor-karim', name: 'د. كريم عادل', email: 'karim.adel@ttu.edu.eg', role: 'doctor',
      subjectIds: ['TOUR201', 'FB201'].map(subjectId) }),
    user({ id: 'demo-doctor-sara', name: 'د. سارة نبيل', email: 'sara.nabil@ttu.edu.eg', role: 'doctor',
      subjectIds: ['HOTEL101', 'FB101'].map(subjectId) }),
    // طالب المعاينة: فرقة ثانية أخشاب + مادة فرقة ثالثة مفتوحة له إضافية
    user({ id: 'demo-student-youssef', name: 'يوسف محمد', email: 'youssef.mohamed@ttu.edu.eg', role: 'student',
      programId: programs[0].id, cohortId: cohortId(0, 2), extraSubjectIds: [subjectId('WOOD301')] }),
    user({ id: 'demo-student-omar', name: 'عمر خالد', email: 'omar.khaled@ttu.edu.eg', role: 'student',
      programId: programs[0].id, cohortId: cohortId(0, 1) }),
    user({ id: 'demo-student-fatma', name: 'فاطمة علي', email: 'fatma.ali@ttu.edu.eg', role: 'student',
      programId: programs[0].id, cohortId: cohortId(0, 1) }),
    user({ id: 'demo-student-mariam', name: 'مريم حسن', email: 'mariam.hassan@ttu.edu.eg', role: 'student',
      programId: programs[0].id, cohortId: cohortId(0, 2), excludedSubjectIds: [subjectId('WOOD202')] }),
    user({ id: 'demo-student-ali', name: 'علي سامح', email: 'ali.sameh@ttu.edu.eg', role: 'student',
      programId: programs[0].id, cohortId: cohortId(0, 2) }),
    user({ id: 'demo-student-nour', name: 'نور الدين وليد', email: 'nour.walid@ttu.edu.eg', role: 'student',
      programId: programs[0].id, cohortId: cohortId(0, 3) }),
    user({ id: 'demo-student-heba', name: 'هبة محمود', email: 'heba.mahmoud@ttu.edu.eg', role: 'student',
      programId: programs[1].id, cohortId: cohortId(1, 1) }),
    // طالب سياحة فرقة أولى مفتوحة له مادة أخشاب فرقة ثانية (فتح الدكتور)
    user({ id: 'demo-student-karim', name: 'كريم وليد', email: 'karim.walid@ttu.edu.eg', role: 'student',
      programId: programs[2].id, cohortId: cohortId(2, 1), extraSubjectIds: [subjectId('WOOD201')] }),
    user({ id: 'demo-student-salama', name: 'سلمى أحمد', email: 'salma.ahmed@ttu.edu.eg', role: 'student',
      programId: programs[2].id, cohortId: cohortId(2, 1) }),
    user({ id: 'demo-student-hassan', name: 'حسن إبراهيم', email: 'hassan.ibrahim@ttu.edu.eg', role: 'student',
      programId: programs[3].id, cohortId: cohortId(3, 2) }),
    user({ id: 'demo-student-dina', name: 'دينا مصطفى', email: 'dina.mostafa@ttu.edu.eg', role: 'student',
      programId: programs[4].id, cohortId: cohortId(4, 2) }),
  ];
  const lectures: Lecture[] = [
    ['demo-lecture-1', 'WOOD201', 'demo-doctor-ahmed', 'المحاضرة الأولى: تركيب الخشب وخواصه', DEMO_YOUTUBE, 'youtube', '2026-12-20', 'مقدمة في تركيب الأخشاب الطبيعية وخواصها الفيزيائية والميكانيكية.'],
    ['demo-lecture-2', 'WOOD201', 'demo-doctor-ahmed', 'المحاضرة الثانية: اختبارات الجودة والرطوبة', DEMO_DRIVE, 'drive', '2026-12-24', 'قياس نسبة الرطوبة واختبارات التحمل في المعمل.'],
    ['demo-lecture-3', 'WOOD202', 'demo-doctor-ahmed', 'المحاضرة الأولى: خامات التشطيب الحديثة', DEMO_YOUTUBE, 'youtube', '2026-12-21', 'أنواع الدهانات والقشرة والتشطيبات المستخدمة في الأثاث.'],
    ['demo-lecture-4', 'WOOD301', 'demo-doctor-ahmed', 'المحاضرة الأولى: أسس تصميم الأثاث', DEMO_YOUTUBE, 'youtube', '2026-12-22', 'النسب والأبعاد القياسية في تصميم قطع الأثاث.'],
    ['demo-lecture-5', 'WOOD101', 'demo-doctor-ahmed', 'المحاضرة الأولى: مدخل إلى صناعة الأخشاب', DEMO_YOUTUBE, 'youtube', '2026-12-18', 'نشأة الصناعات الخشبية وسوق العمل في مصر.'],
    ['demo-lecture-6', 'TOUR101', 'demo-doctor-ahmed', 'المحاضرة الأولى: مفهوم السياحة وأنواعها', DEMO_DRIVE, 'drive', '2026-12-19', 'تعريف السياحة وتصنيفاتها وأهميتها الاقتصادية.'],
    ['demo-lecture-7', 'FOOD101', 'demo-doctor-mona', 'المحاضرة الأولى: خطوط إنتاج الأغذية', DEMO_YOUTUBE, 'youtube', '2026-12-20', 'مراحل التصنيع الغذائي من الاستلام حتى التعبئة.'],
    ['demo-lecture-8', 'HOTEL201', 'demo-doctor-mona', 'المحاضرة الأولى: دورة النزيل في الفندق', DEMO_YOUTUBE, 'youtube', '2026-12-23', 'من الحجز حتى المغادرة: مهام المكاتب الأمامية.'],
  ].map(([id, code, doctorId, title, url, kind, date, desc]) => ({
    id, subjectId: subjectId(code), doctorId, title, url,
    kind: kind as Lecture['kind'], date, desc,
  }));
  const quiz = (id: string, code: string, doctorId: string, title: string, due: string,
    questions: [string, string[], number, number][]): Quiz => ({
    id, subjectId: subjectId(code), doctorId, title, due,
    questions: questions.map(([text, options, correct, points]) => ({ text, options, correct, points })),
    questionCount: questions.length,
    totalPoints: questions.reduce((a, q) => a + q[3], 0),
  });
  const quizzes: Quiz[] = [
    quiz('demo-quiz-wood201', 'WOOD201', 'demo-doctor-ahmed', 'كويز خواص الأخشاب — الأسبوع الرابع', '2027-01-15', [
      ['ما نسبة الرطوبة المناسبة للخشب المستخدم في الأثاث الداخلي؟', ['أقل من 2%', 'من 8% إلى 12%', 'من 25% إلى 30%', 'أكثر من 40%'], 1, 5],
      ['أي اختبار يقيس مقاومة الخشب للانحناء؟', ['اختبار الشد', 'اختبار الصلادة', 'اختبار الانحناء الاستاتيكي', 'اختبار الرطوبة'], 2, 5],
      ['عيب «العقد» في الخشب يؤثر أساسًا على…', ['اللون فقط', 'المقاومة الميكانيكية', 'الرائحة', 'الوزن فقط'], 1, 5],
    ]),
    quiz('demo-quiz-wood202', 'WOOD202', 'demo-doctor-ahmed', 'كويز مواد وتشطيبات الأثاث', '2027-01-20', [
      ['أي تشطيب يعطي لمعانًا عاليًا وحماية قوية؟', ['الزيت الطبيعي', 'البولي يوريثان', 'الشمع', 'الدهان المائي الخفيف'], 1, 5],
      ['القشرة الخشبية تُستخدم أساسًا من أجل…', ['تقليل الوزن', 'المظهر الجمالي بتكلفة أقل', 'زيادة الرطوبة', 'العزل الحراري'], 1, 5],
    ]),
    quiz('demo-quiz-wood301', 'WOOD301', 'demo-doctor-ahmed', 'كويز أسس تصميم الأثاث', '2027-01-18', [
      ['الارتفاع القياسي لسطح مكتب العمل تقريبًا…', ['45 سم', '60 سم', '75 سم', '100 سم'], 2, 5],
      ['أول خطوة في تصميم قطعة أثاث هي…', ['اختيار اللون', 'دراسة الوظيفة والمستخدم', 'شراء الخامات', 'التشطيب'], 1, 5],
    ]),
    quiz('demo-quiz-tour101', 'TOUR101', 'demo-doctor-ahmed', 'كويز مدخل السياحة', '2027-01-12', [
      ['السياحة الداخلية تعني…', ['سفر المواطنين داخل بلدهم', 'استقبال أجانب', 'السفر للخارج', 'سياحة المؤتمرات فقط'], 0, 5],
    ]),
    quiz('demo-quiz-food101', 'FOOD101', 'demo-doctor-mona', 'كويز أساسيات التصنيع الغذائي', '2027-01-14', [
      ['البسترة تهدف أساسًا إلى…', ['تحسين اللون', 'قتل الميكروبات الممرضة', 'زيادة السكر', 'التجفيف'], 1, 5],
    ]),
  ];
  const attempts: Attempt[] = [
    { id: 'demo-attempt-1', quizId: 'demo-quiz-wood201', studentId: 'demo-student-youssef', answers: [1, 2, 0], score: 10, total: 15, at: '2026-12-28' },
    { id: 'demo-attempt-2', quizId: 'demo-quiz-wood201', studentId: 'demo-student-mariam', answers: [1, 2, 1], score: 15, total: 15, at: '2026-12-28' },
    { id: 'demo-attempt-3', quizId: 'demo-quiz-wood201', studentId: 'demo-student-ali', answers: [0, 2, 1], score: 10, total: 15, at: '2026-12-29' },
    { id: 'demo-attempt-4', quizId: 'demo-quiz-wood201', studentId: 'demo-student-karim', answers: [1, 1, 1], score: 10, total: 15, at: '2026-12-29' },
    { id: 'demo-attempt-5', quizId: 'demo-quiz-tour101', studentId: 'demo-student-karim', answers: [0], score: 5, total: 5, at: '2026-12-27' },
    { id: 'demo-attempt-6', quizId: 'demo-quiz-tour101', studentId: 'demo-student-salama', answers: [1], score: 0, total: 5, at: '2026-12-27' },
  ];
  const registrationRequests: RegistrationRequest[] = [
    { id: 'demo-request-1', name: 'محمود سامح', email: 'mahmoud.sameh@ttu.edu.eg',
      programId: programs[0].id, cohortId: cohortId(0, 1),
      subjectIds: [subjectId('WOOD101'), subjectId('WOOD102'), subjectId('WOOD201')], createdAt: '2026-12-30' },
    { id: 'demo-request-2', name: 'آية خالد', email: 'aya.khaled@ttu.edu.eg',
      programId: programs[2].id, cohortId: cohortId(2, 2),
      subjectIds: [subjectId('TOUR201')], createdAt: '2026-12-30' },
    { id: 'demo-request-3', name: 'عبدالله رضا', email: 'abdullah.reda@ttu.edu.eg',
      programId: programs[3].id, cohortId: cohortId(3, 1),
      subjectIds: [subjectId('HOTEL101')], createdAt: '2026-12-31' },
  ];
  const rejectedRequests: RegistrationRequest[] = [
    { id: 'demo-request-4', name: 'زياد عمرو', email: 'ziad.amr@ttu.edu.eg',
      programId: programs[1].id, cohortId: cohortId(1, 1),
      subjectIds: [subjectId('FOOD101'), subjectId('FOOD102')], createdAt: '2026-12-26' },
  ];
  return computeDemoDb({
    faculties, programs, cohorts, users, subjects, cohortSubjects: [],
    lectures, quizzes, attempts, registrationRequests, rejectedRequests,
    unapprovedDoctors: [{
      id: 'demo-doctor-pending', name: 'د. منى سامي', email: 'mona.samy@ttu.edu.eg',
      role: 'doctor', status: 'pending', subjectIds: [],
      extraSubjectIds: [], excludedSubjectIds: [],
    }],
  });
}

function DemoApp({ mode }: { mode: DemoMode }) {
  const [db, setDb] = useState<DB>(() => makeDemoDb());
  const [view, setView] = useState<'home' | 'login' | 'dash'>(
    mode === 'home' ? 'home' : mode === 'login' || mode === 'register' ? 'login' : 'dash');
  const [toast, setToast] = useState('');
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const say = useCallback((m: string) => {
    setToast(m);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 4000);
  }, []);
  const meId = mode === 'admin' ? 'demo-admin'
    : mode === 'doctor' ? 'demo-doctor-ahmed' : 'demo-student-youssef';
  const me = db.users.find(u => u.id === meId) || db.users[0];
  const dbRef = useRef(db);
  dbRef.current = db;
  const update = (fn: (draft: DB) => DB) => setDb(prev => {
    const next = computeDemoDb(fn(prev));
    dbRef.current = next; // بحث/قائمة الدكتور يقرآن أحدث حالة فورًا
    return next;
  });
  let counter = useRef(1000);
  const uid = (prefix: string) => `demo-${prefix}-${counter.current++}`;

  const setStudentSubjectLocal = (draft: DB, studentId: string, subjectId: string, enrolled: boolean): DB => ({
    ...draft,
    users: draft.users.map(u => {
      if (u.id !== studentId || u.role !== 'student') return u;
      const isDefault = draft.subjects.some(s => s.id === subjectId && s.cohortId === u.cohortId);
      return enrolled
        ? {
            ...u,
            excludedSubjectIds: u.excludedSubjectIds.filter(id => id !== subjectId),
            extraSubjectIds: isDefault ? u.extraSubjectIds.filter(id => id !== subjectId)
              : [...new Set([...u.extraSubjectIds, subjectId])],
          }
        : {
            ...u,
            extraSubjectIds: u.extraSubjectIds.filter(id => id !== subjectId),
            excludedSubjectIds: isDefault
              ? [...new Set([...u.excludedSubjectIds, subjectId])] : u.excludedSubjectIds,
          };
    }),
  });
  const candidateOf = (student: User, subjectId: string): StudentCandidate => {
    const isDefault = dbRef.current.subjects.some(s => s.id === subjectId && s.cohortId === student.cohortId);
    const isExtra = student.extraSubjectIds.includes(subjectId);
    const isExcluded = student.excludedSubjectIds.includes(subjectId);
    return {
      studentId: student.id, name: student.name, programName: student.program,
      cohortName: dbRef.current.cohorts.find(c => c.id === student.cohortId)?.name,
      cohortNumber: student.cohort,
      enrolled: isExtra || (isDefault && !isExcluded),
      isDefault, isExtra, isExcluded,
    };
  };

  const actions: Actions = {
    toggleAssign: async (user, subjectId) => {
      if (user.role === 'student') {
        update(draft => setStudentSubjectLocal(draft, user.id, subjectId, !user.subjectIds.includes(subjectId)));
      } else {
        update(draft => ({
          ...draft,
          users: draft.users.map(u => u.id === user.id
            ? { ...u, subjectIds: u.subjectIds.includes(subjectId)
                ? u.subjectIds.filter(id => id !== subjectId) : [...u.subjectIds, subjectId] }
            : u),
        }));
      }
      return true;
    },
    toggleCohortSubject: async (cohortId, subjectId, has) => {
      const subject = db.subjects.find(x => x.id === subjectId);
      if (subject?.cohortId && subject.cohortId !== cohortId) {
        say(`المادة «${subject.name}» مربوطة بـ${cohortNameOf(db, subject.cohortId)} أصلًا — انقلها من تبويب «المواد»`);
        return false;
      }
      if (has) {
        say(`المادة «${subject?.name || ''}» لازم تفضل مربوطة بفرقة — انقلها لفرقة تانية من تبويب «المواد» أو احذف المادة نفسها`);
        return false;
      }
      update(draft => ({
        ...draft,
        subjects: draft.subjects.map(x => x.id === subjectId
          ? { ...x, cohortId } : x),
      }));
      return true;
    },
    setStudentCohort: async (student, programId, cohortId) => {
      update(draft => ({
        ...draft,
        users: draft.users.map(u => u.id === student.id
          ? { ...u, programId, cohortId, excludedSubjectIds: [] } : u),
      }));
      return true;
    },
    approveRequest: async (req) => {
      update(draft => {
        const defaults = draft.subjects.filter(x => x.cohortId === req.cohortId).map(x => x.id);
        const chosen = req.subjectIds.length ? req.subjectIds : defaults;
        const student: User = {
          id: req.id, name: req.name, email: req.email, role: 'student', status: 'approved',
          programId: req.programId, cohortId: req.cohortId, subjectIds: [],
          extraSubjectIds: chosen.filter(id => !defaults.includes(id)),
          excludedSubjectIds: defaults.filter(id => !chosen.includes(id)),
        };
        return {
          ...draft,
          users: [...draft.users.filter(u => u.id !== req.id), student],
          registrationRequests: draft.registrationRequests.filter(r => r.id !== req.id),
          rejectedRequests: draft.rejectedRequests.filter(r => r.id !== req.id),
        };
      });
      return true;
    },
    rejectRequest: async (req) => {
      update(draft => ({
        ...draft,
        registrationRequests: draft.registrationRequests.filter(r => r.id !== req.id),
        rejectedRequests: [...draft.rejectedRequests, req],
      }));
      return true;
    },
    restoreRequest: async (req) => {
      update(draft => ({
        ...draft,
        rejectedRequests: draft.rejectedRequests.filter(r => r.id !== req.id),
        registrationRequests: [...draft.registrationRequests, req],
      }));
      return true;
    },
    createAccount: async (input) => {
      update(draft => ({
        ...draft,
        users: [...draft.users, {
          id: uid('user'), name: input.name, email: input.email, role: input.role,
          status: 'approved', programId: input.programId, cohortId: input.cohortId,
          subjectIds: [], extraSubjectIds: [], excludedSubjectIds: [],
        }],
      }));
      return { ok: true };
    },
    importAccounts: async (rows, onProgress) => {
      update(draft => ({
        ...draft,
        users: [...draft.users, ...rows.map(row => ({
          id: uid('user'), name: row.name, email: row.email, role: row.role,
          status: 'approved' as Status, programId: row.programId, cohortId: row.cohortId,
          subjectIds: row.role === 'doctor' ? row.subjectIds : [],
          extraSubjectIds: row.role === 'student' ? row.subjectIds : [],
          excludedSubjectIds: [],
        }))],
      }));
      onProgress(rows.length, rows.length);
      return { created: rows, partial: [], uncertain: [], failed: [] };
    },
    deleteUser: async (id) => {
      update(draft => ({
        ...draft,
        users: draft.users.filter(u => u.id !== id),
        registrationRequests: draft.registrationRequests.filter(r => r.id !== id),
        rejectedRequests: draft.rejectedRequests.filter(r => r.id !== id),
        attempts: draft.attempts.filter(a => a.studentId !== id),
        // زي DB: محاضرات/كويزات الدكتور المحذوف تبقى يتيمة بلا دكتور
        lectures: draft.lectures.map(l => l.doctorId === id ? { ...l, doctorId: '' } : l),
        quizzes: draft.quizzes.map(q => q.doctorId === id ? { ...q, doctorId: '' } : q),
      }));
      return true;
    },
    addProgram: async (input) => {
      update(draft => ({
        ...draft,
        programs: [...draft.programs, {
          id: uid('program'), name: input.name, facultyId: input.facultyId,
          facultyName: draft.faculties.find(f => f.id === input.facultyId)?.name || '',
          description: input.description, sortOrder: input.sortOrder,
        }],
      }));
      return true;
    },
    updateProgram: async (id, input) => {
      update(draft => ({
        ...draft,
        programs: draft.programs.map(pr => pr.id === id ? { ...pr, ...input } : pr),
      }));
      return true;
    },
    deleteProgram: async (id) => {
      update(draft => ({ ...draft, programs: draft.programs.filter(pr => pr.id !== id) }));
      return true;
    },
    addCohort: async (input) => {
      update(draft => ({
        ...draft,
        cohorts: [...draft.cohorts, { id: uid('cohort'), ...input }],
      }));
      return true;
    },
    updateCohort: async (id, input) => {
      update(draft => ({
        ...draft,
        cohorts: draft.cohorts.map(c => c.id === id ? { ...c, ...input } : c),
      }));
      return true;
    },
    deleteCohort: async (id) => {
      update(draft => ({ ...draft, cohorts: draft.cohorts.filter(c => c.id !== id) }));
      return true;
    },
    addSubject: async (input) => {
      update(draft => ({
        ...draft,
        subjects: [...draft.subjects, {
          id: uid('subject'), code: input.code, name: input.name,
          programId: input.programId,
          program: draft.programs.find(pr => pr.id === input.programId)?.name || '',
          cohortId: input.cohortId, level: input.level,
        }],
      }));
      return true;
    },
    updateSubject: async (id, input) => {
      update(draft => ({
        ...draft,
        subjects: draft.subjects.map(x => x.id === id ? {
          ...x, code: input.code, name: input.name, programId: input.programId,
          cohortId: input.cohortId, level: input.level,
        } : x),
      }));
      return true;
    },
    deleteSubject: async (id) => {
      update(draft => ({ ...draft, subjects: draft.subjects.filter(x => x.id !== id) }));
      return true;
    },
    updateFaculty: async (id, input) => {
      update(draft => ({
        ...draft,
        faculties: draft.faculties.map(f => f.id === id ? { ...f, ...input } : f),
      }));
      return true;
    },
    addLecture: async (input) => {
      update(draft => ({
        ...draft,
        lectures: [{
          id: uid('lecture'), subjectId: input.subjectId, doctorId: me.id,
          title: input.title, url: input.url, kind: input.kind,
          date: cairoToday(), desc: input.desc,
        }, ...draft.lectures],
      }));
      return true;
    },
    deleteLecture: async (id) => {
      update(draft => ({ ...draft, lectures: draft.lectures.filter(l => l.id !== id) }));
      return true;
    },
    updateLecture: async (id, input) => {
      update(draft => ({
        ...draft,
        lectures: draft.lectures.map(l => l.id === id
          ? { ...l, title: input.title, url: input.url, kind: input.kind, desc: input.desc } : l),
      }));
      return true;
    },
    setDoctorStatus: async (id, status) => {
      update(draft => ({
        ...draft,
        users: status === 'approved'
          ? [...draft.users, ...draft.unapprovedDoctors
              .filter(u => u.id === id).map(u => ({ ...u, status }))]
          : draft.users,
        unapprovedDoctors: draft.unapprovedDoctors
          .filter(u => u.id !== id || status !== 'approved')
          .map(u => u.id === id ? { ...u, status } : u),
      }));
      return true;
    },
    createQuiz: async (input) => {
      update(draft => ({
        ...draft,
        quizzes: [{
          id: uid('quiz'), subjectId: input.subjectId, doctorId: me.id,
          title: input.title, due: input.due, questions: input.questions,
          questionCount: input.questions.length,
          totalPoints: input.questions.reduce((a, q) => a + q.points, 0),
        }, ...draft.quizzes],
      }));
      return true;
    },
    deleteQuiz: async (id) => {
      update(draft => ({
        ...draft,
        quizzes: draft.quizzes.filter(q => q.id !== id),
        attempts: draft.attempts.filter(a => a.quizId !== id),
      }));
      return true;
    },
    updateQuiz: async (id, input) => {
      update(draft => ({
        ...draft,
        quizzes: draft.quizzes.map(q => q.id === id ? {
          ...q, title: input.title, due: input.due, questions: input.questions,
          questionCount: input.questions.length,
          totalPoints: input.questions.reduce((a, x) => a + x.points, 0),
        } : q),
      }));
      return true;
    },
    getQuizQuestions: async (quizId) => {
      const quiz = db.quizzes.find(q => q.id === quizId);
      if (!quiz) throw new Error('الكويز غير موجود');
      return quiz.questions.map(q => ({ ...q, correct: -1 }));
    },
    getMyQuizResult: async (quizId) => {
      const quiz = db.quizzes.find(q => q.id === quizId);
      const attempt = db.attempts.find(a => a.quizId === quizId && a.studentId === me.id);
      if (!quiz || !attempt) throw new Error('لا توجد محاولة مسجلة لك في هذا الكويز');
      return quiz.questions.map((q, i) => ({
        position: i, text: q.text, options: q.options,
        studentAnswer: attempt.answers[i], correctIndex: q.correct,
        points: q.points, earnedPoints: attempt.answers[i] === q.correct ? q.points : 0,
      }));
    },
    submitQuiz: async (quizId, answers) => {
      const quiz = db.quizzes.find(q => q.id === quizId);
      if (!quiz) throw new Error('الكويز غير موجود');
      const score = quiz.questions.reduce((a, q, i) => a + (answers[i] === q.correct ? q.points : 0), 0);
      update(draft => ({
        ...draft,
        attempts: [...draft.attempts, {
          id: uid('attempt'), quizId, studentId: me.id, answers,
          score, total: quiz.totalPoints, at: cairoToday(),
        }],
      }));
      return { score, total: quiz.totalPoints };
    },
    searchStudentsForSubject: async (subjectId, query) => {
      const q = normalizeText(query);
      return dbRef.current.users
        .filter(u => u.role === 'student' && u.status === 'approved'
          && (normalizeText(u.name).includes(q) || normalizeText(u.email).includes(q)))
        .slice(0, 20)
        .map(u => candidateOf(u, subjectId));
    },
    doctorSubjectStudents: async (subjectId) => dbRef.current.users
      .filter(u => u.role === 'student' && u.status === 'approved' && u.subjectIds.includes(subjectId))
      .map(u => candidateOf(u, subjectId)),
    doctorSetStudentSubject: async (studentId, subjectId, enrolled) => {
      update(draft => setStudentSubjectLocal(draft, studentId, subjectId, enrolled));
      return true;
    },
  };

  const demoLinks: [DemoMode, string][] = [
    ['home', 'الرئيسية'], ['login', 'الدخول'], ['register', 'التسجيل'],
    ['admin', 'المسؤول'], ['doctor', 'الدكتور'], ['student', 'الطالب'],
  ];
  return <div className="appShell">
    <div className="demoBanner">
      <span>وضع معاينة محلي (DEV فقط) — بيانات تجريبية، لا Supabase ولا حسابات حقيقية</span>
      <span className="demoLinks">{demoLinks.map(([demoMode, label]) =>
        <a key={demoMode} href={`?demo=${demoMode}`} className={mode === demoMode ? 'on' : ''}>{label}</a>)}</span>
    </div>
    <div className="topbar"><div className="wrap"><span>جامعة حكومية تكنولوجية — مدينة طيبة الجديدة، الأقصر</span><span dir="ltr">THEBES TECHNOLOGICAL UNIVERSITY</span></div></div>
    <header className="header"><div className="wrap head">
      <a className="brand" href="?demo=home"><img src="/ttu-emblem.png" alt="شعار الجامعة" /><span><b>جامعة طيبة التكنولوجية</b><small>THEBES TECHNOLOGICAL UNIVERSITY · TTU</small></span></a>
      <nav>
        <a href="#" onClick={e => { e.preventDefault(); setView('home'); }}>الرئيسية</a>
        <span className="who">{me.name} · {me.role === 'admin' ? 'مسؤول' : me.role === 'doctor' ? 'دكتور' : 'طالب'}</span>
        <button className="btn small" onClick={() => setView('dash')}>لوحتي</button>
        <button className="btn small ghost" onClick={() => setView('login')}>تسجيل الخروج</button>
      </nav>
    </div></header>

    {view === 'home'
      ? <Home goLogin={() => setView('login')} faculties={db.faculties} programs={db.programs}
          catalogLoading={false} catalogError="" onRetryCatalog={() => {}} />
      : view === 'login'
        ? <Login say={say} faculties={db.faculties} programs={db.programs} cohorts={db.cohorts}
            subjects={db.subjects} catalogLoading={false} catalogError="" onRetryCatalog={() => {}}
            onAuthed={() => setView('dash')}
            demo={{ cohortSubjects: db.cohortSubjects, initialMode: mode === 'register' ? 'register' : 'login' }} />
        : <><ChangePassword say={say} demo />{(me.role === 'admin'
            ? <Admin db={db} actions={actions} me={me} say={say} initialTab={DEMO_TAB} />
            : me.role === 'doctor'
              ? <Doctor db={db} actions={actions} me={me} say={say} initialTab={DEMO_TAB} />
              : <Student db={db} actions={actions} me={me} say={say} initialTab={DEMO_TAB} />)}</>}

    <SiteFooter />
    {toast && <div className="toast">{toast}</div>}
  </div>;
}
