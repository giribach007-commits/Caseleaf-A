import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  Bookmark,
  BookOpen,
  Briefcase,
  FileText,
  Globe,
  History,
  LogOut,
  Menu,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightOpen,
  Plus,
  Settings,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  ActiveNav,
  CaseRecord,
  ChatMessage,
  ChatThread,
  DocumentRecord,
  IngestionJob,
  LanguagePref,
  PublicConfig,
  UserProfile,
  UserSettings,
  VerifiedCitation,
} from '../shared/types';
import { AuthScreen } from './components/AuthScreen';
import { BrandMark } from './components/BrandMark';
import { CasesView } from './components/CasesView';
import { ChatView } from './components/ChatView';
import { HistoryView, SavedAnswersView } from './components/HistoryAndSavedViews';
import { KnowledgeBaseView } from './components/KnowledgeBaseView';
import { ReportsView } from './components/ReportsView';
import { SettingsView } from './components/SettingsView';
import { SourceViewer, type SourceViewerTarget } from './components/SourceViewer';
import { WebsiteSourcesView } from './components/WebsiteSourcesView';
import { apiFetch, ApiError } from './lib/api';

const NAV_ITEMS: Array<{ id: ActiveNav; label: string; icon: typeof MessageSquare }> = [
  { id: 'research', label: 'Research', icon: MessageSquare },
  { id: 'history', label: 'History', icon: History },
  { id: 'saved', label: 'Saved answers', icon: Bookmark },
  { id: 'knowledge', label: 'Knowledge base', icon: BookOpen },
  { id: 'cases', label: 'Cases', icon: Briefcase },
  { id: 'websites', label: 'Website sources', icon: Globe },
  { id: 'reports', label: 'Reports', icon: FileText },
  { id: 'settings', label: 'Settings', icon: Settings },
];

const DEFAULT_SETTINGS: UserSettings = {
  userId: '',
  chatModel: 'gemini-helium',
  visionModel: 'gemini-helium',
  thinkingLevel: 'medium',
  defaultLanguage: 'auto',
  includeContrary: true,
  enableVisionOcr: true,
  maxPassages: 10,
  updatedAt: '',
};

export default function App() {
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [bootError, setBootError] = useState('');
  const [supabase, setSupabase] = useState<SupabaseClient | null>(null);
  const [recoveryMode, setRecoveryMode] = useState(false);

  // Auth token held in React memory for preview mode; Supabase manages its own persistent session in live mode.
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [settings, setSettings] = useState<UserSettings>(DEFAULT_SETTINGS);

  // Layout
  const [activeNav, setActiveNav] = useState<ActiveNav>('research');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [viewerTarget, setViewerTarget] = useState<SourceViewerTarget | null>(null);

  // Workspace state
  const [cases, setCases] = useState<CaseRecord[]>([]);
  const [activeCaseId, setActiveCaseId] = useState<string | null>(null);
  const [documents, setDocuments] = useState<DocumentRecord[]>([]);
  const [jobs, setJobs] = useState<IngestionJob[]>([]);
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [activeThread, setActiveThread] = useState<ChatThread | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const [searchMode, setSearchMode] = useState<'gemini' | 'local_search'>('gemini');
  const [language, setLanguage] = useState<LanguagePref>('auto');

  // 1. Load public config
  useEffect(() => {
    let active = true;
    fetch('/api/config')
      .then((r) => r.json())
      .then((cfg: PublicConfig) => {
        if (!active) return;
        setConfig(cfg);
        // Default to Gemini when configured; allow user to switch to Local search separately.
        setSearchMode('gemini');
        if (cfg.mode === 'live' && cfg.supabaseUrl && cfg.supabasePublishableKey) {
          const client = createClient(cfg.supabaseUrl, cfg.supabasePublishableKey, {
            auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
          });
          setSupabase(client);
        }
      })
      .catch(() => {
        if (active) setBootError('Unable to reach the Caseleaf AI server.');
      });
    return () => {
      active = false;
    };
  }, []);

  // 2. Listen to Supabase persistent session when in live mode
  useEffect(() => {
    if (!supabase) return;
    supabase.auth.getSession().then(({ data }) => {
      if (data.session?.user) {
        setToken(data.session.access_token);
        setUser({
          id: data.session.user.id,
          email: data.session.user.email ?? '',
          fullName: String(data.session.user.user_metadata?.full_name ?? data.session.user.email?.split('@')[0] ?? 'User'),
          roleLabel: String(data.session.user.user_metadata?.role_label ?? 'Advocate'),
          emailConfirmed: Boolean(data.session.user.email_confirmed_at),
        });
      }
    });
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') {
        setRecoveryMode(true);
      }
      if (session?.user) {
        setToken(session.access_token);
        setUser({
          id: session.user.id,
          email: session.user.email ?? '',
          fullName: String(session.user.user_metadata?.full_name ?? session.user.email?.split('@')[0] ?? 'User'),
          roleLabel: String(session.user.user_metadata?.role_label ?? 'Advocate'),
          emailConfirmed: Boolean(session.user.email_confirmed_at),
        });
      } else if (event === 'SIGNED_OUT') {
        setToken(null);
        setUser(null);
      }
    });
    return () => sub.subscription.unsubscribe();
  }, [supabase]);

  // 3. Load user profile, settings, and cases on sign-in
  const refreshCases = useCallback(async () => {
    if (!token) return;
    const res = await apiFetch<{ cases: CaseRecord[] }>('/api/cases', { token });
    setCases(res.cases);
    if (res.cases.length === 0) {
      // Seed fictional sample case for a smooth first-run experience
      const sample = await apiFetch<{ caseRecord: CaseRecord }>('/api/cases/sample', {
        method: 'POST',
        token,
      });
      setCases([sample.caseRecord]);
      setActiveCaseId(sample.caseRecord.id);
    } else if (!activeCaseId || !res.cases.some((c) => c.id === activeCaseId)) {
      setActiveCaseId(res.cases[0].id);
    }
  }, [token, activeCaseId]);

  useEffect(() => {
    if (!token) return;
    Promise.all([
      apiFetch<{ user: UserProfile }>('/api/auth/me', { token }),
      apiFetch<{ settings: UserSettings }>('/api/settings', { token }),
    ])
      .then(([me, st]) => {
        setUser(me.user);
        setSettings(st.settings);
        setLanguage(st.settings.defaultLanguage);
      })
      .catch(() => undefined);
    refreshCases().catch(() => undefined);
  }, [token]);

  // 4. Load documents & jobs for active case
  const refreshCaseData = useCallback(async () => {
    if (!token || !activeCaseId) return;
    const [dRes, jRes] = await Promise.all([
      apiFetch<{ documents: DocumentRecord[] }>(`/api/cases/${activeCaseId}/documents`, { token }),
      apiFetch<{ jobs: IngestionJob[] }>(`/api/cases/${activeCaseId}/jobs`, { token }),
    ]);
    setDocuments(dRes.documents);
    setJobs(jRes.jobs);
  }, [token, activeCaseId]);

  useEffect(() => {
    if (!token || !activeCaseId) return;
    setActiveThread(null);
    setMessages([]);
    setSelectedDocIds([]);
    setViewerTarget(null);
    refreshCaseData().catch(() => undefined);
  }, [token, activeCaseId]);

  // 5. Load suggested questions matching selected documents
  useEffect(() => {
    if (!token || !activeCaseId) return;
    apiFetch<{ suggestions: string[] }>(`/api/cases/${activeCaseId}/suggestions`, {
      method: 'POST',
      token,
      body: { selectedDocumentIds: selectedDocIds },
    })
      .then((res) => setSuggestions(res.suggestions))
      .catch(() => setSuggestions([]));
  }, [token, activeCaseId, selectedDocIds, documents.length]);

  const activeCase = useMemo(
    () => cases.find((c) => c.id === activeCaseId) ?? null,
    [cases, activeCaseId]
  );

  const handleSignOut = async () => {
    if (supabase) {
      await supabase.auth.signOut().catch(() => undefined);
    } else if (token) {
      await apiFetch('/api/auth/logout', { method: 'POST', token }).catch(() => undefined);
    }
    setToken(null);
    setUser(null);
    setCases([]);
    setActiveCaseId(null);
    setDocuments([]);
    setMessages([]);
    setActiveThread(null);
    setViewerTarget(null);
    setActiveNav('research');
  };

  const handleNewResearch = () => {
    setActiveThread(null);
    setMessages([]);
    setActiveNav('research');
    setMobileMenuOpen(false);
  };

  const handleOpenThread = async (thread: ChatThread) => {
    if (!token) return;
    if (thread.caseId !== activeCaseId) {
      setActiveCaseId(thread.caseId);
    }
    const res = await apiFetch<{ thread: ChatThread; messages: ChatMessage[] }>(
      `/api/threads/${thread.id}/messages`,
      { token }
    );
    setActiveThread(res.thread);
    setMessages(res.messages);
    setSelectedDocIds(res.thread.selectedDocumentIds ?? []);
    setActiveNav('research');
  };

  const handleSend = async (
    question: string,
    opts?: { mode?: 'gemini' | 'local_search'; editMessageId?: string }
  ) => {
    if (!token || !activeCase) return;
    const effectiveMode = opts?.mode ?? searchMode;
    setSending(true);
    try {
      const res = await apiFetch<{
        thread: ChatThread;
        userMessage: ChatMessage;
        assistantMessage: ChatMessage;
      }>('/api/chat/send', {
        method: 'POST',
        token,
        body: {
          caseId: activeCase.id,
          threadId: activeThread?.id,
          question,
          selectedDocumentIds: selectedDocIds,
          mode: effectiveMode,
          language,
          editMessageId: opts?.editMessageId,
        },
      });
      setActiveThread(res.thread);
      if (opts?.editMessageId) {
        const refreshed = await apiFetch<{ messages: ChatMessage[] }>(
          `/api/threads/${res.thread.id}/messages`,
          { token }
        );
        setMessages(refreshed.messages);
      } else {
        setMessages((prev) => [...prev, res.userMessage, res.assistantMessage]);
      }
    } catch (err) {
      if (err instanceof ApiError && err.data.assistantMessage) {
        const thread = err.data.thread as ChatThread | undefined;
        const userMsg = err.data.userMessage as ChatMessage | undefined;
        const assistantMsg = err.data.assistantMessage as ChatMessage;
        if (thread) setActiveThread(thread);
        if (opts?.editMessageId && thread) {
          const refreshed = await apiFetch<{ messages: ChatMessage[] }>(
            `/api/threads/${thread.id}/messages`,
            { token }
          );
          setMessages(refreshed.messages);
        } else {
          setMessages((prev) => [...prev, ...(userMsg ? [userMsg] : []), assistantMsg]);
        }
      } else {
        setMessages((prev) => [
          ...prev,
          {
            id: `err-${Date.now()}`,
            threadId: activeThread?.id ?? '',
            caseId: activeCase.id,
            userId: user?.id ?? '',
            role: 'assistant',
            content: err instanceof Error ? err.message : 'Request failed.',
            structured: null,
            citations: [],
            mode: 'error',
            modelUsed: null,
            language: 'en',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        ]);
      }
    } finally {
      setSending(false);
    }
  };

  const handleRetryMessage = async (assistantMessageId: string, mode?: 'gemini' | 'local_search') => {
    const idx = messages.findIndex((m) => m.id === assistantMessageId);
    if (idx <= 0) return;
    // Find preceding user message
    for (let i = idx - 1; i >= 0; i--) {
      if (messages[i].role === 'user') {
        await handleSend(messages[i].content, { mode, editMessageId: messages[i].id });
        return;
      }
    }
  };

  const handleDeleteMessage = async (messageId: string) => {
    if (!token) return;
    if (!messageId.startsWith('err-')) {
      await apiFetch(`/api/messages/${messageId}`, { method: 'DELETE', token }).catch(() => undefined);
    }
    setMessages((prev) => prev.filter((m) => m.id !== messageId));
  };

  const handleSaveAnswer = async (msg: ChatMessage) => {
    if (!token || !activeCase) return;
    const idx = messages.findIndex((m) => m.id === msg.id);
    const prevUser = idx > 0 ? messages.slice(0, idx).reverse().find((m) => m.role === 'user') : undefined;
    const question = prevUser?.content ?? '';
    const title = (question || msg.structured?.directAnswer || 'Saved research answer').slice(0, 96);
    await apiFetch('/api/saved-answers', {
      method: 'POST',
      token,
      body: {
        caseId: activeCase.id,
        threadId: activeThread?.id ?? null,
        messageId: msg.id,
        title,
        question,
        content: msg.content,
        structured: msg.structured,
        citations: msg.citations,
      },
    });
  };

  const handleOpenCitation = (citation: VerifiedCitation) => {
    setViewerTarget({
      documentId: citation.documentId,
      pageNumber: citation.pageNumber,
      citation,
    });
  };

  const handleOpenDocument = (documentId: string) => {
    setViewerTarget({ documentId, pageNumber: 1, citation: null });
  };

  if (bootError) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6 bg-[#FAFBF9]">
        <div className="max-w-md p-6 bg-white border border-[#DDE4DF] rounded-xl space-y-2 text-center">
          <h1 className="font-display text-xl text-[#122B21]">Caseleaf AI</h1>
          <p className="text-sm text-[#842029]">{bootError}</p>
        </div>
      </div>
    );
  }

  if (!config) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#FAFBF9] text-sm text-[#4E6058]">
        Loading Caseleaf AI…
      </div>
    );
  }

  if (!token || !user || recoveryMode) {
    return (
      <AuthScreen
        config={config}
        supabase={supabase}
        recoveryMode={recoveryMode}
        onAuthenticated={(tok, profile) => {
          setToken(tok);
          setUser(profile);
        }}
        onRecoveryComplete={() => setRecoveryMode(false)}
      />
    );
  }

  const currentNavLabel = NAV_ITEMS.find((n) => n.id === activeNav)?.label ?? 'Research';

  const sidebarContent = (
    <div className="flex flex-col h-full bg-[#122B21] text-[#F2F6F3] select-none">
      {/* Brand header */}
      <div className="px-4 h-14 border-b border-[#1E4234] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <BrandMark className="w-6 h-6 shrink-0" />
          {!sidebarCollapsed && (
            <span className="font-display text-lg tracking-tight text-white whitespace-nowrap truncate">
              Caseleaf AI
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => setSidebarCollapsed((v) => !v)}
          aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          className="hidden lg:inline-flex p-1.5 text-[#A9BEB4] hover:text-white hover:bg-[#1C3D30] rounded-md"
        >
          {sidebarCollapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
        </button>
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          aria-label="Close navigation"
          className="lg:hidden p-1.5 text-[#A9BEB4] hover:text-white rounded-md"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Case switcher */}
      {!sidebarCollapsed && (
        <div className="p-3 border-b border-[#1E4234] space-y-2">
          <label htmlFor="case-switcher" className="block text-[11px] text-[#A9BEB4] px-0.5">
            Active case
          </label>
          <select
            id="case-switcher"
            value={activeCaseId ?? ''}
            onChange={(e) => {
              setActiveCaseId(e.target.value);
              setMobileMenuOpen(false);
            }}
            className="w-full px-2.5 py-2 text-xs bg-[#0E221A] text-white border border-[#285342] rounded-lg truncate focus:border-[#C5A059]"
          >
            {cases.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={handleNewResearch}
            className="w-full inline-flex items-center justify-center gap-1.5 py-2 px-3 text-xs font-medium text-[#122B21] bg-[#E5D3A7] hover:bg-[#D9C28B] rounded-lg transition-colors whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" /> New research
          </button>
        </div>
      )}

      {sidebarCollapsed && (
        <div className="p-2.5 border-b border-[#1E4234] flex justify-center">
          <button
            type="button"
            onClick={handleNewResearch}
            title="New research"
            aria-label="New research"
            className="p-2 text-[#122B21] bg-[#E5D3A7] hover:bg-[#D9C28B] rounded-lg"
          >
            <Plus className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Navigation */}
      <nav aria-label="Workspace sections" className="flex-1 overflow-y-auto p-2.5 space-y-0.5">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeNav === item.id;
          return (
            <button
              key={item.id}
              type="button"
              title={sidebarCollapsed ? item.label : undefined}
              onClick={() => {
                setActiveNav(item.id);
                setMobileMenuOpen(false);
              }}
              className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-[13px] transition-colors whitespace-nowrap ${
                active
                  ? 'bg-[#1D4334] text-white font-medium'
                  : 'text-[#C6D5CE] hover:bg-[#18382B] hover:text-white'
              } ${sidebarCollapsed ? 'justify-center px-0' : ''}`}
            >
              <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#D8C088]' : 'text-[#9BB3A8]'}`} />
              {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
            </button>
          );
        })}
      </nav>

      {/* Account row */}
      <div className="p-3 border-t border-[#1E4234] flex items-center justify-between gap-2">
        {!sidebarCollapsed && (
          <div className="min-w-0">
            <p className="text-xs font-medium text-white truncate">{user.fullName}</p>
            <p className="text-[11px] text-[#9BB3A8] truncate">{user.roleLabel}</p>
          </div>
        )}
        <button
          type="button"
          onClick={handleSignOut}
          title="Sign out"
          aria-label="Sign out"
          className="p-1.5 text-[#A9BEB4] hover:text-white hover:bg-[#1C3D30] rounded-md shrink-0 mx-auto lg:mx-0"
        >
          <LogOut className="w-4 h-4" />
        </button>
      </div>
    </div>
  );

  return (
    <div className="h-screen flex overflow-hidden bg-[#FAFBF9]">
      {/* Desktop sidebar */}
      <aside
        className={`hidden lg:block shrink-0 h-full transition-[width] duration-150 ${
          sidebarCollapsed ? 'w-16' : 'w-[256px]'
        }`}
      >
        {sidebarContent}
      </aside>

      {/* Mobile drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-[270px] max-w-[85vw] h-full">{sidebarContent}</div>
          <button
            type="button"
            aria-label="Close overlay"
            onClick={() => setMobileMenuOpen(false)}
            className="flex-1 bg-black/40"
          />
        </div>
      )}

      {/* Center + Right pane */}
      <div className="flex-1 flex min-w-0 h-full">
        <div className="flex-1 flex flex-col min-w-0 h-full">
          {/* Top bar */}
          <header className="h-14 px-4 sm:px-6 bg-white border-b border-[#DDE4DF] flex items-center justify-between gap-4 shrink-0">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                aria-label="Open navigation"
                className="lg:hidden p-1.5 text-[#3C4D45] hover:bg-[#F2F6F3] rounded-md shrink-0"
              >
                <Menu className="w-4 h-4" />
              </button>
              <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-xs sm:text-sm min-w-0">
                <span className="text-[#5E7068] truncate max-w-[160px] sm:max-w-[280px]">
                  {activeCase?.title ?? 'Workspace'}
                </span>
                <span className="text-[#B4C0B9]" aria-hidden="true">/</span>
                <span className="font-medium text-[#122B21] whitespace-nowrap">{currentNavLabel}</span>
              </nav>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {!viewerTarget && documents.length > 0 && (
                <button
                  type="button"
                  onClick={() => handleOpenDocument(documents[0].id)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#122B21] bg-white border border-[#DDE4DF] hover:bg-[#F3F6F4] rounded-lg whitespace-nowrap shrink-0"
                >
                  <PanelRightOpen className="w-3.5 h-3.5 text-[#8F6D26]" />
                  <span>Source viewer</span>
                </button>
              )}
            </div>
          </header>

          {/* Main view */}
          <main className="flex-1 min-h-0 overflow-y-auto">
            {activeNav === 'research' && (
              <ChatView
                user={user}
                activeCase={activeCase}
                documents={documents}
                selectedDocIds={selectedDocIds}
                onChangeSelectedDocIds={setSelectedDocIds}
                messages={messages}
                suggestions={suggestions}
                sending={sending}
                geminiConfigured={config.geminiConfigured}
                searchMode={searchMode}
                onChangeSearchMode={setSearchMode}
                language={language}
                onChangeLanguage={setLanguage}
                onSend={handleSend}
                onRetryMessage={handleRetryMessage}
                onDeleteMessage={handleDeleteMessage}
                onSaveAnswer={handleSaveAnswer}
                onOpenCitation={handleOpenCitation}
                onOpenDocument={handleOpenDocument}
                onGoToKnowledge={() => setActiveNav('knowledge')}
              />
            )}

            {activeNav === 'history' && (
              <HistoryView
                token={token}
                activeCase={activeCase}
                cases={cases}
                onOpenThread={handleOpenThread}
                onNewResearch={handleNewResearch}
              />
            )}

            {activeNav === 'saved' && (
              <SavedAnswersView
                token={token}
                activeCase={activeCase}
                cases={cases}
                onOpenCitation={handleOpenCitation}
              />
            )}

            {activeNav === 'knowledge' && (
              <KnowledgeBaseView
                token={token}
                activeCase={activeCase}
                documents={documents}
                jobs={jobs}
                selectedDocIds={selectedDocIds}
                onChangeSelectedDocIds={setSelectedDocIds}
                onRefresh={refreshCaseData}
                onOpenDocument={handleOpenDocument}
              />
            )}

            {activeNav === 'cases' && (
              <CasesView
                token={token}
                cases={cases}
                activeCaseId={activeCaseId}
                onSelectCase={(id) => {
                  setActiveCaseId(id);
                  setActiveNav('research');
                }}
                onRefreshCases={refreshCases}
              />
            )}

            {activeNav === 'websites' && (
              <WebsiteSourcesView
                token={token}
                activeCase={activeCase}
                onOpenDocument={handleOpenDocument}
                onRefreshDocs={refreshCaseData}
              />
            )}

            {activeNav === 'reports' && (
              <ReportsView
                token={token}
                activeCase={activeCase}
                documents={documents}
                selectedDocIds={selectedDocIds}
                geminiConfigured={config.geminiConfigured}
                defaultLanguage={settings.defaultLanguage}
                onOpenCitation={handleOpenCitation}
              />
            )}

            {activeNav === 'settings' && (
              <SettingsView
                token={token}
                config={config}
                user={user}
                settings={settings}
                onUserUpdated={setUser}
                onSettingsUpdated={(s) => {
                  setSettings(s);
                  setLanguage(s.defaultLanguage);
                }}
              />
            )}
          </main>
        </div>

        {/* Right-hand source viewer */}
        {viewerTarget && (
          <SourceViewer
            token={token}
            target={viewerTarget}
            onClose={() => setViewerTarget(null)}
          />
        )}
      </div>
    </div>
  );
}
