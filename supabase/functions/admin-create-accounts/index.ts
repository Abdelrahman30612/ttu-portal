// TTU Portal — إنشاء حسابات المسؤول (يدوي/Excel) على السيرفر فقط.
//
// ليه Edge Function؟ إنشاء الحسابات من الواجهة بـauth.signUp بيقف لو
// CAPTCHA مفعّل في Supabase Auth (كل signUp بيحتاج توكن، والاستيراد
// مبيبعتش توكن لكل صف). هنا الإنشاء بـauth.admin.createUser وبمفتاح
// service_role اللي بيتحقن تلقائيًا في بيئة Edge Functions ولا يصل
// للمتصفح أبدًا. المستدعي لازم يكون مسؤولًا معتمدًا (JWT + فحص profile).
//
// النشر: supabase functions deploy admin-create-accounts
// (انظر README — قسم «نشر Edge Function»).

import { createClient } from 'jsr:@supabase/supabase-js@2';
import {
  parseAccountsPayload,
  validateAccountInput,
  type AccountInput,
  type AccountResult,
} from '../_shared/account-input.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

type ServiceClient = ReturnType<typeof createClient>;

async function createOne(
  service: ServiceClient,
  account: AccountInput,
  index: number,
): Promise<AccountResult> {
  const base = { index, row: account.row, email: account.email };
  const failed = (reason: string): AccountResult => ({ ...base, status: 'failed', reason });
  const partial = (userId: string, reason: string): AccountResult =>
    ({ ...base, status: 'partial', userId, reason });

  // تحقق البرنامج/الفرقة والمواد قبل إنشاء أي حساب دخول، عشان ما نسيبش
  // حسابات يتيمة بسبب اختيار غلط.
  if (account.role === 'student') {
    const { data: cohort, error } = await service
      .from('cohorts')
      .select('id, program_id')
      .eq('id', account.cohortId)
      .maybeSingle();
    if (error) return failed('تعذر التحقق من فرقة الطالب: ' + error.message);
    if (!cohort || cohort.program_id !== account.programId) {
      return failed('اختر برنامج الطالب وفرقة من فرق هذا البرنامج');
    }
  }
  if (account.subjectIds.length) {
    const { data: subjects, error } = await service
      .from('subjects')
      .select('id')
      .in('id', account.subjectIds);
    if (error) return failed('تعذر التحقق من المواد: ' + error.message);
    if (!subjects || subjects.length !== account.subjectIds.length) {
      return failed('فيه مادة أو أكتر من المواد المختارة غير موجودة');
    }
  }

  // email_confirm: الحساب اللي المسؤول أنشأه يدخل فورًا حتى لو Confirm
  // email شغال، وcreateUser على السيرفر لا يخضع لـCAPTCHA الخاص بـsignUp.
  const { data: created, error: createError } = await service.auth.admin.createUser({
    email: account.email,
    password: account.password,
    email_confirm: true,
    user_metadata: account.role === 'student'
      ? { name: account.name, program_id: account.programId, cohort_id: account.cohortId }
      : { name: account.name },
  });
  if (createError || !created?.user) {
    const message = createError?.message || 'تعذر إنشاء حساب الدخول';
    return failed(/already|exists|registered/i.test(message)
      ? 'الإيميل مسجل بالفعل في المنصة'
      : message);
  }
  const userId = created.user.id;
  try {
    return await finishCreatedAccount(service, account, base, userId);
  } catch (e) {
    // أي استثناء بعد إنشاء حساب الدخول = جزئي، عشان كلمة السر
    // المتولدة ما تضيعش في التقرير والحساب موجود فعلًا
    return partial(userId,
      'اتعمل حساب الدخول لكن حصل خطأ أثناء اعتماده/ربط مواده: ' +
      (e instanceof Error ? e.message : String(e)) +
      ' — راجع الحساب من لوحة المسؤول قبل إعادة المحاولة');
  }
}

async function finishCreatedAccount(
  service: ServiceClient,
  account: AccountInput,
  base: { index: number; row?: number; email: string },
  userId: string,
): Promise<AccountResult> {
  const partial = (id: string, reason: string): AccountResult =>
    ({ ...base, status: 'partial', userId: id, reason });

  // الـtrigger بينشئ profile طالب pending؛ نرقّيه ونعتمده ونصفّر اختيار
  // مواد التسجيل/الاستبعادات عشان مواد الحساب تبقى اللي ربطناها بس.
  // إعادة محاولة قصيرة لو الـprofile لسه ما ظهرش، والتحقق من عدد الصفوف.
  let updateError: string | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const { error, count } = await service
      .from('profiles')
      .update({
        name: account.name,
        email: account.email,
        role: account.role,
        status: 'approved',
        program_id: account.role === 'student' ? account.programId : null,
        cohort_id: account.role === 'student' ? account.cohortId : null,
        requested_subject_ids: [],
        excluded_subject_ids: [],
      }, { count: 'exact' })
      .eq('id', userId);
    updateError = error ? error.message : count ? null : 'تحديث الـprofile لم يؤثر على أي صف';
    if (!updateError) break;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  if (updateError) {
    return partial(userId,
      'اتعمل حساب الدخول لكن تعذر اعتماده: ' + updateError +
      ' — الحساب موجود بحالة pending، راجعه من طلبات التسجيل أو احذفه قبل إعادة المحاولة');
  }

  const { data: stored, error: verifyError } = await service
    .from('profiles')
    .select('role, status, program_id, cohort_id')
    .eq('id', userId)
    .maybeSingle();
  if (verifyError || !stored || stored.role !== account.role || stored.status !== 'approved'
    || (account.role === 'student'
      && (stored.program_id !== account.programId || stored.cohort_id !== account.cohortId))
    || (account.role === 'doctor' && (stored.program_id || stored.cohort_id))) {
    return partial(userId,
      'اتعمل الحساب لكن بياناته المخزنة لا تطابق الاختيار — راجع حسابه في جدول الحسابات قبل استخدامه');
  }

  if (account.subjectIds.length) {
    const table = account.role === 'doctor' ? 'doctor_subjects' : 'student_subjects';
    const key = account.role === 'doctor' ? 'doctor_id' : 'student_id';
    const { error: linkError } = await service
      .from(table)
      .upsert(
        account.subjectIds.map((subject_id) => ({ [key]: userId, subject_id })),
        { ignoreDuplicates: true },
      );
    if (linkError) {
      return partial(userId,
        'اتعمل الحساب واتعتمد، لكن تعذر ربط المواد: ' + linkError.message +
        ' — اربطها يدويًا من لوحة المسؤول');
    }
  }

  return { ...base, status: 'created', userId };
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'POST فقط' }, 405);

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return json({ error: 'إعدادات Edge Function ناقصة على السيرفر' }, 500);
  }

  // هوية المستدعي من JWT بتاعه، لا من أي حقل في جسم الطلب.
  const authHeader = req.headers.get('Authorization') || '';
  if (!/^Bearer\s+.+/i.test(authHeader)) {
    return json({ error: 'لازم تسجل دخولك كمسؤول الأول' }, 401);
  }
  const callerClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: caller, error: callerError } = await callerClient.auth.getUser();
  if (callerError || !caller?.user) {
    return json({ error: 'جلسة الدخول غير صالحة — سجل دخولك تاني' }, 401);
  }

  const service = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: profile, error: profileError } = await service
    .from('profiles')
    .select('role, status')
    .eq('id', caller.user.id)
    .maybeSingle();
  if (profileError) return json({ error: 'تعذر التحقق من صلاحياتك: ' + profileError.message }, 500);
  if (!profile || profile.role !== 'admin' || profile.status !== 'approved') {
    return json({ error: 'إنشاء الحسابات للمسؤول المعتمد فقط' }, 403);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json({ error: 'جسم الطلب لازم يكون JSON صالحًا' }, 400);
  }
  const parsed = parseAccountsPayload(body, 100);
  if ('error' in parsed) return json({ error: parsed.error }, 400);

  // تسلسلي عمدًا: نتيجة كل صف مستقلة (نجاح/جزئي/فشل) والتقرير يفضل
  // مفهومًا، وكلمات السر لا تُعاد في الرد — الواجهة عندها الصفوف أصلًا
  // وبتحط المتولدة منها في تقرير الاستيراد.
  const results: AccountResult[] = [];
  for (let i = 0; i < parsed.accounts.length; i++) {
    const validated = validateAccountInput(parsed.accounts[i]);
    if ('error' in validated) {
      const raw = parsed.accounts[i] as Record<string, unknown> | null;
      results.push({
        index: i,
        row: typeof raw?.row === 'number' ? raw.row : undefined,
        email: validated.email,
        status: 'failed',
        reason: validated.error,
      });
      continue;
    }
    try {
      results.push(await createOne(service, validated.account, i));
    } catch (e) {
      results.push({
        index: i,
        row: validated.account.row,
        email: validated.account.email,
        status: 'failed',
        reason: 'خطأ غير متوقع أثناء إنشاء الحساب: ' + (e instanceof Error ? e.message : String(e)),
      });
    }
  }

  return json({ results });
});
