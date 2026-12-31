import React, { useCallback, useEffect, useRef, useState } from 'react';
import './styles.css';
import { supabase, createSignupClient, isSupabaseConfigured } from './supabaseClient';

/*
 * بوابة TTU على Supabase (منصة حقيقية، لا localStorage):
 * - الحسابات في Supabase Auth، والبيانات في Postgres مع RLS صارمة
 *   (انظر supabase/schema.sql).
 * - الطالب يسجل ذاتيًا بحالة pending: يختار برنامجه وفرقته فتظهر له
 *   مواد فرقته الافتراضية معلّمة، ويقدر يزود مواد من برنامجه أو يشيل
 *   من الافتراضية. اختياره النهائي يظهر للمسؤول، ولا يدخل قبل موافقته؛
 *   عند الموافقة تصبح المواد المختارة مواده الفعلية بالضبط.
 * - البرامج والفرق ديناميكية من جدولي programs/cohorts (المسؤول يديرها
 *   CRUD من لوحته) ويحدد مواد كل فرقة، ويقدر يعدّل
 *   مواد أي طالب لاحقًا (إضافة/إزالة أيا كان مصدر المادة).
 * - الدكتور يرى مواده فقط، والطالب مواده ودرجاته فقط.
 * - إجابات الكويز الصحيحة لا تصل للطالب: الأسئلة تُجلب بـRPC بدون
 *   الإجابة، والتصحيح على السيرفر بـRPC submit_quiz.
 * - إنشاء المسؤول للحسابات (يدوي/Excel) عبر Edge Function على السيرفر
 *   (admin-create-accounts بـservice_role هناك فقط) فبيشتغل حتى لو
 *   CAPTCHA مفعّل. لو الـFunction غير منشورة، الواجهة بتقول كده صراحة
 *   وبتسقط للطريقة القديمة: signUp من عميل ثانوي بلا جلسة ثم تحديث
 *   الـprofile وربط المواد بصلاحيات المسؤول.
 *   لا يوجد service_role key في الواجهة إطلاقًا.
 */

type Role = 'admin' | 'doctor' | 'student';
type Status = 'pending' | 'approved' | 'rejected';
type Program = { id: string; name: string; facultyName: string; description: string; sortOrder: number };
type Cohort = { id: string; programId: string; name: string; cohortNumber?: number; sortOrder: number };
type User = { id: string; name: string; email: string; role: Role; status: Status; programId?: string; cohortId?: string; program?: string; cohort?: number; cohortName?: string; subjectIds: string[]; extraSubjectIds: string[]; excludedSubjectIds: string[] };
type Subject = { id: string; code: string; name: string; programId?: string; program: string; level: string };
type Lecture = { id: string; subjectId: string; doctorId: string; title: string; url: string; kind: 'youtube' | 'drive' | 'link'; date: string; desc: string };
type Question = { text: string; options: string[]; correct: number; points: number };
type Quiz = { id: string; subjectId: string; doctorId: string; title: string; due: string; questions: Question[]; questionCount: number; totalPoints: number };
type Attempt = { id: string; quizId: string; studentId: string; answers: number[]; score: number; total: number; at: string };
type CohortSubject = { cohortId?: string; programId?: string; program?: string; cohort?: number; subjectId: string };
type RegistrationRequest = { id: string; name: string; email: string; programId?: string; cohortId?: string; program?: string; cohort?: number; cohortName?: string; subjectIds: string[]; createdAt: string };
type DB = { programs: Program[]; cohorts: Cohort[]; users: User[]; subjects: Subject[]; cohortSubjects: CohortSubject[]; lectures: Lecture[]; quizzes: Quiz[]; attempts: Attempt[]; registrationRequests: RegistrationRequest[]; rejectedRequests: RegistrationRequest[] };
type ImportRow = { row: number; name: string; email: string; role: 'doctor' | 'student'; password: string; generated: boolean; subjectCodes: string[]; subjectIds: string[]; programId?: string; cohortId?: string; programName?: string; cohortName?: string; cohort?: number };
type ImportError = { row: number; email: string; reason: string };
type ProgramInput = { name: string; facultyName: string; description: string; sortOrder: number };
type CohortInput = { programId: string; name: string; cohortNumber?: number; sortOrder: number };
type SubjectInput = { code: string; name: string; programId: string; level: string };
type QuizResultRow = { position: number; text: string; options: string[]; studentAnswer: number; correctIndex: number; points: number; earnedPoints: number };
type CreateAccountInput = { row?: number; name: string; email: string; password: string; role: 'doctor' | 'student'; programId?: string; cohortId?: string; subjectIds?: string[] };
type CreateAccountResult = { ok: boolean; partial?: boolean; reason?: string };

type Actions = {
  toggleAssign: (user: User, subjectId: string) => Promise<boolean>;
  toggleCohortSubject: (cohortId: string, subjectId: string, has: boolean) => Promise<boolean>;
  setStudentCohort: (student: User, programId: string, cohortId: string) => Promise<boolean>;
  approveRequest: (req: RegistrationRequest) => Promise<boolean>;
  rejectRequest: (req: RegistrationRequest) => Promise<boolean>;
  createAccount: (input: { name: string; email: string; password: string; role: 'doctor' | 'student'; programId?: string; cohortId?: string }) => Promise<{ ok: boolean; notice?: string }>;
  importAccounts: (rows: ImportRow[], onProgress: (done: number, total: number) => void) => Promise<{ created: ImportRow[]; partial: (ImportRow & { note: string })[]; failed: ImportError[]; notice?: string }>;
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
  deleteLecture: (id: string) => Promise<boolean>;
  createQuiz: (input: { subjectId: string; title: string; due: string; questions: Question[] }) => Promise<boolean>;
  deleteQuiz: (id: string) => Promise<boolean>;
  getQuizQuestions: (quizId: string) => Promise<Question[]>;
  getMyQuizResult: (quizId: string) => Promise<QuizResultRow[]>;
  submitQuiz: (quizId: string, answers: number[]) => Promise<{ score: number; total: number }>;
};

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
const sortPrograms = (list: Program[]) => [...list].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'ar'));
const sortCohorts = (list: Cohort[]) => [...list].sort((a, b) => a.sortOrder - b.sortOrder || (a.cohortNumber ?? 999) - (b.cohortNumber ?? 999) || a.name.localeCompare(b.name, 'ar'));
const cohortsOf = (cohorts: Cohort[], programId?: string) => sortCohorts(cohorts.filter(c => c.programId === programId));
const emptyDb: DB = { programs: [], cohorts: [], users: [], subjects: [], cohortSubjects: [], lectures: [], quizzes: [], attempts: [], registrationRequests: [], rejectedRequests: [] };
// تاريخ اليوم بتوقيت القاهرة (آخر موعد الكويز لا يُحسب بـUTC فيفضل مفتوحًا لفجر مصر)
const cairoToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const dueLabel = (due: string) => due ? `آخر موعد ${due} (بتوقيت القاهرة)` : '';

const LIMITS = { name: 100, email: 254, password: 128, title: 160, desc: 600, url: 2048, code: 24, question: 500, option: 200, questions: 50 };
const cleanText = (value: unknown, max: number) => typeof value === 'string' ? value.replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, max) : '';
const validEmail = (value: string) => value.length <= LIMITS.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const csvCell = (value: unknown) => {
  let text = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`; // prevent spreadsheet formula injection
  return `"${text.replace(/"/g, '""')}"`;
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
const PAGE_SIZE = 1000;
async function fetchAllRows(build: (from: number, to: number) => any): Promise<any[]> {
  const rows: any[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await build(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < PAGE_SIZE) return rows;
  }
}

async function fetchCatalog(): Promise<{ programs: Program[]; cohorts: Cohort[]; subjects: Subject[] }> {
  if (!supabase) return { programs: [], cohorts: [], subjects: [] };
  const [programRows, cohortRows, subjectRows] = await Promise.all([
    fetchAllRows((from, to) => supabase!.from('programs').select('id, name, faculty_name, description, sort_order').order('sort_order').order('name').order('id').range(from, to)),
    fetchAllRows((from, to) => supabase!.from('cohorts').select('id, program_id, name, cohort_number, sort_order').order('sort_order').order('cohort_number').order('name').order('id').range(from, to)),
    fetchAllRows((from, to) => supabase!.from('subjects').select('id, code, name, program, program_id, level').order('created_at').order('id').range(from, to)),
  ]);
  const programs: Program[] = sortPrograms(programRows.map((r: any) => ({
    id: r.id, name: r.name, facultyName: r.faculty_name || '', description: r.description || '', sortOrder: r.sort_order ?? 0,
  })));
  const cohorts: Cohort[] = sortCohorts(cohortRows.map((r: any) => ({
    id: r.id, programId: r.program_id, name: r.name,
    cohortNumber: r.cohort_number ?? undefined, sortOrder: r.sort_order ?? 0,
  })));
  const subjects: Subject[] = subjectRows.map((r: any) => ({
    id: r.id, code: r.code, name: r.name, level: r.level,
    programId: r.program_id || programs.find(p => normalizeText(p.name) === normalizeText(r.program))?.id,
    program: programs.find(p => p.id === r.program_id)?.name || r.program || 'برنامج غير محدد',
  }));
  return { programs, cohorts, subjects };
}

async function fetchDb(me: User): Promise<DB> {
  if (!supabase) return emptyDb;
  const [catalog, profileRows, doctorSubjectRows, studentSubjectRows, cohortSubjectRows, lectureRows, quizRows, attemptRows, questionRows] = await Promise.all([
    fetchCatalog(),
    fetchAllRows((from, to) => supabase!.from('profiles').select('id, email, name, role, status, program, cohort, program_id, cohort_id, requested_subject_ids, excluded_subject_ids, created_at').order('created_at').order('id').range(from, to)),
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
  const { programs, cohorts, subjects } = catalog;
  const programById = new Map(programs.map(p => [p.id, p]));
  const cohortById = new Map(cohorts.map(c => [c.id, c]));
  const cohortSubjects: CohortSubject[] = cohortSubjectRows
    .map((r: any) => ({
      cohortId: r.cohort_id || undefined,
      programId: cohortById.get(r.cohort_id)?.programId
        || programs.find(p => normalizeText(p.name) === normalizeText(r.program))?.id,
      program: r.program || undefined, cohort: r.cohort ?? undefined, subjectId: r.subject_id,
    }));
  const extraIdsOf = (userId: string) =>
    studentSubjectRows.filter((r: any) => r.student_id === userId).map((r: any) => r.subject_id);
  const effectiveCohortOf = (p: any) => cohortById.get(p.cohort_id)
    || cohorts.find(c => c.cohortNumber != null && c.cohortNumber === p.cohort
      && (p.program_id ? c.programId === p.program_id
        : normalizeText(programById.get(c.programId)?.name) === normalizeText(p.program)));
  // مواد الطالب الفعلية = (مواد فرقته − المستبعدة) ∪ مواده الإضافية
  const subjectIdsOf = (p: any) => p.role === 'doctor'
    ? doctorSubjectRows.filter((r: any) => r.doctor_id === p.id).map((r: any) => r.subject_id)
    : p.role === 'student'
      ? [...new Set([
          ...cohortSubjects
            .filter(cs => {
              const eff = effectiveCohortOf(p);
              const inCohort = eff
                ? cs.cohortId === eff.id
                  || (!cs.cohortId && cs.cohort === eff.cohortNumber
                    && normalizeText(cs.program) === normalizeText(programById.get(eff.programId)?.name))
                : !cs.cohortId && cs.program === p.program && cs.cohort === p.cohort;
              return inCohort && !(p.excluded_subject_ids || []).includes(cs.subjectId);
            })
            .map(cs => cs.subjectId),
          ...extraIdsOf(p.id),
        ])]
      : [];
  const displayOf = (p: any) => {
    const cohort = effectiveCohortOf(p);
    const program = programById.get(p.program_id) || (cohort ? programById.get(cohort.programId) : undefined);
    return {
      programId: p.program_id || cohort?.programId || programs.find(x => normalizeText(x.name) === normalizeText(p.program))?.id,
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
  const questionsByQuiz = new Map<string, Question[]>();
  for (const q of questionRows) {
    const list = questionsByQuiz.get(q.quiz_id) || [];
    list.push({ text: q.text, options: q.options, correct: q.correct_index, points: q.points });
    questionsByQuiz.set(q.quiz_id, list);
  }
  return {
    programs, cohorts, users, subjects, cohortSubjects,
    lectures: lectureRows.map((l: any) => ({ id: l.id, subjectId: l.subject_id, doctorId: l.doctor_id || '', title: l.title, url: l.url, kind: l.kind, date: l.lecture_date || '', desc: l.description || '' })),
    quizzes: quizRows.map((q: any) => ({
      id: q.id, subjectId: q.subject_id, doctorId: q.doctor_id || '', title: q.title, due: q.due || '',
      questions: questionsByQuiz.get(q.id) || [],
      questionCount: q.question_count ?? (questionsByQuiz.get(q.id)?.length || 0),
      totalPoints: q.total_points ?? (questionsByQuiz.get(q.id) || []).reduce((a: number, x: Question) => a + x.points, 0),
    })),
    attempts: attemptRows.map((a: any) => ({ id: a.id, quizId: a.quiz_id, studentId: a.student_id, answers: a.answers || [], score: a.score, total: a.total, at: (a.created_at || '').slice(0, 10) })),
    registrationRequests, rejectedRequests,
  };
}

export default function App() {
  const [db, setDb] = useState<DB>(emptyDb);
  const [authUserId, setAuthUserId] = useState<string | null>(null);
  const [profile, setProfile] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(isSupabaseConfigured);
  const [view, setView] = useState<'home' | 'login' | 'dash'>('home');
  const [passwordRecovery, setPasswordRecovery] = useState(false);
  const [catalogLoading, setCatalogLoading] = useState(isSupabaseConfigured);
  const [catalogError, setCatalogError] = useState('');
  const [toast, setToast] = useState('');
  const say = useCallback((m: string) => { setToast(m); setTimeout(() => setToast(''), 4000); }, []);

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
    supabase.auth.getSession().then(({ data }) => setAuthUserId(data.session?.user.id ?? null));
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
  }, [say]);

  // تحديث البيانات بعد أي عملية: فشله لا يكسر العملية ولا يعلّق الأزرار —
  // نعرض رسالة ونبقي البيانات الحالية، والعملية نفسها تكون نجحت أصلًا.
  const refresh = useCallback(async (p: User | null = profile) => {
    if (!supabase || !p || p.status !== 'approved') return;
    try { setDb(await fetchDb(p)); }
    catch (e: any) { say('العملية تمت، لكن تعذر تحديث العرض: ' + (e?.message || e) + ' — حدّث الصفحة'); }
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
        try { const fresh = await fetchDb(p); if (!cancelled) setDb(fresh); }
        catch (e: any) { if (!cancelled) say('تعذر تحميل البيانات: ' + (e?.message || e)); }
      }
      if (!cancelled) setAuthLoading(false);
    })();
    return () => { cancelled = true; };
  }, [authUserId, say]);

  const me: User | null = profile && profile.status === 'approved'
    ? { ...profile, ...(db.users.find(u => u.id === profile.id) || {}),
        subjectIds: db.users.find(u => u.id === profile.id)?.subjectIds || [],
        extraSubjectIds: db.users.find(u => u.id === profile.id)?.extraSubjectIds || [],
        excludedSubjectIds: db.users.find(u => u.id === profile.id)?.excludedSubjectIds || [] }
    : null;

  const logout = async () => {
    setPasswordRecovery(false);
    await supabase?.auth.signOut();
    setProfile(null); setDb(d => ({ ...emptyDb, programs: d.programs, cohorts: d.cohorts, subjects: d.subjects })); setView('home');
  };

  const fail = (e: any) => { say('حصل خطأ: ' + (e?.message || e)); return false; };

  // الطريقة القديمة (fallback بس لو Edge Function غير منشورة): إنشاء
  // حساب بواسطة المسؤول دون service_role: signUp من عميل ثانوي بلا
  // جلسة (جلستك لا تتأثر)، ثم تحديث الـprofile بالدور والاعتماد وربط
  // المواد. بتقف لو CAPTCHA مفعّل في Supabase Auth لأن signUp بيحتاج توكن.
  const createAccountLegacy = async (input: CreateAccountInput): Promise<CreateAccountResult> => {
    const program = input.role === 'student' ? db.programs.find(p => p.id === input.programId) : undefined;
    const cohort = input.role === 'student' ? db.cohorts.find(c => c.id === input.cohortId && c.programId === input.programId) : undefined;
    if (input.role === 'student' && (!program || !cohort)) return { ok: false, reason: 'اختر برنامج الطالب وفرقة من فرق هذا البرنامج' };
    const signupClient = createSignupClient();
    if (!supabase || !signupClient) return { ok: false, reason: 'إعدادات Supabase ناقصة' };
    const { data, error } = await signupClient.auth.signUp({
      email: input.email,
      password: input.password,
      options: { data: input.role === 'student'
        ? { name: input.name, program_id: program!.id, cohort_id: cohort!.id, program: program!.name, cohort: cohort!.cohortNumber ?? null }
        : { name: input.name } },
    });
    if (error) return { ok: false, reason: error.message };
    const newId = data.user?.id;
    if (!newId || (data.user?.identities && data.user.identities.length === 0)) {
      return { ok: false, reason: 'الإيميل مسجل بالفعل في المنصة' };
    }
    // الـtrigger ينشئ profile طالب pending فورًا؛ المسؤول يرقّيه ويعتمده.
    let updateError: any = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const { error: err, count } = await supabase.from('profiles')
        .update({ name: input.name, role: input.role, status: 'approved', program_id: program?.id ?? null, cohort_id: cohort?.id ?? null, program: program?.name ?? null, cohort: cohort?.cohortNumber ?? null }, { count: 'exact' })
        .eq('id', newId);
      updateError = err;
      if (!err && count) { updateError = null; break; }
      if (!err && !count) updateError = new Error('تحديث الـprofile لم يؤثر على أي صف');
      await new Promise(r => setTimeout(r, 600));
    }
    if (updateError) return { ok: false, partial: true, reason: 'اتعمل حساب الدخول لكن تعذر اعتماده (التحديث لم يؤثر على أي صف أو فشل): ' + updateError.message + ' — الحساب موجود بحالة pending، راجعه من طلبات التسجيل أو احذفه قبل إعادة المحاولة' };
    // تحقق إن اللي اتخزن هو اللي اختاره المسؤول بالضبط (برنامج/فرقة/دور/حالة)
    const { data: stored, error: verifyError } = await supabase.from('profiles')
      .select('role, status, program_id, cohort_id').eq('id', newId).maybeSingle();
    if (verifyError || !stored || stored.role !== input.role || stored.status !== 'approved'
      || (input.role === 'student' && (stored.program_id !== program!.id || stored.cohort_id !== cohort!.id))
      || (input.role === 'doctor' && (stored.program_id || stored.cohort_id))) {
      return { ok: false, partial: true, reason: 'اتعمل الحساب لكن بياناته المخزنة لا تطابق الاختيار — راجع حسابه في جدول الحسابات قبل استخدامه' };
    }
    const subjectIds = [...new Set(input.subjectIds || [])];
    if (subjectIds.length) {
      const table = input.role === 'doctor' ? 'doctor_subjects' : 'student_subjects';
      const key = input.role === 'doctor' ? 'doctor_id' : 'student_id';
      const { error: linkError } = await supabase.from(table)
        .upsert(subjectIds.map(subject_id => ({ [key]: newId, subject_id })), { ignoreDuplicates: true });
      if (linkError) return { ok: false, partial: true, reason: 'اتعمل الحساب واتعتمد، لكن تعذر ربط المواد: ' + linkError.message + ' — اربطها يدويًا من لوحة المسؤول' };
    }
    return { ok: true };
  };

  // إنشاء دفعة حسابات: Edge Function على السيرفر الأول (بتتحقق إن
  // المستدعي مسؤول معتمد وبتنشئ بـservice_role هناك، فبتشتغل حتى لو
  // CAPTCHA مفعّل). السقوط للطريقة القديمة بيحصل فقط لو الـFunction
  // غير منشورة أصلًا (404) ومع رسالة واضحة؛ أي خطأ تاني (صلاحيات/
  // سيرفر/شبكة بعد بدء التنفيذ) ما بنعيدش المحاولة بالطريقة القديمة
  // عشان ما نعملش حسابات مكررة أو نصف منفذة بصمت.
  const createAccountsBatch = async (
    inputs: CreateAccountInput[],
    onProgress?: (done: number, total: number) => void,
  ): Promise<{ results: CreateAccountResult[]; notice?: string }> => {
    if (!supabase) return { results: inputs.map(() => ({ ok: false, reason: 'إعدادات Supabase ناقصة' })) };
    const results: CreateAccountResult[] = new Array(inputs.length);
    const CHUNK = 50;
    let done = 0;
    for (let start = 0; start < inputs.length; start += CHUNK) {
      const chunk = inputs.slice(start, start + CHUNK);
      const { data, error } = await supabase.functions.invoke('admin-create-accounts', {
        body: { accounts: chunk },
      });
      if (error) {
        const status = (error as any)?.context?.status;
        const notDeployed = status === 404
          || /function.*not found|not found.*function|404/i.test(error.message || '');
        if (notDeployed && start === 0) {
          const notice = 'Edge Function إنشاء الحسابات (admin-create-accounts) غير منشورة على Supabase، فهنكمل بالطريقة الحالية signUp من الواجهة — دي بتقف لو CAPTCHA مفعّل. انشرها من README عشان الإنشاء والاستيراد يشتغلوا مع CAPTCHA.';
          say(notice);
          for (let i = 0; i < inputs.length; i++) {
            results[i] = await createAccountLegacy(inputs[i]);
            onProgress?.(i + 1, inputs.length);
          }
          return { results, notice };
        }
        const reason = notDeployed
          ? 'Edge Function إنشاء الحسابات اختفت أثناء التنفيذ — ما أعدناش المحاولة بالطريقة القديمة عشان ما تتكررش حسابات؛ راجع الحسابات اللي اتعملت قبل إعادة الاستيراد'
          : 'تعذر إنشاء الحسابات عبر Edge Function: ' + (error.message || error)
            + ' — ما أعدناش المحاولة بالطريقة القديمة عشان ما تتكررش حسابات';
        for (let i = start; i < inputs.length; i++) {
          results[i] = { ok: false, reason };
          onProgress?.(i + 1, inputs.length);
        }
        return { results };
      }
      const rows = Array.isArray(data?.results) ? data.results : null;
      if (!rows || rows.length !== chunk.length) {
        for (let i = start; i < inputs.length; i++) {
          results[i] = { ok: false, reason: 'رد Edge Function غير مكتمل — راجع الحسابات اللي اتعملت قبل إعادة المحاولة عشان ما تتكررش' };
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
      const { error } = has
        ? await supabase.from('doctor_subjects').delete().eq('doctor_id', user.id).eq('subject_id', subjectId)
        : await supabase.from('doctor_subjects').insert({ doctor_id: user.id, subject_id: subjectId });
      if (error) return fail(error);
      await refresh(); return true;
    },
    toggleCohortSubject: async (cohortId, subjectId, has) => {
      if (!supabase) return false;
      const cohort = db.cohorts.find(c => c.id === cohortId);
      const program = cohort ? db.programs.find(p => p.id === cohort.programId) : undefined;
      if (!cohort || !program) { say('الفرقة أو برنامجها غير موجود — حدّث الصفحة وحاول تاني'); return false; }
      if (has) {
        const { error } = await supabase.from('cohort_subjects').delete()
          .eq('cohort_id', cohortId).eq('subject_id', subjectId);
        if (error) return fail(error);
        // صفوف قديمة قبل cohort_id (لو وجدت) بنفس البرنامج/الفرقة legacy
        if (cohort.cohortNumber != null) {
          const { error: legacyError } = await supabase.from('cohort_subjects').delete()
            .is('cohort_id', null).eq('program', program.name).eq('cohort', cohort.cohortNumber).eq('subject_id', subjectId);
          if (legacyError) return fail(legacyError);
        }
      } else {
        const { error } = await supabase.from('cohort_subjects').insert({
          cohort_id: cohortId, subject_id: subjectId,
          program: program.name, cohort: cohort.cohortNumber ?? null,
        });
        if (error) return fail(error);
      }
      await refresh(); return true;
    },
    setStudentCohort: async (student, programId, cohortId) => {
      if (!supabase) return false;
      const program = db.programs.find(p => p.id === programId);
      const cohort = db.cohorts.find(c => c.id === cohortId && c.programId === programId);
      if (!program || !cohort) { say('اختر فرقة تابعة للبرنامج المختار'); return false; }
      // تغيير البرنامج/الفرقة يصفّر استبعادات الفرقة القديمة؛ المواد
      // الإضافية الشايلها تفضل كما هي ويعدّلها المسؤول من نفس المكان.
      const { error } = await supabase.from('profiles')
        .update({ program_id: program.id, cohort_id: cohort.id, program: program.name, cohort: cohort.cohortNumber ?? null, excluded_subject_ids: [] }).eq('id', student.id);
      if (error) return fail(error);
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
      const { results, notice } = await createAccountsBatch([input]);
      const res = results[0] || { ok: false, reason: 'تعذر إنشاء الحساب' };
      if (!res.ok) { say(res.reason || 'تعذر إنشاء الحساب'); return { ok: false, notice }; }
      await refresh(); return { ok: true, notice };
    },
    importAccounts: async (rows, onProgress) => {
      const created: ImportRow[] = []; const partial: (ImportRow & { note: string })[] = []; const failed: ImportError[] = [];
      const { results, notice } = await createAccountsBatch(
        rows.map(r => ({ row: r.row, name: r.name, email: r.email, password: r.password, role: r.role, programId: r.programId, cohortId: r.cohortId, subjectIds: r.subjectIds })),
        onProgress,
      );
      rows.forEach((r, i) => {
        const res = results[i] || { ok: false, reason: 'تعذر إنشاء الحساب' };
        if (res.ok) created.push(r);
        // نجاح جزئي: الحساب اتعمل فعلًا — نحتفظ بالصف وكلمة السر
        // المتولدة في التقرير بدل ما تضيع ويتحسب فشلًا كاملًا.
        else if (res.partial) partial.push({ ...r, note: res.reason || 'اتعمل الحساب جزئيًا' });
        else failed.push({ row: r.row, email: r.email, reason: res.reason || 'تعذر إنشاء الحساب' });
      });
      await refresh();
      return { created, partial, failed, notice };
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
      const { error } = await supabase.from('programs').insert({
        name: input.name, faculty_name: input.facultyName || null,
        description: input.description, sort_order: input.sortOrder,
      });
      if (error) return fail(error);
      await refresh(); return true;
    },
    updateProgram: async (id, input) => {
      if (!supabase) return false;
      const { error } = await supabase.from('programs').update({
        name: input.name, faculty_name: input.facultyName || null,
        description: input.description, sort_order: input.sortOrder,
      }).eq('id', id);
      if (error) return fail(error);
      await refresh(); return true;
    },
    deleteProgram: async (id) => {
      if (!supabase) return false;
      const { error } = await supabase.from('programs').delete().eq('id', id);
      if (error) return fail(error);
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
      const { error } = await supabase.from('cohorts').update({
        program_id: input.programId, name: input.name,
        cohort_number: input.cohortNumber ?? null, sort_order: input.sortOrder,
      }).eq('id', id);
      if (error) return fail(error);
      await refresh(); return true;
    },
    deleteCohort: async (id) => {
      if (!supabase) return false;
      const { error } = await supabase.from('cohorts').delete().eq('id', id);
      if (error) return fail(error);
      await refresh(); return true;
    },
    addSubject: async (input) => {
      if (!supabase) return false;
      const program = db.programs.find(p => p.id === input.programId);
      if (!program) { say('اختر برنامج المادة'); return false; }
      const { error } = await supabase.from('subjects').insert({
        code: input.code, name: input.name, level: input.level,
        program_id: program.id, program: program.name,
      });
      if (error) return fail(error);
      await refresh(); return true;
    },
    updateSubject: async (id, input) => {
      if (!supabase) return false;
      const program = db.programs.find(p => p.id === input.programId);
      if (!program) { say('اختر برنامج المادة'); return false; }
      const { error } = await supabase.from('subjects').update({
        code: input.code, name: input.name, level: input.level,
        program_id: program.id, program: program.name,
      }).eq('id', id);
      if (error) return fail(error);
      await refresh(); return true;
    },
    deleteSubject: async (id) => {
      if (!supabase) return false;
      const { error } = await supabase.from('subjects').delete().eq('id', id);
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
      const { error } = await supabase.from('lectures').delete().eq('id', id);
      if (error) return fail(error);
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
    deleteQuiz: async (id) => {
      if (!supabase) return false;
      const { error } = await supabase.from('quizzes').delete().eq('id', id);
      if (error) return fail(error);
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

  return <div>
    <div className="topbar"><div className="wrap"><span>جامعة حكومية تكنولوجية — مدينة طيبة الجديدة، الأقصر</span><span dir="ltr">THEBES TECHNOLOGICAL UNIVERSITY</span></div></div>
    <header className="header"><div className="wrap head">
      <a className="brand" href="#" onClick={e => { e.preventDefault(); setView(me ? 'dash' : 'home'); }}><img src="/ttu-emblem.png" alt="شعار الجامعة" /><span><b>جامعة طيبة التكنولوجية</b><small>THEBES TECHNOLOGICAL UNIVERSITY · TTU</small></span></a>
      <nav>
        <a href="#" onClick={e => { e.preventDefault(); setView('home'); }}>الرئيسية</a>
        {me ? <><span className="who">{me.name} · {me.role === 'admin' ? 'مسؤول' : me.role === 'doctor' ? 'دكتور' : 'طالب'}</span>
          <button className="btn small" onClick={() => setView('dash')}>لوحتي</button>
          <button className="btn small ghost" onClick={logout}>تسجيل الخروج</button></>
        : authUserId ? <><button className="btn small" onClick={() => setView('dash')}>حالة حسابي</button>
          <button className="btn small ghost" onClick={logout}>تسجيل الخروج</button></>
        : <button className="btn small" onClick={() => setView('login')}>دخول البوابة</button>}
      </nav>
    </div></header>

    {!isSupabaseConfigured ? <SetupNotice />
      : passwordRecovery && authUserId ? <main className="wrap loginWrap"><div className="loginCard">
          <img src="/ttu-emblem.png" alt="" className="loginLogo" />
          <h2>تعيين كلمة سر جديدة</h2>
          <p className="muted">اكتب كلمة سر جديدة لحسابك{profile ? ` (${profile.email})` : ''} وبعدها كمّل دخولك بيها.</p>
          <ChangePassword say={say} defaultOpen onDone={() => { setPasswordRecovery(false); setView('dash'); }} />
          <button className="btn full ghost" onClick={logout}>تسجيل الخروج</button>
        </div></main>
      : view === 'home' ? <Home goLogin={() => setView(me || authUserId ? 'dash' : 'login')} programs={db.programs} catalogLoading={catalogLoading} catalogError={catalogError} onRetryCatalog={loadCatalog} />
      : authLoading ? <main className="wrap loginWrap"><div className="loginCard"><h2>جاري التحميل…</h2><p className="muted">بنجهز حسابك وبياناتك</p></div></main>
      : profile && profile.status !== 'approved' ? <PendingNotice profile={profile} logout={logout} />
      : view === 'login' && !me ? <Login say={say} programs={db.programs} cohorts={db.cohorts} subjects={db.subjects} catalogLoading={catalogLoading} catalogError={catalogError} onRetryCatalog={loadCatalog} onAuthed={() => setView('dash')} />
      : me ? <><ChangePassword say={say} />{(me.role === 'admin'
          ? <Admin db={db} actions={actions} me={me} say={say} />
          : me.role === 'doctor'
            ? <Doctor db={db} actions={actions} me={me} say={say} />
            : <Student db={db} actions={actions} me={me} say={say} />)}</>
      : <Login say={say} programs={db.programs} cohorts={db.cohorts} subjects={db.subjects} catalogLoading={catalogLoading} catalogError={catalogError} onRetryCatalog={loadCatalog} onAuthed={() => setView('dash')} />}

    <footer><div className="wrap foot">
      <div className="brand light"><img src="/ttu-emblem.png" alt="" /><span><b>جامعة طيبة التكنولوجية</b><small>THEBES TECHNOLOGICAL UNIVERSITY</small></span></div>
      <p>منطقة الجامعات — مدينة طيبة الجديدة، محافظة الأقصر، مصر</p>
      <p className="note">بوابة تعلم غير رسمية لأغراض العرض والتطوير، ولا تمثل الموقع الرسمي للجامعة.</p>
    </div></footer>
    {toast && <div className="toast">{toast}</div>}
  </div>;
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

function Home({ goLogin, programs, catalogLoading, catalogError, onRetryCatalog }: {
  goLogin: () => void; programs: Program[]; catalogLoading: boolean; catalogError: string; onRetryCatalog: () => void;
}) {
  const groups = new Map<string, Program[]>();
  for (const program of sortPrograms(programs)) {
    const faculty = program.facultyName.trim() || 'برامج الجامعة';
    groups.set(faculty, [...(groups.get(faculty) || []), program]);
  }
  return <>
    <section className="hero"><div className="wrap heroGrid">
      <div><p className="eyebrow">تعليم تكنولوجي تطبيقي · 60% تدريب عملي</p>
        <h1>بوابة جامعة طيبة التكنولوجية</h1>
        <p className="lead">منصة واحدة للجامعة: محاضرات بالفيديو، كويزات ودرجات، ولوحات متابعة للمسؤول والدكاترة والطلاب — كلٌّ حسب صلاحياته.</p>
        <div className="actions"><button className="btn" onClick={goLogin}>دخول البوابة</button><a className="btn ghost" href="#faculties">اكتشف البرامج</a></div></div>
      <div className="logoCard"><img src="/ttu-logo.png" alt="شعار جامعة طيبة التكنولوجية" /></div>
    </div></section>
    <section className="stats"><div className="wrap statGrid">
      {[[catalogLoading ? '…' : String(groups.size), groups.size === 1 ? 'كلية' : groups.size === 2 ? 'كليتان' : 'كليات'],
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
              : <div className="grid2">{[...groups.entries()].map(([faculty, facultyPrograms]) =>
                  <article className="card" key={faculty}><h3>{faculty}</h3>
                    <p className="muted">{facultyPrograms.length} {facultyPrograms.length === 1 ? 'برنامج' : 'برامج'}</p>
                    <ul>{facultyPrograms.map(program => <li key={program.id}>
                      <button onClick={goLogin}>{program.name}
                        {program.description && <small className="programDesc">{program.description}</small>}
                      </button></li>)}</ul></article>)}</div>}</section>
      <section className="section"><h2>بوابة التعلم</h2><div className="rule" />
        <div className="grid3">
          {[['🎓 للطالب', 'موادك ومحاضراتها بالفيديو، الكويزات، ودرجاتك أولًا بأول.'],
            ['👨‍🏫 للدكتور', 'داش بورد موادك فقط: ارفع محاضرات يوتيوب أو درايف، اعمل كويزات، وتابع درجات طلابك.'],
            ['🛡️ للمسؤول', 'إدارة البرامج والفرق والدكاترة والمواد والطلاب، ومنح صلاحيات المواد لكل دكتور.']].map(([t, d]) =>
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

function Captcha({ onToken }: { onToken: (token: string) => void }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [loadErr, setLoadErr] = useState('');
  useEffect(() => {
    if (!captchaConfig || !boxRef.current) return;
    const { provider, siteKey } = captchaConfig;
    const w = window as any;
    let widgetId: any = null;
    let cancelled = false;
    const render = () => {
      if (cancelled || !boxRef.current) return;
      const api = provider === 'turnstile' ? w.turnstile : w.hcaptcha;
      if (!api?.render) { setLoadErr('تعذر تحميل التحقق الأمني — حدّث الصفحة وحاول تاني'); return; }
      try {
        widgetId = api.render(boxRef.current, {
          sitekey: siteKey,
          callback: (token: string) => onToken(token),
          'expired-callback': () => onToken(''),
          'error-callback': () => { onToken(''); setLoadErr('التحقق الأمني فشل — حاول تاني'); },
        });
      } catch { setLoadErr('تعذر تحميل التحقق الأمني — حدّث الصفحة وحاول تاني'); }
    };
    const src = provider === 'turnstile'
      ? 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
      : 'https://js.hcaptcha.com/1/api.js?render=explicit';
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${src}"]`);
    if (existing) {
      if ((provider === 'turnstile' ? w.turnstile : w.hcaptcha)?.render) render();
      else existing.addEventListener('load', render, { once: true });
    } else {
      const script = document.createElement('script');
      script.src = src; script.async = true; script.defer = true;
      script.onload = render;
      script.onerror = () => { if (!cancelled) setLoadErr('تعذر تحميل التحقق الأمني — حدّث الصفحة وحاول تاني'); };
      document.head.appendChild(script);
    }
    return () => {
      cancelled = true;
      const api = provider === 'turnstile' ? w.turnstile : w.hcaptcha;
      try { if (widgetId != null && api?.remove) api.remove(widgetId); } catch { /* تنظيف فقط */ }
      onToken('');
    };
    // onToken ثابت عمليًا (setState) — إعادة الرسم مقصودة بمفتاح key من الأب
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!captchaConfig) return null;
  return <div className="captchaBox">
    <div ref={boxRef} />
    {loadErr && <p className="err" role="alert">{loadErr}</p>}
  </div>;
}

// حد محاولات محلي في الواجهة (حماية إضافية ضد الإغراق من نفس المتصفح؛
// الحماية الحقيقية: Confirm email + CAPTCHA من إعدادات Supabase — README)
const attemptGate = (key: string, max: number, windowMs: number) => {
  try {
    const now = Date.now();
    const raw = JSON.parse(localStorage.getItem(key) || '[]') as number[];
    const recent = raw.filter(ts => now - ts < windowMs);
    if (recent.length >= max) return false;
    recent.push(now);
    localStorage.setItem(key, JSON.stringify(recent));
    return true;
  } catch { return true; }
};

function ChangePassword({ say, defaultOpen = false, onDone }: {
  say: (m: string) => void; defaultOpen?: boolean; onDone?: () => void;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [password, setPassword] = useState(''); const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase || busy) return;
    if (password.length < 8 || password.length > LIMITS.password) { setErr('كلمة السر لازم من 8 إلى 128 حرفًا'); return; }
    if (password !== confirm) { setErr('كلمة السر وتأكيدها مش متطابقين'); return; }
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

function Login({ say, programs, cohorts, subjects, catalogLoading, catalogError, onRetryCatalog, onAuthed }: {
  say: (m: string) => void; programs: Program[]; cohorts: Cohort[]; subjects: Subject[];
  catalogLoading: boolean; catalogError: string; onRetryCatalog: () => void; onAuthed: () => void;
}) {
  const [mode, setMode] = useState<'login' | 'register' | 'forgot'>('login');
  const [honeypot, setHoneypot] = useState('');
  const [forgotDone, setForgotDone] = useState(false);
  const [email, setEmail] = useState(''); const [password, setPassword] = useState(''); const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [captchaToken, setCaptchaToken] = useState('');
  const [captchaNonce, setCaptchaNonce] = useState(0);
  // التوكن استعمال واحد: بعد كل محاولة نصفّره ونعيد رسم الـwidget
  const resetCaptcha = () => { setCaptchaToken(''); setCaptchaNonce(n => n + 1); };
  const captchaMissing = () => !!captchaConfig && !captchaToken;
  const [reg, setReg] = useState({ name: '', email: '', password: '', confirm: '', programId: '', cohortId: '' });
  const [regErr, setRegErr] = useState(''); const [regDone, setRegDone] = useState(false);
  // مواد الفرقة الافتراضية (من السيرفر) واختيار الطالب النهائي بعد التعديل
  const [defaultSubjectIds, setDefaultSubjectIds] = useState<string[]>([]);
  const [selectedSubjectIds, setSelectedSubjectIds] = useState<string[]>([]);
  const [subjectsLoading, setSubjectsLoading] = useState(false);
  const [subjectsErr, setSubjectsErr] = useState('');
  const [subjectsNonce, setSubjectsNonce] = useState(0);

  const selectedProgram = programs.find(p => p.id === reg.programId);
  const programCohorts = cohortsOf(cohorts, reg.programId);
  const selectedCohort = programCohorts.find(c => c.id === reg.cohortId);

  useEffect(() => {
    if (!supabase || !reg.cohortId || !selectedCohort) {
      setDefaultSubjectIds([]); setSelectedSubjectIds([]); setSubjectsErr('');
      return;
    }
    let cancelled = false;
    setSubjectsLoading(true); setSubjectsErr('');
    supabase.rpc('get_cohort_subject_ids', { p_cohort_id: reg.cohortId })
      .then(({ data, error }) => {
        if (cancelled) return;
        setSubjectsLoading(false);
        if (error) {
          setDefaultSubjectIds([]); setSelectedSubjectIds([]);
          setSubjectsErr('تعذر تحميل مواد فرقتك الافتراضية — جرّب تاني');
          return;
        }
        const ids = (data || []).map((r: any) =>
          (typeof r === 'string' ? r : r.subject_id || r.get_cohort_subject_ids) as string).filter(Boolean);
        setDefaultSubjectIds(ids);
        setSelectedSubjectIds(ids); // الافتراضية معلّمة، والطالب يزود أو يشيل
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reg.cohortId, selectedCohort?.id, subjectsNonce]);

  const programSubjects = subjects
    .filter(sub => sub.programId ? sub.programId === reg.programId
      : !!selectedProgram && normalizeText(sub.program) === normalizeText(selectedProgram.name))
    .sort((a, b) =>
      Number(defaultSubjectIds.includes(b.id)) - Number(defaultSubjectIds.includes(a.id))
      || a.level.localeCompare(b.level, 'ar') || a.code.localeCompare(b.code));
  const toggleRegSubject = (id: string) =>
    setSelectedSubjectIds(ids => ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase || busy) return;
    const normalized = email.trim().toLowerCase();
    if (!validEmail(normalized) || password.length > LIMITS.password) { setErr('بيانات الدخول غير صحيحة'); return; }
    if (captchaMissing()) { setErr('أكمل التحقق الأمني الأول'); return; }
    if (!attemptGate('ttu-login-attempts', 10, 15 * 60 * 1000)) { setErr('محاولات دخول كتير — استنى شوية وحاول تاني'); return; }
    setBusy(true); setErr('');
    let error: any = null;
    try { ({ error } = await supabase.auth.signInWithPassword({ email: normalized, password, options: captchaToken ? { captchaToken } : undefined })); }
    catch (e: any) { error = e; }
    finally { setBusy(false); resetCaptcha(); }
    if (error) {
      setErr(/email not confirmed/i.test(error.message)
        ? 'حسابك لسه ما اتأكدش من البريد — افتح رسالة التأكيد اللي وصلتك الأول'
        : 'بيانات الدخول غير صحيحة');
      return;
    }
    onAuthed();
  };

  const submitForgot = async (e: React.FormEvent) => {
    e.preventDefault();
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
    if (!supabase || busy) return;
    // لقطة ثابتة من الاختيار الحالي وقت الإرسال
    const program = selectedProgram; const cohort = selectedCohort;
    const name = cleanText(reg.name, LIMITS.name);
    const regEmail = reg.email.trim().toLowerCase();
    if (!name) { setRegErr('اكتب اسمك بالكامل'); return; }
    if (!validEmail(regEmail)) { setRegErr('اكتب بريدًا إلكترونيًا صحيحًا'); return; }
    if (reg.password.length < 8 || reg.password.length > LIMITS.password) { setRegErr('كلمة السر لازم من 8 إلى 128 حرفًا'); return; }
    if (reg.password !== reg.confirm) { setRegErr('كلمة السر وتأكيدها مش متطابقين'); return; }
    if (!program) { setRegErr('اختر برنامجك'); return; }
    if (!cohort) { setRegErr(programCohorts.length ? 'اختر فرقتك من فرق برنامجك' : 'برنامجك لسه مفيهوش فرق مسجلة — تواصل مع مسؤول النظام'); return; }
    if (subjectsLoading) { setRegErr('استنى تحميل مواد فرقتك الافتراضية'); return; }
    if (subjectsErr) { setRegErr(subjectsErr); return; }
    const finalSubjectIds = selectedSubjectIds.filter(id => programSubjects.some(sub => sub.id === id));
    if (!finalSubjectIds.length) { setRegErr('اختار مادة واحدة على الأقل — مواد فرقتك الافتراضية معلّمة وتقدر تزود أو تشيل منها'); return; }
    // honeypot: حقل مخفي لا يملأه إنسان — لو اتملأ نتظاهر بالنجاح ونرمي الطلب
    if (honeypot) { setRegDone(true); return; }
    if (captchaMissing()) { setRegErr('أكمل التحقق الأمني الأول'); return; }
    if (!attemptGate('ttu-register-attempts', 5, 60 * 60 * 1000)) { setRegErr('طلبات تسجيل كتير من المتصفح ده — استنى شوية وحاول تاني'); return; }
    setBusy(true); setRegErr('');
    let data: any = null; let error: any = null;
    try {
      ({ data, error } = await supabase.auth.signUp({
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
    resetCaptcha();
    // تجربة واحدة متطابقة للبريد الجديد والمسجل أصلًا: نفس شاشة النجاح
    // العامة ونفس التنبيه وتصفير النموذج، فلا نكشف هل البريد عندنا أم لا.
    // (مع إيقاف Confirm email، Supabase بيرجع خطأ «already registered»
    // للبريد الموجود ونجاحًا للجديد — بنعامل الاتنين بنفس الشكل هنا.
    // الحل الجذري في README: تشغيل Confirm email أو endpoint على السيرفر.)
    const finishRegistration = () => {
      setBusy(false); setRegDone(true);
      setReg({ name: '', email: '', password: '', confirm: '', programId: '', cohortId: '' });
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
    try { if (data.session) await supabase.auth.signOut(); } catch { /* الطلب وصل أصلًا */ }
    finishRegistration();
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
          <React.Fragment key={`forgot-${captchaNonce}`}><Captcha onToken={setCaptchaToken} /></React.Fragment>
          <button className="btn full" disabled={busy}>{busy ? 'جاري الإرسال…' : 'إرسال رابط الاسترجاع'}</button>
          <button type="button" className="mini" onClick={() => setMode('login')}>رجوع لتسجيل الدخول</button>
        </form>
      ) : mode === 'login' ? (
        <form className="authForm" onSubmit={submit} noValidate>
          <label>البريد الجامعي<input dir="ltr" type="email" autoComplete="username" maxLength={LIMITS.email} value={email} onChange={e => setEmail(e.target.value)} required /></label>
          <label>كلمة السر<input dir="ltr" type="password" autoComplete="current-password" maxLength={LIMITS.password} value={password} onChange={e => setPassword(e.target.value)} required /></label>
          {err && <p className="err" role="alert">{err}</p>}
          <React.Fragment key={`login-${captchaNonce}`}><Captcha onToken={setCaptchaToken} /></React.Fragment>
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
              : programs.length === 0
                ? <p className="err" role="alert">لسه مفيش برامج مسجلة في المنصة — تواصل مع مسؤول النظام.</p>
                : <>
          <label>البرنامج<select value={reg.programId} disabled={busy}
            onChange={e => setReg({ ...reg, programId: e.target.value, cohortId: '' })} required>
            <option value="">اختر برنامجك</option>
            {sortPrograms(programs).map(p => <option key={p.id} value={p.id}>{p.name}{p.facultyName ? ` — ${p.facultyName}` : ''}</option>)}
          </select></label>
          <label>الفرقة<select value={reg.cohortId} disabled={busy || !reg.programId || programCohorts.length === 0}
            onChange={e => setReg({ ...reg, cohortId: e.target.value })} required>
            <option value="">{!reg.programId ? 'اختر البرنامج الأول' : programCohorts.length ? 'اختر فرقتك' : 'لا توجد فرق لهذا البرنامج بعد'}</option>
            {programCohorts.map(c => <option key={c.id} value={c.id}>{displayCohortName(c.name, c.cohortNumber)}</option>)}
          </select></label>
          {reg.programId && programCohorts.length === 0 &&
            <p className="err" role="alert">برنامجك لسه مفيهوش فرق مسجلة — تواصل مع مسؤول النظام قبل إرسال الطلب.</p>}
          {selectedProgram && selectedCohort && (
            <fieldset className="regSubjects">
              <legend>موادك — مواد {displayCohortName(selectedCohort.name, selectedCohort.cohortNumber)} الافتراضية معلّمة</legend>
              {subjectsLoading
                ? <p className="muted">جاري تحميل مواد فرقتك الافتراضية…</p>
                : subjectsErr
                  ? <><p className="err" role="alert">{subjectsErr}</p>
                      <button type="button" className="mini" onClick={() => setSubjectsNonce(n => n + 1)}>إعادة المحاولة</button></>
                  : programSubjects.length === 0
                    ? <p className="muted">لسه مفيش مواد متسجلة لبرنامجك — تواصل مع مسؤول النظام.</p>
                    : <>
                        <p className="muted">دي مواد فرقتك الافتراضية معلّمة جاهزة. تقدر <b>تزود</b> مواد تانية من برنامجك أو <b>تشيل</b> من الافتراضية، واختيارك النهائي هيروح لمسؤول النظام مع طلبك.</p>
                        <div className="checkGrid">{programSubjects.map(sub => {
                          const isDefault = defaultSubjectIds.includes(sub.id);
                          const checked = selectedSubjectIds.includes(sub.id);
                          return <label key={sub.id} className="check">
                            <input type="checkbox" checked={checked} onChange={() => toggleRegSubject(sub.id)} />
                            <span>{sub.name} <small>({sub.code} · {sub.level})</small>
                              <span className="subjectBadge">{isDefault ? 'افتراضية لفرقتك' : 'إضافية'}</span></span>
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
          <React.Fragment key={`register-${captchaNonce}`}><Captcha onToken={setCaptchaToken} /></React.Fragment>
          <button className="btn full" disabled={busy || catalogLoading || !!catalogError || programs.length === 0}>{busy ? 'جاري إرسال الطلب…' : 'إرسال طلب إنشاء الحساب'}</button>
          <p className="muted loginNote">الطلب بيروح لمسؤول النظام للمراجعة، والحساب بيُفعّل وتقدر تدخل بعد الموافقة بس. التسجيل الذاتي للطلاب فقط؛ الدكاترة حساباتهم من المسؤول.</p>
        </form>
      )}
    </div>
  </main>;
}

function Tabs({ tabs, tab, setTab }: { tabs: [string, string][]; tab: string; setTab: (t: string) => void }) {
  return <div className="tabs">{tabs.map(([id, label]) => <button key={id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>{label}</button>)}</div>;
}
function Stat({ n, l }: { n: React.ReactNode; l: string }) { return <div className="statBox"><b>{n}</b><span>{l}</span></div>; }

/* ---------------- Admin ---------------- */
function Admin({ db, actions, me, say }: { db: DB; actions: Actions; me: User; say: (m: string) => void }) {
  const [tab, setTab] = useState('overview');
  const doctors = db.users.filter(u => u.role === 'doctor');
  const students = db.users.filter(u => u.role === 'student');
  const toggleAssign = async (user: User, subjectId: string) => {
    if (await actions.toggleAssign(user, subjectId)) say('اتحدثت الصلاحيات');
  };

  return <main className="wrap dash">
    <h2>لوحة المسؤول</h2><div className="rule" />
    <Tabs tab={tab} setTab={setTab} tabs={[['overview', 'نظرة عامة'], ['requests', `طلبات التسجيل (${db.registrationRequests.length})`], ['programs', 'البرامج والفرق'], ['assign', 'صلاحيات الدكاترة'], ['users', 'الدكاترة والطلاب'], ['import', 'استيراد حسابات Excel'], ['subjects', 'المواد'], ['content', 'المحاضرات والكويزات']]} />
    {tab === 'overview' && <>
      <div className="statRow">
        <Stat n={db.programs.length} l="برنامج" /><Stat n={db.cohorts.length} l="فرقة" />
        <Stat n={doctors.length} l="دكتور" /><Stat n={students.length} l="طالب" /><Stat n={db.subjects.length} l="مادة" />
        <Stat n={db.registrationRequests.length} l="طلب تسجيل معلق" /><Stat n={db.lectures.length} l="محاضرة" /><Stat n={db.quizzes.length} l="كويز" /><Stat n={db.attempts.length} l="محاولة كويز" />
      </div>
      <h3>توزيع المواد على الدكاترة</h3>
      <div className="tableWrap"><table><thead><tr><th>المادة</th><th>البرنامج</th><th>الدكتور المسؤول</th></tr></thead>
        <tbody>{db.subjects.map(s => <tr key={s.id}><td>{s.name} <small>({s.code})</small></td><td>{s.program}</td>
          <td>{doctors.filter(d => d.subjectIds.includes(s.id)).map(d => d.name).join('، ') || <span className="err">غير مُسندة</span>}</td></tr>)}</tbody></table></div>
    </>}
    {tab === 'requests' && <RegistrationRequestsAdmin db={db} actions={actions} say={say} />}
    {tab === 'programs' && <ProgramsAdmin db={db} actions={actions} say={say} />}
    {tab === 'assign' && <>
      <p className="muted">علّم على المادة لمنحها للدكتور، وشيل العلامة لسحبها. الدكتور لا يرى إلا مواده الممنوحة.</p>
      {doctors.length === 0 && <p className="empty">لسه مفيش دكاترة — ضيفهم من تبويب «الدكاترة والطلاب» أو استوردهم من Excel.</p>}
      {doctors.map(doc => <article className="card" key={doc.id} style={{ marginBottom: 18 }}>
        <h3>{doc.name}</h3><p className="muted" dir="ltr">{doc.email}</p>
        <div className="checkGrid">{db.subjects.map(s => <label key={s.id} className="check">
          <input type="checkbox" checked={doc.subjectIds.includes(s.id)} onChange={() => toggleAssign(doc, s.id)} />
          {s.name} <small>({s.program})</small></label>)}</div>
      </article>)}
    </>}
    {tab === 'users' && <UsersAdmin db={db} actions={actions} say={say} toggleEnroll={toggleAssign} />}
    {tab === 'import' && <BulkImport db={db} actions={actions} say={say} />}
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

function ProgramsAdmin({ db, actions, say }: { db: DB; actions: Actions; say: (m: string) => void }) {
  const [programForm, setProgramForm] = useState({ id: '', name: '', facultyName: '', description: '', sortOrder: '0' });
  const [cohortForm, setCohortForm] = useState({ id: '', programId: '', name: '', cohortNumber: '', sortOrder: '0' });
  const [defaultsProgramId, setDefaultsProgramId] = useState('');
  const [defaultsCohortId, setDefaultsCohortId] = useState('');
  const [confirm, setConfirm] = useState<{ kind: 'program' | 'cohort'; id: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const studentsOfProgram = (programId: string) =>
    db.users.filter(u => u.role === 'student' && u.programId === programId).length
    + db.registrationRequests.filter(r => r.programId === programId).length;
  const studentsOfCohort = (cohortId: string) =>
    db.users.filter(u => u.role === 'student' && u.cohortId === cohortId).length
    + db.registrationRequests.filter(r => r.cohortId === cohortId).length;
  const defaultsOfCohort = (cohortId: string) => db.cohortSubjects.filter(cs => cs.cohortId === cohortId).length;
  const programCounts = (program: Program): [string, number][] => [
    ['فرق', db.cohorts.filter(c => c.programId === program.id).length],
    ['مواد', db.subjects.filter(s => s.programId === program.id).length],
    ['طلاب وطلبات تسجيل', studentsOfProgram(program.id)],
    ['مواد افتراضية للفرق', db.cohortSubjects.filter(cs => cs.programId === program.id).length],
  ];
  const cohortCounts = (cohort: Cohort): [string, number][] => [
    ['طلاب وطلبات تسجيل', studentsOfCohort(cohort.id)],
    ['مواد افتراضية', defaultsOfCohort(cohort.id)],
  ];

  const submitProgram = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const name = cleanText(programForm.name, LIMITS.title);
    const facultyName = cleanText(programForm.facultyName, LIMITS.title);
    const description = cleanText(programForm.description, LIMITS.desc);
    const sortOrder = Number(programForm.sortOrder);
    if (!name || !Number.isInteger(sortOrder) || sortOrder < 0) { say('اكتب اسم البرنامج وترتيب عرض صحيح (صفر أو أكبر)'); return; }
    if (db.programs.some(p => p.id !== programForm.id && normalizeText(p.name) === normalizeText(name))) {
      say('فيه برنامج بنفس الاسم بالفعل'); return;
    }
    setBusy(true);
    const input = { name, facultyName, description, sortOrder };
    let ok = false;
    try { ok = programForm.id ? await actions.updateProgram(programForm.id, input) : await actions.addProgram(input); }
    catch (e: any) { say('تعذر الحفظ: ' + (e?.message || e)); }
    finally { setBusy(false); }
    if (ok) {
      say(programForm.id ? `اتعدل برنامج ${name}` : `اتضاف برنامج ${name} — ضيف فرقه من تحت`);
      setProgramForm({ id: '', name: '', facultyName: '', description: '', sortOrder: '0' });
    }
  };

  const submitCohort = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const name = cleanText(cohortForm.name, LIMITS.name);
    const cohortNumber = cohortForm.cohortNumber.trim() === '' ? undefined : Number(cohortForm.cohortNumber);
    const sortOrder = Number(cohortForm.sortOrder);
    if (!cohortForm.programId || !db.programs.some(p => p.id === cohortForm.programId)) { say('اختر برنامج الفرقة'); return; }
    if (!name || !Number.isInteger(sortOrder) || sortOrder < 0 || (cohortNumber !== undefined && (!Number.isInteger(cohortNumber) || cohortNumber < 1 || cohortNumber > 50))) {
      say('اكتب اسم الفرقة، ورقمها لو موجود لازم يكون من 1 إلى 50، وترتيب عرض صفر أو أكبر'); return;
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
    setBusy(true);
    let ok = false;
    try { ok = await actions.deleteProgram(program.id); }
    catch (e: any) { say('تعذر الحذف: ' + (e?.message || e)); }
    finally { setBusy(false); }
    if (ok) { setConfirm(null); say(`اتحذف برنامج ${program.name}`); }
  };
  const removeCohort = async (cohort: Cohort) => {
    setBusy(true);
    let ok = false;
    try { ok = await actions.deleteCohort(cohort.id); }
    catch (e: any) { say('تعذر الحذف: ' + (e?.message || e)); }
    finally { setBusy(false); }
    if (ok) {
      setConfirm(null);
      if (defaultsCohortId === cohort.id) setDefaultsCohortId('');
      say(`اتحذفت ${displayCohortName(cohort.name, cohort.cohortNumber)}`);
    }
  };

  const defaultsProgram = db.programs.find(p => p.id === defaultsProgramId);
  const defaultsCohorts = cohortsOf(db.cohorts, defaultsProgramId);
  const defaultsCohort = defaultsCohorts.find(c => c.id === defaultsCohortId);
  const defaultsSubjects = db.subjects.filter(s => s.programId === defaultsProgramId);
  const defaultsIds = defaultsCohort
    ? db.cohortSubjects.filter(cs => cs.cohortId === defaultsCohort.id).map(cs => cs.subjectId) : [];
  const toggleDefault = async (subjectId: string) => {
    if (!defaultsCohort || !defaultsProgram) return;
    const cohortId = defaultsCohort.id;
    if (await actions.toggleCohortSubject(cohortId, subjectId, defaultsIds.includes(subjectId)))
      say(`اتحدثت مواد ${displayCohortName(defaultsCohort.name, defaultsCohort.cohortNumber)} — ${defaultsProgram.name}`);
  };

  return <>
    <p className="muted">البرامج والفرق ديناميكية بالكامل من هنا: ضيف أو عدّل أو احذف، وكل التغييرات تنعكس على الرئيسية وتسجيل الطلاب والاستيراد. الحذف ممنوع لو فيه روابط، وهيظهر لك عدد كل رابط قبل أي حذف.</p>

    <form className="formCard" onSubmit={submitProgram}>
      <h3>{programForm.id ? 'تعديل برنامج' : 'إضافة برنامج'}</h3>
      <div className="formGrid">
        <label>اسم البرنامج<input maxLength={LIMITS.title} value={programForm.name} disabled={busy}
          onChange={e => setProgramForm({ ...programForm, name: e.target.value })} required /></label>
        <label>الكلية (اختيارية)<input maxLength={LIMITS.title} value={programForm.facultyName} disabled={busy}
          onChange={e => setProgramForm({ ...programForm, facultyName: e.target.value })}
          placeholder="كلية تكنولوجيا…" /></label>
        <label>وصف البرنامج<textarea maxLength={LIMITS.desc} rows={2} value={programForm.description} disabled={busy}
          onChange={e => setProgramForm({ ...programForm, description: e.target.value })} /></label>
        <label>ترتيب العرض<input type="number" min={0} step={1} value={programForm.sortOrder} disabled={busy}
          onChange={e => setProgramForm({ ...programForm, sortOrder: e.target.value })} required /></label>
      </div>
      <div className="rowActions">
        <button className="btn" disabled={busy}>{busy ? 'جاري الحفظ…' : programForm.id ? 'حفظ تعديل البرنامج' : 'إضافة البرنامج'}</button>
        {programForm.id && <button type="button" className="mini" disabled={busy}
          onClick={() => setProgramForm({ id: '', name: '', facultyName: '', description: '', sortOrder: '0' })}>إلغاء التعديل</button>}
      </div>
    </form>

    <h3>البرامج ({db.programs.length})</h3>
    {db.programs.length === 0
      ? <p className="empty">لسه مفيش برامج — ضيف أول برنامج من فوق.</p>
      : <div className="tableWrap"><table>
          <thead><tr><th>البرنامج</th><th>الكلية</th><th>الوصف</th><th>الترتيب</th><th>فرق</th><th>مواد</th><th>طلاب وطلبات</th><th>إجراءات</th></tr></thead>
          <tbody>{sortPrograms(db.programs).map(program => <React.Fragment key={program.id}>
            <tr><td><b>{program.name}</b></td><td>{program.facultyName || '—'}</td><td>{program.description || '—'}</td>
              <td>{program.sortOrder}</td>
              <td>{db.cohorts.filter(c => c.programId === program.id).length}</td>
              <td>{db.subjects.filter(s => s.programId === program.id).length}</td>
              <td>{studentsOfProgram(program.id)}</td>
              <td><div className="rowActions">
                <button className="mini" onClick={() => { setProgramForm({ id: program.id, name: program.name, facultyName: program.facultyName, description: program.description, sortOrder: String(program.sortOrder) }); setConfirm(null); }}>تعديل</button>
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
          {sortPrograms(db.programs).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select></label>
        <label>اسم الفرقة<input maxLength={LIMITS.name} value={cohortForm.name} disabled={busy}
          onChange={e => setCohortForm({ ...cohortForm, name: e.target.value })} required
          placeholder="الأولى أو اسم مخصص" /></label>
        <label>رقم الفرقة (اختياري)<input type="number" min={1} max={50} step={1} value={cohortForm.cohortNumber} disabled={busy}
          onChange={e => setCohortForm({ ...cohortForm, cohortNumber: e.target.value })}
          placeholder="سيبه فاضي لو الفرقة ملهاش رقم" /></label>
        <label>ترتيب العرض<input type="number" min={0} step={1} value={cohortForm.sortOrder} disabled={busy}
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
                    blockedHint="انقل طلابها لفرقة تانية وشيل علامات موادها الافتراضية من قسم «مواد كل فرقة» تحت الأول."
                    busy={busy} onConfirm={() => removeCohort(cohort)} onCancel={() => setConfirm(null)} />
                </td></tr>}
            </React.Fragment>))}</tbody></table></div>}

    <h3>مواد كل فرقة الافتراضية</h3>
    <p className="muted">اختر البرنامج وبعدين فرقة من فرقه وعلّم على موادها. دي المواد اللي بتظهر معلّمة للطالب الجديد عند التسجيل ويقدر يزود أو يشيل منها قبل إرسال طلبه، وأي تعديل هنا ينعكس على طلاب الفرقة (ما عدا مادة طالب استبعدها).</p>
    <div className="formGrid" style={{ marginBottom: 18 }}>
      <label>البرنامج<select value={defaultsProgramId}
        onChange={e => { setDefaultsProgramId(e.target.value); setDefaultsCohortId(''); }}>
        <option value="">اختر البرنامج</option>
        {sortPrograms(db.programs).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select></label>
      <label>الفرقة<select value={defaultsCohortId} disabled={!defaultsProgramId || defaultsCohorts.length === 0}
        onChange={e => setDefaultsCohortId(e.target.value)}>
        <option value="">{!defaultsProgramId ? 'اختر البرنامج الأول' : defaultsCohorts.length ? 'اختر الفرقة' : 'لا توجد فرق لهذا البرنامج'}</option>
        {defaultsCohorts.map(c => <option key={c.id} value={c.id}>{displayCohortName(c.name, c.cohortNumber)}</option>)}
      </select></label>
    </div>
    {!defaultsProgram
      ? <p className="empty">اختر برنامج وفرقة عشان تحدد موادها الافتراضية.</p>
      : defaultsCohorts.length === 0
        ? <p className="empty">البرنامج ده لسه مفيهوش فرق — ضيف فرقة له من فوق الأول.</p>
        : !defaultsCohort
          ? <p className="empty">اختر فرقة من فرق «{defaultsProgram.name}».</p>
          : <article className="card">
              <h3>{displayCohortName(defaultsCohort.name, defaultsCohort.cohortNumber)} — {defaultsProgram.name}</h3>
              <p className="muted">{defaultsIds.length} مادة محددة للفرقة · {studentsOfCohort(defaultsCohort.id)} طالب وطلب مسجل فيها</p>
              {defaultsSubjects.length === 0
                ? <p className="empty">لسه مفيش مواد للبرنامج ده — ضيفها من تبويب «المواد» الأول.</p>
                : <div className="checkGrid">{defaultsSubjects.map(subject => <label key={subject.id} className="check">
                    <input type="checkbox" checked={defaultsIds.includes(subject.id)} onChange={() => toggleDefault(subject.id)} />
                    {subject.name} <small>({subject.code} · {subject.level})</small></label>)}</div>}
            </article>}

    <h3 style={{ marginTop: 24 }}>ملخص الفرق وموادها</h3>
    {db.cohorts.length === 0
      ? <p className="empty">مفيش فرق لعرض ملخصها.</p>
      : <div className="tableWrap"><table>
          <thead><tr><th>البرنامج</th><th>الفرقة</th><th>مواد افتراضية</th><th>طلاب وطلبات</th></tr></thead>
          <tbody>{sortPrograms(db.programs).flatMap(program => cohortsOf(db.cohorts, program.id).map(cohort =>
            <tr key={cohort.id}><td>{program.name}</td><td>{displayCohortName(cohort.name, cohort.cohortNumber)}</td>
              <td>{defaultsOfCohort(cohort.id)} مادة</td><td>{studentsOfCohort(cohort.id)}</td></tr>))}</tbody></table></div>}
  </>;
}

function RegistrationRequestsAdmin({ db, actions, say }: { db: DB; actions: Actions; say: (m: string) => void }) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const run = async (req: RegistrationRequest, fn: () => Promise<boolean>, doneMsg: string) => {
    setBusyId(req.id);
    try { if (await fn()) say(doneMsg); }
    finally { setBusyId(null); }
  };
  const approve = (req: RegistrationRequest) => run(req, () => actions.approveRequest(req), `اتوافق على طلب ${req.name} واتفعّل حسابه`);
  const reject = (req: RegistrationRequest) => run(req, () => actions.rejectRequest(req), `اترفض طلب ${req.name} — هيفضل ظاهر تحت في المرفوضة لإعادة النظر`);
  const restore = (req: RegistrationRequest) => run(req, () => actions.restoreRequest(req), `رجع طلب ${req.name} للمعلقة لإعادة النظر`);
  const requestRow = (r: RegistrationRequest, rejected: boolean) => {
        const defaults = db.cohortSubjects.filter(cs => r.cohortId ? cs.cohortId === r.cohortId : (!cs.cohortId && cs.program === r.program && cs.cohort === r.cohort)).map(cs => cs.subjectId);
        const chosen = r.subjectIds.length ? r.subjectIds : defaults;
        const nameOf = (id: string) => db.subjects.find(s => s.id === id)?.name;
        const added = chosen.filter(id => !defaults.includes(id)).map(nameOf).filter(Boolean);
        const removed = defaults.filter(id => !chosen.includes(id)).map(nameOf).filter(Boolean);
        return <tr key={r.id}>
        <td><b>{r.name}</b></td><td dir="ltr">{r.email}</td><td>{r.program || 'غير محدد'} · {r.cohortName || cohortLabel(r.cohort)}</td>
        <td>{chosen.map(nameOf).filter(Boolean).join('، ') || 'لسه ما اتحددتش مواد للفرقة'}
          {added.length > 0 && <><br /><small>زود على الافتراضية: {added.join('، ')}</small></>}
          {removed.length > 0 && <><br /><small>شال من الافتراضية: {removed.join('، ')}</small></>}
          {!r.subjectIds.length && defaults.length > 0 && <><br /><small>(طلب قبل اختيار المواد — هياخد افتراضية فرقته)</small></>}</td>
        <td>{r.createdAt || '—'}</td>
        <td><div className="reqActions">
          <button className="btn small" disabled={busyId === r.id} onClick={() => approve(r)}>{rejected ? 'قبول بعد إعادة النظر' : 'موافقة وتفعيل الحساب'}</button>
          {rejected
            ? <button className="mini" disabled={busyId === r.id} onClick={() => restore(r)}>إرجاع للمعلقة</button>
            : <button className="mini danger" disabled={busyId === r.id} onClick={() => reject(r)}>رفض</button>}
        </div></td></tr>;
  };
  const head = <thead><tr><th>الطالب</th><th>البريد</th><th>البرنامج والفرقة</th><th>المواد النهائية اللي اختارها</th><th>تاريخ الطلب</th><th>القرار</th></tr></thead>;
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
    <p className="muted">المرفوضة ما بتختفيش: تقدر تقبلها بعد إعادة النظر أو ترجعها للمعلقة.</p>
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
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// قارئ CSV بسيط وآمن (بديل مكتبة xlsx ذات الثغرات): يدعم الاقتباس
// والفواصل داخل الحقول وBOM وCRLF.
function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, '');
  const rows: string[][] = []; let row: string[] = []; let cell = ''; let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); cell = ''; rows.push(row); row = [];
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim() !== ''));
}

function BulkImport({ db, actions, say }: { db: DB; actions: Actions; say: (m: string) => void }) {
  const [valid, setValid] = useState<ImportRow[]>([]);
  const [errors, setErrors] = useState<ImportError[]>([]);
  const [fileName, setFileName] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [done, setDone] = useState<ImportRow[] | null>(null);
  const [partial, setPartial] = useState<(ImportRow & { note: string })[]>([]);
  const [notice, setNotice] = useState('');

  const downloadTemplate = async () => {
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
  };

  const parseFile = async (file: File) => {
    setDone(null); setPartial([]); setNotice(''); setValid([]); setErrors([]); setFileName(file.name);
    if (!/\.(xlsx|csv)$/i.test(file.name)) { say('الملف لازم يكون Excel بصيغة xlsx أو CSV'); return; }
    if (file.size > 2 * 1024 * 1024) { say('حجم الملف أكبر من 2 ميجا'); return; }
    setBusy(true);
    try {
      const raw: unknown[][] = /\.csv$/i.test(file.name)
        ? parseCsv(await file.text())
        : await (async () => {
            const { readSheet } = await import('read-excel-file/browser');
            return (await readSheet(file)) as unknown[][];
          })();
      if (raw.length < 2) { say('الشيت فاضي أو مفيهوش صفوف بيانات'); return; }
      if (raw.length - 1 > 1000) { say('الحد الأقصى 1000 حساب في المرة الواحدة'); return; }
      const norm = (v: unknown) => normalizeText(v).replace(/[\s_-]+/g, '');
      const aliases: Record<string, string[]> = {
        name: ['الاسم', 'name', 'fullname'],
        email: ['الإيميل', 'الايميل', 'البريد', 'البريدالجامعي', 'email', 'mail'],
        role: ['الدور', 'role', 'type', 'النوع'],
        program: ['البرنامج', 'البرنامجالدراسي', 'التخصص', 'program', 'programname'],
        cohort: ['الفرقة', 'الفرقه', 'الفرقةالدراسية', 'cohort', 'year', 'السنة', 'السنه'],
        password: ['كلمةالسر', 'كلمهالسر', 'password', 'pass'],
        subjects: ['المواد', 'أكوادالمواد', 'اكوادالمواد', 'subjects', 'codes', 'subjectcodes'],
      };
      const header = (raw[0] || []).map(norm);
      const col: Record<string, number> = {};
      for (const [key, names] of Object.entries(aliases)) col[key] = header.findIndex(h => names.map(norm).includes(h));
      if (col.name < 0 || col.email < 0 || col.role < 0) { say('الشيت لازم يحتوي أعمدة: الاسم، الإيميل، الدور'); return; }
      const existing = new Set([
        ...db.users.map(u => u.email.toLowerCase()),
        ...db.registrationRequests.map(r => r.email.toLowerCase()),
      ]);
      const seen = new Set<string>();
      const byCode = new Map<string, Subject>(db.subjects.map(s => [s.code.toUpperCase(), s]));
      const ordinalOf: Record<string, number> = {};
      ORDINALS.forEach((word, i) => { ordinalOf[normalizeText(word)] = i + 1; });
      ['الأول', 'الثاني', 'الثالث', 'الرابع', 'الخامس', 'السادس', 'السابع', 'الثامن', 'التاسع', 'العاشر']
        .forEach((word, i) => { ordinalOf[normalizeText(word)] = i + 1; });
      // مطابقة فرقة داخل برنامج: الاسم الدقيق، «الفرقة»+الاسم، ترتيبي (الأولى/الفرقة الأولى)، أو رقم (1/١)
      const matchCohort = (program: Program, rawValue: string): { cohort?: Cohort; error?: string } => {
        const candidates = cohortsOf(db.cohorts, program.id);
        if (!candidates.length) return { error: `برنامج «${program.name}» مفيهوش أي فرق مسجلة — ضيف فرقه من تبويب «البرامج والفرق» الأول` };
        const value = normalizeText(rawValue);
        if (!value) {
          return candidates.length === 1
            ? { cohort: candidates[0] }
            : { error: `حدد فرقة الطالب في عمود «الفرقة» (فرق ${program.name}: ${candidates.map(c => displayCohortName(c.name, c.cohortNumber)).join('، ')})` };
        }
        const stripped = value.replace(/^الفرقه\s+/, '').replace(/^فرقه\s+/, '');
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
        const name = cleanText(get('name'), LIMITS.name);
        const email = cleanText(get('email'), LIMITS.email).toLowerCase();
        const roleRaw = get('role').trim().toLowerCase();
        const role = ['دكتور', 'doctor', 'استاذ', 'أستاذ'].includes(roleRaw) ? 'doctor' as const
          : ['طالب', 'student'].includes(roleRaw) ? 'student' as const : null;
        const passwordRaw = get('password').trim();
        const codes = [...new Set(get('subjects').split(/[,;|،\s]+/).map(c => cleanText(c, LIMITS.code).toUpperCase()).filter(Boolean))];
        const programRaw = get('program').trim();
        const cohortRaw = get('cohort').trim();
        const fail = (reason: string) => bad.push({ row: rowNo, email: email || '—', reason });
        if (!name) return fail('الاسم فاضي');
        if (!validEmail(email)) return fail('إيميل غير صالح');
        if (existing.has(email)) return fail('الإيميل مسجل بالفعل أو له طلب قائم');
        if (seen.has(email)) return fail('إيميل مكرر داخل الشيت');
        seen.add(email);
        if (!role) return fail('الدور لازم يكون دكتور أو طالب');
        if (passwordRaw && (passwordRaw.length < 8 || passwordRaw.length > LIMITS.password)) return fail('كلمة السر لازم من 8 إلى 128 حرفًا أو تترك فاضية');
        const unknown = codes.filter(c => !byCode.has(c));
        if (unknown.length) return fail(`أكواد مواد غير موجودة: ${unknown.join('، ')}`);
        const subjects = codes.map(c => byCode.get(c)!);
        // الدكتور لا يحتاج برنامج ولا فرقة
        if (role === 'doctor') {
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
      const { created, partial: partialRows, failed, notice: importNotice } = await actions.importAccounts(valid, (doneCount, total) =>
        setProgress(`جاري إنشاء الحسابات… ${doneCount} / ${total}`));
      setDone(created); setPartial(partialRows); setNotice(importNotice || ''); setValid([]);
      if (failed.length) setErrors(prev => [...prev, ...failed]);
      say(created.length || partialRows.length
        ? `اتعمل ${created.length} حساب${partialRows.length ? ` و${partialRows.length} جزئيًا (كلمات سرهم في التقرير)` : ''}`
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
      ...errors.map(e => ['', e.email, '', '', '', '', '', `خطأ صف ${e.row}: ${e.reason}`])];
    downloadFile('تقرير-إنشاء-حسابات-TTU.csv',
      new Blob(['\uFEFF' + rows.map(r => r.map(csvCell).join(',')).join('\n')], { type: 'text/csv;charset=utf-8' }));
  };

  return <div className="formCard">
    <h3>إنشاء حسابات دفعة واحدة من Excel</h3>
    <p className="muted">إنشاء الحسابات من هنا بواسطة المسؤول. ارفع شيت <b dir="ltr">.xlsx</b> أو <b dir="ltr">.csv</b> (حتى 2 ميجا و1000 صف) بأعمدة: الاسم، الإيميل، الدور (دكتور/طالب)، <b>البرنامج</b> (للطالب: اسم البرنامج كما في المنصة، أو سيبه فاضي وهنستنتجه لو كل أكواد مواده من برنامج واحد)، <b>الفرقة</b> (للطالب: اسم الفرقة الدقيق أو «الفرقة الأولى» أو «الأولى» أو رقمها 1/١)، كلمة السر (اختيارية وتتولد تلقائيًا لو فاضية)، المواد (أكواد مفصولة بفاصلة — للدكتور مواده، وللطالب مواد إضافية شايلها فوق مواد فرقته). الدكتور لا يحتاج برنامج ولا فرقة. الحسابات بتتعمل على Supabase واحدًا ورا التاني، فالدفعات الكبيرة بتاخد وقتها.</p>
    <div className="actions" style={{ marginTop: 0 }}>
      <button className="btn ghost" onClick={downloadTemplate}>تنزيل قالب Excel جاهز</button>
      <label className="btn fileBtn">{busy ? 'جاري العمل…' : 'رفع شيت الحسابات'}
        <input type="file" accept=".xlsx,.csv" hidden disabled={busy}
          onChange={e => { const f = e.target.files?.[0]; if (f) parseFile(f); e.target.value = ''; }} />
      </label>
    </div>
    {fileName && <p className="muted">الملف: <span dir="ltr">{fileName}</span></p>}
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
      <button className="btn" disabled={!valid.length || busy} onClick={createAll}>{busy ? 'جاري الإنشاء…' : `إنشاء ${valid.length} حساب مرة واحدة`}</button>
    </>}
    {notice && <p className="err" role="alert">⚠️ {notice}</p>}
    {done && <div className="importDone">
      <p className="ok">✅ اتعمل {done.length} حساب واتربطت موادهم{partial.length ? `، و${partial.length} حساب اتعمل جزئيًا (راجع حالتهم في التقرير — كلمات السر المتولدة محفوظة فيه)` : ''}. نزّل التقرير فيه الإيميلات وكلمات السر المتولدة لتوزيعها.</p>
      <button className="btn ghost" onClick={downloadReport}>تنزيل تقرير الإنشاء CSV</button>
    </div>}
  </div>;
}

function UsersAdmin({ db, actions, say, toggleEnroll }: { db: DB; actions: Actions; say: (m: string) => void; toggleEnroll: (user: User, subjectId: string) => void }) {
  // لا اختيار افتراضي لأي برنامج/فرقة: المسؤول يختار صراحة، والفرقة من فرق البرنامج المختار فقط
  const [form, setForm] = useState({ name: '', email: '', password: '', role: 'doctor' as Role, programId: '', cohortId: '' });
  const [busy, setBusy] = useState(false);
  const [doctorSearch, setDoctorSearch] = useState('');
  const [studentSearch, setStudentSearch] = useState('');
  const [filterProgramId, setFilterProgramId] = useState('');
  const [filterCohortId, setFilterCohortId] = useState('');
  const [expandedStudentId, setExpandedStudentId] = useState<string | null>(null);
  // مسودة تعديل برنامج/فرقة الطالب: محلية فقط، ولا تُحفظ إلا بزر الحفظ الصريح
  const [draft, setDraft] = useState<{ studentId: string; programId: string; cohortId: string } | null>(null);
  const [savingDraft, setSavingDraft] = useState(false);
  const [confirmDeleteUserId, setConfirmDeleteUserId] = useState<string | null>(null);
  const [deletingUser, setDeletingUser] = useState(false);

  const formCohorts = cohortsOf(db.cohorts, form.programId);
  const subjectNames = (u: User) => u.subjectIds
    .map(id => db.subjects.find(s => s.id === id)).filter(Boolean)
    .map(s => `${s!.name} (${s!.code})`).join('، ');
  const matchesSearch = (u: User, query: string) => {
    const q = normalizeText(query);
    if (!q) return true;
    return normalizeText(`${u.name} ${u.email} ${subjectNames(u)} ${u.program || ''} ${u.cohortName || ''}`).includes(q);
  };

  const doctors = db.users.filter(u => u.role === 'doctor');
  const students = db.users.filter(u => u.role === 'student');
  const visibleDoctors = doctors.filter(u => matchesSearch(u, doctorSearch));
  const filterCohorts = filterProgramId ? cohortsOf(db.cohorts, filterProgramId) : sortCohorts(db.cohorts);
  const visibleStudents = students.filter(u =>
    matchesSearch(u, studentSearch)
    && (!filterProgramId || u.programId === filterProgramId)
    && (!filterCohortId || u.cohortId === filterCohortId));

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    // لقطة ثابتة من الاختيار الحالي وقت الإرسال
    const snapshot = { ...form };
    const name = cleanText(snapshot.name, LIMITS.name), email = snapshot.email.trim().toLowerCase();
    if (!name || !validEmail(email) || snapshot.password.length < 8 || snapshot.password.length > LIMITS.password || !['doctor', 'student'].includes(snapshot.role)) { say('راجع الاسم والبريد وكلمة سر لا تقل عن 8 أحرف'); return; }
    if (snapshot.role === 'student') {
      const program = db.programs.find(p => p.id === snapshot.programId);
      const cohort = db.cohorts.find(c => c.id === snapshot.cohortId && c.programId === snapshot.programId);
      if (!program) { say('اختر برنامج الطالب صراحة — مفيش برنامج افتراضي'); return; }
      if (!cohort) { say(`اختر فرقة الطالب من فرق «${program.name}» صراحة — مفيش فرقة افتراضية`); return; }
    }
    if (db.users.some(u => u.email === email) || db.registrationRequests.some(r => r.email === email)) { say('البريد مستخدم بالفعل أو له طلب قائم'); return; }
    setBusy(true);
    let ok = false; let notice = '';
    try {
      const res = await actions.createAccount({
        name, email, password: snapshot.password, role: snapshot.role as 'doctor' | 'student',
        programId: snapshot.role === 'student' ? snapshot.programId : undefined,
        cohortId: snapshot.role === 'student' ? snapshot.cohortId : undefined,
      });
      ok = res.ok; notice = res.notice || '';
    }
    catch (e: any) { say('تعذر إنشاء الحساب: ' + (e?.message || e)); }
    finally { setBusy(false); }
    if (ok) {
      // تصفير كامل بما فيه البرنامج والفرقة عشان مفيش اختيار قديم يتسرب لحساب جديد
      setForm({ name: '', email: '', password: '', role: snapshot.role, programId: '', cohortId: '' });
      say(notice ? 'اتضاف الحساب واتفعّل. ⚠️ ' + notice : 'اتضاف الحساب واتفعّل');
    }
  };

  const remove = async (u: User) => {
    setDeletingUser(true);
    let ok = false;
    try { ok = await actions.deleteUser(u.id); }
    catch (e: any) { say('تعذر حذف الحساب: ' + (e?.message || e)); }
    finally { setDeletingUser(false); }
    if (ok) { setConfirmDeleteUserId(null); say(`اتحذف حساب ${u.name} وحساب دخوله — البريد بقى متاحًا للتسجيل من جديد`); }
  };

  const toggleExpand = (st: User) => {
    if (expandedStudentId === st.id) { setExpandedStudentId(null); setDraft(null); return; }
    setExpandedStudentId(st.id);
    // المسودة تبدأ من بيانات الطالب المخزنة نفسها، بلا أي fallback
    setDraft({ studentId: st.id, programId: st.programId || '', cohortId: st.cohortId || '' });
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
    return confirmDeleteUserId === u.id && (
    <tr className="expandedRow"><td colSpan={colSpan}>
      <div className="confirmBox" role="alertdialog" aria-label={`حذف حساب ${u.name}`}>
        <p><b>حذف حساب {u.role === 'doctor' ? 'الدكتور' : 'الطالب'} «{u.name}»؟</b></p>
        <ul className="linkCounts">
          <li>البريد: <b dir="ltr">{u.email}</b></li>
          {u.role === 'student' && <li>البرنامج والفرقة: <b>{u.program || 'غير محدد'} · {u.cohortName || 'فرقة غير محددة'}</b></li>}
          <li>مواد مرتبطة: <b>{u.subjectIds.length}</b></li>
          {u.role === 'student' && <li>محاولات كويز ودرجاتها هتتحذف نهائيًا مع الحساب: <b>{attemptCount}</b></li>}
        </ul>
        <p className="err">الحذف نهائي من المنصة ومش هيتراجع عنه{u.role === 'student' ? `، وبيشمل حذف ${attemptCount} محاولة كويز بدرجاتها وإجاباتها` : ''}.</p>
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
        <label>الدور<select value={form.role} disabled={busy} onChange={e => setForm({ ...form, role: e.target.value as Role, programId: '', cohortId: '' })}>
          <option value="doctor">دكتور</option><option value="student">طالب</option></select></label>
        {form.role === 'student' && <label>البرنامج<select value={form.programId} disabled={busy} required
          onChange={e => setForm({ ...form, programId: e.target.value, cohortId: '' })}>
          <option value="">اختر برنامج الطالب</option>
          {sortPrograms(db.programs).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select></label>}
        {form.role === 'student' && <label>الفرقة<select value={form.cohortId} required
          disabled={busy || !form.programId || formCohorts.length === 0}
          onChange={e => setForm({ ...form, cohortId: e.target.value })}>
          <option value="">{!form.programId ? 'اختر البرنامج الأول' : formCohorts.length ? 'اختر فرقة الطالب' : 'لا توجد فرق لهذا البرنامج'}</option>
          {formCohorts.map(c => <option key={c.id} value={c.id}>{displayCohortName(c.name, c.cohortNumber)}</option>)}
        </select></label>}
      </div>
      {form.role === 'student' && db.programs.length === 0 &&
        <p className="err">لسه مفيش برامج — ضيف برنامج وفرقه من تبويب «البرامج والفرق» الأول.</p>}
      {form.role === 'student' && form.programId && formCohorts.length === 0 &&
        <p className="err">البرنامج المختار مفيهوش فرق — ضيف فرقة له من تبويب «البرامج والفرق» الأول.</p>}
      <button className="btn" disabled={busy}>{busy ? 'جاري الإضافة…' : 'إضافة'}</button></form>

    <h3>الدكاترة ({visibleDoctors.length} من {doctors.length})</h3>
    <div className="tableTools">
      <label>بحث في الدكاترة<input value={doctorSearch} onChange={e => setDoctorSearch(e.target.value)}
        placeholder="بالاسم أو الإيميل أو المادة" /></label>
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
      <label>فلتر البرنامج<select value={filterProgramId}
        onChange={e => { setFilterProgramId(e.target.value); setFilterCohortId(''); }}>
        <option value="">كل البرامج</option>
        {sortPrograms(db.programs).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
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
              const candidates = db.subjects.filter(s => s.programId === st.programId || st.extraSubjectIds.includes(s.id));
              const draftCohorts = draft && draft.studentId === st.id ? cohortsOf(db.cohorts, draft.programId) : [];
              const draftChanged = !!draft && draft.studentId === st.id
                && (draft.programId !== (st.programId || '') || draft.cohortId !== (st.cohortId || ''));
              const draftValid = !!draft && draft.studentId === st.id && !!draft.programId
                && draftCohorts.some(c => c.id === draft.cohortId);
              return <React.Fragment key={st.id}>
                <tr><td><b>{st.name}</b></td><td dir="ltr">{st.email}</td>
                  <td>{st.program || 'غير محدد'}</td><td>{st.cohortName || 'فرقة غير محددة'}</td>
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
                      <label>البرنامج<select value={draft.programId} disabled={savingDraft}
                        onChange={e => setDraft({ studentId: st.id, programId: e.target.value, cohortId: '' })}>
                        <option value="">اختر البرنامج</option>
                        {sortPrograms(db.programs).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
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
                        onClick={() => setDraft({ studentId: st.id, programId: st.programId || '', cohortId: st.cohortId || '' })}>
                        تراجع عن التغيير</button>}
                    </div>
                    <p className="muted" style={{ marginBottom: 6 }}>مواده الفعلية ({st.subjectIds.length} مادة — علّم أو شيل العلامة للتعديل):</p>
                    {candidates.length === 0
                      ? <p className="empty">مفيش مواد لبرنامج الطالب الحالي.</p>
                      : <div className="checkGrid">{candidates.map(subject => {
                          const isDefault = cohortIds.includes(subject.id);
                          const checked = st.subjectIds.includes(subject.id);
                          return <label key={subject.id} className="check">
                            <input type="checkbox" checked={checked} onChange={() => toggleEnroll(st, subject.id)} />
                            <span>{subject.name} <small>({subject.code} · {subject.level})</small>
                              <span className="subjectBadge">{isDefault ? (checked ? 'افتراضية لفرقته' : 'افتراضية مستبعدة') : 'إضافية'}</span></span>
                          </label>;
                        })}</div>}
                  </td></tr>}
              </React.Fragment>;
            })}</tbody></table></div>}
  </>;
}

function SubjectsAdmin({ db, actions, say }: { db: DB; actions: Actions; say: (m: string) => void }) {
  const [form, setForm] = useState({ id: '', code: '', name: '', programId: '', level: '' });
  const [busy, setBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const levels = [...new Set(db.subjects.map(s => s.level).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'ar'));

  const subjectCounts = (subject: Subject): [string, number][] => [
    ['محاضرات', db.lectures.filter(l => l.subjectId === subject.id).length],
    ['كويزات', db.quizzes.filter(q => q.subjectId === subject.id).length],
    ['دكاترة مسندة لهم', db.users.filter(u => u.role === 'doctor' && u.subjectIds.includes(subject.id)).length],
    ['طلاب مرتبطون بها', db.users.filter(u => u.role === 'student'
      && (u.subjectIds.includes(subject.id) || u.extraSubjectIds.includes(subject.id)
        || u.excludedSubjectIds.includes(subject.id))).length],
    ['طلبات تسجيل مختاراها', [...db.registrationRequests, ...db.rejectedRequests].filter(r => r.subjectIds.includes(subject.id)).length],
    ['محاولات ودرجات طلاب', db.attempts.filter(a => db.quizzes.find(q => q.id === a.quizId)?.subjectId === subject.id).length],
    ['فرق هي افتراضية لها', db.cohortSubjects.filter(cs => cs.subjectId === subject.id).length],
  ];

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const snapshot = { ...form };
    const name = cleanText(snapshot.name, LIMITS.title);
    const code = cleanText(snapshot.code, LIMITS.code).toUpperCase();
    const level = cleanText(snapshot.level, 100);
    if (!name || !/^[A-Z0-9_-]{2,24}$/.test(code)) { say('راجع اسم المادة وكودها؛ الكود من حرفين إلى 24 حرفًا وأرقام وشرطات'); return; }
    if (db.subjects.some(s => s.id !== snapshot.id && s.code === code)) { say('كود المادة مستخدم في مادة تانية'); return; }
    if (!snapshot.programId || !db.programs.some(p => p.id === snapshot.programId)) { say('اختر برنامج المادة صراحة'); return; }
    if (!level) { say('اكتب مستوى المادة (نص حر، أو اختر من المستويات الحالية)'); return; }
    setBusy(true);
    const input = { code, name, programId: snapshot.programId, level };
    let ok = false;
    try { ok = snapshot.id ? await actions.updateSubject(snapshot.id, input) : await actions.addSubject(input); }
    catch (e: any) { say('تعذر الحفظ: ' + (e?.message || e)); }
    finally { setBusy(false); }
    if (ok) {
      setForm({ id: '', code: '', name: '', programId: '', level: '' });
      say(snapshot.id ? `اتعدلت مادة ${name}` : 'اتضافت المادة — امنحها لدكتور من تبويب الصلاحيات وحددها لفرقتها من تبويب البرامج والفرق');
    }
  };
  const remove = async (subject: Subject) => {
    setBusy(true);
    let ok = false;
    try { ok = await actions.deleteSubject(subject.id); }
    catch (e: any) { say('تعذر الحذف: ' + (e?.message || e)); }
    finally { setBusy(false); }
    if (ok) { setConfirmDeleteId(null); say(`اتحذفت مادة ${subject.name}`); }
  };

  return <>
    <form className="formCard" onSubmit={submit}><h3>{form.id ? 'تعديل مادة' : 'إضافة مادة'}</h3>
      <div className="formGrid">
        <label>اسم المادة<input maxLength={LIMITS.title} value={form.name} disabled={busy}
          onChange={e => setForm({ ...form, name: e.target.value })} required /></label>
        <label>الكود<input dir="ltr" maxLength={LIMITS.code} value={form.code} disabled={busy}
          onChange={e => setForm({ ...form, code: e.target.value })} required /></label>
        <label>البرنامج<select value={form.programId} disabled={busy} required
          onChange={e => setForm({ ...form, programId: e.target.value })}>
          <option value="">اختر برنامج المادة</option>
          {sortPrograms(db.programs).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select></label>
        <label>المستوى<input maxLength={100} value={form.level} disabled={busy} list="subject-levels"
          onChange={e => setForm({ ...form, level: e.target.value })} required
          placeholder="اكتب المستوى أو اختر من الحالي" /></label>
        <datalist id="subject-levels">{levels.map(level => <option key={level} value={level} />)}</datalist>
      </div>
      {db.programs.length === 0 && <p className="err">لسه مفيش برامج — ضيف برنامج من تبويب «البرامج والفرق» الأول.</p>}
      <div className="rowActions">
        <button className="btn" disabled={busy || db.programs.length === 0}>
          {busy ? 'جاري الحفظ…' : form.id ? 'حفظ تعديل المادة' : 'إضافة المادة'}</button>
        {form.id && <button type="button" className="mini" disabled={busy}
          onClick={() => setForm({ id: '', code: '', name: '', programId: '', level: '' })}>إلغاء التعديل</button>}
      </div></form>
    {db.subjects.length === 0
      ? <p className="empty">لسه مفيش مواد.</p>
      : <div className="tableWrap"><table>
          <thead><tr><th>المادة</th><th>الكود</th><th>البرنامج</th><th>المستوى</th><th>إجراءات</th></tr></thead>
          <tbody>{db.subjects.map(subject => <React.Fragment key={subject.id}>
            <tr><td><b>{subject.name}</b></td><td dir="ltr">{subject.code}</td><td>{subject.program}</td><td>{subject.level}</td>
              <td><div className="rowActions">
                <button className="mini" onClick={() => { setForm({ id: subject.id, code: subject.code, name: subject.name, programId: subject.programId || '', level: subject.level }); setConfirmDeleteId(null); }}>تعديل</button>
                <button className="mini danger" onClick={() => setConfirmDeleteId(subject.id)}>حذف</button>
              </div></td></tr>
            {confirmDeleteId === subject.id &&
              <tr className="expandedRow"><td colSpan={5}>
                <ConfirmDelete title={`حذف مادة «${subject.name}» (${subject.code})؟`} counts={subjectCounts(subject)}
                  blockedHint="شيلها من مواد الفرق الافتراضية ومن صلاحيات الدكاترة والطلاب الأول. حذف مادة عليها كويزات بدرجات ممنوع عشان الدرجات ما تضيعش."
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
  const subjectOf = (id: string) => db.subjects.find(s => s.id === id);
  const doctorOf = (id: string) => db.users.find(u => u.id === id);
  const hasOrphans = db.lectures.some(l => !subjectOf(l.subjectId)) || db.quizzes.some(q => !subjectOf(q.subjectId));
  const matches = (title: string, subjectId: string, doctorId: string) => {
    if (subjectFilter === '__orphan__' ? !!subjectOf(subjectId) : subjectFilter && subjectId !== subjectFilter) return false;
    const q = normalizeText(search);
    if (!q) return true;
    return normalizeText(`${title} ${subjectOf(subjectId)?.name || 'مادة محذوفة غير مرتبطة'} ${subjectOf(subjectId)?.code || ''} ${doctorOf(doctorId)?.name || ''}`).includes(q);
  };
  const lectures = db.lectures.filter(l => matches(l.title, l.subjectId, l.doctorId));
  const quizzes = db.quizzes.filter(q => matches(q.title, q.subjectId, q.doctorId));
  const removeLecture = async (lecture: Lecture) => {
    setBusy(true);
    let ok = false;
    try { ok = await actions.deleteLecture(lecture.id); }
    catch (e: any) { say('تعذر الحذف: ' + (e?.message || e)); }
    finally { setBusy(false); }
    if (ok) { setConfirm(null); say(`اتحذفت محاضرة «${lecture.title}»`); }
  };
  const removeQuiz = async (quiz: Quiz) => {
    setBusy(true);
    let ok = false;
    try { ok = await actions.deleteQuiz(quiz.id); }
    catch (e: any) { say('تعذر الحذف: ' + (e?.message || e)); }
    finally { setBusy(false); }
    if (ok) { setConfirm(null); say(`اتحذف كويز «${quiz.title}» ودرجاته`); }
  };
  return <>
    <p className="muted">كل المحاضرات والكويزات في المنصة، بما فيها اليتيمة اللي مادتها أو دكتورها مش موجودين. ابحث بالعنوان أو المادة أو الدكتور، وفلتر بالمادة، واحذف بتأكيد واضح.</p>
    <div className="tableTools">
      <label>بحث<input value={search} onChange={e => setSearch(e.target.value)}
        placeholder="بعنوان المحاضرة/الكويز أو المادة أو الدكتور" /></label>
      <label>فلتر المادة<select value={subjectFilter} onChange={e => setSubjectFilter(e.target.value)}>
        <option value="">كل المواد</option>
        {hasOrphans && <option value="__orphan__">بدون مادة (يتيمة)</option>}
        {db.subjects.map(s => <option key={s.id} value={s.id}>{s.name} ({s.code})</option>)}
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
                  <a className="mini" href={lecture.url} target="_blank" rel="noreferrer">فتح الرابط</a>
                  <button className="mini danger" onClick={() => setConfirm({ kind: 'lecture', id: lecture.id })}>حذف</button>
                </div></td></tr>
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
              const attempts = db.attempts.filter(a => a.quizId === quiz.id).length;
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

function Doctor({ db, actions, me, say }: { db: DB; actions: Actions; me: User; say: (m: string) => void }) {
  const mySubjects = db.subjects.filter(s => me.subjectIds.includes(s.id));
  const [tab, setTab] = useState('subjects');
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
            {mySubjects.map(s => <option key={s.id} value={s.id}>{s.name} ({s.code})</option>)}
          </select></label>
        <Tabs tab={tab} setTab={setTab} tabs={[['subjects', 'محاضرات المادة'], ['addLecture', 'إضافة محاضرة'], ['quizzes', 'الكويزات والدرجات'], ['newQuiz', 'كويز جديد']]} />
        {subject && tab === 'subjects' && <LectureList db={db} me={me} subjectId={subject.id} canDelete actions={actions} say={say} />}
        {subject && tab === 'addLecture' && <AddLecture subject={subject} actions={actions} say={say} done={() => setTab('subjects')} />}
        {subject && tab === 'quizzes' && <DoctorQuizzes db={db} actions={actions} me={me} subject={subject} say={say} />}
        {subject && tab === 'newQuiz' && <QuizBuilder subject={subject} actions={actions} say={say} done={() => setTab('quizzes')} />}
      </>}
  </main>;
}

function LectureList({ db, me, subjectId, canDelete, actions, say }: { db: DB; me: User; subjectId: string; canDelete?: boolean; actions?: Actions; say?: (m: string) => void }) {
  const allowed = me.role === 'admin' || me.subjectIds.includes(subjectId);
  const lectures = allowed ? db.lectures.filter(l => l.subjectId === subjectId && detectVideo(l.url).kind !== 'link') : [];
  const [playing, setPlaying] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  if (!allowed) return <p className="empty">ليست لديك صلاحية الوصول إلى هذه المادة.</p>;
  if (!lectures.length) return <p className="empty">لا توجد محاضرات بعد في هذه المادة.</p>;
  return <div className="grid2">{lectures.map(l => <article className="item" key={l.id}>
    <span className="tag">{l.kind === 'youtube' ? '▶ YouTube' : l.kind === 'drive' ? '📁 Google Drive' : '🔗 رابط'}</span>
    <h3>{l.title}</h3><p className="muted">{l.desc}</p><p className="muted">{l.date}</p>
    {playing === l.id
      ? <div className="player"><iframe src={detectVideo(l.url).embed} title={l.title} loading="lazy" referrerPolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-same-origin allow-presentation" allow="accelerometer; autoplay; encrypted-media; picture-in-picture" allowFullScreen /></div>
      : <button className="btn small" onClick={() => setPlaying(l.id)}>تشغيل المحاضرة</button>}
    {canDelete && actions && (confirmDeleteId === l.id
      ? <span className="rowActions" style={{ marginTop: 12 }}>
          <span className="err">حذف «{l.title}» نهائيًا؟</span>
          <button className="mini danger" onClick={async () => {
            if (await actions.deleteLecture(l.id)) { setConfirmDeleteId(null); say?.('اتحذفت المحاضرة'); }
          }}>تأكيد الحذف</button>
          <button className="mini" onClick={() => setConfirmDeleteId(null)}>إلغاء</button>
        </span>
      : <button className="mini danger" style={{ marginInlineStart: 8 }}
          onClick={() => setConfirmDeleteId(l.id)}>حذف</button>)}
  </article>)}</div>;
}

function AddLecture({ subject, actions, say, done }: { subject: Subject; actions: Actions; say: (m: string) => void; done: () => void }) {
  const [title, setTitle] = useState(''); const [url, setUrl] = useState(''); const [desc, setDesc] = useState('');
  const [busy, setBusy] = useState(false);
  const detected = url ? detectVideo(url) : null;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const video = detectVideo(url);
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

function QuizBuilder({ subject, actions, say, done }: { subject: Subject; actions: Actions; say: (m: string) => void; done: () => void }) {
  const [title, setTitle] = useState(''); const [due, setDue] = useState('');
  const [questions, setQuestions] = useState<Question[]>([{ text: '', options: ['', '', '', ''], correct: 0, points: 1 }]);
  const [busy, setBusy] = useState(false);
  const setQ = (i: number, patch: Partial<Question>) => setQuestions(qs => qs.map((q, j) => j === i ? { ...q, ...patch } : q));
  const total = questions.reduce((a, q) => a + (Number(q.points) || 0), 0);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const cleanTitle = cleanText(title, LIMITS.title);
    const cleanQuestions = questions.map(q => ({ text: cleanText(q.text, LIMITS.question), options: q.options.map(o => cleanText(o, LIMITS.option)), correct: q.correct, points: Number(q.points) }));
    if (!cleanTitle || !cleanQuestions.length || cleanQuestions.length > LIMITS.questions || cleanQuestions.some(q => !q.text || q.options.length !== 4 || q.options.some(o => !o) || !Number.isInteger(q.correct) || q.correct < 0 || q.correct > 3 || !Number.isFinite(q.points) || q.points < 1 || q.points > 100)) { say('كمّل الأسئلة والاختيارات ودرجة كل سؤال من 1 إلى 100'); return; }
    setBusy(true);
    let ok = false;
    try { ok = await actions.createQuiz({ subjectId: subject.id, title: cleanTitle, due: /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : '', questions: cleanQuestions }); }
    catch (e: any) { say('تعذر نشر الكويز: ' + (e?.message || e)); }
    finally { setBusy(false); }
    if (ok) { say('اتنشر الكويز للطلاب'); done(); }
  };
  return <form className="formCard" onSubmit={submit}><h3>كويز جديد — {subject.name}</h3>
    <div className="formGrid">
      <label>عنوان الكويز<input maxLength={LIMITS.title} value={title} onChange={e => setTitle(e.target.value)} required /></label>
      <label>آخر موعد (بتوقيت القاهرة، لحد آخر اليوم)<input type="date" value={due} onChange={e => setDue(e.target.value)} /></label>
    </div>
    {questions.map((q, i) => <fieldset className="qBox" key={i}><legend>سؤال {i + 1}</legend>
      <label>نص السؤال<input maxLength={LIMITS.question} value={q.text} onChange={e => setQ(i, { text: e.target.value })} required /></label>
      <div className="formGrid">{q.options.map((o, j) => <label key={j}>اختيار {j + 1}
        <input maxLength={LIMITS.option} value={o} onChange={e => setQ(i, { options: q.options.map((x, k) => k === j ? e.target.value : x) })} required /></label>)}</div>
      <div className="formGrid">
        <label>الإجابة الصحيحة<select value={q.correct} onChange={e => setQ(i, { correct: Number(e.target.value) })}>
          {q.options.map((_, j) => <option key={j} value={j}>اختيار {j + 1}</option>)}</select></label>
        <label>درجة السؤال<input type="number" min={1} max={100} value={q.points} onChange={e => setQ(i, { points: Number(e.target.value) })} /></label>
      </div>
      {questions.length > 1 && <button type="button" className="mini danger" onClick={() => setQuestions(qs => qs.filter((_, j) => j !== i))}>حذف السؤال</button>}
    </fieldset>)}
    <div className="actions">
      <button type="button" className="btn ghost" disabled={questions.length >= LIMITS.questions} onClick={() => setQuestions(qs => qs.length >= LIMITS.questions ? qs : [...qs, { text: '', options: ['', '', '', ''], correct: 0, points: 1 }])}>+ سؤال</button>
      <button className="btn" disabled={busy}>{busy ? 'جاري النشر…' : `نشر الكويز (المجموع ${total} درجة)`}</button>
    </div></form>;
}

function DoctorQuizzes({ db, actions, me, subject, say }: { db: DB; actions: Actions; me: User; subject: Subject; say: (m: string) => void }) {
  const [selectedAttempt, setSelectedAttempt] = useState<string | null>(null);
  const [confirmDeleteQuizId, setConfirmDeleteQuizId] = useState<string | null>(null);
  const allowed = me.role === 'doctor' && me.subjectIds.includes(subject.id);
  const quizzes = allowed ? db.quizzes.filter(q => q.subjectId === subject.id) : [];
  const exportCsv = (quiz: Quiz) => {
    const rows = [['الطالب', 'البريد', 'الدرجة', 'من', 'التاريخ'],
      ...db.attempts.filter(a => a.quizId === quiz.id).map(a => {
        const st = db.users.find(u => u.id === a.studentId);
        return [st?.name || '', st?.email || '', String(a.score), String(a.total), a.at];
      })];
    const csv = '\uFEFF' + rows.map(r => r.map(csvCell).join(',')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `${quiz.title.replace(/[^\p{L}\p{N} _-]/gu, '').slice(0, 80) || 'quiz'}-درجات.csv`; a.click(); URL.revokeObjectURL(a.href);
  };
  if (!allowed) return <p className="empty">ليست لديك صلاحية الوصول إلى درجات هذه المادة.</p>;
  if (!quizzes.length) return <p className="empty">لا توجد كويزات بعد — اعمل أول كويز من تبويب «كويز جديد».</p>;
  return <>{quizzes.map(quiz => {
    const attempts = db.attempts.filter(a => a.quizId === quiz.id);
    const avg = attempts.length ? (attempts.reduce((x, a) => x + a.score, 0) / attempts.length).toFixed(1) : '—';
    return <article className="card" key={quiz.id} style={{ marginBottom: 20 }}>
      <h3>{quiz.title}</h3>
      <p className="muted">{quiz.questionCount} سؤال · المجموع {quiz.totalPoints} درجة{quiz.due ? ` · ${dueLabel(quiz.due)}` : ''} · حلّه {attempts.length} طالب · المتوسط {avg}{attempts.length ? ' · دوس على اسم الطالب لعرض إجاباته' : ''}</p>
      {attempts.length
        ? <><div className="tableWrap"><table><thead><tr><th>الطالب</th><th>الدرجة</th><th>النسبة</th><th>التاريخ</th></tr></thead>
          <tbody>{attempts.map(a => <tr key={a.id}>
            <td><button className="studentLink" title="عرض إجابات الطالب"
              onClick={() => setSelectedAttempt(selectedAttempt === a.id ? null : a.id)}>
              {db.users.find(u => u.id === a.studentId)?.name || 'طالب'} 👁</button></td>
            <td><b>{a.score}</b> / {a.total}</td><td>{a.total ? Math.round(a.score / a.total * 100) : 0}%</td><td>{a.at}</td></tr>)}</tbody></table></div>
      {attempts.filter(a => a.id === selectedAttempt).map(a => {
        const student = db.users.find(u => u.id === a.studentId);
        return <div className="answersBox" key={a.id}>
          <div className="answersHead">
            <h4>إجابات {student?.name || 'الطالب'} — {quiz.title}</h4>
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
      <div className="actions">
        <button className="btn small ghost" onClick={() => exportCsv(quiz)}>تصدير الدرجات CSV</button>
        {confirmDeleteQuizId === quiz.id
          ? <span className="rowActions">
              <span className="err">حذف «{quiz.title}» نهائيًا مع {attempts.length} محاولة ودرجاتها؟</span>
              <button className="mini danger" onClick={async () => {
                if (await actions.deleteQuiz(quiz.id)) { setConfirmDeleteQuizId(null); say('اتحذف الكويز ودرجاته'); }
              }}>تأكيد الحذف</button>
              <button className="mini" onClick={() => setConfirmDeleteQuizId(null)}>إلغاء</button>
            </span>
          : <button className="mini danger" onClick={() => setConfirmDeleteQuizId(quiz.id)}>حذف الكويز</button>}
      </div>
    </article>;
  })}</>;
}

/* ---------------- Student ---------------- */
function Student({ db, actions, me, say }: { db: DB; actions: Actions; me: User; say: (m: string) => void }) {
  const mySubjects = db.subjects.filter(s => me.subjectIds.includes(s.id));
  const [tab, setTab] = useState('subjects');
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
    <p className="muted">{me.program || 'برنامج غير محدد'} · {me.cohortName || cohortLabel(me.cohort)}</p>
    {mySubjects.length === 0
      ? <p className="empty">لسه مواد فرقتك ما اتحددتش — تواصل مع مسؤول النظام.</p>
      : <>
        <div className="statRow">
          <Stat n={mySubjects.length} l="مادة مسجلة" />
          <Stat n={db.lectures.filter(l => me.subjectIds.includes(l.subjectId)).length} l="محاضرة متاحة" />
          <Stat n={myAttempts.length} l="كويز حلّيته" />
          <Stat n={myAttempts.length ? Math.round(myAttempts.reduce((a, x) => a + (x.total ? x.score / x.total : 0), 0) / myAttempts.length * 100) + '%' : '—'} l="متوسط درجاتي" />
        </div>
        <Tabs tab={tab} setTab={setTab} tabs={[['subjects', 'موادي ومحاضراتي'], ['quizzes', 'الكويزات'], ['grades', 'درجاتي وإجاباتي']]} />
        {tab === 'subjects' && <>
          <div className="subjectChips">{mySubjects.map(s =>
            <button key={s.id} className={subject?.id === s.id ? 'on' : ''} onClick={() => setSubjectId(s.id)}>{s.name}</button>)}</div>
          {subject && <LectureList db={db} me={me} subjectId={subject.id} />}
        </>}
        {tab === 'quizzes' && (taking
          ? <TakeQuiz db={db} actions={actions} me={me} quizId={taking} say={say} done={() => { setTaking(null); setTab('grades'); }} />
          : <div className="grid2">{db.quizzes.filter(q => me.subjectIds.includes(q.subjectId)).map(quiz => {
            const done = myAttempts.find(a => a.quizId === quiz.id);
            const subj = db.subjects.find(s => s.id === quiz.subjectId);
            const overdue = quiz.due && quiz.due < cairoToday();
            return <article className="item" key={quiz.id}>
              <span className="tag">{subj?.name}</span><h3>{quiz.title}</h3>
              <p className="muted">{quiz.questionCount} سؤال · {quiz.totalPoints} درجة{quiz.due ? ` · ${dueLabel(quiz.due)}` : ''}</p>
              {done
                ? <><p className="ok">✅ حلّيته — درجتك {done.score} / {done.total}</p>
                    <button className="btn small ghost" onClick={() => { setTab('grades'); toggleResult(done); }}>عرض إجاباتي ودرجة كل سؤال</button></>
                : overdue
                  ? <p className="err">انتهى موعد تسليم الكويز ده</p>
                  : <button className="btn small" onClick={() => setTaking(quiz.id)}>ابدأ الكويز</button>}
            </article>;
          })}</div>)}
        {tab === 'grades' && (myAttempts.length
          ? <div className="tableWrap"><table><thead><tr><th>الكويز</th><th>المادة</th><th>الدرجة</th><th>النسبة</th><th>التاريخ</th><th>إجاباتي</th></tr></thead>
            <tbody>{myAttempts.map(a => { const quiz = db.quizzes.find(q => q.id === a.quizId); return <React.Fragment key={a.id}>
              <tr>
                <td>{quiz?.title}</td><td>{db.subjects.find(s => s.id === quiz?.subjectId)?.name}</td>
                <td><b>{a.score}</b> / {a.total}</td><td>{a.total ? Math.round(a.score / a.total * 100) : 0}%</td><td>{a.at}</td>
                <td><button className="mini" onClick={() => toggleResult(a)}>
                  {expandedAttemptId === a.id ? 'إخفاء الإجابات' : 'عرض إجاباتي 👁'}</button></td></tr>
              {expandedAttemptId === a.id && <tr className="expandedRow"><td colSpan={6}>{resultBox(a)}</td></tr>}
            </React.Fragment>; })}</tbody></table></div>
          : <p className="empty">لسه ما حلّيتش كويزات.</p>)}
      </>}
  </main>;
}

function TakeQuiz({ db, actions, me, quizId, say, done }: { db: DB; actions: Actions; me: User; quizId: string; say: (m: string) => void; done: () => void }) {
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
  if (!quiz || me.role !== 'student' || !me.subjectIds.includes(quiz.subjectId)) return <p className="empty">الكويز غير متاح لحسابك.</p>;
  if (db.attempts.some(a => a.quizId === quiz.id && a.studentId === me.id)) return <p className="empty">سبق أن سلّمت هذا الكويز، ولا يمكن حله مرة أخرى.</p>;
  if (quiz.due && quiz.due < cairoToday()) return <p className="empty">انتهى موعد تسليم هذا الكويز (بتوقيت القاهرة).</p>;
  if (loadErr) return <p className="empty">تعذر تحميل الكويز: {loadErr}</p>;
  if (!questions) return <p className="empty">جاري تحميل أسئلة الكويز…</p>;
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
  return <form className="formCard" onSubmit={submit}><h3>{quiz.title}</h3>
    {questions.map((q, i) => <fieldset className="qBox" key={i}>
      <legend>سؤال {i + 1} · {q.points} درجة</legend><p><b>{q.text}</b></p>
      {q.options.map((o, j) => <label key={j} className="check block">
        <input type="radio" name={`q${i}`} checked={answers[i] === j}
          onChange={() => setAnswers(a => a.map((x, k) => k === i ? j : x))} /> {o}</label>)}
    </fieldset>)}
    <button className="btn" disabled={busy}>{busy ? 'جاري التسليم والتصحيح…' : 'تسليم الكويز'}</button></form>;
}
