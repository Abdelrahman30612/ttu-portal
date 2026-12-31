import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const url = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim();
const anonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim();

/** هل إعدادات Supabase موجودة؟ لو لأ، الواجهة تعرض رسالة إعداد ناقص بدل ما تكسر. */
export const isSupabaseConfigured = Boolean(url && anonKey && /^https:\/\/.+\.supabase\.co\/?$/.test(url));

/**
 * العميل الرئيسي (جلسة المستخدم الحالي).
 * الـanon key آمن للنشر في الواجهة: الحماية الحقيقية هي RLS على السيرفر.
 * ممنوع وضع service_role key هنا أو في أي متغير VITE_ لأنه يصل للمتصفح.
 *
 * إنشاء المسؤول للحسابات (يدوي/Excel) بيتم عبر Edge Function
 * admin-create-accounts على السيرفر فقط، ولا يوجد أي مسار احتياطي
 * signUp من الواجهة: لو فشلت الدالة تظهر رسالة «انشر الدالة أو
 * اتأكد من الاتصال» بدل محاولة بديلة ممكن تقف مع CAPTCHA أو تكرر حسابات.
 */
export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(url!, anonKey!, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    })
  : null;
