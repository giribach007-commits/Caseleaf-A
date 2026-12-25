import {
  AlertCircle,
  Bookmark,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  FileText,
  Pencil,
  RotateCcw,
  Search,
  Send,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type {
  CaseRecord,
  ChatMessage,
  DocumentRecord,
  LanguagePref,
  UserProfile,
  VerifiedCitation,
} from '../../shared/types';
import { categoryLabel } from '../lib/api';
import { StructuredAnswerView } from './StructuredAnswerView';

interface ChatViewProps {
  user: UserProfile;
  activeCase: CaseRecord | null;
  documents: DocumentRecord[];
  selectedDocIds: string[];
  onChangeSelectedDocIds: (ids: string[]) => void;
  messages: ChatMessage[];
  suggestions: string[];
  sending: boolean;
  geminiConfigured: boolean;
  searchMode: 'gemini' | 'local_search';
  onChangeSearchMode: (mode: 'gemini' | 'local_search') => void;
  language: LanguagePref;
  onChangeLanguage: (lang: LanguagePref) => void;
  onSend: (question: string, opts?: { mode?: 'gemini' | 'local_search'; editMessageId?: string }) => void;
  onRetryMessage: (assistantMessageId: string, mode?: 'gemini' | 'local_search') => void;
  onDeleteMessage: (messageId: string) => void;
  onSaveAnswer: (message: ChatMessage) => void;
  onOpenCitation: (citation: VerifiedCitation) => void;
  onOpenDocument: (documentId: string) => void;
  onGoToKnowledge: () => void;
}

export function ChatView({
  user,
  activeCase,
  documents,
  selectedDocIds,
  onChangeSelectedDocIds,
  messages,
  suggestions,
  sending,
  geminiConfigured,
  searchMode,
  onChangeSearchMode,
  language,
  onChangeLanguage,
  onSend,
  onRetryMessage,
  onDeleteMessage,
  onSaveAnswer,
  onOpenCitation,
  onOpenDocument,
  onGoToKnowledge,
}: ChatViewProps) {
  const [input, setInput] = useState('');
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const approvedReadyDocs = documents.filter(
    (d) => !d.isDeleted && d.approvalStatus === 'approved' && (d.status === 'ready' || d.status === 'needs_review')
  );
  const pendingWebCount = documents.filter(
    (d) => !d.isDeleted && d.sourceKind === 'web_snapshot' && d.approvalStatus === 'pending'
  ).length;

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, sending]);

  const handleSubmit = () => {
    const trimmed = input.trim();
    if (!trimmed || sending || !activeCase) return;
    setInput('');
    onSend(trimmed);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const toggleDoc = (id: string) => {
    if (selectedDocIds.includes(id)) {
      onChangeSelectedDocIds(selectedDocIds.filter((x) => x !== id));
    } else {
      onChangeSelectedDocIds([...selectedDocIds, id]);
    }
  };

  const copyMessage = async (msg: ChatMessage) => {
    const textParts: string[] = [];
    if (msg.structured) {
      textParts.push(msg.structured.directAnswer);
      for (const s of msg.structured.sections) {
        textParts.push(`\n${s.heading}`);
        if (s.paragraphs) textParts.push(...s.paragraphs);
        if (s.items) textParts.push(...s.items.map((i) => `- ${i}`));
        if (s.tableHeaders && s.tableRows) {
          textParts.push(s.tableHeaders.join(' | '));
          textParts.push(...s.tableRows.map((r) => r.join(' | ')));
        }
      }
      if (msg.citations.length > 0) {
        textParts.push('\nReferences:');
        for (const c of msg.citations) {
          textParts.push(`[${c.refNumber}] ${c.documentTitle} (v${c.versionNumber}, p.${c.pageNumber}): "${c.quote}"`);
        }
      }
    } else {
      textParts.push(msg.content);
    }
    try {
      await navigator.clipboard.writeText(textParts.join('\n'));
      setCopiedId(msg.id);
      setTimeout(() => setCopiedId((cur) => (cur === msg.id ? null : cur)), 1800);
    } catch {
      // Clipboard blocked in sandboxed iframe
    }
  };

  const firstName = user.fullName.split(' ')[0] || 'Counsel';
  const hour = new Date().getHours();
  const timeGreeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Selected sources strip */}
      <div className="px-4 sm:px-6 py-2.5 border-b border-[#EAEFEA] bg-white">
        <div className="max-w-3xl mx-auto flex flex-wrap items-center justify-between gap-2 text-xs">
          <button
            type="button"
            onClick={() => setSourcesOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 text-[#122B21] font-medium hover:text-[#1B4332]"
          >
            <FileText className="w-3.5 h-3.5 text-[#8F6D26]" />
            <span className="tabular-nums">
              {selectedDocIds.length === 0
                ? `All ${approvedReadyDocs.length} approved sources`
                : `${selectedDocIds.length} of ${approvedReadyDocs.length} sources selected`}
            </span>
            {sourcesOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>

          <div className="flex items-center gap-3 text-[#5E7068]">
            {pendingWebCount > 0 && (
              <span className="tabular-nums">{pendingWebCount} web snapshot pending approval</span>
            )}
            <button
              type="button"
              onClick={onGoToKnowledge}
              className="text-[#1B4332] hover:underline font-medium whitespace-nowrap"
            >
              Manage sources
            </button>
          </div>
        </div>

        {sourcesOpen && (
          <div className="max-w-3xl mx-auto mt-2.5 pt-2.5 border-t border-[#EAEFEA] space-y-2">
            <div className="flex items-center justify-between text-xs text-[#5E7068]">
              <span>Choose which approved documents ground answers in this chat.</span>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => onChangeSelectedDocIds(approvedReadyDocs.map((d) => d.id))}
                  className="text-[#1B4332] hover:underline"
                >
                  Select all
                </button>
                <button
                  type="button"
                  onClick={() => onChangeSelectedDocIds([])}
                  className="text-[#4E6058] hover:underline"
                >
                  Clear filter
                </button>
              </div>
            </div>
            {approvedReadyDocs.length === 0 ? (
              <p className="text-xs text-[#5E7068] py-1">
                No indexed documents yet. Upload files in the Knowledge base.
              </p>
            ) : (
              <div className="grid sm:grid-cols-2 gap-1.5 max-h-48 overflow-y-auto pr-1">
                {approvedReadyDocs.map((doc) => {
                  const checked = selectedDocIds.length === 0 ? true : selectedDocIds.includes(doc.id);
                  return (
                    <label
                      key={doc.id}
                      className="flex items-start gap-2 p-2 rounded-md hover:bg-[#F3F6F4] cursor-pointer text-xs"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {
                          if (selectedDocIds.length === 0) {
                            onChangeSelectedDocIds(approvedReadyDocs.filter((d) => d.id !== doc.id).map((d) => d.id));
                          } else {
                            toggleDoc(doc.id);
                          }
                        }}
                        className="mt-0.5 accent-[#1B4332]"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block text-[#14221C] font-medium truncate">{doc.title}</span>
                        <span className="block text-[11px] text-[#5E7068] tabular-nums">
                          {categoryLabel(doc.docCategory)} · {doc.pageCount}p
                          {doc.status === 'needs_review' ? ' · Needs review' : ''}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.preventDefault();
                          onOpenDocument(doc.id);
                        }}
                        className="text-[11px] text-[#1B4332] hover:underline shrink-0"
                      >
                        View
                      </button>
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Gemini unavailable notice */}
      {!geminiConfigured && searchMode === 'gemini' && (
        <div className="px-4 sm:px-6 py-2 bg-[#FBF7EC] border-b border-[#E5D4A9]">
          <div className="max-w-3xl mx-auto flex flex-wrap items-center justify-between gap-2 text-xs text-[#6B5016]">
            <span>
              Gemini is currently unavailable because <code className="font-mono">GEMINI_API_KEY</code> is not set on the server. Switch to Local search to inspect exact matching passages now.
            </span>
            <button
              type="button"
              onClick={() => onChangeSearchMode('local_search')}
              className="font-medium text-[#1B4332] hover:underline whitespace-nowrap"
            >
              Use Local search
            </button>
          </div>
        </div>
      )}

      {/* Message thread */}
      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-6">
        <div className="max-w-3xl mx-auto space-y-6">
          {messages.length === 0 ? (
            <div className="pt-6 sm:pt-12 pb-6 space-y-8">
              <div className="space-y-2.5">
                <p className="text-xs text-[#7B5D1F] font-medium">
                  {activeCase ? activeCase.jurisdiction : 'No case selected'}
                  {activeCase?.isSample ? ' · Fictional sample matter' : ''}
                </p>
                <h1 className="font-display text-2xl sm:text-3xl text-[#122B21] font-medium leading-tight">
                  {timeGreeting}, {firstName}.
                </h1>
                <p className="text-sm sm:text-[15px] text-[#4E6058] max-w-2xl leading-relaxed">
                  {activeCase
                    ? `Ask a question in English, Hindi, or Hinglish about ${activeCase.title}. Every claim is checked against your approved sources and linked back to the original page.`
                    : 'Select or create a case from the sidebar to begin researching.'}
                </p>
              </div>

              {suggestions.length > 0 && activeCase && (
                <div className="space-y-2.5">
                  <h2 className="text-xs font-semibold text-[#4E6058]">
                    Suggested for your selected sources
                  </h2>
                  <div className="grid sm:grid-cols-2 gap-2.5">
                    {suggestions.map((q, idx) => (
                      <button
                        key={idx}
                        type="button"
                        disabled={sending}
                        onClick={() => {
                          if (approvedReadyDocs.length === 0) {
                            onGoToKnowledge();
                          } else {
                            onSend(q);
                          }
                        }}
                        className="text-left p-3.5 bg-white hover:bg-[#F3F6F4] border border-[#DDE4DF] rounded-lg text-[13.5px] leading-snug text-[#1B2D25] transition-colors"
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            messages.map((msg) => (
              <article key={msg.id} className="group">
                {msg.role === 'user' ? (
                  <div className="flex flex-col items-end">
                    {editingId === msg.id ? (
                      <div className="w-full max-w-xl bg-white border border-[#1B4332] rounded-lg p-3 space-y-2">
                        <textarea
                          value={editingText}
                          onChange={(e) => setEditingText(e.target.value)}
                          rows={3}
                          className="w-full text-sm text-[#14221C] resize-y focus:outline-none"
                        />
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            className="px-3 py-1.5 text-xs text-[#4E6058] hover:text-[#14221C]"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const next = editingText.trim();
                              setEditingId(null);
                              if (next) onSend(next, { editMessageId: msg.id });
                            }}
                            className="px-3 py-1.5 text-xs font-medium text-white bg-[#1B4332] hover:bg-[#143326] rounded-md"
                          >
                            Save &amp; re-run
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="max-w-xl px-4 py-3 bg-[#1B4332] text-white rounded-xl text-[14.5px] leading-relaxed whitespace-pre-wrap">
                        {msg.content}
                      </div>
                    )}
                    <div className="mt-1.5 flex items-center gap-3 text-[11px] text-[#5E7068] opacity-80 group-hover:opacity-100">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(msg.id);
                          setEditingText(msg.content);
                        }}
                        className="inline-flex items-center gap-1 hover:text-[#14221C]"
                      >
                        <Pencil className="w-3 h-3" /> Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => copyMessage(msg)}
                        className="inline-flex items-center gap-1 hover:text-[#14221C]"
                      >
                        {copiedId === msg.id ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                        {copiedId === msg.id ? 'Copied' : 'Copy'}
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteMessage(msg.id)}
                        className="inline-flex items-center gap-1 hover:text-[#991B1B]"
                      >
                        <Trash2 className="w-3 h-3" /> Delete
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="bg-white border border-[#DDE4DF] rounded-xl p-4 sm:p-5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#5E7068]">
                      <span className="font-medium text-[#122B21]">
                        {msg.mode === 'error'
                          ? 'Gemini unavailable'
                          : msg.mode === 'local_search'
                            ? 'Local keyword search · Not generated by Gemini'
                            : `Caseleaf AI · ${msg.modelUsed ?? 'Gemini'} · Verified`}
                      </span>
                      <span className="tabular-nums">
                        {new Date(msg.createdAt).toLocaleTimeString('en-IN', {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>

                    {msg.mode === 'error' ? (
                      <div className="p-3.5 bg-[#FDF2F2] border border-[#F1C9CC] rounded-lg space-y-3 text-sm text-[#842029]">
                        <div className="flex items-start gap-2">
                          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                          <p>{msg.content}</p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={sending}
                            onClick={() => onRetryMessage(msg.id, 'local_search')}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#1B4332] hover:bg-[#143326] rounded-md"
                          >
                            <Search className="w-3.5 h-3.5" />
                            Run Local search instead
                          </button>
                          <button
                            type="button"
                            disabled={sending}
                            onClick={() => onRetryMessage(msg.id, 'gemini')}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#14221C] bg-white border border-[#CED7D1] hover:bg-[#F3F6F4] rounded-md"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            Retry Gemini
                          </button>
                        </div>
                      </div>
                    ) : msg.structured ? (
                      <StructuredAnswerView
                        structured={msg.structured}
                        citations={msg.citations}
                        onOpenCitation={onOpenCitation}
                      />
                    ) : (
                      <p className="text-sm text-[#1F312A] whitespace-pre-wrap">{msg.content}</p>
                    )}

                    {/* Follow-up suggestions */}
                    {msg.structured?.followUpSuggestions && msg.structured.followUpSuggestions.length > 0 && (
                      <div className="pt-2 flex flex-wrap gap-2">
                        {msg.structured.followUpSuggestions.map((s, i) => (
                          <button
                            key={i}
                            type="button"
                            disabled={sending}
                            onClick={() => onSend(s)}
                            className="text-xs text-[#1B4332] bg-[#F3F6F4] hover:bg-[#E5ECE8] border border-[#D4DFD8] px-3 py-1.5 rounded-md text-left"
                          >
                            {s}
                          </button>
                        ))}
                      </div>
                    )}

                    {/* Actions */}
                    <div className="pt-2 border-t border-[#F0F3F0] flex flex-wrap items-center gap-4 text-xs text-[#5E7068]">
                      <button
                        type="button"
                        onClick={() => copyMessage(msg)}
                        className="inline-flex items-center gap-1 hover:text-[#14221C]"
                      >
                        {copiedId === msg.id ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        {copiedId === msg.id ? 'Copied' : 'Copy'}
                      </button>
                      {msg.mode !== 'error' && (
                        <button
                          type="button"
                          onClick={() => {
                            onSaveAnswer(msg);
                            setSavedId(msg.id);
                            setTimeout(() => setSavedId((c) => (c === msg.id ? null : c)), 2000);
                          }}
                          className="inline-flex items-center gap-1 hover:text-[#14221C]"
                        >
                          {savedId === msg.id ? (
                            <Check className="w-3.5 h-3.5 text-[#166534]" />
                          ) : (
                            <Bookmark className="w-3.5 h-3.5" />
                          )}
                          {savedId === msg.id ? 'Saved' : 'Save'}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={sending}
                        onClick={() => onRetryMessage(msg.id, msg.mode === 'local_search' ? 'local_search' : 'gemini')}
                        className="inline-flex items-center gap-1 hover:text-[#14221C]"
                      >
                        <RotateCcw className="w-3.5 h-3.5" /> Retry
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteMessage(msg.id)}
                        className="inline-flex items-center gap-1 hover:text-[#991B1B]"
                      >
                        <Trash2 className="w-3.5 h-3.5" /> Delete
                      </button>
                    </div>
                  </div>
                )}
              </article>
            ))
          )}

          {sending && (
            <div className="bg-white border border-[#DDE4DF] rounded-xl p-5 text-sm text-[#4E6058]">
              {searchMode === 'gemini'
                ? 'Retrieving approved passages and verifying citations with Gemini…'
                : 'Searching matching passages across your selected sources…'}
            </div>
          )}
          <div ref={bottomRef} />
        </div>
      </div>

      {/* Bottom composer */}
      <div className="px-4 sm:px-6 py-3 bg-[#FAFBF9] border-t border-[#DDE4DF]">
        <div className="max-w-3xl mx-auto bg-white border border-[#CED7D1] focus-within:border-[#1B4332] rounded-xl p-2.5 space-y-2">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={!activeCase || sending}
            rows={2}
            placeholder={
              searchMode === 'local_search'
                ? 'Search exact keywords, clauses, dates, or amounts in your selected sources…'
                : 'Ask a legal research question in English, Hindi, or Hinglish…'
            }
            aria-label="Research question"
            className="w-full px-1.5 py-1 text-sm text-[#14221C] placeholder:text-[#74857D] resize-none focus:outline-none max-h-40"
          />
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[#F0F3F0]">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center p-0.5 bg-[#EEF2EF] rounded-md text-xs" role="group" aria-label="Search engine">
                <button
                  type="button"
                  onClick={() => onChangeSearchMode('gemini')}
                  className={`px-2.5 py-1 rounded font-medium transition-colors whitespace-nowrap ${
                    searchMode === 'gemini'
                      ? 'bg-white text-[#122B21] border border-[#DDE4DF]'
                      : 'text-[#4E6058] hover:text-[#122B21]'
                  }`}
                >
                  Gemini
                </button>
                <button
                  type="button"
                  onClick={() => onChangeSearchMode('local_search')}
                  className={`px-2.5 py-1 rounded font-medium transition-colors whitespace-nowrap ${
                    searchMode === 'local_search'
                      ? 'bg-white text-[#122B21] border border-[#DDE4DF]'
                      : 'text-[#4E6058] hover:text-[#122B21]'
                  }`}
                >
                  Local search
                </button>
              </div>

              <select
                aria-label="Response language"
                value={language}
                onChange={(e) => onChangeLanguage(e.target.value as LanguagePref)}
                className="text-xs text-[#3C4D45] bg-[#FAFBF9] border border-[#DDE4DF] rounded-md px-2 py-1"
              >
                <option value="auto">Language: Auto</option>
                <option value="en">English</option>
                <option value="hi">Hindi (हिन्दी)</option>
                <option value="hinglish">Hinglish</option>
              </select>
            </div>

            <button
              type="button"
              disabled={!input.trim() || sending || !activeCase}
              onClick={handleSubmit}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-medium text-white bg-[#1B4332] hover:bg-[#143326] disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
            >
              <span>{searchMode === 'local_search' ? 'Search' : 'Ask'}</span>
              <Send className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
