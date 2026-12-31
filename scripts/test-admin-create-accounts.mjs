// اختبارات منطق إنشاء الحسابات وحارس migration-full-control.
// تشغيل: node scripts/test-admin-create-accounts.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseAccountsPayload, validateAccountInput } from '../supabase/functions/_shared/account-input.ts';

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log('✓', name); };

const programId = '11111111-1111-4111-8111-111111111111';
const cohortId = '22222222-2222-4222-8222-222222222222';
const subjectId = '33333333-3333-4333-8333-333333333333';

check('طالب سليم يتنظف ويتطبع بريده', () => {
  const r = validateAccountInput({
    row: 2, name: '  طالب مثال ', email: ' Student@Example.COM ',
    password: 'password-123', role: 'student', programId, cohortId,
    subjectIds: [subjectId, subjectId],
  });
  assert.ok('account' in r);
  assert.equal(r.account.name, 'طالب مثال');
  assert.equal(r.account.email, 'student@example.com');
  assert.deepEqual(r.account.subjectIds, [subjectId]);
});

check('دكتور بلا برنامج/فرقة مقبول ولا يحمل برنامجًا', () => {
  const r = validateAccountInput({
    name: 'دكتور مثال', email: 'doctor@example.com', password: 'password-123',
    role: 'doctor', programId, cohortId, subjectIds: [subjectId],
  });
  assert.ok('account' in r);
  assert.equal(r.account.programId, undefined);
  assert.equal(r.account.cohortId, undefined);
});

check('طالب بلا فرقة صالحة مرفوض', () => {
  const r = validateAccountInput({
    name: 'طالب', email: 's@example.com', password: 'password-123',
    role: 'student', programId, cohortId: 'not-a-uuid',
  });
  assert.ok('error' in r);
});

check('بريد وكلمة سر ودور ومادة غير صالحة مرفوضة', () => {
  for (const bad of [
    { name: 'x', email: 'bad', password: 'password-123', role: 'doctor' },
    { name: 'x', email: 'x@example.com', password: 'short', role: 'doctor' },
    { name: 'x', email: 'x@example.com', password: 'password-123', role: 'admin' },
    { name: 'x', email: 'x@example.com', password: 'password-123', role: 'doctor', subjectIds: ['nope'] },
    { name: '', email: 'x@example.com', password: 'password-123', role: 'doctor' },
  ]) assert.ok('error' in validateAccountInput(bad), JSON.stringify(bad));
});

check('حمولة فارغة أو أكبر من الحد مرفوضة', () => {
  assert.ok('error' in parseAccountsPayload({}));
  assert.ok('error' in parseAccountsPayload({ accounts: [] }));
  assert.ok('error' in parseAccountsPayload({ accounts: Array(101).fill({}) }));
  assert.ok('accounts' in parseAccountsPayload({ accounts: [{}] }));
});

check('حارس migration-full-control قبل begin وبيكشف مرحلة الأمان', () => {
  const sql = readFileSync(new URL('../supabase/migration-full-control.sql', import.meta.url), 'utf8');
  const guardAt = sql.indexOf("to_regprocedure('public.admin_delete_user(uuid)')");
  const beginAt = sql.indexOf('\nbegin;');
  assert.ok(guardAt > -1 && beginAt > guardAt, 'الحارس لازم يكون قبل begin');
  assert.match(sql, /to_regclass\('public\.app_meta'\)/);
  assert.match(sql, /ممنوع إعادة تشغيل migration-full-control\.sql/);
  assert.match(sql, /قبول بعد إعادة النظر/);
  assert.match(sql, /migration-security-fixes\.sql.*بعده/s);
});

check('Edge Function تتحقق من مسؤول معتمد ولا تعيد كلمات السر', () => {
  const fn = readFileSync(new URL('../supabase/functions/admin-create-accounts/index.ts', import.meta.url), 'utf8');
  assert.match(fn, /auth\.getUser\(\)/);
  assert.match(fn, /profile\.role !== 'admin' \|\| profile\.status !== 'approved'/);
  assert.match(fn, /auth\.admin\.createUser/);
  assert.match(fn, /email_confirm: true/);
  assert.match(fn, /SUPABASE_SERVICE_ROLE_KEY/);
  assert.doesNotMatch(fn, /password:\s*account\.password[^\n]*\n[^\n]*results\.push/);
  assert.doesNotMatch(fn, /json\(\{ results:.*password/);
});

check('لا مسار احتياطي signUp: فشل الدالة رسالته انشر الدالة أو اتأكد من الاتصال', () => {
  const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
  const client = readFileSync(new URL('../supabaseClient.ts', import.meta.url), 'utf8');
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  assert.match(app, /functions\.invoke\('admin-create-accounts'/);
  assert.match(app, /انشر الدالة أو اتأكد من الاتصال/);
  assert.doesNotMatch(app, /createAccountLegacy|createSignupClient|notDeployed/);
  assert.doesNotMatch(client, /createSignupClient/);
  assert.doesNotMatch(readme, /بتسقط للطريقة القديمة|حدود الـfallback/);
  assert.match(readme, /لا يوجد مسار احتياطي/);
});

check('الفشل غير المؤكد يحتفظ بكلمة السر المتولدة في التقرير مع راجع الحساب', () => {
  const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
  assert.match(app, /uncertain: true/);
  assert.match(app, /uncertain\.push\(\{ \.\.\.r, note:/);
  assert.match(app, /\.\.\.uncertain\.map\(r => \[r\.name, r\.email,[^\n]*r\.generated \? r\.password/);
  assert.match(app, /غير مؤكد — راجع الحساب/);
});

check('سطر التوقيع في فوتر واحد لكل الصفحات ورابط LinkedIn في تاب جديد', () => {
  const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
  assert.equal((app.match(/<SiteFooter \/>/g) || []).length, 2);
  assert.equal((app.match(/creditLine/g) || []).length, 1);
  assert.match(app, /Created by <a href="https:\/\/www\.linkedin\.com\/in\/abdelrahman-%D9%90mustafa\/" target="_blank" rel="noreferrer">Abdelrahman<\/a>/);
});


check('بريد واسم أطول من الحد يُرفضان لا يُقصّان', () => {
  const longEmail = 'a'.repeat(250) + '@example.com';
  assert.ok('error' in validateAccountInput({
    name: 'طالب', email: longEmail, password: 'password-123', role: 'doctor',
  }));
  assert.ok('error' in validateAccountInput({
    name: 'ا'.repeat(101), email: 'x@example.com', password: 'password-123', role: 'doctor',
  }));
});

check('subjectIds غير مصفوفة مرفوضة وتكرار UUID بحالة أحرف يتوحّد', () => {
  assert.ok('error' in validateAccountInput({
    name: 'دكتور', email: 'd@example.com', password: 'password-123',
    role: 'doctor', subjectIds: subjectId,
  }));
  const r = validateAccountInput({
    name: 'دكتور', email: 'd@example.com', password: 'password-123',
    role: 'doctor', subjectIds: [subjectId.toUpperCase(), subjectId],
  });
  assert.ok('account' in r);
  assert.deepEqual(r.account.subjectIds, [subjectId]);
});

check('migration-audit2: كسر تكرار RLS وتجميد كويز وبريد الدكتور وحراس downgrade', () => {
  const audit2 = readFileSync(new URL('../supabase/migration-audit2-fixes.sql', import.meta.url), 'utf8');
  const schema = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
  const faculties = readFileSync(new URL('../supabase/migration-faculties.sql', import.meta.url), 'utf8');
  for (const sql of [audit2, schema]) {
    assert.match(sql, /has_my_attempt\(id\)/);
    assert.doesNotMatch(sql, /exists \(\s*select 1 from public\.quiz_attempts a\s*where a\.quiz_id = quizzes\.id/);
    assert.match(sql, /visible_profiles_no_email/);
    assert.match(sql, /update_quiz/);
    assert.match(sql, /audit2_fixes_applied/);
  }
  assert.match(faculties, /حارس downgrade/);
  assert.match(faculties, /audit_fixes_applied/);
  const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(app, /\['الطالب', 'البريد', 'الدرجة'/);
  assert.match(app, /visible_profiles_no_email/);
});

console.log(`\n${passed}/${passed} اختبار ناجح`);
