// تحقق نقي من مدخلات إنشاء الحسابات، مشترك بين Edge Function والاختبارات.
// لا أسرار هنا: service_role لا يظهر إلا داخل Edge Function على السيرفر.

export type AccountRole = 'doctor' | 'student';

export type AccountInput = {
  row?: number;
  name: string;
  email: string;
  password: string;
  role: AccountRole;
  programId?: string;
  cohortId?: string;
  subjectIds: string[];
};

export type AccountResult = {
  index: number;
  row?: number;
  email: string;
  status: 'created' | 'partial' | 'failed';
  reason?: string;
  userId?: string;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// تنظيف بلا اقتطاع صامت: الطول الزائد يُرفض صراحة في التحقق تحت،
// ومحارف التحكم والاتجاه (bidi) ونصف الـsurrogate اليتيم تتشال.
const cleanText = (value: unknown): string =>
  typeof value === 'string'
    ? value
      .replace(/[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/g, ' ')
      .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
      .trim()
    : '';

export function validateAccountInput(
  raw: unknown,
): { account: AccountInput } | { error: string; email: string } {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const email = cleanText(input.email).toLowerCase();
  const fail = (error: string) => ({ error, email: email || '—' });

  const name = cleanText(input.name);
  if (!name) return fail('الاسم فاضي');
  if (name.length > 100) return fail('الاسم أطول من 100 حرف — اختصره بدل ما يتقصّ بصمت');
  if (email.length > 254) return fail('الإيميل أطول من 254 حرفًا — راجعه، مش هيتقصّ بصمت');
  if (!EMAIL_RE.test(email)) return fail('إيميل غير صالح');
  if (typeof input.password !== 'string' || input.password.length < 8 || input.password.length > 128) {
    return fail('كلمة السر لازم من 8 إلى 128 حرفًا');
  }
  if (input.role !== 'doctor' && input.role !== 'student') {
    return fail('الدور لازم يكون دكتور أو طالب');
  }

  const programId = typeof input.programId === 'string' ? input.programId.trim() : '';
  const cohortId = typeof input.cohortId === 'string' ? input.cohortId.trim() : '';
  if (input.role === 'student') {
    if (!UUID_RE.test(programId) || !UUID_RE.test(cohortId)) {
      return fail('اختر برنامج الطالب وفرقة من فرق هذا البرنامج');
    }
  } else if ((programId && !UUID_RE.test(programId)) || (cohortId && !UUID_RE.test(cohortId))) {
    return fail('معرّف البرنامج أو الفرقة غير صالح');
  }

  if (input.subjectIds !== undefined && !Array.isArray(input.subjectIds)) {
    return fail('المواد لازم تكون قائمة معرّفات');
  }
  const rawSubjectIds = Array.isArray(input.subjectIds) ? input.subjectIds : [];
  if (rawSubjectIds.length > 100) return fail('عدد المواد أكبر من الحد المسموح (100)');
  // تكرار نفس الـUUID بحالة أحرف مختلفة يتحسب مرة واحدة
  const subjectIds = [...new Set(rawSubjectIds.map((id) => String(id).trim().toLowerCase()))];
  if (subjectIds.some((id) => !UUID_RE.test(id))) return fail('فيه معرّف مادة غير صالح');

  const row = typeof input.row === 'number' && Number.isInteger(input.row) && input.row > 0
    ? input.row
    : undefined;

  return {
    account: {
      row,
      name,
      email,
      password: input.password,
      role: input.role,
      programId: input.role === 'student' ? programId : undefined,
      cohortId: input.role === 'student' ? cohortId : undefined,
      subjectIds,
    },
  };
}

export function parseAccountsPayload(
  raw: unknown,
  maxAccounts = 100,
): { accounts: unknown[] } | { error: string } {
  const payload = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (!Array.isArray(payload.accounts) || payload.accounts.length === 0) {
    return { error: 'ابعت حسابًا واحدًا على الأقل في accounts' };
  }
  if (payload.accounts.length > maxAccounts) {
    return { error: `الحد الأقصى ${maxAccounts} حساب في الطلب الواحد` };
  }
  return { accounts: payload.accounts };
}
