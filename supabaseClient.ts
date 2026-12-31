import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const url = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim();
const anonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim();

/** هل إعدادات Supabase موجودة؟ لو لأ، الواجهة تعرض رسالة إعداد ناقص بدل ما تكسر. */
export const isSupabaseConfigured = Boolean(url && anonKey && /^https:\/\/.+\.supabase\.co\/?$/.test(url));

/**
 * العميل الرئيسي (جلسة المستخدم الحالي).
 * الـanon key آمن للنشر في الواجهة: الحماية الحقيقية هي RLS على السيرفر.
 * ممنوع وضع service_role key هنا أو في أي متغير VITE_ لأنه يصل للمتصفح.
 */
export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(url!, anonKey!, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    })
  : null;

/**
 * عميل ثانوي بلا جلسة محفوظة، للطريقة القديمة الاحتياطية بس لو Edge
 * Function إنشاء الحسابات (admin-create-accounts) غير منشورة: المسؤول
 * ينشئ حسابات الدكاترة/الطلاب عبر signUp دون أن تُستبدل جلسته هو، ثم
 * يحدّث الـprofile بالدور والحالة approved ويربط المواد بصلاحياته.
 *
 * حدود الـfallback: بيقف لو CAPTCHA مفعّل في Supabase Auth (signUp
 * بيحتاج توكن)، وله rate limits. الطريقة الأساسية هي Edge Function
 * على السيرفر بـservice_role هناك فقط (انظر README).
 */
export function createSignupClient(): SupabaseClient | null {
  if (!isSupabaseConfigured) return null;
  return createClient(url!, anonKey!, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
