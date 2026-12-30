import React, { useEffect, useMemo, useState } from 'react';
import './styles.css';

type Role = 'admin' | 'doctor' | 'student';
type User = { id: string; name: string; email: string; password: string; role: Role; program?: string; subjectIds: string[] };
type Subject = { id: string; code: string; name: string; program: string; level: string };
type Lecture = { id: string; subjectId: string; doctorId: string; title: string; url: string; kind: 'youtube' | 'drive' | 'link'; date: string; desc: string };
type Question = { text: string; options: string[]; correct: number; points: number };
type Quiz = { id: string; subjectId: string; doctorId: string; title: string; due: string; questions: Question[] };
type Attempt = { id: string; quizId: string; studentId: string; answers: number[]; score: number; total: number; at: string };
type DB = { users: User[]; subjects: Subject[]; lectures: Lecture[]; quizzes: Quiz[]; attempts: Attempt[] };

const PROGRAMS = ['تكنولوجيا الصناعات الخشبية', 'تكنولوجيا التصنيع الغذائي', 'تكنولوجيا خدمات السياحة والسفر', 'تكنولوجيا الخدمات الفندقية', 'تكنولوجيا الأغذية والمشروبات'];
const LEVELS = ['المستوى الأول', 'المستوى الثاني', 'المستوى الثالث', 'المستوى الرابع'];
const uid = () => Math.random().toString(36).slice(2, 9);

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

const seed: DB = {
  users: [
    { id: 'admin', name: 'مسؤول النظام', email: 'admin@ttu.edu.eg', password: 'admin123', role: 'admin', subjectIds: [] },
    { id: 'd1', name: 'د. أحمد الشريف', email: 'dr.ahmed@ttu.edu.eg', password: 'doctor123', role: 'doctor', subjectIds: ['s1', 's2'] },
    { id: 'd2', name: 'د. سارة محمود', email: 'dr.sara@ttu.edu.eg', password: 'doctor123', role: 'doctor', subjectIds: ['s3'] },
    { id: 'st1', name: 'محمد علي حسن', email: 'student@ttu.edu.eg', password: 'student123', role: 'student', program: PROGRAMS[0], subjectIds: ['s1', 's2', 's4'] },
    { id: 'st2', name: 'فاطمة خالد', email: 'fatma@ttu.edu.eg', password: 'student123', role: 'student', program: PROGRAMS[0], subjectIds: ['s1', 's2'] },
    { id: 'st3', name: 'عمر سامي', email: 'omar@ttu.edu.eg', password: 'student123', role: 'student', program: PROGRAMS[2], subjectIds: ['s3', 's5'] },
  ],
  subjects: [
    { id: 's1', code: 'WOOD101', name: 'مقدمة في تكنولوجيا الأخشاب', program: PROGRAMS[0], level: LEVELS[0] },
    { id: 's2', code: 'WOOD201', name: 'خواص الأخشاب واختبارات الجودة', program: PROGRAMS[0], level: LEVELS[1] },
    { id: 's3', code: 'TOUR101', name: 'مدخل إلى صناعة السياحة', program: PROGRAMS[2], level: LEVELS[0] },
    { id: 's4', code: 'FOOD101', name: 'أساسيات التصنيع الغذائي', program: PROGRAMS[1], level: LEVELS[0] },
    { id: 's5', code: 'HOTEL201', name: 'إدارة المكاتب الأمامية', program: PROGRAMS[3], level: LEVELS[1] },
    { id: 's6', code: 'FB301', name: 'تشغيل الأغذية والمشروبات', program: PROGRAMS[4], level: LEVELS[2] },
  ],
  lectures: [
    { id: 'l1', subjectId: 's1', doctorId: 'd1', title: 'المحاضرة الأولى: مدخل إلى عالم الأخشاب', url: 'https://www.youtube.com/watch?v=aircAruvnKk', kind: 'youtube', date: '2026-12-20', desc: 'محاضرة تعريفية (رابط يوتيوب نموذجي للتجربة).' },
    { id: 'l2', subjectId: 's1', doctorId: 'd1', title: 'المحاضرة الثانية: أنواع الأخشاب واستخداماتها', url: 'https://drive.google.com/file/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/view', kind: 'drive', date: '2026-12-24', desc: 'محاضرة على Google Drive (رابط نموذجي — استبدله برابط المحاضرة الحقيقي).' },
    { id: 'l3', subjectId: 's3', doctorId: 'd2', title: 'المحاضرة الأولى: مفهوم السياحة وأهميتها', url: 'https://youtu.be/fNk_zzaMoSs', kind: 'youtube', date: '2026-12-21', desc: 'محاضرة تعريفية (رابط يوتيوب نموذجي للتجربة).' },
  ],
  quizzes: [
    { id: 'q1', subjectId: 's1', doctorId: 'd1', title: 'كويز 1: مدخل تكنولوجيا الأخشاب', due: '2027-01-10', questions: [
      { text: 'ما المصدر الرئيسي للأخشاب الصناعية؟', options: ['الغابات المزروعة', 'المناجم', 'البحار', 'المحاجر'], correct: 0, points: 2 },
      { text: 'أي خاصية تُقاس باختبار الانحناء؟', options: ['اللون', 'القوة الميكانيكية', 'الرائحة', 'الوزن فقط'], correct: 1, points: 3 },
      { text: 'تجفيف الأخشاب يهدف أساسًا إلى:', options: ['زيادة الرطوبة', 'تغيير اللون', 'تقليل الرطوبة ومنع التشقق', 'زيادة الوزن'], correct: 2, points: 5 },
    ] },
    { id: 'q2', subjectId: 's3', doctorId: 'd2', title: 'كويز 1: مدخل السياحة', due: '2027-01-12', questions: [
      { text: 'الأقصر تشتهر عالميًا بـ:', options: ['السياحة الثقافية والأثرية', 'التزلج', 'الغوص فقط', 'المؤتمرات فقط'], correct: 0, points: 5 },
      { text: 'من عناصر المنتج السياحي:', options: ['النقل والإقامة والخدمات', 'المصانع فقط', 'المناجم', 'المزارع فقط'], correct: 0, points: 5 },
    ] },
  ],
  attempts: [
    { id: 'a1', quizId: 'q1', studentId: 'st2', answers: [0, 1, 1], score: 5, total: 10, at: '2026-12-28' },
  ],
};

const KEY = 'ttu-portal-v2';
function sanitizeDb(input: any): DB {
  if (!input || typeof input !== 'object') return seed;
  const subjects: Subject[] = Array.isArray(input.subjects) ? input.subjects.slice(0, 500).flatMap((x: any) => {
    const id = cleanText(x?.id, 64), name = cleanText(x?.name, LIMITS.title), code = cleanText(x?.code, LIMITS.code);
    return id && name && code && PROGRAMS.includes(x?.program) && LEVELS.includes(x?.level) ? [{ id, name, code, program: x.program, level: x.level }] : [];
  }) : seed.subjects;
  const subjectIds = new Set(subjects.map(x => x.id));
  const users: User[] = Array.isArray(input.users) ? input.users.slice(0, 2000).flatMap((x: any) => {
    const id = cleanText(x?.id, 64), name = cleanText(x?.name, LIMITS.name), email = cleanText(x?.email, LIMITS.email).toLowerCase();
    const password = typeof x?.password === 'string' ? x.password.slice(0, LIMITS.password) : '';
    if (!id || !name || !validEmail(email) || !password || !['admin', 'doctor', 'student'].includes(x?.role)) return [];
    return [{ id, name, email, password, role: x.role, program: PROGRAMS.includes(x?.program) ? x.program : undefined,
      subjectIds: Array.isArray(x.subjectIds) ? [...new Set(x.subjectIds.filter((id: unknown) => typeof id === 'string' && subjectIds.has(id)))] as string[] : [] }];
  }) : seed.users;
  const userIds = new Set(users.map(x => x.id));
  const lectures: Lecture[] = Array.isArray(input.lectures) ? input.lectures.slice(0, 2000).flatMap((x: any) => {
    const video = detectVideo(typeof x?.url === 'string' ? x.url : '');
    const id = cleanText(x?.id, 64), title = cleanText(x?.title, LIMITS.title);
    return id && title && subjectIds.has(x?.subjectId) && cleanText(x?.doctorId, 64) && video.kind !== 'link'
      ? [{ id, subjectId: x.subjectId, doctorId: cleanText(x.doctorId, 64), title, url: video.canonical, kind: video.kind, date: cleanText(x?.date, 10), desc: cleanText(x?.desc, LIMITS.desc) }] : [];
  }) : seed.lectures;
  const quizzes: Quiz[] = Array.isArray(input.quizzes) ? input.quizzes.slice(0, 1000).flatMap((x: any) => {
    const id = cleanText(x?.id, 64), title = cleanText(x?.title, LIMITS.title);
    if (!id || !title || !subjectIds.has(x?.subjectId) || !cleanText(x?.doctorId, 64) || !Array.isArray(x.questions) || !x.questions.length || x.questions.length > LIMITS.questions) return [];
    const questions: Question[] = [];
    for (const q of x.questions) {
      const text = cleanText(q?.text, LIMITS.question);
      const options = Array.isArray(q?.options) ? q.options.slice(0, 4).map((o: unknown) => cleanText(o, LIMITS.option)) : [];
      const points = Number(q?.points), correct = Number(q?.correct);
      if (!text || options.length !== 4 || options.some((o: string) => !o) || !Number.isInteger(correct) || correct < 0 || correct > 3 || !Number.isFinite(points) || points < 1 || points > 100) return [];
      questions.push({ text, options, correct, points });
    }
    return [{ id, subjectId: x.subjectId, doctorId: cleanText(x.doctorId, 64), title, due: /^\d{4}-\d{2}-\d{2}$/.test(x?.due || '') ? x.due : '', questions }];
  }) : seed.quizzes;
  const quizById = new Map(quizzes.map(q => [q.id, q]));
  const seenAttempts = new Set<string>();
  const attempts: Attempt[] = Array.isArray(input.attempts) ? input.attempts.slice(0, 10000).flatMap((x: any) => {
    const quiz = quizById.get(x?.quizId); const key = `${x?.quizId}:${x?.studentId}`;
    if (!quiz || !userIds.has(x?.studentId) || seenAttempts.has(key) || !Array.isArray(x.answers) || x.answers.length !== quiz.questions.length) return [];
    if (x.answers.some((a: unknown) => !Number.isInteger(a) || (a as number) < 0 || (a as number) > 3)) return [];
    seenAttempts.add(key);
    const total = quiz.questions.reduce((a, q) => a + q.points, 0);
    const score = quiz.questions.reduce((a, q, i) => a + (x.answers[i] === q.correct ? q.points : 0), 0);
    return [{ id: cleanText(x?.id, 64) || uid(), quizId: quiz.id, studentId: x.studentId, answers: x.answers, score, total, at: cleanText(x?.at, 10) }];
  }) : seed.attempts;
  return { users: users.length ? users : seed.users, subjects, lectures, quizzes, attempts };
}
function load(): DB { try { const raw = localStorage.getItem(KEY); if (raw) return sanitizeDb(JSON.parse(raw)); } catch {} return seed; }

const faculties = [
  { name: 'كلية تكنولوجيا الصناعة والطاقة', en: 'Faculty of Industry & Energy Technology', programs: [PROGRAMS[0], PROGRAMS[1]], desc: 'برامج تطبيقية تربط الدراسة بالورش والمعامل وخطوط الإنتاج.' },
  { name: 'كلية تكنولوجيا الخدمات الفندقية والسياحية', en: 'Faculty of Hotel & Tourism Services Technology', programs: [PROGRAMS[2], PROGRAMS[3], PROGRAMS[4]], desc: 'برامج مهنية في الضيافة والسياحة في قلب الأقصر.' },
];

export default function App() {
  const [db, setDb] = useState<DB>(load);
  const [userId, setUserId] = useState<string | null>(() => localStorage.getItem('ttu-session'));
  const [view, setView] = useState<'home' | 'login' | 'dash'>(() => (localStorage.getItem('ttu-session') ? 'dash' : 'home'));
  const [toast, setToast] = useState('');
  useEffect(() => { localStorage.setItem(KEY, JSON.stringify(db)); }, [db]);
  const me = db.users.find(u => u.id === userId) || null;
  const say = (m: string) => { setToast(m); setTimeout(() => setToast(''), 3500); };
  const login = (u: User) => { setUserId(u.id); localStorage.setItem('ttu-session', u.id); setView('dash'); };
  const logout = () => { setUserId(null); localStorage.removeItem('ttu-session'); setView('home'); };

  return <div>
    <div className="topbar"><div className="wrap"><span>جامعة حكومية تكنولوجية — مدينة طيبة الجديدة، الأقصر</span><span dir="ltr">THEBES TECHNOLOGICAL UNIVERSITY</span></div></div>
    <header className="header"><div className="wrap head">
      <a className="brand" href="#" onClick={e => { e.preventDefault(); setView(me ? 'dash' : 'home'); }}><img src="/ttu-emblem.png" alt="شعار الجامعة" /><span><b>جامعة طيبة التكنولوجية</b><small>THEBES TECHNOLOGICAL UNIVERSITY · TTU</small></span></a>
      <nav>
        <a href="#" onClick={e => { e.preventDefault(); setView('home'); }}>الرئيسية</a>
        {me ? <><span className="who">{me.name} · {me.role === 'admin' ? 'مسؤول' : me.role === 'doctor' ? 'دكتور' : 'طالب'}</span>
          <button className="btn small" onClick={() => setView('dash')}>لوحتي</button>
          <button className="btn small ghost" onClick={logout}>تسجيل الخروج</button></>
        : <button className="btn small" onClick={() => setView('login')}>دخول البوابة</button>}
      </nav>
    </div></header>

    {view === 'home' && <Home goLogin={() => setView(me ? 'dash' : 'login')} />}
    {view === 'login' && <Login db={db} onLogin={login} />}
    {view === 'dash' && me && (me.role === 'admin'
      ? <Admin db={db} setDb={setDb} me={me} say={say} />
      : me.role === 'doctor'
        ? <Doctor db={db} setDb={setDb} me={me} say={say} />
        : <Student db={db} setDb={setDb} me={me} say={say} />)}
    {view === 'dash' && !me && <Login db={db} onLogin={login} />}

    <footer><div className="wrap foot">
      <div className="brand light"><img src="/ttu-emblem.png" alt="" /><span><b>جامعة طيبة التكنولوجية</b><small>THEBES TECHNOLOGICAL UNIVERSITY</small></span></div>
      <p>منطقة الجامعات — مدينة طيبة الجديدة، محافظة الأقصر، مصر</p>
      <p className="note">نموذج بوابة غير رسمي لأغراض العرض والتطوير، ولا يمثل الموقع الرسمي للجامعة.</p>
    </div></footer>
    {toast && <div className="toast">{toast}</div>}
  </div>;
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

function Login({ db, onLogin }: { db: DB; onLogin: (u: User) => void }) {
  const [email, setEmail] = useState(''); const [password, setPassword] = useState(''); const [err, setErr] = useState('');
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const normalized = email.trim().toLowerCase();
    const u = validEmail(normalized) && password.length <= LIMITS.password
      ? db.users.find(x => x.email.trim().toLowerCase() === normalized && x.password === password) : undefined;
    if (!u) { setErr('بيانات الدخول غير صحيحة'); return; }
    setErr(''); onLogin(u);
  };
  return <main className="wrap loginWrap">
    <form className="loginCard" onSubmit={submit} noValidate>
      <img src="/ttu-emblem.png" alt="" className="loginLogo" />
      <h2>دخول بوابة التعلم</h2><p className="muted">للمسؤول والدكاترة والطلاب</p>
      <label>البريد الجامعي<input dir="ltr" type="email" autoComplete="username" maxLength={LIMITS.email} value={email} onChange={e => setEmail(e.target.value)} required /></label>
      <label>كلمة السر<input dir="ltr" type="password" autoComplete="current-password" maxLength={LIMITS.password} value={password} onChange={e => setPassword(e.target.value)} required /></label>
      {err && <p className="err" role="alert">{err}</p>}
      <button className="btn full">دخول</button>
    </form>
  </main>;
}

function Tabs({ tabs, tab, setTab }: { tabs: [string, string][]; tab: string; setTab: (t: string) => void }) {
  return <div className="tabs">{tabs.map(([id, label]) => <button key={id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>{label}</button>)}</div>;
}
function Stat({ n, l }: { n: React.ReactNode; l: string }) { return <div className="statBox"><b>{n}</b><span>{l}</span></div>; }

/* ---------------- Admin ---------------- */
function Admin({ db, setDb, me, say }: { db: DB; setDb: any; me: User; say: (m: string) => void }) {
  const [tab, setTab] = useState('overview');
  const doctors = db.users.filter(u => u.role === 'doctor');
  const students = db.users.filter(u => u.role === 'student');
  const toggleAssign = (doctorId: string, subjectId: string) => setDb((d: DB) => {
    if (d.users.find(u => u.id === me.id)?.role !== 'admin' || !d.subjects.some(s => s.id === subjectId)) return d;
    return { ...d, users: d.users.map(u => u.id === doctorId && u.role !== 'admin'
      ? { ...u, subjectIds: u.subjectIds.includes(subjectId) ? u.subjectIds.filter(s => s !== subjectId) : [...u.subjectIds, subjectId] } : u) };
  });
  const toggleEnroll = (studentId: string, subjectId: string) => toggleAssign(studentId, subjectId);

  return <main className="wrap dash">
    <h2>لوحة المسؤول</h2><div className="rule" />
    <Tabs tab={tab} setTab={setTab} tabs={[['overview', 'نظرة عامة'], ['assign', 'صلاحيات الدكاترة'], ['users', 'الدكاترة والطلاب'], ['subjects', 'المواد']]} />
    {tab === 'overview' && <>
      <div className="statRow">
        <Stat n={doctors.length} l="دكتور" /><Stat n={students.length} l="طالب" /><Stat n={db.subjects.length} l="مادة" />
        <Stat n={db.lectures.length} l="محاضرة" /><Stat n={db.quizzes.length} l="كويز" /><Stat n={db.attempts.length} l="محاولة كويز" />
      </div>
      <h3>توزيع المواد على الدكاترة</h3>
      <div className="tableWrap"><table><thead><tr><th>المادة</th><th>البرنامج</th><th>الدكتور المسؤول</th></tr></thead>
        <tbody>{db.subjects.map(s => <tr key={s.id}><td>{s.name} <small>({s.code})</small></td><td>{s.program}</td>
          <td>{doctors.filter(d => d.subjectIds.includes(s.id)).map(d => d.name).join('، ') || <span className="err">غير مُسندة</span>}</td></tr>)}</tbody></table></div>
    </>}
    {tab === 'assign' && <>
      <p className="muted">علّم على المادة لمنحها للدكتور، وشيل العلامة لسحبها. الدكتور لا يرى إلا مواده الممنوحة.</p>
      {doctors.map(doc => <article className="card" key={doc.id} style={{ marginBottom: 18 }}>
        <h3>{doc.name}</h3><p className="muted" dir="ltr">{doc.email}</p>
        <div className="checkGrid">{db.subjects.map(s => <label key={s.id} className="check">
          <input type="checkbox" checked={doc.subjectIds.includes(s.id)} onChange={() => { toggleAssign(doc.id, s.id); say('اتحدثت الصلاحيات'); }} />
          {s.name} <small>({s.program})</small></label>)}</div>
      </article>)}
    </>}
    {tab === 'users' && <UsersAdmin db={db} setDb={setDb} me={me} say={say} toggleEnroll={toggleEnroll} />}
    {tab === 'subjects' && <SubjectsAdmin db={db} setDb={setDb} me={me} say={say} />}
  </main>;
}

function UsersAdmin({ db, setDb, me, say, toggleEnroll }: any) {
  const [form, setForm] = useState({ name: '', email: '', password: '', role: 'doctor' as Role, program: PROGRAMS[0] });
  const add = (e: React.FormEvent) => {
    e.preventDefault();
    const name = cleanText(form.name, LIMITS.name), email = form.email.trim().toLowerCase();
    if (!name || !validEmail(email) || form.password.length < 8 || form.password.length > LIMITS.password || !['doctor', 'student'].includes(form.role)) { say('راجع الاسم والبريد وكلمة سر لا تقل عن 8 أحرف'); return; }
    if (db.users.some((u: User) => u.email === email)) { say('البريد مستخدم بالفعل'); return; }
    setDb((d: DB) => d.users.find(u => u.id === me.id)?.role === 'admin' && !d.users.some(u => u.email === email)
      ? { ...d, users: [...d.users, { id: uid(), name, email, password: form.password, role: form.role, program: form.role === 'student' ? form.program : undefined, subjectIds: [] }] } : d);
    setForm({ ...form, name: '', email: '', password: '' }); say('اتضاف الحساب');
  };
  const remove = (id: string) => setDb((d: DB) => d.users.find(u => u.id === me.id)?.role === 'admin' && id !== me.id ? { ...d, users: d.users.filter(u => !(u.id === id && u.role !== 'admin')), attempts: d.attempts.filter(a => a.studentId !== id) } : d);
  return <>
    <form className="formCard" onSubmit={add}><h3>إضافة حساب</h3>
      <div className="formGrid">
        <label>الاسم<input maxLength={LIMITS.name} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} required /></label>
        <label>البريد<input dir="ltr" type="email" autoComplete="off" maxLength={LIMITS.email} value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} required /></label>
        <label>كلمة السر<input dir="ltr" type="password" autoComplete="new-password" minLength={8} maxLength={LIMITS.password} value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} required /></label>
        <label>الدور<select value={form.role} onChange={e => setForm({ ...form, role: e.target.value as Role })}>
          <option value="doctor">دكتور</option><option value="student">طالب</option></select></label>
        {form.role === 'student' && <label>البرنامج<select value={form.program} onChange={e => setForm({ ...form, program: e.target.value })}>{PROGRAMS.map(p => <option key={p}>{p}</option>)}</select></label>}
      </div><button className="btn">إضافة</button></form>
    {(['doctor', 'student'] as Role[]).map(role => <div key={role}>
      <h3>{role === 'doctor' ? 'الدكاترة' : 'الطلاب'}</h3>
      <div className="tableWrap"><table><thead><tr><th>الاسم</th><th>البريد</th><th>{role === 'doctor' ? 'مواده' : 'مواده المسجلة'}</th><th></th></tr></thead>
        <tbody>{db.users.filter((u: User) => u.role === role).map((u: User) => <tr key={u.id}>
          <td>{u.name}{u.program ? <small> · {u.program}</small> : null}</td><td dir="ltr">{u.email}</td>
          <td>{u.subjectIds.length ? u.subjectIds.map(id => db.subjects.find((s: Subject) => s.id === id)?.name).filter(Boolean).join('، ') : '—'}</td>
          <td><button className="mini danger" onClick={() => remove(u.id)}>حذف</button></td></tr>)}</tbody></table></div>
    </div>)}
    <h3>تسجيل الطلاب في المواد</h3>
    {db.users.filter((u: User) => u.role === 'student').map((st: User) => <article className="card" key={st.id} style={{ marginBottom: 14 }}>
      <b>{st.name}</b> <span className="muted">· {st.program}</span>
      <div className="checkGrid">{db.subjects.map((s: Subject) => <label key={s.id} className="check">
        <input type="checkbox" checked={st.subjectIds.includes(s.id)} onChange={() => toggleEnroll(st.id, s.id)} />{s.name}</label>)}</div>
    </article>)}
  </>;
}

function SubjectsAdmin({ db, setDb, me, say }: any) {
  const [form, setForm] = useState({ code: '', name: '', program: PROGRAMS[0], level: LEVELS[0] });
  const add = (e: React.FormEvent) => {
    e.preventDefault();
    const name = cleanText(form.name, LIMITS.title), code = cleanText(form.code, LIMITS.code).toUpperCase();
    if (!name || !/^[A-Z0-9_-]+$/.test(code) || db.subjects.some((s: Subject) => s.code === code)) { say('راجع اسم المادة وكودها؛ الكود حروف وأرقام وغير مكرر'); return; }
    setDb((d: DB) => d.users.find(u => u.id === me.id)?.role === 'admin' && !d.subjects.some(s => s.code === code)
      ? { ...d, subjects: [...d.subjects, { id: uid(), name, code, program: form.program, level: form.level }] } : d);
    setForm({ ...form, code: '', name: '' }); say('اتضافت المادة — امنحها لدكتور من تبويب الصلاحيات');
  };
  const remove = (id: string) => setDb((d: DB) => {
    if (d.users.find(u => u.id === me.id)?.role !== 'admin') return d;
    const removedQuizIds = new Set(d.quizzes.filter(q => q.subjectId === id).map(q => q.id));
    return { ...d, subjects: d.subjects.filter(s => s.id !== id),
      users: d.users.map(u => ({ ...u, subjectIds: u.subjectIds.filter(s => s !== id) })),
      lectures: d.lectures.filter(l => l.subjectId !== id), quizzes: d.quizzes.filter(q => q.subjectId !== id),
      attempts: d.attempts.filter(a => !removedQuizIds.has(a.quizId)) };
  });
  return <>
    <form className="formCard" onSubmit={add}><h3>إضافة مادة</h3>
      <div className="formGrid">
        <label>اسم المادة<input maxLength={LIMITS.title} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} required /></label>
        <label>الكود<input dir="ltr" maxLength={LIMITS.code} value={form.code} onChange={e => setForm({ ...form, code: e.target.value })} required /></label>
        <label>البرنامج<select value={form.program} onChange={e => setForm({ ...form, program: e.target.value })}>{PROGRAMS.map(p => <option key={p}>{p}</option>)}</select></label>
        <label>المستوى<select value={form.level} onChange={e => setForm({ ...form, level: e.target.value })}>{LEVELS.map(p => <option key={p}>{p}</option>)}</select></label>
      </div><button className="btn">إضافة المادة</button></form>
    <div className="tableWrap"><table><thead><tr><th>المادة</th><th>الكود</th><th>البرنامج</th><th>المستوى</th><th></th></tr></thead>
      <tbody>{db.subjects.map((s: Subject) => <tr key={s.id}><td>{s.name}</td><td dir="ltr">{s.code}</td><td>{s.program}</td><td>{s.level}</td>
        <td><button className="mini danger" onClick={() => remove(s.id)}>حذف</button></td></tr>)}</tbody></table></div>
  </>;
}

/* ---------------- Doctor ---------------- */
function Doctor({ db, setDb, me, say }: { db: DB; setDb: any; me: User; say: (m: string) => void }) {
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
        {subject && tab === 'subjects' && <LectureList db={db} me={me} subjectId={subject.id} canDelete setDb={setDb} say={say} />}
        {subject && tab === 'addLecture' && <AddLecture subject={subject} me={me} setDb={setDb} say={say} done={() => setTab('subjects')} />}
        {subject && tab === 'quizzes' && <DoctorQuizzes db={db} setDb={setDb} me={me} subject={subject} say={say} />}
        {subject && tab === 'newQuiz' && <QuizBuilder subject={subject} me={me} setDb={setDb} say={say} done={() => setTab('quizzes')} />}
      </>}
  </main>;
}

function LectureList({ db, me, subjectId, canDelete, setDb, say }: any) {
  const currentUser = db.users.find((u: User) => u.id === me?.id);
  const allowed = currentUser?.role === 'admin' || currentUser?.subjectIds.includes(subjectId);
  const lectures = allowed ? db.lectures.filter((l: Lecture) => l.subjectId === subjectId && detectVideo(l.url).kind !== 'link') : [];
  const [playing, setPlaying] = useState<string | null>(null);
  if (!allowed) return <p className="empty">ليست لديك صلاحية الوصول إلى هذه المادة.</p>;
  if (!lectures.length) return <p className="empty">لا توجد محاضرات بعد في هذه المادة.</p>;
  return <div className="grid2">{lectures.map((l: Lecture) => <article className="item" key={l.id}>
    <span className="tag">{l.kind === 'youtube' ? '▶ YouTube' : l.kind === 'drive' ? '📁 Google Drive' : '🔗 رابط'}</span>
    <h3>{l.title}</h3><p className="muted">{l.desc}</p><p className="muted">{l.date}</p>
    {playing === l.id
      ? <div className="player"><iframe src={detectVideo(l.url).embed} title={l.title} loading="lazy" referrerPolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-same-origin allow-presentation" allow="accelerometer; autoplay; encrypted-media; picture-in-picture" allowFullScreen /></div>
      : <button className="btn small" onClick={() => setPlaying(l.id)}>تشغيل المحاضرة</button>}
    {canDelete && <button className="mini danger" style={{ marginInlineStart: 8 }} onClick={() => { setDb((d: DB) => { const actor = d.users.find(u => u.id === me.id); return actor?.role === 'doctor' && actor.subjectIds.includes(l.subjectId) ? { ...d, lectures: d.lectures.filter(x => x.id !== l.id) } : d; }); say('اتحذفت المحاضرة'); }}>حذف</button>}
  </article>)}</div>;
}

function AddLecture({ subject, me, setDb, say, done }: any) {
  const [title, setTitle] = useState(''); const [url, setUrl] = useState(''); const [desc, setDesc] = useState('');
  const detected = url ? detectVideo(url) : null;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const video = detectVideo(url);
    const cleanTitle = cleanText(title, LIMITS.title), cleanDesc = cleanText(desc, LIMITS.desc);
    if (!cleanTitle || video.kind === 'link') { say('راجع العنوان؛ اللينك لازم يكون YouTube أو Google Drive رسميًا بـHTTPS'); return; }
    setDb((d: DB) => { const actor = d.users.find(u => u.id === me.id);
      return actor?.role === 'doctor' && actor.subjectIds.includes(subject.id)
        ? { ...d, lectures: [{ id: uid(), subjectId: subject.id, doctorId: me.id, title: cleanTitle, url: video.canonical, kind: video.kind, desc: cleanDesc, date: new Date().toISOString().slice(0, 10) }, ...d.lectures] } : d; });
    say('اتضافت المحاضرة وظهرت للطلاب'); done();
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
    <button className="btn">نشر المحاضرة للطلاب</button></form>;
}

function QuizBuilder({ subject, me, setDb, say, done }: any) {
  const [title, setTitle] = useState(''); const [due, setDue] = useState('');
  const [questions, setQuestions] = useState<Question[]>([{ text: '', options: ['', '', '', ''], correct: 0, points: 1 }]);
  const setQ = (i: number, patch: Partial<Question>) => setQuestions(qs => qs.map((q, j) => j === i ? { ...q, ...patch } : q));
  const total = questions.reduce((a, q) => a + (Number(q.points) || 0), 0);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = cleanText(title, LIMITS.title);
    const cleanQuestions = questions.map(q => ({ text: cleanText(q.text, LIMITS.question), options: q.options.map(o => cleanText(o, LIMITS.option)), correct: q.correct, points: Number(q.points) }));
    if (!cleanTitle || !cleanQuestions.length || cleanQuestions.length > LIMITS.questions || cleanQuestions.some(q => !q.text || q.options.length !== 4 || q.options.some(o => !o) || !Number.isInteger(q.correct) || q.correct < 0 || q.correct > 3 || !Number.isFinite(q.points) || q.points < 1 || q.points > 100)) { say('كمّل الأسئلة والاختيارات ودرجة كل سؤال من 1 إلى 100'); return; }
    setDb((d: DB) => { const actor = d.users.find(u => u.id === me.id);
      return actor?.role === 'doctor' && actor.subjectIds.includes(subject.id)
        ? { ...d, quizzes: [{ id: uid(), subjectId: subject.id, doctorId: me.id, title: cleanTitle, due: /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : '', questions: cleanQuestions }, ...d.quizzes] } : d; });
    say('اتنشر الكويز للطلاب'); done();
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
      <button className="btn">نشر الكويز (المجموع {total} درجة)</button>
    </div></form>;
}

function DoctorQuizzes({ db, setDb, me, subject, say }: any) {
  const actor = db.users.find((u: User) => u.id === me.id);
  const allowed = actor?.role === 'doctor' && actor.subjectIds.includes(subject.id);
  const quizzes = allowed ? db.quizzes.filter((q: Quiz) => q.subjectId === subject.id) : [];
  const exportCsv = (quiz: Quiz) => {
    const rows = [['الطالب', 'البريد', 'الدرجة', 'من', 'التاريخ'],
      ...db.attempts.filter((a: Attempt) => a.quizId === quiz.id).map((a: Attempt) => {
        const st = db.users.find((u: User) => u.id === a.studentId);
        return [st?.name || '', st?.email || '', String(a.score), String(a.total), a.at];
      })];
    const csv = '\uFEFF' + rows.map(r => r.map(csvCell).join(',')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `${quiz.title.replace(/[^\p{L}\p{N} _-]/gu, '').slice(0, 80) || 'quiz'}-درجات.csv`; a.click(); URL.revokeObjectURL(a.href);
  };
  if (!allowed) return <p className="empty">ليست لديك صلاحية الوصول إلى درجات هذه المادة.</p>;
  if (!quizzes.length) return <p className="empty">لا توجد كويزات بعد — اعمل أول كويز من تبويب «كويز جديد».</p>;
  return <>{quizzes.map((quiz: Quiz) => {
    const attempts = db.attempts.filter((a: Attempt) => a.quizId === quiz.id);
    const avg = attempts.length ? (attempts.reduce((x: number, a: Attempt) => x + a.score, 0) / attempts.length).toFixed(1) : '—';
    return <article className="card" key={quiz.id} style={{ marginBottom: 20 }}>
      <h3>{quiz.title}</h3>
      <p className="muted">{quiz.questions.length} سؤال · المجموع {quiz.questions.reduce((a, q) => a + q.points, 0)} درجة{quiz.due ? ` · آخر موعد ${quiz.due}` : ''} · حلّه {attempts.length} طالب · المتوسط {avg}</p>
      {attempts.length
        ? <div className="tableWrap"><table><thead><tr><th>الطالب</th><th>الدرجة</th><th>النسبة</th><th>التاريخ</th></tr></thead>
          <tbody>{attempts.map((a: Attempt) => <tr key={a.id}>
            <td>{db.users.find((u: User) => u.id === a.studentId)?.name || 'طالب'}</td>
            <td><b>{a.score}</b> / {a.total}</td><td>{Math.round(a.score / a.total * 100)}%</td><td>{a.at}</td></tr>)}</tbody></table></div>
        : <p className="muted">لسه محدش حل الكويز.</p>}
      <div className="actions">
        <button className="btn small ghost" onClick={() => exportCsv(quiz)}>تصدير الدرجات CSV</button>
        <button className="mini danger" onClick={() => { setDb((d: DB) => { const current = d.users.find(u => u.id === me.id); return current?.role === 'doctor' && current.subjectIds.includes(quiz.subjectId) ? { ...d, quizzes: d.quizzes.filter(q => q.id !== quiz.id), attempts: d.attempts.filter(a => a.quizId !== quiz.id) } : d; }); say('اتحذف الكويز ودرجاته'); }}>حذف الكويز</button>
      </div>
    </article>;
  })}</>;
}

/* ---------------- Student ---------------- */
function Student({ db, setDb, me, say }: { db: DB; setDb: any; me: User; say: (m: string) => void }) {
  const mySubjects = db.subjects.filter(s => me.subjectIds.includes(s.id));
  const [tab, setTab] = useState('subjects');
  const [subjectId, setSubjectId] = useState(mySubjects[0]?.id || '');
  const [taking, setTaking] = useState<string | null>(null);
  const subject = mySubjects.find(s => s.id === subjectId) || mySubjects[0];
  const myAttempts = db.attempts.filter(a => a.studentId === me.id);
  return <main className="wrap dash">
    <h2>أهلًا {me.name}</h2><div className="rule" />
    <p className="muted">{me.program}</p>
    {mySubjects.length === 0
      ? <p className="empty">لسه ما اتسجلتش في مواد — تواصل مع مسؤول النظام.</p>
      : <>
        <div className="statRow">
          <Stat n={mySubjects.length} l="مادة مسجلة" />
          <Stat n={db.lectures.filter(l => me.subjectIds.includes(l.subjectId)).length} l="محاضرة متاحة" />
          <Stat n={myAttempts.length} l="كويز حلّيته" />
          <Stat n={myAttempts.length ? Math.round(myAttempts.reduce((a, x) => a + x.score / x.total, 0) / myAttempts.length * 100) + '%' : '—'} l="متوسط درجاتي" />
        </div>
        <Tabs tab={tab} setTab={setTab} tabs={[['subjects', 'موادي ومحاضراتي'], ['quizzes', 'الكويزات'], ['grades', 'درجاتي']]} />
        {tab === 'subjects' && <>
          <div className="subjectChips">{mySubjects.map(s =>
            <button key={s.id} className={subject?.id === s.id ? 'on' : ''} onClick={() => setSubjectId(s.id)}>{s.name}</button>)}</div>
          {subject && <LectureList db={db} me={me} subjectId={subject.id} />}
        </>}
        {tab === 'quizzes' && (taking
          ? <TakeQuiz db={db} setDb={setDb} me={me} quizId={taking} say={say} done={() => { setTaking(null); setTab('grades'); }} />
          : <div className="grid2">{db.quizzes.filter(q => me.subjectIds.includes(q.subjectId)).map(quiz => {
            const done = myAttempts.find(a => a.quizId === quiz.id);
            const subj = db.subjects.find(s => s.id === quiz.subjectId);
            return <article className="item" key={quiz.id}>
              <span className="tag">{subj?.name}</span><h3>{quiz.title}</h3>
              <p className="muted">{quiz.questions.length} سؤال · {quiz.questions.reduce((a, q) => a + q.points, 0)} درجة{quiz.due ? ` · آخر موعد ${quiz.due}` : ''}</p>
              {done
                ? <p className="ok">✅ حلّيته — درجتك {done.score} / {done.total}</p>
                : <button className="btn small" onClick={() => setTaking(quiz.id)}>ابدأ الكويز</button>}
            </article>;
          })}</div>)}
        {tab === 'grades' && (myAttempts.length
          ? <div className="tableWrap"><table><thead><tr><th>الكويز</th><th>المادة</th><th>الدرجة</th><th>النسبة</th><th>التاريخ</th></tr></thead>
            <tbody>{myAttempts.map(a => { const quiz = db.quizzes.find(q => q.id === a.quizId); return <tr key={a.id}>
              <td>{quiz?.title}</td><td>{db.subjects.find(s => s.id === quiz?.subjectId)?.name}</td>
              <td><b>{a.score}</b> / {a.total}</td><td>{Math.round(a.score / a.total * 100)}%</td><td>{a.at}</td></tr>; })}</tbody></table></div>
          : <p className="empty">لسه ما حلّيتش كويزات.</p>)}
      </>}
  </main>;
}

function TakeQuiz({ db, setDb, me, quizId, say, done }: any) {
  const currentStudent = db.users.find((u: User) => u.id === me.id);
  const quiz = db.quizzes.find((q: Quiz) => q.id === quizId);
  const [answers, setAnswers] = useState<number[]>(() => quiz ? quiz.questions.map(() => -1) : []);
  if (!quiz || currentStudent?.role !== 'student' || !currentStudent.subjectIds.includes(quiz.subjectId)) return <p className="empty">الكويز غير متاح لحسابك.</p>;
  if (db.attempts.some((a: Attempt) => a.quizId === quiz.id && a.studentId === me.id)) return <p className="empty">سبق أن سلّمت هذا الكويز، ولا يمكن حله مرة أخرى.</p>;
  if (quiz.due && quiz.due < new Date().toISOString().slice(0, 10)) return <p className="empty">انتهى موعد تسليم هذا الكويز.</p>;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (answers.some(a => a < 0)) { say('جاوب على كل الأسئلة الأول'); return; }
    const total = quiz.questions.reduce((a: number, q: Question) => a + q.points, 0);
    const score = quiz.questions.reduce((a: number, q: Question, i: number) => a + (answers[i] === q.correct ? q.points : 0), 0);
    let accepted = false;
    setDb((d: DB) => {
      const student = d.users.find(u => u.id === me.id);
      const freshQuiz = d.quizzes.find(q => q.id === quiz.id);
      if (student?.role !== 'student' || !freshQuiz || !student.subjectIds.includes(freshQuiz.subjectId)
        || d.attempts.some(a => a.quizId === freshQuiz.id && a.studentId === me.id)
        || (freshQuiz.due && freshQuiz.due < new Date().toISOString().slice(0, 10))
        || answers.length !== freshQuiz.questions.length || answers.some(a => !Number.isInteger(a) || a < 0 || a > 3)) return d;
      accepted = true;
      const freshTotal = freshQuiz.questions.reduce((a: number, q: Question) => a + q.points, 0);
      const freshScore = freshQuiz.questions.reduce((a: number, q: Question, i: number) => a + (answers[i] === q.correct ? q.points : 0), 0);
      return { ...d, attempts: [...d.attempts, { id: uid(), quizId: freshQuiz.id, studentId: me.id, answers, score: freshScore, total: freshTotal, at: new Date().toISOString().slice(0, 10) }] };
    });
    if (!accepted) { say('تعذر تسليم الكويز؛ ربما سبق تسليمه أو انتهى موعده'); return; }
    say(`اتسلم الكويز — درجتك ${score} / ${total}`); done();
  };
  return <form className="formCard" onSubmit={submit}><h3>{quiz.title}</h3>
    {quiz.questions.map((q: Question, i: number) => <fieldset className="qBox" key={i}>
      <legend>سؤال {i + 1} · {q.points} درجة</legend><p><b>{q.text}</b></p>
      {q.options.map((o, j) => <label key={j} className="check block">
        <input type="radio" name={`q${i}`} checked={answers[i] === j}
          onChange={() => setAnswers(a => a.map((x, k) => k === i ? j : x))} /> {o}</label>)}
    </fieldset>)}
    <button className="btn">تسليم الكويز</button></form>;
}
