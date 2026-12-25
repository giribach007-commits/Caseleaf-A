import type { PublicConfig } from '../../shared/types.ts';

function cleanEnv(value: string | undefined): string {
  const trimmed = (value ?? '').trim();
  if (!trimmed || trimmed === 'MY_GEMINI_API_KEY' || trimmed === 'MY_APP_URL') {
    return '';
  }
  return trimmed;
}

export function getServerEnv() {
  const supabaseUrl = cleanEnv(process.env.NEXT_PUBLIC_SUPABASE_URL);
  const supabasePublishableKey = cleanEnv(process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY);
  const supabaseSecretKey = cleanEnv(process.env.SUPABASE_SECRET_KEY);
  const geminiApiKey = cleanEnv(process.env.GEMINI_API_KEY);

  return {
    supabaseUrl,
    supabasePublishableKey,
    supabaseSecretKey,
    geminiApiKey,
  };
}

export function isSupabaseConfigured(): boolean {
  const env = getServerEnv();
  return Boolean(env.supabaseUrl && env.supabasePublishableKey && env.supabaseSecretKey);
}

export function isGeminiConfigured(): boolean {
  return Boolean(getServerEnv().geminiApiKey);
}

export function getPublicConfig(): PublicConfig {
  const env = getServerEnv();
  const supabaseConfigured = Boolean(
    env.supabaseUrl && env.supabasePublishableKey && env.supabaseSecretKey
  );
  return {
    supabaseUrl: env.supabaseUrl,
    supabasePublishableKey: env.supabasePublishableKey,
    supabaseConfigured,
    geminiConfigured: Boolean(env.geminiApiKey),
    mode: supabaseConfigured ? 'live' : 'preview',
  };
}

export const STORAGE_BUCKET = 'caseleaf-documents';
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB
