import React, { useCallback, useEffect, useState } from 'react';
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
 * - المسؤول يحدد مواد كل فرقة (برنامج + سنة) من لوحته، ويقدر يعدّل
 *   مواد أي طالب لاحقًا (إضافة/إزالة أيا كان مصدر المادة).
 * - الدكتور يرى مواده فقط، والطالب مواده ودرجاته فقط.
 * - إجابات الكويز الصحيحة لا تصل للطالب: الأسئلة تُجلب بـRPC بدون
 *   الإجابة، والتصحيح على السيرفر بـRPC submit_quiz.
 * - إنشاء المسؤول للحسابات (يدوي/Excel) عبر signUp من عميل ثانوي
 *   بلا جلسة، ثم تحديث الـprofile وربط المواد بصلاحيات المسؤول.
 *   لا يوجد service_role key في الواجهة إطلاقًا.
 */

type Role = 'admin' | 'doctor' | 'student';
type Status = 'pending' | 'approved' | 'rejected';
type User = { id: string; name: string; email: string; role: Role; status: Status; program?: string; cohort?: number; subjectIds: string[]; extraSubjectIds: string[]; excludedSubjectIds: string[] };
type Subject = { id: string; code: string; name: string; program: string; level: string };
type Lecture = { id: string; subjectId: string; doctorId: string; title: string; url: string; kind: 'youtube' | 'drive' | 'link'; date: string; desc: string };
type Question = { text: string; options: string[]; correct: number; points: number };
type Quiz = { id: string; subjectId: string; doctorId: string; title: string; due: string; questions: Question[]; questionCount: number; totalPoints: number };
type Attempt = { id: string; quizId: string; studentId: string; answers: number[]; score: number; total: number; at: string };
type CohortSubject = { program: string; cohort: number; subjectId: string };
type RegistrationRequest = { id: string; name: string; email: string; program?: string; cohort?: number; subjectIds: string[]; createdAt: string };
type DB = { users: User[]; subjects: Subject[]; cohortSubjects: CohortSubject[]; lectures: Lecture[]; quizzes: Quiz[]; attempts: Attempt[]; registrationRequests: RegistrationRequest[] };
type ImportRow = { row: number; name: string; email: string; role: 'doctor' | 'student'; password: string; generated: boolean; subjectCodes: string[]; subjectIds: string[]; cohort?: number };
type ImportError = { row: number; email: string; reason: string };

type Actions = {
  toggleAssign: (user: User, subjectId: string) => Promise<boolean>;
  toggleCohortSubject: (program: string, cohort: number, subjectId: string, has: boolean) => Promise<boolean>;
  setStudentCohort: (student: User, program: string, cohort: number) => Promise<boolean>;
  approveRequest: (req: RegistrationRequest) => Promise<boolean>;
  rejectRequest: (req: RegistrationRequest) => Promise<boolean>;
  createAccount: (input: { name: string; email: string; password: string; role: 'doctor' | 'student'; program?: string; cohort?: number }) => Promise<boolean>;
  importAccounts: (rows: ImportRow[], onProgress: (done: number, total: number) => void) => Promise<{ created: ImportRow[]; failed: ImportError[] }>;
  deleteUser: (id: string) => Promise<boolean>;
  addSubject: (input: { code: string; name: string; program: string; level: string }) => Promise<boolean>;
  deleteSubject: (id: string) => Promise<boolean>;
  addLecture: (input: { subjectId: string; title: string; url: string; kind: 'youtube' | 'drive'; desc: string }) => Promise<boolean>;
  deleteLecture: (id: string) => Promise<boolean>;
  createQuiz: (input: { subjectId: string; title: string; due: string; questions: Question[] }) => Promise<boolean>;
  deleteQuiz: (id: string) => Promise<boolean>;
  getQuizQuestions: (quizId: string) => Promise<Question[]>;
  submitQuiz: (quizId: string, answers: number[]) => Promise<{ score: number; total: number }>;
};

const PROGRAMS = ['تكنولوجيا الصناعات الخشبية', 'تكنولوجيا التصنيع الغذائي', 'تكنولوجيا خدمات السياحة والسفر', 'تكنولوجيا الخدمات الفندقية', 'تكنولوجيا الأغذية والمشروبات'];
const LEVELS = ['المستوى الأول', 'المستوى الثاني', 'المستوى الثالث', 'المستوى الرابع'];
const COHORTS = [1, 2, 3, 4];
const cohortLabel = (c?: number) => c ? `الفرقة ${['الأولى', 'الثانية', 'الثالثة', 'الرابعة'][c - 1]}` : 'فرقة غير محددة';
const emptyDb: DB = { users: [], subjects: [], cohortSubjects: [], lectures: [], quizzes: [], attempts: [], registrationRequests: [] };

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

const faculties = [
  { name: 'كلية تكنولوجيا الصناعة والطاقة', en: 'Faculty of Industry & Energy Technology', programs: [PROGRAMS[0], PROGRAMS[1]], desc: 'برامج تطبيقية تربط الدراسة بالورش والمعامل وخطوط الإنتاج.' },
  { name: 'كلية تكنولوجيا الخدمات الفندقية والسياحية', en: 'Faculty of Hotel & Tourism Services Technology', programs: [PROGRAMS[2], PROGRAMS[3], PROGRAMS[4]], desc: 'برامج مهنية في الضيافة والسياحة في قلب الأقصر.' },
];

/* ---------------- تحميل البيانات من Supabase (RLS تحدد ما يصل لكل دور) ---------------- */

async function fetchSubjects(): Promise<Subject[]> {
  if (!supabase) return [];
  const { data, error } = await supabase.from('subjects').select('id, code, name, program, level').order('created_at');
  if (error) throw error;
  return data || [];
}

async function fetchDb(me: User): Promise<DB> {
  if (!supabase) return emptyDb;
  const [subjects, profiles, doctorSubjects, studentSubjects, cohortSubjectsRes, lectures, quizzes, attempts, questions] = await Promise.all([
    fetchSubjects(),
    supabase.from('profiles').select('id, email, name, role, status, program, cohort, requested_subject_ids, excluded_subject_ids, created_at').order('created_at'),
    supabase.from('doctor_subjects').select('doctor_id, subject_id'),
    supabase.from('student_subjects').select('student_id, subject_id'),
    supabase.from('cohort_subjects').select('program, cohort, subject_id'),
    supabase.from('lectures').select('id, subject_id, doctor_id, title, url, kind, description, lecture_date').order('created_at', { ascending: false }),
    supabase.from('quizzes').select('id, subject_id, doctor_id, title, due, question_count, total_points').order('created_at', { ascending: false }),
    supabase.from('quiz_attempts').select('id, quiz_id, student_id, answers, score, total, created_at').order('created_at', { ascending: false }),
    // الطالب لا يقرأ quiz_questions أصلًا (RLS) — أسئلته تأتي بـRPC بدون الإجابات.
    me.role === 'student'
      ? Promise.resolve({ data: [] as any[], error: null })
      : supabase.from('quiz_questions').select('id, quiz_id, position, text, options, correct_index, points').order('position'),
  ]);
  for (const res of [profiles, doctorSubjects, studentSubjects, cohortSubjectsRes, lectures, quizzes, attempts, questions]) {
    if ((res as any).error) throw (res as any).error;
  }
  const cohortSubjects: CohortSubject[] = (cohortSubjectsRes.data || [])
    .map(r => ({ program: r.program, cohort: r.cohort, subjectId: r.subject_id }));
  const extraIdsOf = (userId: string) =>
    (studentSubjects.data || []).filter(r => r.student_id === userId).map(r => r.subject_id);
  // مواد الطالب الفعلية = (مواد فرقته − المستبعدة) ∪ مواده الإضافية
  const subjectIdsOf = (p: any) => p.role === 'doctor'
    ? (doctorSubjects.data || []).filter(r => r.doctor_id === p.id).map(r => r.subject_id)
    : p.role === 'student'
      ? [...new Set([
          ...cohortSubjects
            .filter(cs => cs.program === p.program && cs.cohort === p.cohort && !(p.excluded_subject_ids || []).includes(cs.subjectId))
            .map(cs => cs.subjectId),
          ...extraIdsOf(p.id),
        ])]
      : [];
  const allProfiles = profiles.data || [];
  const users: User[] = allProfiles
    .filter(p => p.status === 'approved')
    .map(p => ({ id: p.id, name: p.name, email: p.email, role: p.role, status: p.status, program: p.program || undefined, cohort: p.cohort || undefined, subjectIds: subjectIdsOf(p), extraSubjectIds: p.role === 'student' ? extraIdsOf(p.id) : [], excludedSubjectIds: p.role === 'student' ? (p.excluded_subject_ids || []) : [] }));
  const registrationRequests: RegistrationRequest[] = allProfiles
    .filter(p => p.status === 'pending' && p.role === 'student')
    .map(p => ({ id: p.id, name: p.name, email: p.email, program: p.program || undefined, cohort: p.cohort || undefined, subjectIds: p.requested_subject_ids || [], createdAt: (p.created_at || '').slice(0, 10) }));
  const questionsByQuiz = new Map<string, Question[]>();
  for (const q of questions.data || []) {
    const list = questionsByQuiz.get(q.quiz_id) || [];
    list.push({ text: q.text, options: q.options, correct: q.correct_index, points: q.points });
    questionsByQuiz.set(q.quiz_id, list);
  }
  return {
    users,
    subjects,
    cohortSubjects,
    lectures: (lectures.data || []).map(l => ({ id: l.id, subjectId: l.subject_id, doctorId: l.doctor_id || '', title: l.title, url: l.url, kind: l.kind, date: l.lecture_date || '', desc: l.description || '' })),
    quizzes: (quizzes.data || []).map(q => ({
      id: q.id, subjectId: q.subject_id, doctorId: q.doctor_id || '', title: q.title, due: q.due || '',
      questions: questionsByQuiz.get(q.id) || [],
      questionCount: q.question_count ?? (questionsByQuiz.get(q.id)?.length || 0),
      totalPoints: q.total_points ?? (questionsByQuiz.get(q.id) || []).reduce((a, x) => a + x.points, 0),
    })),
    attempts: (attempts.data || []).map(a => ({ id: a.id, quizId: a.quiz_id, studentId: a.student_id, answers: a.answers || [], score: a.score, total: a.total, at: (a.created_at || '').slice(0, 10) })),
    registrationRequests,
  };
}

export default function App() {
  const [db, setDb] = useState<DB>(emptyDb);
  const [authUserId, setAuthUserId] = useState<string | null>(null);
  const [profile, setProfile] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(isSupabaseConfigured);
  const [view, setView] = useState<'home' | 'login' | 'dash'>('home');
  const [toast, setToast] = useState('');
  const say = useCallback((m: string) => { setToast(m); setTimeout(() => setToast(''), 4000); }, []);

  // قائمة المواد عامة (تظهر في تسجيل الطالب قبل الدخول)
  useEffect(() => {
    if (!supabase) return;
    fetchSubjects()
      .then(subjects => setDb(d => (d.subjects.length ? d : { ...d, subjects })))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!supabase) { setAuthLoading(false); return; }
    supabase.auth.getSession().then(({ data }) => setAuthUserId(data.session?.user.id ?? null));
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      setAuthUserId(session?.user.id ?? null);
    });
    return () => sub.subscription.unsubscribe();
  }, []);

  const refresh = useCallback(async (p: User | null = profile) => {
    if (!supabase || !p || p.status !== 'approved') return;
    setDb(await fetchDb(p));
  }, [profile]);

  useEffect(() => {
    if (!supabase) return;
    if (!authUserId) { setProfile(null); setAuthLoading(false); return; }
    let cancelled = false;
    (async () => {
      setAuthLoading(true);
      const { data, error } = await supabase.from('profiles')
        .select('id, email, name, role, status, program, cohort').eq('id', authUserId).maybeSingle();
      if (cancelled) return;
      if (error || !data) {
        setProfile(null); setAuthLoading(false);
        say('حسابك مش مكتمل في المنصة — تواصل مع مسؤول النظام');
        return;
      }
      const p: User = { id: data.id, name: data.name, email: data.email, role: data.role, status: data.status, program: data.program || undefined, cohort: data.cohort || undefined, subjectIds: [], extraSubjectIds: [], excludedSubjectIds: [] };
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
    ? { ...profile,
        cohort: db.users.find(u => u.id === profile.id)?.cohort ?? profile.cohort,
        program: db.users.find(u => u.id === profile.id)?.program ?? profile.program,
        subjectIds: db.users.find(u => u.id === profile.id)?.subjectIds || [],
        extraSubjectIds: db.users.find(u => u.id === profile.id)?.extraSubjectIds || [],
        excludedSubjectIds: db.users.find(u => u.id === profile.id)?.excludedSubjectIds || [] }
    : null;

  const logout = async () => {
    await supabase?.auth.signOut();
    setProfile(null); setDb(d => ({ ...emptyDb, subjects: d.subjects })); setView('home');
  };

  const fail = (e: any) => { say('حصل خطأ: ' + (e?.message || e)); return false; };

  // إنشاء حساب بواسطة المسؤول دون service_role: signUp من عميل ثانوي بلا
  // جلسة (جلستك لا تتأثر)، ثم تحديث الـprofile بالدور والاعتماد وربط المواد.
  const createAccountInternal = async (input: { name: string; email: string; password: string; role: 'doctor' | 'student'; program?: string; cohort?: number; subjectIds?: string[] }): Promise<{ ok: boolean; reason?: string }> => {
    const signupClient = createSignupClient();
    if (!supabase || !signupClient) return { ok: false, reason: 'إعدادات Supabase ناقصة' };
    const { data, error } = await signupClient.auth.signUp({
      email: input.email,
      password: input.password,
      options: { data: { name: input.name } },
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
        .update({ name: input.name, role: input.role, status: 'approved', program: input.role === 'student' ? (input.program || null) : null, cohort: input.role === 'student' ? (input.cohort || null) : null }, { count: 'exact' })
        .eq('id', newId);
      updateError = err;
      if (!err && count) { updateError = null; break; }
      await new Promise(r => setTimeout(r, 600));
    }
    if (updateError) return { ok: false, reason: 'اتعمل الحساب لكن تعذر اعتماده: ' + updateError.message };
    const subjectIds = [...new Set(input.subjectIds || [])];
    if (subjectIds.length) {
      const table = input.role === 'doctor' ? 'doctor_subjects' : 'student_subjects';
      const key = input.role === 'doctor' ? 'doctor_id' : 'student_id';
      const { error: linkError } = await supabase.from(table)
        .upsert(subjectIds.map(subject_id => ({ [key]: newId, subject_id })), { ignoreDuplicates: true });
      if (linkError) return { ok: false, reason: 'اتعمل الحساب لكن تعذر ربط المواد: ' + linkError.message };
    }
    return { ok: true };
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
    toggleCohortSubject: async (program, cohort, subjectId, has) => {
      if (!supabase) return false;
      const { error } = has
        ? await supabase.from('cohort_subjects').delete()
            .eq('program', program).eq('cohort', cohort).eq('subject_id', subjectId)
        : await supabase.from('cohort_subjects').insert({ program, cohort, subject_id: subjectId });
      if (error) return fail(error);
      await refresh(); return true;
    },
    setStudentCohort: async (student, program, cohort) => {
      if (!supabase) return false;
      // تغيير البرنامج/الفرقة يصفّر استبعادات الفرقة القديمة؛ المواد
      // الإضافية الشايلها تفضل كما هي ويعدّلها المسؤول من نفس المكان.
      const { error } = await supabase.from('profiles')
        .update({ program, cohort, excluded_subject_ids: [] }).eq('id', student.id);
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
      const { error } = await supabase.from('profiles').update({ status: 'rejected' }).eq('id', req.id);
      if (error) return fail(error);
      await refresh(); return true;
    },
    createAccount: async (input) => {
      const res = await createAccountInternal(input);
      if (!res.ok) { say(res.reason || 'تعذر إنشاء الحساب'); return false; }
      await refresh(); return true;
    },
    importAccounts: async (rows, onProgress) => {
      const created: ImportRow[] = []; const failed: ImportError[] = [];
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const program = r.role === 'student' ? (db.subjects.find(s => s.id === r.subjectIds[0])?.program || PROGRAMS[0]) : undefined;
        const res = await createAccountInternal({ name: r.name, email: r.email, password: r.password, role: r.role, program, cohort: r.cohort, subjectIds: r.subjectIds });
        if (res.ok) created.push(r);
        else failed.push({ row: r.row, email: r.email, reason: res.reason || 'تعذر إنشاء الحساب' });
        onProgress(i + 1, rows.length);
      }
      await refresh();
      return { created, failed };
    },
    deleteUser: async (id) => {
      if (!supabase) return false;
      const { error } = await supabase.from('profiles').delete().eq('id', id);
      if (error) return fail(error);
      await refresh(); return true;
    },
    addSubject: async (input) => {
      if (!supabase) return false;
      const { error } = await supabase.from('subjects').insert(input);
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
    getQuizQuestions: async (quizId) => {
      if (!supabase) throw new Error('إعدادات Supabase ناقصة');
      const { data, error } = await supabase.rpc('get_quiz_questions', { p_quiz_id: quizId });
      if (error) throw error;
      return (data || []).map((q: any) => ({ text: q.text, options: q.options, correct: -1, points: q.points }));
    },
    submitQuiz: async (quizId, answers) => {
      if (!supabase) throw new Error('إعدادات Supabase ناقصة');
      const { data, error } = await supabase.rpc('submit_quiz', { p_quiz_id: quizId, p_answers: answers });
      if (error) throw error;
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
      : view === 'home' ? <Home goLogin={() => setView(me || authUserId ? 'dash' : 'login')} />
      : authLoading ? <main className="wrap loginWrap"><div className="loginCard"><h2>جاري التحميل…</h2><p className="muted">بنجهز حسابك وبياناتك</p></div></main>
      : profile && profile.status !== 'approved' ? <PendingNotice profile={profile} logout={logout} />
      : view === 'login' && !me ? <Login say={say} subjects={db.subjects} onAuthed={() => setView('dash')} />
      : me ? (me.role === 'admin'
          ? <Admin db={db} actions={actions} me={me} say={say} />
          : me.role === 'doctor'
            ? <Doctor db={db} actions={actions} me={me} say={say} />
            : <Student db={db} actions={actions} me={me} say={say} />)
      : <Login say={say} subjects={db.subjects} onAuthed={() => setView('dash')} />}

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

function Home({ goLogin }: { goLogin: () => void }) {
  return <>
    <section className="hero"><div className="wrap heroGrid">
      <div><p className="eyebrow">تعليم تكنولوجي تطبيقي · 60% تدريب عملي</p>
        <h1>بوابة جامعة طيبة التكنولوجية</h1>
        <p className="lead">منصة واحدة للجامعة: محاضرات بالفيديو، كويزات ودرجات، ولوحات متابعة للمسؤول والدكاترة والطلاب — كلٌّ حسب صلاحياته.</p>
        <div className="actions"><button className="btn" onClick={goLogin}>دخول البوابة</button><a className="btn ghost" href="#faculties">اكتشف البرامج</a></div></div>
      <div className="logoCard"><img src="/ttu-logo.png" alt="شعار جامعة طيبة التكنولوجية" /></div>
    </div></section>
    <section className="stats"><div className="wrap statGrid">
      {[['2', 'كليتان'], ['5', 'برامج تكنولوجية'], ['60%', 'تدريب عملي'], ['2022', 'بدء الدراسة']].map(([n, l]) => <div key={l}><b>{n}</b><span>{l}</span></div>)}
    </div></section>
    <main className="wrap">
      <section className="section"><h2>عن الجامعة</h2><div className="rule" />
        <p className="about">جامعة طيبة التكنولوجية جامعة حكومية مصرية بمدينة طيبة الجديدة بمحافظة الأقصر، تنتهج التعليم والتدريب التطبيقي المرتبط بسوق العمل، ويحصل الطالب على الدبلوم العالي التكنولوجي ثم البكالوريوس التكنولوجي في تخصصه.</p></section>
      <section id="faculties" className="section"><h2>الكليات والبرامج</h2><div className="rule" />
        <div className="grid2">{faculties.map(f => <article className="card" key={f.name}><h3>{f.name}</h3><p className="en">{f.en}</p><p>{f.desc}</p>
          <ul>{f.programs.map(p => <li key={p}><button onClick={goLogin}>{p}</button></li>)}</ul></article>)}</div></section>
      <section className="section"><h2>بوابة التعلم</h2><div className="rule" />
        <div className="grid3">
          {[['🎓 للطالب', 'موادك ومحاضراتها بالفيديو، الكويزات، ودرجاتك أولًا بأول.'],
            ['👨‍🏫 للدكتور', 'داش بورد موادك فقط: ارفع محاضرات يوتيوب أو درايف، اعمل كويزات، وتابع درجات طلابك.'],
            ['🛡️ للمسؤول', 'إدارة الدكاترة والمواد والطلاب، ومنح صلاحيات المواد لكل دكتور.']].map(([t, d]) =>
            <article className="item" key={t}><h3>{t}</h3><p className="muted">{d}</p></article>)}
        </div>
        <div className="actions" style={{ paddingBottom: 64 }}><button className="btn" onClick={goLogin}>تسجيل الدخول</button></div>
      </section>
    </main>
  </>;
}

function Login({ say, subjects, onAuthed }: { say: (m: string) => void; subjects: Subject[]; onAuthed: () => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState(''); const [password, setPassword] = useState(''); const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [reg, setReg] = useState({ name: '', email: '', password: '', confirm: '', program: '', cohort: '' });
  const [regErr, setRegErr] = useState(''); const [regDone, setRegDone] = useState(false);
  // مواد الفرقة الافتراضية (من السيرفر) واختيار الطالب النهائي بعد التعديل
  const [defaultSubjectIds, setDefaultSubjectIds] = useState<string[]>([]);
  const [selectedSubjectIds, setSelectedSubjectIds] = useState<string[]>([]);
  const [subjectsLoading, setSubjectsLoading] = useState(false);
  const [subjectsErr, setSubjectsErr] = useState('');
  const [subjectsNonce, setSubjectsNonce] = useState(0);

  useEffect(() => {
    if (!supabase || !reg.program || !reg.cohort) {
      setDefaultSubjectIds([]); setSelectedSubjectIds([]); setSubjectsErr('');
      return;
    }
    let cancelled = false;
    setSubjectsLoading(true); setSubjectsErr('');
    supabase.rpc('get_cohort_subject_ids', { p_program: reg.program, p_cohort: Number(reg.cohort) })
      .then(({ data, error }) => {
        if (cancelled) return;
        setSubjectsLoading(false);
        if (error) {
          setDefaultSubjectIds([]); setSelectedSubjectIds([]);
          setSubjectsErr('تعذر تحميل مواد فرقتك الافتراضية — جرّب تاني');
          return;
        }
        const ids = (data || []).map((r: any) => r.subject_id as string);
        setDefaultSubjectIds(ids);
        setSelectedSubjectIds(ids); // الافتراضية معلّمة، والطالب يزود أو يشيل
      });
    return () => { cancelled = true; };
  }, [reg.program, reg.cohort, subjectsNonce]);

  const programSubjects = subjects
    .filter(sub => sub.program === reg.program)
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
    setBusy(true); setErr('');
    const { error } = await supabase.auth.signInWithPassword({ email: normalized, password });
    setBusy(false);
    if (error) {
      setErr(/email not confirmed/i.test(error.message)
        ? 'حسابك لسه ما اتأكدش من البريد — افتح رسالة التأكيد اللي وصلتك الأول'
        : 'بيانات الدخول غير صحيحة');
      return;
    }
    onAuthed();
  };

  const submitRegistration = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase || busy) return;
    const name = cleanText(reg.name, LIMITS.name);
    const regEmail = reg.email.trim().toLowerCase();
    if (!name) { setRegErr('اكتب اسمك بالكامل'); return; }
    if (!validEmail(regEmail)) { setRegErr('اكتب بريدًا إلكترونيًا صحيحًا'); return; }
    if (reg.password.length < 8 || reg.password.length > LIMITS.password) { setRegErr('كلمة السر لازم من 8 إلى 128 حرفًا'); return; }
    if (reg.password !== reg.confirm) { setRegErr('كلمة السر وتأكيدها مش متطابقين'); return; }
    if (!PROGRAMS.includes(reg.program)) { setRegErr('اختر برنامجك'); return; }
    if (!COHORTS.includes(Number(reg.cohort))) { setRegErr('اختر فرقتك'); return; }
    if (subjectsLoading) { setRegErr('استنى تحميل مواد فرقتك الافتراضية'); return; }
    if (subjectsErr) { setRegErr(subjectsErr); return; }
    const finalSubjectIds = selectedSubjectIds.filter(id =>
      subjects.some(sub => sub.id === id && sub.program === reg.program));
    if (!finalSubjectIds.length) { setRegErr('اختار مادة واحدة على الأقل — مواد فرقتك الافتراضية معلّمة وتقدر تزود أو تشيل منها'); return; }
    setBusy(true); setRegErr('');
    const { data, error } = await supabase.auth.signUp({
      email: regEmail,
      password: reg.password,
      options: { data: { name, program: reg.program, cohort: Number(reg.cohort), subject_ids: finalSubjectIds } },
    });
    if (error) {
      setBusy(false);
      setRegErr(/already registered|already exists/i.test(error.message)
        ? 'البريد ده مسجل بالفعل في المنصة — جرّب تسجيل الدخول'
        : 'تعذر إرسال الطلب: ' + error.message);
      return;
    }
    if (data.user?.identities && data.user.identities.length === 0) {
      setBusy(false);
      setRegErr('البريد ده مسجل بالفعل أو له طلب قائم قيد مراجعة المسؤول');
      return;
    }
    // الحساب اتعمل بحالة pending؛ اقفل أي جلسة تلقائية عشان ما يدخلش قبل الموافقة.
    if (data.session) await supabase.auth.signOut();
    setBusy(false); setRegDone(true);
    setReg({ name: '', email: '', password: '', confirm: '', program: '', cohort: '' });
    setDefaultSubjectIds([]); setSelectedSubjectIds([]);
    say('اتبعت طلب إنشاء الحساب للمسؤول');
  };

  return <main className="wrap loginWrap">
    <div className={mode === 'register' ? 'loginCard registerCard' : 'loginCard'}>
      <img src="/ttu-emblem.png" alt="" className="loginLogo" />
      <h2>{mode === 'login' ? 'دخول بوابة التعلم' : 'إنشاء حساب طالب'}</h2>
      <p className="muted">{mode === 'login' ? 'للمسؤول والدكاترة والطلاب' : 'سجّل بنفسك، ومسؤول النظام يوافق على طلبك فيُنشأ الحساب'}</p>
      <div className="authToggle" role="tablist" aria-label="الدخول أو إنشاء حساب">
        <button type="button" role="tab" aria-selected={mode === 'login'} className={mode === 'login' ? 'on' : ''}
          onClick={() => { setMode('login'); setRegDone(false); }}>تسجيل الدخول</button>
        <button type="button" role="tab" aria-selected={mode === 'register'} className={mode === 'register' ? 'on' : ''}
          onClick={() => setMode('register')}>إنشاء حساب طالب</button>
      </div>
      {mode === 'login' ? (
        <form className="authForm" onSubmit={submit} noValidate>
          <label>البريد الجامعي<input dir="ltr" type="email" autoComplete="username" maxLength={LIMITS.email} value={email} onChange={e => setEmail(e.target.value)} required /></label>
          <label>كلمة السر<input dir="ltr" type="password" autoComplete="current-password" maxLength={LIMITS.password} value={password} onChange={e => setPassword(e.target.value)} required /></label>
          {err && <p className="err" role="alert">{err}</p>}
          <button className="btn full" disabled={busy}>{busy ? 'جاري الدخول…' : 'دخول'}</button>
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
          <label>الاسم بالكامل<input autoComplete="name" maxLength={LIMITS.name} value={reg.name} onChange={e => setReg({ ...reg, name: e.target.value })} required /></label>
          <label>البريد الإلكتروني<input dir="ltr" type="email" autoComplete="email" maxLength={LIMITS.email} value={reg.email} onChange={e => setReg({ ...reg, email: e.target.value })} required /></label>
          <label>كلمة السر<input dir="ltr" type="password" autoComplete="new-password" minLength={8} maxLength={LIMITS.password} value={reg.password} onChange={e => setReg({ ...reg, password: e.target.value })} required /></label>
          <label>تأكيد كلمة السر<input dir="ltr" type="password" autoComplete="new-password" minLength={8} maxLength={LIMITS.password} value={reg.confirm} onChange={e => setReg({ ...reg, confirm: e.target.value })} required /></label>
          <label>البرنامج<select value={reg.program} onChange={e => setReg({ ...reg, program: e.target.value })} required>
            <option value="">اختر برنامجك</option>
            {PROGRAMS.map(p => <option key={p} value={p}>{p}</option>)}
          </select></label>
          <label>الفرقة<select value={reg.cohort} onChange={e => setReg({ ...reg, cohort: e.target.value })} required>
            <option value="">اختر فرقتك</option>
            {COHORTS.map(c => <option key={c} value={c}>{cohortLabel(c)}</option>)}
          </select></label>
          {reg.program && reg.cohort && (
            <fieldset className="regSubjects">
              <legend>موادك — مواد {cohortLabel(Number(reg.cohort))} الافتراضية معلّمة</legend>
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
          {regErr && <p className="err" role="alert">{regErr}</p>}
          <button className="btn full" disabled={busy}>{busy ? 'جاري إرسال الطلب…' : 'إرسال طلب إنشاء الحساب'}</button>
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
    <Tabs tab={tab} setTab={setTab} tabs={[['overview', 'نظرة عامة'], ['requests', `طلبات التسجيل (${db.registrationRequests.length})`], ['cohorts', 'الفرق وموادها'], ['assign', 'صلاحيات الدكاترة'], ['users', 'الدكاترة والطلاب'], ['import', 'استيراد حسابات Excel'], ['subjects', 'المواد']]} />
    {tab === 'overview' && <>
      <div className="statRow">
        <Stat n={doctors.length} l="دكتور" /><Stat n={students.length} l="طالب" /><Stat n={db.subjects.length} l="مادة" />
        <Stat n={db.registrationRequests.length} l="طلب تسجيل معلق" /><Stat n={db.lectures.length} l="محاضرة" /><Stat n={db.quizzes.length} l="كويز" /><Stat n={db.attempts.length} l="محاولة كويز" />
      </div>
      <h3>توزيع المواد على الدكاترة</h3>
      <div className="tableWrap"><table><thead><tr><th>المادة</th><th>البرنامج</th><th>الدكتور المسؤول</th></tr></thead>
        <tbody>{db.subjects.map(s => <tr key={s.id}><td>{s.name} <small>({s.code})</small></td><td>{s.program}</td>
          <td>{doctors.filter(d => d.subjectIds.includes(s.id)).map(d => d.name).join('، ') || <span className="err">غير مُسندة</span>}</td></tr>)}</tbody></table></div>
    </>}
    {tab === 'requests' && <RegistrationRequestsAdmin db={db} actions={actions} say={say} />}
    {tab === 'cohorts' && <CohortsAdmin db={db} actions={actions} say={say} />}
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
  </main>;
}

function CohortsAdmin({ db, actions, say }: { db: DB; actions: Actions; say: (m: string) => void }) {
  const [program, setProgram] = useState(PROGRAMS[0]);
  const [cohort, setCohort] = useState(1);
  const programSubjects = db.subjects.filter(s => s.program === program);
  const cohortSubjectIds = db.cohortSubjects
    .filter(cs => cs.program === program && cs.cohort === cohort).map(cs => cs.subjectId);
  const studentsCount = db.users.filter(u => u.role === 'student' && u.program === program && u.cohort === cohort).length;
  const toggle = async (subjectId: string) => {
    if (await actions.toggleCohortSubject(program, cohort, subjectId, cohortSubjectIds.includes(subjectId)))
      say(`اتحدثت مواد ${cohortLabel(cohort)} — ${program}`);
  };
  return <>
    <p className="muted">حدّد مواد كل فرقة: اختر البرنامج والفرقة وعلّم على موادها. دي المواد الافتراضية اللي بتظهر معلّمة للطالب الجديد عند التسجيل ويقدر يزود أو يشيل منها قبل إرسال طلبه، وأي تعديل هنا ينعكس على طلاب الفرقة (ما عدا مادة طالب استبعدها بنفسه أو استبعدتها له).</p>
    <div className="formGrid" style={{ marginBottom: 18 }}>
      <label>البرنامج<select value={program} onChange={e => setProgram(e.target.value)}>
        {PROGRAMS.map(p => <option key={p} value={p}>{p}</option>)}</select></label>
      <label>الفرقة<select value={cohort} onChange={e => setCohort(Number(e.target.value))}>
        {COHORTS.map(c => <option key={c} value={c}>{cohortLabel(c)}</option>)}</select></label>
    </div>
    <article className="card">
      <h3>{cohortLabel(cohort)} — {program}</h3>
      <p className="muted">{cohortSubjectIds.length} مادة محددة للفرقة · {studentsCount} طالب مسجل فيها</p>
      {programSubjects.length === 0
        ? <p className="empty">لسه مفيش مواد للبرنامج ده — ضيفها من تبويب «المواد» الأول.</p>
        : <div className="checkGrid">{programSubjects.map(s => <label key={s.id} className="check">
            <input type="checkbox" checked={cohortSubjectIds.includes(s.id)} onChange={() => toggle(s.id)} />
            {s.name} <small>({s.code} · {s.level})</small></label>)}</div>}
    </article>
    <h3 style={{ marginTop: 24 }}>ملخص الفرق</h3>
    <div className="tableWrap"><table><thead><tr><th>البرنامج</th>{COHORTS.map(c => <th key={c}>{cohortLabel(c)}</th>)}</tr></thead>
      <tbody>{PROGRAMS.map(p => <tr key={p}><td>{p}</td>
        {COHORTS.map(c => <td key={c}>{db.cohortSubjects.filter(cs => cs.program === p && cs.cohort === c).length} مادة</td>)}</tr>)}</tbody></table></div>
  </>;
}

function RegistrationRequestsAdmin({ db, actions, say }: { db: DB; actions: Actions; say: (m: string) => void }) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const approve = async (req: RegistrationRequest) => {
    setBusyId(req.id);
    if (await actions.approveRequest(req)) say(`اتوافق على طلب ${req.name} واتفعّل حسابه`);
    setBusyId(null);
  };
  const reject = async (req: RegistrationRequest) => {
    setBusyId(req.id);
    if (await actions.rejectRequest(req)) say(`اترفض طلب ${req.name}`);
    setBusyId(null);
  };
  if (!db.registrationRequests.length) return <p className="empty">مفيش طلبات تسجيل معلقة. لما طالب يعمل حساب بنفسه هيظهر طلبه هنا للموافقة أو الرفض.</p>;
  return <>
    <p className="muted">طلبات إنشاء حسابات الطلاب المعلقة ({db.registrationRequests.length}). الطالب مش بيقدر يدخل غير بعد موافقتك، والموافقة بتفعّل حسابه وتصبح المواد النهائية اللي اختارها هي مواده الفعلية بالضبط.</p>
    <div className="tableWrap"><table>
      <thead><tr><th>الطالب</th><th>البريد</th><th>البرنامج والفرقة</th><th>المواد النهائية اللي اختارها</th><th>تاريخ الطلب</th><th>القرار</th></tr></thead>
      <tbody>{db.registrationRequests.map(r => {
        const defaults = db.cohortSubjects.filter(cs => cs.program === r.program && cs.cohort === r.cohort).map(cs => cs.subjectId);
        // طلب قديم قبل ميزة اختيار المواد: اختياره فاضي فيأخذ افتراضية فرقته
        const chosen = r.subjectIds.length ? r.subjectIds : defaults;
        const nameOf = (id: string) => db.subjects.find(s => s.id === id)?.name;
        const added = chosen.filter(id => !defaults.includes(id)).map(nameOf).filter(Boolean);
        const removed = defaults.filter(id => !chosen.includes(id)).map(nameOf).filter(Boolean);
        return <tr key={r.id}>
        <td><b>{r.name}</b></td><td dir="ltr">{r.email}</td><td>{r.program || 'غير محدد'} · {cohortLabel(r.cohort)}</td>
        <td>{chosen.map(nameOf).filter(Boolean).join('، ') || 'لسه ما اتحددتش مواد للفرقة'}
          {added.length > 0 && <><br /><small>زود على الافتراضية: {added.join('، ')}</small></>}
          {removed.length > 0 && <><br /><small>شال من الافتراضية: {removed.join('، ')}</small></>}
          {!r.subjectIds.length && defaults.length > 0 && <><br /><small>(طلب قبل اختيار المواد — هياخد افتراضية فرقته)</small></>}</td>
        <td>{r.createdAt || '—'}</td>
        <td><div className="reqActions">
          <button className="btn small" disabled={busyId === r.id} onClick={() => approve(r)}>موافقة وتفعيل الحساب</button>
          <button className="mini danger" disabled={busyId === r.id} onClick={() => reject(r)}>رفض</button>
        </div></td></tr>;
      })}</tbody></table></div>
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

function BulkImport({ db, actions, say }: { db: DB; actions: Actions; say: (m: string) => void }) {
  const [valid, setValid] = useState<ImportRow[]>([]);
  const [errors, setErrors] = useState<ImportError[]>([]);
  const [fileName, setFileName] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [done, setDone] = useState<ImportRow[] | null>(null);

  const downloadTemplate = async () => {
    const XLSX = await import('xlsx');
    const rows = [
      ['الاسم', 'الإيميل', 'الدور', 'الفرقة', 'كلمة السر', 'المواد'],
      ['د. مثال للدكتور', 'doctor.example@ttu.edu.eg', 'دكتور', '', '', 'WOOD101, WOOD201'],
      ['مثال للطالب', 'student.example@ttu.edu.eg', 'طالب', 'الأولى', '', 'FOOD101'],
    ];
    const sheet = XLSX.utils.aoa_to_sheet(rows);
    sheet['!cols'] = [{ wch: 28 }, { wch: 38 }, { wch: 14 }, { wch: 14 }, { wch: 18 }, { wch: 30 }];
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'الحسابات');
    const out = XLSX.write(book, { bookType: 'xlsx', type: 'array' });
    downloadFile('قالب-حسابات-TTU.xlsx', new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  };

  const parseFile = async (file: File) => {
    setDone(null); setValid([]); setErrors([]); setFileName(file.name);
    if (!/\.(xlsx|csv)$/i.test(file.name)) { say('الملف لازم يكون Excel بصيغة xlsx أو CSV'); return; }
    if (file.size > 2 * 1024 * 1024) { say('حجم الملف أكبر من 2 ميجا'); return; }
    setBusy(true);
    try {
      const XLSX = await import('xlsx');
      const book = XLSX.read(await file.arrayBuffer(), { type: 'array' });
      const sheet = book.Sheets[book.SheetNames[0]];
      const raw: unknown[][] = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', blankrows: false });
      if (raw.length < 2) { say('الشيت فاضي أو مفيهوش صفوف بيانات'); return; }
      if (raw.length - 1 > 1000) { say('الحد الأقصى 1000 حساب في المرة الواحدة'); return; }
      const norm = (v: unknown) => String(v ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');
      const aliases: Record<string, string[]> = {
        name: ['الاسم', 'name', 'fullname'],
        email: ['الإيميل', 'الايميل', 'البريد', 'البريدالجامعي', 'email', 'mail'],
        role: ['الدور', 'role', 'type', 'النوع'],
        password: ['كلمةالسر', 'كلمهالسر', 'password', 'pass'],
        subjects: ['المواد', 'أكوادالمواد', 'اكوادالمواد', 'subjects', 'codes', 'subjectcodes'],
        cohort: ['الفرقة', 'الفرقه', 'cohort', 'year', 'السنة', 'السنه'],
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
        const codes = [...new Set(get('subjects').split(/[,;|،]+/).map(c => cleanText(c, LIMITS.code).toUpperCase()).filter(Boolean))];
        const cohortRaw = get('cohort').trim();
        const cohortMap: Record<string, number> = { '1': 1, 'الأولى': 1, 'الاولى': 1, 'أولى': 1, '2': 2, 'الثانية': 2, 'الثانيه': 2, '3': 3, 'الثالثة': 3, 'الثالثه': 3, '4': 4, 'الرابعة': 4, 'الرابعه': 4 };
        const cohort = cohortRaw ? cohortMap[cohortRaw] : undefined;
        const fail = (reason: string) => bad.push({ row: rowNo, email: email || '—', reason });
        if (!name) return fail('الاسم فاضي');
        if (!validEmail(email)) return fail('إيميل غير صالح');
        if (existing.has(email)) return fail('الإيميل مسجل بالفعل أو له طلب قائم');
        if (seen.has(email)) return fail('إيميل مكرر داخل الشيت');
        seen.add(email);
        if (!role) return fail('الدور لازم يكون دكتور أو طالب');
        if (cohortRaw && !cohort) return fail('الفرقة لازم تكون الأولى أو الثانية أو الثالثة أو الرابعة');
        if (passwordRaw && (passwordRaw.length < 8 || passwordRaw.length > LIMITS.password)) return fail('كلمة السر لازم من 8 إلى 128 حرفًا أو تترك فاضية');
        const unknown = codes.filter(c => !byCode.has(c));
        if (unknown.length) return fail(`أكواد مواد غير موجودة: ${unknown.join('، ')}`);
        ok.push({ row: rowNo, name, email, role, password: passwordRaw || generatePassword(), generated: !passwordRaw,
          subjectCodes: codes, subjectIds: codes.map(c => byCode.get(c)!.id),
          cohort: role === 'student' ? (cohort || 1) : undefined });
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
    const { created, failed } = await actions.importAccounts(valid, (doneCount, total) =>
      setProgress(`جاري إنشاء الحسابات… ${doneCount} / ${total}`));
    setBusy(false); setProgress('');
    setDone(created); setValid([]);
    if (failed.length) setErrors(prev => [...prev, ...failed]);
    say(created.length ? `اتعمل ${created.length} حساب مرة واحدة` : 'ما اتعملش أي حساب — راجع الأخطاء');
  };

  const downloadReport = () => {
    if (!done) return;
    const rows = [['الاسم', 'الإيميل', 'الدور', 'الفرقة', 'كلمة السر', 'المواد', 'الحالة'],
      ...done.map(r => [r.name, r.email, r.role === 'doctor' ? 'دكتور' : 'طالب', r.cohort ? cohortLabel(r.cohort) : '', r.generated ? r.password : 'كما في الشيت', r.subjectCodes.join('، '), 'تم الإنشاء']),
      ...errors.map(e => ['', e.email, '', '', '', '', `خطأ صف ${e.row}: ${e.reason}`])];
    downloadFile('تقرير-إنشاء-حسابات-TTU.csv',
      new Blob(['\uFEFF' + rows.map(r => r.map(csvCell).join(',')).join('\n')], { type: 'text/csv;charset=utf-8' }));
  };

  return <div className="formCard">
    <h3>إنشاء حسابات دفعة واحدة من Excel</h3>
    <p className="muted">إنشاء الحسابات من هنا بواسطة المسؤول. ارفع شيت <b dir="ltr">.xlsx</b> أو <b dir="ltr">.csv</b> (حتى 2 ميجا و1000 صف) بأعمدة: الاسم، الإيميل، الدور (دكتور/طالب)، الفرقة (للطلاب: الأولى/الثانية/الثالثة/الرابعة)، كلمة السر (اختيارية وتتولد تلقائيًا لو فاضية)، المواد (أكواد مفصولة بفاصلة — للدكتور مواده، وللطالب مواد إضافية شايلها فوق مواد فرقته). الحسابات بتتعمل على Supabase واحدًا ورا التاني، فالدفعات الكبيرة بتاخد وقتها.</p>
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
        <thead><tr><th>صف</th><th>الاسم</th><th>الإيميل</th><th>الدور</th><th>الفرقة</th><th>المواد</th><th>كلمة السر</th></tr></thead>
        <tbody>{valid.slice(0, 50).map(r => <tr key={r.row}><td>{r.row}</td><td>{r.name}</td><td dir="ltr">{r.email}</td>
          <td>{r.role === 'doctor' ? 'دكتور' : 'طالب'}</td><td>{r.cohort ? cohortLabel(r.cohort) : '—'}</td><td dir="ltr">{r.subjectCodes.join(', ') || '—'}</td>
          <td>{r.generated ? 'هتتولد تلقائيًا' : 'من الشيت'}</td></tr>)}</tbody></table></div>}
      {valid.length > 50 && <p className="muted">المعاينة تعرض أول 50 صفًا، والإنشاء يشمل الكل.</p>}
      {errors.length > 0 && <div className="tableWrap"><table>
        <thead><tr><th>صف</th><th>الإيميل</th><th>سبب التخطي</th></tr></thead>
        <tbody>{errors.slice(0, 50).map((e, i) => <tr key={i}><td>{e.row}</td><td dir="ltr">{e.email}</td><td className="err">{e.reason}</td></tr>)}</tbody></table></div>}
      <button className="btn" disabled={!valid.length || busy} onClick={createAll}>{busy ? 'جاري الإنشاء…' : `إنشاء ${valid.length} حساب مرة واحدة`}</button>
    </>}
    {done && <div className="importDone">
      <p className="ok">✅ اتعمل {done.length} حساب واتربطت موادهم. نزّل التقرير فيه الإيميلات وكلمات السر المتولدة لتوزيعها.</p>
      <button className="btn ghost" onClick={downloadReport}>تنزيل تقرير الإنشاء CSV</button>
    </div>}
  </div>;
}

function UsersAdmin({ db, actions, say, toggleEnroll }: { db: DB; actions: Actions; say: (m: string) => void; toggleEnroll: (user: User, subjectId: string) => void }) {
  const [form, setForm] = useState({ name: '', email: '', password: '', role: 'doctor' as Role, program: PROGRAMS[0], cohort: 1 });
  const [busy, setBusy] = useState(false);
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const name = cleanText(form.name, LIMITS.name), email = form.email.trim().toLowerCase();
    if (!name || !validEmail(email) || form.password.length < 8 || form.password.length > LIMITS.password || !['doctor', 'student'].includes(form.role)) { say('راجع الاسم والبريد وكلمة سر لا تقل عن 8 أحرف'); return; }
    if (db.users.some(u => u.email === email) || db.registrationRequests.some(r => r.email === email)) { say('البريد مستخدم بالفعل أو له طلب قائم'); return; }
    setBusy(true);
    const ok = await actions.createAccount({ name, email, password: form.password, role: form.role as 'doctor' | 'student', program: form.role === 'student' ? form.program : undefined, cohort: form.role === 'student' ? form.cohort : undefined });
    setBusy(false);
    if (ok) { setForm({ ...form, name: '', email: '', password: '' }); say('اتضاف الحساب واتفعّل'); }
  };
  const remove = async (u: User) => {
    if (await actions.deleteUser(u.id)) say(`اتحذف حساب ${u.name} من المنصة`);
  };
  return <>
    <p className="muted">إضافة الحسابات يدويًا أو من تبويب «استيراد حسابات Excel» بواسطة المسؤول، وطلبات إنشاء حسابات الطلاب الذاتية تظهر في تبويب «طلبات التسجيل» لموافقتك.</p>
    <form className="formCard" onSubmit={add}><h3>إضافة حساب</h3>
      <div className="formGrid">
        <label>الاسم<input maxLength={LIMITS.name} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} required /></label>
        <label>البريد<input dir="ltr" type="email" autoComplete="off" maxLength={LIMITS.email} value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} required /></label>
        <label>كلمة السر<input dir="ltr" type="password" autoComplete="new-password" minLength={8} maxLength={LIMITS.password} value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} required /></label>
        <label>الدور<select value={form.role} onChange={e => setForm({ ...form, role: e.target.value as Role })}>
          <option value="doctor">دكتور</option><option value="student">طالب</option></select></label>
        {form.role === 'student' && <label>البرنامج<select value={form.program} onChange={e => setForm({ ...form, program: e.target.value })}>{PROGRAMS.map(p => <option key={p}>{p}</option>)}</select></label>}
        {form.role === 'student' && <label>الفرقة<select value={form.cohort} onChange={e => setForm({ ...form, cohort: Number(e.target.value) })}>{COHORTS.map(c => <option key={c} value={c}>{cohortLabel(c)}</option>)}</select></label>}
      </div><button className="btn" disabled={busy}>{busy ? 'جاري الإضافة…' : 'إضافة'}</button></form>
    {(['doctor', 'student'] as Role[]).map(role => <div key={role}>
      <h3>{role === 'doctor' ? 'الدكاترة' : 'الطلاب'}</h3>
      <div className="tableWrap"><table><thead><tr><th>الاسم</th><th>البريد</th><th>{role === 'doctor' ? 'مواده' : 'مواده المسجلة'}</th><th></th></tr></thead>
        <tbody>{db.users.filter(u => u.role === role).map(u => <tr key={u.id}>
          <td>{u.name}{u.program ? <small> · {u.program}{u.role === 'student' ? ` · ${cohortLabel(u.cohort)}` : ''}</small> : null}</td><td dir="ltr">{u.email}</td>
          <td>{u.subjectIds.length ? u.subjectIds.map(id => db.subjects.find(s => s.id === id)?.name).filter(Boolean).join('، ') : '—'}</td>
          <td><button className="mini danger" onClick={() => remove(u)}>حذف</button></td></tr>)}</tbody></table></div>
    </div>)}
    <h3>فرقة كل طالب ومواده الفعلية</h3>
    <p className="muted">من هنا تقدر تغيّر فرقة الطالب وتعدّل مواده الفعلية مباشرة: علّم على المادة لتظهر له، وشيل العلامة لتختفي عنه — سواء كانت افتراضية من فرقته أو إضافية شايلها من فرقة تانية.</p>
    {db.users.filter(u => u.role === 'student').map(st => {
      const cohortIds = db.cohortSubjects
        .filter(cs => cs.program === st.program && cs.cohort === st.cohort).map(cs => cs.subjectId);
      // مواد برنامجه كلها + أي مادة إضافية من برنامج تاني مسجلة له فعلًا
      const candidates = db.subjects.filter(s => s.program === st.program || st.extraSubjectIds.includes(s.id));
      return <article className="card" key={st.id} style={{ marginBottom: 14 }}>
        <b>{st.name}</b> <span className="muted">· {st.program} · {cohortLabel(st.cohort)}</span>
        <div className="formGrid" style={{ margin: '12px 0' }}>
          <label>البرنامج<select value={st.program || PROGRAMS[0]}
            onChange={async e => { if (await actions.setStudentCohort(st, e.target.value, st.cohort || 1)) say(`اتحدثت فرقة ${st.name}`); }}>
            {PROGRAMS.map(p => <option key={p} value={p}>{p}</option>)}</select></label>
          <label>الفرقة<select value={st.cohort || 1}
            onChange={async e => { if (await actions.setStudentCohort(st, st.program || PROGRAMS[0], Number(e.target.value))) say(`اتحدثت فرقة ${st.name}`); }}>
            {COHORTS.map(c => <option key={c} value={c}>{cohortLabel(c)}</option>)}</select></label>
        </div>
        <p className="muted" style={{ marginBottom: 6 }}>مواده الفعلية ({st.subjectIds.length} مادة — علّم أو شيل العلامة للتعديل):</p>
        <div className="checkGrid">{candidates.map(s => {
          const isDefault = cohortIds.includes(s.id);
          const checked = st.subjectIds.includes(s.id);
          return <label key={s.id} className="check">
            <input type="checkbox" checked={checked} onChange={() => toggleEnroll(st, s.id)} />
            <span>{s.name} <small>({s.code} · {s.level})</small>
              <span className="subjectBadge">{isDefault ? (checked ? 'افتراضية لفرقته' : 'افتراضية مستبعدة') : 'إضافية'}</span></span>
          </label>;
        })}</div>
      </article>;
    })}
  </>;
}

function SubjectsAdmin({ db, actions, say }: { db: DB; actions: Actions; say: (m: string) => void }) {
  const [form, setForm] = useState({ code: '', name: '', program: PROGRAMS[0], level: LEVELS[0] });
  const [busy, setBusy] = useState(false);
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const name = cleanText(form.name, LIMITS.title), code = cleanText(form.code, LIMITS.code).toUpperCase();
    if (!name || !/^[A-Z0-9_-]+$/.test(code) || db.subjects.some(s => s.code === code)) { say('راجع اسم المادة وكودها؛ الكود حروف وأرقام وغير مكرر'); return; }
    setBusy(true);
    const ok = await actions.addSubject({ code, name, program: form.program, level: form.level });
    setBusy(false);
    if (ok) { setForm({ ...form, code: '', name: '' }); say('اتضافت المادة — امنحها لدكتور من تبويب الصلاحيات'); }
  };
  const remove = async (s: Subject) => {
    if (await actions.deleteSubject(s.id)) say(`اتحذفت مادة ${s.name} وكل ما يرتبط بها`);
  };
  return <>
    <form className="formCard" onSubmit={add}><h3>إضافة مادة</h3>
      <div className="formGrid">
        <label>اسم المادة<input maxLength={LIMITS.title} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} required /></label>
        <label>الكود<input dir="ltr" maxLength={LIMITS.code} value={form.code} onChange={e => setForm({ ...form, code: e.target.value })} required /></label>
        <label>البرنامج<select value={form.program} onChange={e => setForm({ ...form, program: e.target.value })}>{PROGRAMS.map(p => <option key={p}>{p}</option>)}</select></label>
        <label>المستوى<select value={form.level} onChange={e => setForm({ ...form, level: e.target.value })}>{LEVELS.map(p => <option key={p}>{p}</option>)}</select></label>
      </div><button className="btn" disabled={busy}>{busy ? 'جاري الإضافة…' : 'إضافة المادة'}</button></form>
    <div className="tableWrap"><table><thead><tr><th>المادة</th><th>الكود</th><th>البرنامج</th><th>المستوى</th><th></th></tr></thead>
      <tbody>{db.subjects.map(s => <tr key={s.id}><td>{s.name}</td><td dir="ltr">{s.code}</td><td>{s.program}</td><td>{s.level}</td>
        <td><button className="mini danger" onClick={() => remove(s)}>حذف</button></td></tr>)}</tbody></table></div>
  </>;
}

/* ---------------- Doctor ---------------- */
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
  if (!allowed) return <p className="empty">ليست لديك صلاحية الوصول إلى هذه المادة.</p>;
  if (!lectures.length) return <p className="empty">لا توجد محاضرات بعد في هذه المادة.</p>;
  return <div className="grid2">{lectures.map(l => <article className="item" key={l.id}>
    <span className="tag">{l.kind === 'youtube' ? '▶ YouTube' : l.kind === 'drive' ? '📁 Google Drive' : '🔗 رابط'}</span>
    <h3>{l.title}</h3><p className="muted">{l.desc}</p><p className="muted">{l.date}</p>
    {playing === l.id
      ? <div className="player"><iframe src={detectVideo(l.url).embed} title={l.title} loading="lazy" referrerPolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-same-origin allow-presentation" allow="accelerometer; autoplay; encrypted-media; picture-in-picture" allowFullScreen /></div>
      : <button className="btn small" onClick={() => setPlaying(l.id)}>تشغيل المحاضرة</button>}
    {canDelete && actions && <button className="mini danger" style={{ marginInlineStart: 8 }}
      onClick={async () => { if (await actions.deleteLecture(l.id)) say?.('اتحذفت المحاضرة'); }}>حذف</button>}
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
    const ok = await actions.addLecture({ subjectId: subject.id, title: cleanTitle, url: video.canonical, kind: video.kind, desc: cleanDesc });
    setBusy(false);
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
    const ok = await actions.createQuiz({ subjectId: subject.id, title: cleanTitle, due: /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : '', questions: cleanQuestions });
    setBusy(false);
    if (ok) { say('اتنشر الكويز للطلاب'); done(); }
  };
  return <form className="formCard" onSubmit={submit}><h3>كويز جديد — {subject.name}</h3>
    <div className="formGrid">
      <label>عنوان الكويز<input maxLength={LIMITS.title} value={title} onChange={e => setTitle(e.target.value)} required /></label>
      <label>آخر موعد<input type="date" value={due} onChange={e => setDue(e.target.value)} /></label>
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
      <p className="muted">{quiz.questionCount} سؤال · المجموع {quiz.totalPoints} درجة{quiz.due ? ` · آخر موعد ${quiz.due}` : ''} · حلّه {attempts.length} طالب · المتوسط {avg}{attempts.length ? ' · دوس على اسم الطالب لعرض إجاباته' : ''}</p>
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
        <button className="mini danger" onClick={async () => { if (await actions.deleteQuiz(quiz.id)) say('اتحذف الكويز ودرجاته'); }}>حذف الكويز</button>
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
  const subject = mySubjects.find(s => s.id === subjectId) || mySubjects[0];
  const myAttempts = db.attempts.filter(a => a.studentId === me.id);
  return <main className="wrap dash">
    <h2>أهلًا {me.name}</h2><div className="rule" />
    <p className="muted">{me.program} · {cohortLabel(me.cohort)}</p>
    {mySubjects.length === 0
      ? <p className="empty">لسه مواد فرقتك ما اتحددتش — تواصل مع مسؤول النظام.</p>
      : <>
        <div className="statRow">
          <Stat n={mySubjects.length} l="مادة مسجلة" />
          <Stat n={db.lectures.filter(l => me.subjectIds.includes(l.subjectId)).length} l="محاضرة متاحة" />
          <Stat n={myAttempts.length} l="كويز حلّيته" />
          <Stat n={myAttempts.length ? Math.round(myAttempts.reduce((a, x) => a + (x.total ? x.score / x.total : 0), 0) / myAttempts.length * 100) + '%' : '—'} l="متوسط درجاتي" />
        </div>
        <Tabs tab={tab} setTab={setTab} tabs={[['subjects', 'موادي ومحاضراتي'], ['quizzes', 'الكويزات'], ['grades', 'درجاتي']]} />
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
            const overdue = quiz.due && quiz.due < new Date().toISOString().slice(0, 10);
            return <article className="item" key={quiz.id}>
              <span className="tag">{subj?.name}</span><h3>{quiz.title}</h3>
              <p className="muted">{quiz.questionCount} سؤال · {quiz.totalPoints} درجة{quiz.due ? ` · آخر موعد ${quiz.due}` : ''}</p>
              {done
                ? <p className="ok">✅ حلّيته — درجتك {done.score} / {done.total}</p>
                : overdue
                  ? <p className="err">انتهى موعد تسليم الكويز ده</p>
                  : <button className="btn small" onClick={() => setTaking(quiz.id)}>ابدأ الكويز</button>}
            </article>;
          })}</div>)}
        {tab === 'grades' && (myAttempts.length
          ? <div className="tableWrap"><table><thead><tr><th>الكويز</th><th>المادة</th><th>الدرجة</th><th>النسبة</th><th>التاريخ</th></tr></thead>
            <tbody>{myAttempts.map(a => { const quiz = db.quizzes.find(q => q.id === a.quizId); return <tr key={a.id}>
              <td>{quiz?.title}</td><td>{db.subjects.find(s => s.id === quiz?.subjectId)?.name}</td>
              <td><b>{a.score}</b> / {a.total}</td><td>{a.total ? Math.round(a.score / a.total * 100) : 0}%</td><td>{a.at}</td></tr>; })}</tbody></table></div>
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
  if (quiz.due && quiz.due < new Date().toISOString().slice(0, 10)) return <p className="empty">انتهى موعد تسليم هذا الكويز.</p>;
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
