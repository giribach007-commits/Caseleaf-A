import { Check, Download, MessageSquare, Pencil, Search, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { CaseRecord, ChatThread, SavedAnswer, VerifiedCitation } from '../../shared/types';
import { apiFetch, downloadExportFile, formatDate } from '../lib/api';
import { StructuredAnswerView } from './StructuredAnswerView';

interface HistoryViewProps {
  token: string;
  activeCase: CaseRecord | null;
  cases: CaseRecord[];
  onOpenThread: (thread: ChatThread) => void;
  onNewResearch: () => void;
}

export function HistoryView({ token, activeCase, cases, onOpenThread, onNewResearch }: HistoryViewProps) {
  const [threads, setThreads] = useState<ChatThread[]>([]);
  const [search, setSearch] = useState('');
  const [scope, setScope] = useState<'case' | 'all'>('case');
  const [loading, setLoading] = useState(true);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');
  const [error, setError] = useState('');

  const caseNameMap = new Map(cases.map((c) => [c.id, c.title]));

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      if (scope === 'case' && activeCase) qs.set('caseId', activeCase.id);
      if (search.trim()) qs.set('q', search.trim());
      const res = await apiFetch<{ threads: ChatThread[] }>(`/api/threads?${qs.toString()}`, { token });
      setThreads(res.threads);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load history.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const t = setTimeout(load, 150);
    return () => clearTimeout(t);
  }, [search, scope, activeCase?.id, token]);

  const handleRename = async (id: string) => {
    if (!renameText.trim()) return;
    await apiFetch(`/api/threads/${id}`, { method: 'PATCH', token, body: { title: renameText.trim() } });
    setRenamingId(null);
    load();
  };

  const handleDelete = async (id: string) => {
    await apiFetch(`/api/threads/${id}`, { method: 'DELETE', token });
    setThreads((prev) => prev.filter((t) => t.id !== id));
  };

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-4xl mx-auto space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="font-display text-2xl font-medium text-[#122B21]">Research history</h1>
          <p className="text-sm text-[#4E6058]">
            Private to your account. Search titles and questions across past research sessions.
          </p>
        </div>
        <button
          type="button"
          onClick={onNewResearch}
          className="px-3.5 py-2 text-xs font-medium text-white bg-[#1B4332] hover:bg-[#143326] rounded-lg whitespace-nowrap"
        >
          New research
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-3.5 h-3.5 text-[#5E7068] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search conversations…"
            className="w-full pl-8 pr-3 py-2 text-xs bg-white border border-[#DDE4DF] rounded-lg"
          />
        </div>
        <div className="inline-flex p-0.5 bg-[#EEF2EF] rounded-md text-xs">
          <button
            type="button"
            onClick={() => setScope('case')}
            className={`px-3 py-1.5 rounded font-medium ${scope === 'case' ? 'bg-white text-[#122B21]' : 'text-[#4E6058]'}`}
          >
            Current case
          </button>
          <button
            type="button"
            onClick={() => setScope('all')}
            className={`px-3 py-1.5 rounded font-medium ${scope === 'all' ? 'bg-white text-[#122B21]' : 'text-[#4E6058]'}`}
          >
            All my cases
          </button>
        </div>
      </div>

      {error && <p className="text-sm text-[#842029]">{error}</p>}

      {loading ? (
        <p className="text-sm text-[#5E7068]">Loading conversations…</p>
      ) : threads.length === 0 ? (
        <div className="p-10 text-center bg-white border border-[#DDE4DF] rounded-xl space-y-2">
          <p className="text-sm text-[#14221C] font-medium">No conversations found</p>
          <p className="text-xs text-[#5E7068]">Start a research chat and it will appear here automatically.</p>
        </div>
      ) : (
        <div className="bg-white border border-[#DDE4DF] rounded-xl divide-y divide-[#EAEFEA]">
          {threads.map((t) => (
            <div key={t.id} className="p-4 flex items-start justify-between gap-3 hover:bg-[#FAFBF9]">
              <div className="min-w-0 flex-1 space-y-1">
                {renamingId === t.id ? (
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={renameText}
                      onChange={(e) => setRenameText(e.target.value)}
                      className="flex-1 px-2.5 py-1 text-sm border border-[#1B4332] rounded"
                    />
                    <button type="button" onClick={() => handleRename(t.id)} className="p-1 text-[#166534]">
                      <Check className="w-4 h-4" />
                    </button>
                    <button type="button" onClick={() => setRenamingId(null)} className="p-1 text-[#51625A]">
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => onOpenThread(t)}
                    className="inline-flex items-center gap-2 text-left text-sm font-medium text-[#122B21] hover:underline"
                  >
                    <MessageSquare className="w-3.5 h-3.5 text-[#8F6D26] shrink-0" />
                    <span className="truncate">{t.title}</span>
                  </button>
                )}
                {t.lastSnippet && <p className="text-xs text-[#4E6058] line-clamp-1">{t.lastSnippet}</p>}
                <p className="text-[11px] text-[#5E7068] tabular-nums">
                  {caseNameMap.get(t.caseId) ?? 'Case'} · {t.messageCount ?? 0} messages · Updated {formatDate(t.updatedAt)}
                </p>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setRenamingId(t.id);
                    setRenameText(t.title);
                  }}
                  title="Rename"
                  className="p-1.5 text-[#51625A] hover:bg-[#EAEFEA] rounded"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => handleDelete(t.id)}
                  title="Delete conversation"
                  className="p-1.5 text-[#842029] hover:bg-[#FDF2F2] rounded"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

interface SavedAnswersViewProps {
  token: string;
  activeCase: CaseRecord | null;
  cases: CaseRecord[];
  onOpenCitation: (citation: VerifiedCitation) => void;
}

export function SavedAnswersView({ token, activeCase, cases, onOpenCitation }: SavedAnswersViewProps) {
  const [items, setItems] = useState<SavedAnswer[]>([]);
  const [search, setSearch] = useState('');
  const [scope, setScope] = useState<'case' | 'all'>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const caseNameMap = new Map(cases.map((c) => [c.id, c.title]));

  useEffect(() => {
    const t = setTimeout(async () => {
      setLoading(true);
      setError('');
      try {
        const qs = new URLSearchParams();
        if (scope === 'case' && activeCase) qs.set('caseId', activeCase.id);
        if (search.trim()) qs.set('q', search.trim());
        const res = await apiFetch<{ savedAnswers: SavedAnswer[] }>(`/api/saved-answers?${qs.toString()}`, { token });
        setItems(res.savedAnswers);
        if (res.savedAnswers.length > 0 && !expandedId) {
          setExpandedId(res.savedAnswers[0].id);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not load saved answers.');
      } finally {
        setLoading(false);
      }
    }, 150);
    return () => clearTimeout(t);
  }, [search, scope, activeCase?.id, token]);

  const handleDelete = async (id: string) => {
    await apiFetch(`/api/saved-answers/${id}`, { method: 'DELETE', token });
    setItems((prev) => prev.filter((x) => x.id !== id));
  };

  const handleExport = async (item: SavedAnswer, format: 'pdf' | 'docx') => {
    setError('');
    try {
      await downloadExportFile({
        token,
        format,
        sourceType: 'saved_answer',
        sourceId: item.id,
        fileName: item.title,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed.');
    }
  };

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-4xl mx-auto space-y-6">
      <div className="space-y-1">
        <h1 className="font-display text-2xl font-medium text-[#122B21]">Saved answers</h1>
        <p className="text-sm text-[#4E6058]">
          Bookmark verified research notes from chat to revisit citations or export to PDF and DOCX.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-3.5 h-3.5 text-[#5E7068] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search saved answers…"
            className="w-full pl-8 pr-3 py-2 text-xs bg-white border border-[#DDE4DF] rounded-lg"
          />
        </div>
        <div className="inline-flex p-0.5 bg-[#EEF2EF] rounded-md text-xs">
          <button
            type="button"
            onClick={() => setScope('case')}
            className={`px-3 py-1.5 rounded font-medium ${scope === 'case' ? 'bg-white text-[#122B21]' : 'text-[#4E6058]'}`}
          >
            Current case
          </button>
          <button
            type="button"
            onClick={() => setScope('all')}
            className={`px-3 py-1.5 rounded font-medium ${scope === 'all' ? 'bg-white text-[#122B21]' : 'text-[#4E6058]'}`}
          >
            All saved
          </button>
        </div>
      </div>

      {error && <p className="text-sm text-[#842029]">{error}</p>}

      {loading ? (
        <p className="text-sm text-[#5E7068]">Loading saved answers…</p>
      ) : items.length === 0 ? (
        <div className="p-10 text-center bg-white border border-[#DDE4DF] rounded-xl space-y-2">
          <p className="text-sm text-[#14221C] font-medium">No saved answers yet</p>
          <p className="text-xs text-[#5E7068]">Click Save beneath any answer in Research chat to pin it here.</p>
        </div>
      ) : (
        <div className="space-y-4">
          {items.map((item) => {
            const expanded = expandedId === item.id;
            return (
              <article key={item.id} className="bg-white border border-[#DDE4DF] rounded-xl p-4 sm:p-5 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => setExpandedId(expanded ? null : item.id)}
                    className="text-left min-w-0 flex-1 space-y-1"
                  >
                    <h2 className="font-display text-lg font-medium text-[#122B21] hover:underline">
                      {item.title}
                    </h2>
                    <p className="text-xs text-[#5E7068] tabular-nums">
                      {caseNameMap.get(item.caseId) ?? 'Case'} · {item.citations.length} reference
                      {item.citations.length === 1 ? '' : 's'} · Saved {formatDate(item.createdAt)}
                    </p>
                  </button>
                  <div className="flex items-center gap-2 text-xs">
                    <button
                      type="button"
                      onClick={() => handleExport(item, 'pdf')}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[#122B21] border border-[#DDE4DF] hover:bg-[#F3F6F4] rounded-md"
                    >
                      <Download className="w-3 h-3" /> PDF
                    </button>
                    <button
                      type="button"
                      onClick={() => handleExport(item, 'docx')}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[#122B21] border border-[#DDE4DF] hover:bg-[#F3F6F4] rounded-md"
                    >
                      <Download className="w-3 h-3" /> DOCX
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(item.id)}
                      title="Delete"
                      className="p-1.5 text-[#842029] hover:bg-[#FDF2F2] rounded-md"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                {item.question && (
                  <p className="text-xs text-[#4E6058] bg-[#FAFBF9] border border-[#EAEFEA] rounded-md px-3 py-2">
                    <span className="font-medium text-[#14221C]">Question:</span> {item.question}
                  </p>
                )}
                {expanded &&
                  (item.structured ? (
                    <StructuredAnswerView
                      structured={item.structured}
                      citations={item.citations}
                      onOpenCitation={onOpenCitation}
                      compact
                    />
                  ) : (
                    <p className="text-sm text-[#1F312A] whitespace-pre-wrap">{item.content}</p>
                  ))}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
