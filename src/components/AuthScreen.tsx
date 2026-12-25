import type { SupabaseClient } from '@supabase/supabase-js';
import { ArrowRight, Eye, EyeOff, Lock } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { PublicConfig, UserProfile } from '../../shared/types';
import { apiFetch, ApiError } from '../lib/api';
import { BrandMark } from './BrandMark';

interface AuthScreenProps {
  config: PublicConfig;
  supabase: SupabaseClient | null;
  recoveryMode: boolean;
  onAuthenticated: (token: string, user: UserProfile) => void;
  onRecoveryComplete: () => void;
}

type AuthTab = 'signin' | 'register' | 'reset';

export function AuthScreen({
  config,
  supabase,
  recoveryMode,
  onAuthenticated,
  onRecoveryComplete,
}: AuthScreenProps) {
  const [tab, setTab] = useState<AuthTab>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [roleLabel, setRoleLabel] = useState('Advocate');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [demoLoading, setDemoLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setLoading(true);

    try {
      if (config.mode === 'live' && supabase) {
        if (tab === 'signin') {
          const { data, error: authErr } = await supabase.auth.signInWithPassword({
            email: email.trim(),
            password,
          });
          if (authErr || !data.session || !data.user) {
            throw new Error(authErr?.message || 'Unable to sign in with those details.');
          }
          onAuthenticated(data.session.access_token, {
            id: data.user.id,
            email: data.user.email ?? email.trim(),
            fullName: String(data.user.user_metadata?.full_name ?? email.split('@')[0]),
            roleLabel: String(data.user.user_metadata?.role_label ?? 'Advocate'),
            emailConfirmed: Boolean(data.user.email_confirmed_at),
          });
          return;
        }

        if (tab === 'register') {
          // Omit emailRedirectTo so Supabase uses the configured Site URL in Authentication -> URL Configuration.
          const { data, error: authErr } = await supabase.auth.signUp({
            email: email.trim(),
            password,
            options: {
              data: { full_name: fullName.trim() || email.split('@')[0], role_label: roleLabel },
            },
          });
          if (authErr) throw new Error(authErr.message);
          if (data.session && data.user) {
            onAuthenticated(data.session.access_token, {
              id: data.user.id,
              email: data.user.email ?? email.trim(),
              fullName: fullName.trim() || email.split('@')[0],
              roleLabel,
              emailConfirmed: Boolean(data.user.email_confirmed_at),
            });
          } else {
            setNotice(
              'Account created. Check your inbox and open the confirmation link sent by Supabase before signing in.'
            );
            setTab('signin');
          }
          return;
        }

        // Password reset using configured Supabase Site URL
        const { error: resetErr } = await supabase.auth.resetPasswordForEmail(email.trim());
        if (resetErr) throw new Error(resetErr.message);
        setNotice(
          'If an account exists for that email, a password reset link has been sent using your Supabase Site URL.'
        );
        return;
      }

      // Preview mode (Supabase not configured yet)
      if (tab === 'reset') {
        setNotice(
          'Email password resets are sent automatically once Supabase is connected. In preview mode, create a fresh account or open a sample preview session.'
        );
        return;
      }
      if (tab === 'register') {
        const res = await apiFetch<{ accessToken: string; user: UserProfile }>('/api/auth/register', {
          method: 'POST',
          body: { email: email.trim(), password, fullName: fullName.trim(), roleLabel },
        });
        onAuthenticated(res.accessToken, res.user);
      } else {
        const res = await apiFetch<{ accessToken: string; user: UserProfile }>('/api/auth/login', {
          method: 'POST',
          body: { email: email.trim(), password },
        });
        onAuthenticated(res.accessToken, res.user);
      }
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setLoading(false);
    }
  };

  const handleUpdateRecoveredPassword = async (e: FormEvent) => {
    e.preventDefault();
    if (!supabase) return;
    setError('');
    setLoading(true);
    try {
      if (newPassword.length < 8) {
        throw new Error('New password must be at least 8 characters.');
      }
      const { error: updErr } = await supabase.auth.updateUser({ password: newPassword });
      if (updErr) throw new Error(updErr.message);
      setNotice('Password updated. You can now continue into your workspace.');
      onRecoveryComplete();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update password.');
    } finally {
      setLoading(false);
    }
  };

  const handleOpenPreview = async () => {
    setError('');
    setDemoLoading(true);
    try {
      const res = await apiFetch<{ accessToken: string; user: UserProfile }>('/api/auth/demo-session', {
        method: 'POST',
      });
      onAuthenticated(res.accessToken, res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start preview session.');
    } finally {
      setDemoLoading(false);
    }
  };

  return (
    <div className="min-h-screen grid lg:grid-cols-12 bg-[#FAFBF9]">
      {/* Left editorial chambers panel */}
      <aside className="lg:col-span-5 xl:col-span-6 bg-[#122B21] text-[#F3F6F4] p-8 sm:p-12 lg:p-16 flex flex-col justify-between relative overflow-hidden">
        <svg
          viewBox="0 0 640 820"
          fill="none"
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 w-full h-full opacity-20 object-cover"
        >
          <path d="M520 -40C380 120 320 320 360 560C385 700 470 790 560 860" stroke="#C5A059" strokeWidth="1" />
          <path d="M580 -20C430 160 390 360 440 600C470 740 540 820 630 890" stroke="#C5A059" strokeWidth="0.75" />
          <circle cx="510" cy="210" r="190" stroke="#C5A059" strokeWidth="0.7" />
          <circle cx="510" cy="210" r="120" stroke="#C5A059" strokeWidth="0.5" />
          <line x1="64" y1="0" x2="64" y2="820" stroke="#2D5745" strokeWidth="1" />
          <line x1="0" y1="680" x2="640" y2="680" stroke="#2D5745" strokeWidth="1" />
        </svg>

        <div className="relative flex items-center gap-3">
          <BrandMark className="w-7 h-7" />
          <span className="font-display text-xl tracking-tight text-white">Caseleaf AI</span>
        </div>

        <div className="relative my-12 max-w-lg space-y-6">
          <p className="text-sm text-[#D6C399] tracking-wide">
            Private legal research for Indian practice &amp; study
          </p>
          <h1 className="font-display text-3xl sm:text-4xl xl:text-[2.75rem] leading-[1.15] text-white font-medium">
            Read every brief carefully. Cite only what the record proves.
          </h1>
          <p className="text-sm sm:text-[15px] leading-relaxed text-[#CBD7D1]">
            Separate client matters, clean noisy scans without overwriting originals, surface
            contradictory clauses and dates, and inspect verified quotes straight on the source page.
          </p>

          <div className="pt-4 border-t border-[#24493A] space-y-3 text-sm text-[#D9E3DE]">
            <p>
              <span className="text-[#D6C399] font-medium">Verified citations</span>
              <span className="mx-2 text-[#5B7E6F]">·</span>
              Every claim checked against your approved passage version and highlighted on the original page.
            </p>
            <p>
              <span className="text-[#D6C399] font-medium">Cautious scan reading</span>
              <span className="mx-2 text-[#5B7E6F]">·</span>
              Missing prices and blurry figures are flagged for review rather than guessed.
            </p>
            <p>
              <span className="text-[#D6C399] font-medium">English, Hindi &amp; Hinglish</span>
              <span className="mx-2 text-[#5B7E6F]">·</span>
              Draft structured reviews, timelines, and student notes exported cleanly to PDF or DOCX.
            </p>
          </div>
        </div>

        <div className="relative text-xs text-[#9BB0A6] flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>India-focused workspace</span>
          <span aria-hidden="true">·</span>
          <span>Research assistance only — verify against originals</span>
        </div>
      </aside>

      {/* Right auth form panel */}
      <main className="lg:col-span-7 xl:col-span-6 flex items-center justify-center p-6 sm:p-12">
        <div className="w-full max-w-md space-y-6">
          <div className="space-y-1.5">
            <h2 className="font-display text-2xl sm:text-3xl text-[#14221C] font-medium">
              {recoveryMode
                ? 'Choose a new password'
                : tab === 'signin'
                  ? 'Sign in to your workspace'
                  : tab === 'register'
                    ? 'Create your account'
                    : 'Reset your password'}
            </h2>
            <p className="text-sm text-[#4E6058]">
              {config.mode === 'live'
                ? 'Protected by Supabase email authentication and private per-case access rules.'
                : 'Running in isolated local preview mode because Supabase keys are not connected yet.'}
            </p>
          </div>

          {!recoveryMode && (
            <div className="flex items-center gap-1 p-1 bg-[#EEF2EF] rounded-lg" role="tablist">
              {(
                [
                  { id: 'signin', label: 'Sign in' },
                  { id: 'register', label: 'Create account' },
                  { id: 'reset', label: 'Reset password' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === item.id}
                  onClick={() => {
                    setTab(item.id);
                    setError('');
                    setNotice('');
                  }}
                  className={`flex-1 px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    tab === item.id
                      ? 'bg-white text-[#14221C] border border-[#DDE4DF]'
                      : 'text-[#4E6058] hover:text-[#14221C]'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="p-3.5 text-sm text-[#842029] bg-[#FDF2F2] border border-[#F1C9CC] rounded-lg"
            >
              {error}
            </div>
          )}
          {notice && (
            <div
              role="status"
              className="p-3.5 text-sm text-[#1B4332] bg-[#EFF5F1] border border-[#C6DBD0] rounded-lg"
            >
              {notice}
            </div>
          )}

          {recoveryMode ? (
            <form onSubmit={handleUpdateRecoveredPassword} className="space-y-4">
              <div className="space-y-1.5">
                <label htmlFor="new-password" className="block text-sm font-medium text-[#14221C]">
                  New password
                </label>
                <input
                  id="new-password"
                  type="password"
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="At least 8 characters"
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-[#CED7D1] rounded-lg focus:border-[#1B4332]"
                />
              </div>
              <button
                type="submit"
                disabled={loading}
                className="w-full py-2.5 px-4 text-sm font-medium text-white bg-[#1B4332] hover:bg-[#143326] disabled:opacity-60 rounded-lg transition-colors"
              >
                {loading ? 'Updating…' : 'Update password'}
              </button>
            </form>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              {tab === 'register' && (
                <>
                  <div className="space-y-1.5">
                    <label htmlFor="full-name" className="block text-sm font-medium text-[#14221C]">
                      Full name
                    </label>
                    <input
                      id="full-name"
                      type="text"
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Adv. Meera Iyer"
                      className="w-full px-3.5 py-2.5 text-sm bg-white border border-[#CED7D1] rounded-lg focus:border-[#1B4332]"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="role-label" className="block text-sm font-medium text-[#14221C]">
                      Role
                    </label>
                    <select
                      id="role-label"
                      value={roleLabel}
                      onChange={(e) => setRoleLabel(e.target.value)}
                      className="w-full px-3.5 py-2.5 text-sm bg-white border border-[#CED7D1] rounded-lg focus:border-[#1B4332]"
                    >
                      <option value="Advocate">Advocate</option>
                      <option value="Law student">Law student</option>
                      <option value="In-house counsel">In-house counsel</option>
                      <option value="Judicial clerk / researcher">Judicial clerk / researcher</option>
                    </select>
                  </div>
                </>
              )}

              <div className="space-y-1.5">
                <label htmlFor="email" className="block text-sm font-medium text-[#14221C]">
                  Email address
                </label>
                <input
                  id="email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@chambers.in"
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-[#CED7D1] rounded-lg focus:border-[#1B4332]"
                />
              </div>

              {tab !== 'reset' && (
                <div className="space-y-1.5">
                  <label htmlFor="password" className="block text-sm font-medium text-[#14221C]">
                    Password
                  </label>
                  <div className="relative">
                    <input
                      id="password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={tab === 'register' ? 8 : 1}
                      autoComplete={tab === 'register' ? 'new-password' : 'current-password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={tab === 'register' ? 'Minimum 8 characters' : 'Enter your password'}
                      className="w-full px-3.5 py-2.5 pr-10 text-sm bg-white border border-[#CED7D1] rounded-lg focus:border-[#1B4332]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-[#51625A] hover:text-[#14221C]"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full py-2.5 px-4 text-sm font-medium text-white bg-[#1B4332] hover:bg-[#143326] disabled:opacity-60 rounded-lg transition-colors flex items-center justify-center gap-2"
              >
                <span>
                  {loading
                    ? 'Please wait…'
                    : tab === 'signin'
                      ? 'Sign in'
                      : tab === 'register'
                        ? 'Create account'
                        : 'Send reset link'}
                </span>
                {!loading && <ArrowRight className="w-4 h-4" />}
              </button>
            </form>
          )}

          {config.mode === 'preview' && !recoveryMode && (
            <div className="pt-5 border-t border-[#DDE4DF] space-y-3">
              <p className="text-xs text-[#4E6058] leading-relaxed">
                Want to inspect the workspace immediately? Start a private, temporary preview session
                preloaded with a fictional Indian commercial arbitration matter. Do not upload
                confidential client files until Supabase is connected.
              </p>
              <button
                type="button"
                onClick={handleOpenPreview}
                disabled={demoLoading}
                className="w-full py-2.5 px-4 text-sm font-medium text-[#1B4332] bg-[#FBF7EC] hover:bg-[#F5EBD2] border border-[#DFC994] disabled:opacity-60 rounded-lg transition-colors"
              >
                {demoLoading ? 'Preparing sample case…' : 'Open preview workspace'}
              </button>
            </div>
          )}

          <div className="flex items-center gap-2 text-xs text-[#5E7068]">
            <Lock className="w-3.5 h-3.5 shrink-0" />
            <span>
              API keys are managed strictly on the server via environment variables — never entered here.
            </span>
          </div>
        </div>
      </main>
    </div>
  );
}
