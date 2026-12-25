import { CheckCircle2, RefreshCw, ShieldCheck, XCircle } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import type { DiscoveredModel, LanguagePref, PublicConfig, UserProfile, UserSettings } from '../../shared/types';
import { apiFetch } from '../lib/api';

interface SettingsViewProps {
  token: string;
  config: PublicConfig;
  user: UserProfile;
  settings: UserSettings;
  onUserUpdated: (user: UserProfile) => void;
  onSettingsUpdated: (settings: UserSettings) => void;
}

export function SettingsView({
  token,
  config,
  user,
  settings,
  onUserUpdated,
  onSettingsUpdated,
}: SettingsViewProps) {
  const [fullName, setFullName] = useState(user.fullName);
  const [roleLabel, setRoleLabel] = useState(user.roleLabel);
  const [chatModel, setChatModel] = useState(settings.chatModel);
  const [visionModel, setVisionModel] = useState(settings.visionModel);
  const [thinkingLevel, setThinkingLevel] = useState(settings.thinkingLevel);
  const [defaultLanguage, setDefaultLanguage] = useState<LanguagePref>(settings.defaultLanguage);
  const [includeContrary, setIncludeContrary] = useState(settings.includeContrary);
  const [enableVisionOcr, setEnableVisionOcr] = useState(settings.enableVisionOcr);
  const [maxPassages, setMaxPassages] = useState(settings.maxPassages);

  const [models, setModels] = useState<DiscoveredModel[]>([]);
  const [modelNote, setModelNote] = useState('');
  const [discovering, setDiscovering] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState('');

  const discoverModels = async () => {
    setDiscovering(true);
    try {
      const res = await apiFetch<{ models: DiscoveredModel[]; note?: string }>(
        '/api/settings/gemini/models',
        { token }
      );
      setModels(res.models);
      setModelNote(res.note ?? '');
    } catch (err) {
      setModelNote(err instanceof Error ? err.message : 'Model discovery failed.');
    } finally {
      setDiscovering(false);
    }
  };

  useEffect(() => {
    discoverModels();
  }, [token]);

  const handleTestConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await fetch('/api/settings/gemini/test', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ model: chatModel }),
      });
      const data = await res.json().catch(() => ({ ok: false, message: 'Unexpected response.' }));
      setTestResult({ ok: Boolean(data.ok), message: String(data.message || data.error || 'Done.') });
    } catch {
      setTestResult({ ok: false, message: 'Network error while testing Gemini connection.' });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSavedNotice('');
    try {
      const [pRes, sRes] = await Promise.all([
        apiFetch<{ user: UserProfile }>('/api/profile', {
          method: 'PATCH',
          token,
          body: { fullName: fullName.trim(), roleLabel: roleLabel.trim() },
        }),
        apiFetch<{ settings: UserSettings }>('/api/settings', {
          method: 'PATCH',
          token,
          body: {
            chatModel,
            visionModel,
            thinkingLevel,
            defaultLanguage,
            includeContrary,
            enableVisionOcr,
            maxPassages: Number(maxPassages),
          },
        }),
      ]);
      onUserUpdated(pRes.user);
      onSettingsUpdated(sRes.settings);
      setSavedNotice('Settings saved.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-3xl mx-auto space-y-6">
      <div className="space-y-1">
        <h1 className="font-display text-2xl font-medium text-[#122B21]">Settings</h1>
        <p className="text-sm text-[#4E6058]">
          Manage your profile, Gemini model selection, connection testing, and retrieval preferences.
        </p>
      </div>

      {/* Environment readiness (no key inputs!) */}
      <section className="bg-white border border-[#DDE4DF] rounded-xl p-5 space-y-3 text-xs">
        <div className="flex items-center gap-2 text-sm font-medium text-[#122B21]">
          <ShieldCheck className="w-4 h-4 text-[#1B4332]" />
          <span>Server environment configuration</span>
        </div>
        <p className="text-[#4E6058] leading-relaxed">
          Keys are never entered or stored in the browser. Configure these exact four Vercel environment variables (first two public, last two server-only) as explained in <code className="font-mono">BEGINNER.md</code>:
        </p>
        <ol className="list-decimal pl-5 space-y-1 font-mono text-[11px] text-[#14221C]">
          <li>
            NEXT_PUBLIC_SUPABASE_URL <span className="font-sans text-[#5E7068]">— {config.supabaseConfigured ? 'Configured' : 'Not set (preview mode)'}</span>
          </li>
          <li>
            NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY <span className="font-sans text-[#5E7068]">— {config.supabaseConfigured ? 'Configured' : 'Not set'}</span>
          </li>
          <li>
            SUPABASE_SECRET_KEY <span className="font-sans text-[#5E7068]">— server-only ({config.supabaseConfigured ? 'set' : 'not set'})</span>
          </li>
          <li>
            GEMINI_API_KEY <span className="font-sans text-[#5E7068]">— server-only ({config.geminiConfigured ? 'set' : 'not set'})</span>
          </li>
        </ol>
      </section>

      <form onSubmit={handleSave} className="space-y-6">
        {/* Profile */}
        <section className="bg-white border border-[#DDE4DF] rounded-xl p-5 space-y-4">
          <h2 className="font-display text-lg font-medium text-[#122B21]">Account profile</h2>
          <div className="grid sm:grid-cols-2 gap-3 text-xs">
            <div className="space-y-1">
              <label className="font-medium text-[#14221C]">Full name</label>
              <input
                type="text"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-[#CED7D1] rounded-lg"
              />
            </div>
            <div className="space-y-1">
              <label className="font-medium text-[#14221C]">Role</label>
              <input
                type="text"
                value={roleLabel}
                onChange={(e) => setRoleLabel(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-[#CED7D1] rounded-lg"
              />
            </div>
          </div>
          <p className="text-xs text-[#5E7068]">
            Signed in as <span className="text-[#14221C]">{user.email}</span> · Workspace mode:{' '}
            {config.mode === 'live' ? 'Live (Supabase)' : 'Local preview'}
          </p>
        </section>

        {/* Gemini Model Discovery & Test */}
        <section className="bg-white border border-[#DDE4DF] rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-lg font-medium text-[#122B21]">Gemini models &amp; connection</h2>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={discovering}
                onClick={discoverModels}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#122B21] border border-[#CED7D1] hover:bg-[#F3F6F4] rounded-md"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${discovering ? 'animate-spin' : ''}`} />
                Discover models
              </button>
              <button
                type="button"
                disabled={testing}
                onClick={handleTestConnection}
                className="px-3 py-1.5 text-xs font-medium text-white bg-[#1B4332] hover:bg-[#143326] disabled:opacity-60 rounded-md"
              >
                {testing ? 'Testing…' : 'Test connection'}
              </button>
            </div>
          </div>

          {modelNote && <p className="text-xs text-[#5E7068]">{modelNote}</p>}

          {testResult && (
            <div
              role="status"
              className={`p-3 rounded-lg border text-xs flex items-start gap-2 ${
                testResult.ok
                  ? 'bg-[#EFF5F1] border-[#C6DBD0] text-[#14532D]'
                  : 'bg-[#FDF2F2] border-[#F1C9CC] text-[#842029]'
              }`}
            >
              {testResult.ok ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <span>{testResult.message}</span>
            </div>
          )}

          <div className="grid sm:grid-cols-2 gap-3 text-xs">
            <div className="space-y-1">
              <label className="font-medium text-[#14221C]">Primary chat &amp; analysis model</label>
              <select
                value={chatModel}
                onChange={(e) => setChatModel(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-[#CED7D1] rounded-lg bg-white"
              >
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName} ({m.id})
                  </option>
                ))}
                {!models.some((m) => m.id === chatModel) && (
                  <option value={chatModel}>{chatModel}</option>
                )}
              </select>
            </div>
            <div className="space-y-1">
              <label className="font-medium text-[#14221C]">Vision OCR model (unclear scans)</label>
              <select
                value={visionModel}
                onChange={(e) => setVisionModel(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-[#CED7D1] rounded-lg bg-white"
              >
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName} ({m.id})
                  </option>
                ))}
                {!models.some((m) => m.id === visionModel) && (
                  <option value={visionModel}>{visionModel}</option>
                )}
              </select>
            </div>
            <div className="space-y-1">
              <label className="font-medium text-[#14221C]">Reasoning depth</label>
              <select
                value={thinkingLevel}
                onChange={(e) => setThinkingLevel(e.target.value as 'low' | 'medium' | 'high')}
                className="w-full px-3 py-2 text-sm border border-[#CED7D1] rounded-lg bg-white"
              >
                <option value="low">Low (fastest)</option>
                <option value="medium">Medium (balanced)</option>
                <option value="high">High (deeper verification)</option>
              </select>
            </div>
            <div className="space-y-1">
              <label className="font-medium text-[#14221C]">Default response language</label>
              <select
                value={defaultLanguage}
                onChange={(e) => setDefaultLanguage(e.target.value as LanguagePref)}
                className="w-full px-3 py-2 text-sm border border-[#CED7D1] rounded-lg bg-white"
              >
                <option value="auto">Auto-match user message</option>
                <option value="en">English</option>
                <option value="hi">Hindi (हिन्दी)</option>
                <option value="hinglish">Hinglish</option>
              </select>
            </div>
          </div>
        </section>

        {/* Retrieval preferences */}
        <section className="bg-white border border-[#DDE4DF] rounded-xl p-5 space-y-3 text-xs">
          <h2 className="font-display text-lg font-medium text-[#122B21]">Retrieval &amp; scan safeguards</h2>
          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={includeContrary}
              onChange={(e) => setIncludeContrary(e.target.checked)}
              className="mt-0.5 accent-[#1B4332]"
            />
            <span>
              <span className="font-medium text-[#14221C] block">Check for contrary evidence</span>
              <span className="text-[#5E7068]">
                Run a secondary retrieval pass for provisos, exceptions, addenda, denials, and amendments.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={enableVisionOcr}
              onChange={(e) => setEnableVisionOcr(e.target.checked)}
              className="mt-0.5 accent-[#1B4332]"
            />
            <span>
              <span className="font-medium text-[#14221C] block">Use Gemini vision on unclear scanned pages</span>
              <span className="text-[#5E7068]">
                Only triggered when native PDF text quality is low or an image is uploaded, while keeping raw originals separate.
              </span>
            </span>
          </label>
          <div className="pt-1 flex items-center gap-3">
            <label className="font-medium text-[#14221C]">Max retrieved passages per turn</label>
            <input
              type="number"
              min={3}
              max={24}
              value={maxPassages}
              onChange={(e) => setMaxPassages(Number(e.target.value))}
              className="w-20 px-2.5 py-1.5 text-sm border border-[#CED7D1] rounded-md tabular-nums"
            />
          </div>
        </section>

        <div className="flex items-center justify-between gap-3">
          <span className="text-xs text-[#166534]">{savedNotice}</span>
          <button
            type="submit"
            disabled={saving}
            className="px-5 py-2.5 text-xs font-medium text-white bg-[#1B4332] hover:bg-[#143326] disabled:opacity-60 rounded-lg"
          >
            {saving ? 'Saving…' : 'Save settings'}
          </button>
        </div>
      </form>
    </div>
  );
}
