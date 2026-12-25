import { Check, ExternalLink, Eye, GitCompare, Globe, RefreshCw, Trash2, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import type { CaseRecord, WebSnapshot, WebSource } from '../../shared/types';
import { apiFetch, formatDate, safeExternalHref } from '../lib/api';

interface WebsiteSourcesViewProps {
  token: string;
  activeCase: CaseRecord | null;
  onOpenDocument: (documentId: string) => void;
  onRefreshDocs: () => Promise<void>;
}

interface DiffLine {
  type: 'same' | 'added' | 'removed';
  text: string;
}

export function WebsiteSourcesView({
  token,
  activeCase,
  onOpenDocument,
  onRefreshDocs,
}: WebsiteSourcesViewProps) {
  const [sources, setSources] = useState<WebSource[]>([]);
  const [url, setUrl] = useState('');
  const [sourceType, setSourceType] = useState<'page' | 'sitemap'>('page');
  const [schedule, setSchedule] = useState<'manual' | 'daily' | 'weekly'>('manual');
  const [submitting, setSubmitting] = useState(false);
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [diffSource, setDiffSource] = useState<WebSource | null>(null);
  const [snapshots, setSnapshots] = useState<WebSnapshot[]>([]);
  const [diffLines, setDiffLines] = useState<DiffLine[]>([]);

  const load = async () => {
    if (!activeCase) return;
    try {
      const res = await apiFetch<{ webSources: WebSource[] }>(`/api/cases/${activeCase.id}/web-sources`, {
        token,
      });
      setSources(res.webSources);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load website sources.');
    }
  };

  useEffect(() => {
    load();
  }, [activeCase?.id, token]);

  const handleAdd = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeCase || !url.trim()) return;
    setSubmitting(true);
    setError('');
    setNotice('');
    try {
      const res = await apiFetch<{ webSource: WebSource; warning?: string }>('/api/web-sources', {
        method: 'POST',
        token,
        body: {
          caseId: activeCase.id,
          url: url.trim(),
          sourceType,
          refreshSchedule: schedule,
          fetchNow: true,
        },
      });
      setUrl('');
      setNotice(
        res.warning
          ? `Added source with warning: ${res.warning}`
          : 'Imported web snapshot. Review and click Approve before using it in research answers.'
      );
      await load();
      await onRefreshDocs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not import URL.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRefresh = async (ws: WebSource) => {
    setRefreshingId(ws.id);
    setError('');
    try {
      await apiFetch(`/api/web-sources/${ws.id}/refresh`, { method: 'POST', token });
      setNotice(`Refreshed snapshot for ${ws.title}.`);
      await load();
      await onRefreshDocs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Refresh failed.');
      await load();
    } finally {
      setRefreshingId(null);
    }
  };

  const handleApproval = async (ws: WebSource, approvalStatus: 'approved' | 'rejected' | 'pending') => {
    setError('');
    await apiFetch(`/api/web-sources/${ws.id}`, {
      method: 'PATCH',
      token,
      body: { approvalStatus },
    });
    await load();
    await onRefreshDocs();
  };

  const handleScheduleChange = async (ws: WebSource, refreshSchedule: 'manual' | 'daily' | 'weekly') => {
    await apiFetch(`/api/web-sources/${ws.id}`, {
      method: 'PATCH',
      token,
      body: { refreshSchedule },
    });
    await load();
  };

  const handleDelete = async (ws: WebSource) => {
    await apiFetch(`/api/web-sources/${ws.id}`, { method: 'DELETE', token });
    await load();
    await onRefreshDocs();
  };

  const openSnapshots = async (ws: WebSource) => {
    const res = await apiFetch<{ snapshots: WebSnapshot[]; diff: DiffLine[] }>(
      `/api/web-sources/${ws.id}/snapshots`,
      { token }
    );
    setDiffSource(ws);
    setSnapshots(res.snapshots);
    setDiffLines(res.diff);
  };

  if (!activeCase) return <div className="p-8 text-sm text-[#4E6058]">Select a case first.</div>;

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-5xl mx-auto space-y-6">
      <div className="space-y-1">
        <h1 className="font-display text-2xl font-medium text-[#122B21]">Website sources</h1>
        <p className="text-sm text-[#4E6058]">
          Import permitted public web pages or sitemaps (for example, bare acts or official circulars). Private network addresses are blocked and <code className="font-mono text-xs">robots.txt</code> rules are respected. Snapshots stay excluded from chat until approved.
        </p>
      </div>

      {error && (
        <div role="alert" className="p-3.5 text-sm text-[#842029] bg-[#FDF2F2] border border-[#F1C9CC] rounded-lg">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="p-3.5 text-sm text-[#1B4332] bg-[#EFF5F1] border border-[#C6DBD0] rounded-lg">
          {notice}
        </div>
      )}

      <form onSubmit={handleAdd} className="bg-white border border-[#DDE4DF] rounded-xl p-4 space-y-3">
        <div className="flex flex-col md:flex-row gap-2.5">
          <input
            type="url"
            required
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://example.gov.in/act-or-circular"
            className="flex-1 px-3 py-2 text-sm border border-[#CED7D1] rounded-lg"
          />
          <select
            aria-label="Source type"
            value={sourceType}
            onChange={(e) => setSourceType(e.target.value as 'page' | 'sitemap')}
            className="px-3 py-2 text-xs border border-[#CED7D1] rounded-lg bg-white"
          >
            <option value="page">Single page</option>
            <option value="sitemap">Sitemap XML</option>
          </select>
          <select
            aria-label="Refresh schedule"
            value={schedule}
            onChange={(e) => setSchedule(e.target.value as 'manual' | 'daily' | 'weekly')}
            className="px-3 py-2 text-xs border border-[#CED7D1] rounded-lg bg-white"
          >
            <option value="manual">Refresh: Manual</option>
            <option value="daily">Refresh: Daily</option>
            <option value="weekly">Refresh: Weekly</option>
          </select>
          <button
            type="submit"
            disabled={submitting}
            className="px-4 py-2 text-xs font-medium text-white bg-[#1B4332] hover:bg-[#143326] disabled:opacity-60 rounded-lg whitespace-nowrap"
          >
            {submitting ? 'Importing…' : 'Import URL'}
          </button>
        </div>
      </form>

      <div className="bg-white border border-[#DDE4DF] rounded-xl divide-y divide-[#EAEFEA]">
        {sources.length === 0 ? (
          <p className="p-8 text-center text-sm text-[#5E7068]">No website sources added to this case yet.</p>
        ) : (
          sources.map((ws) => {
            const safeUrl = safeExternalHref(ws.url);
            return (
              <div key={ws.id} className="p-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3 text-xs">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2">
                    <Globe className="w-3.5 h-3.5 text-[#8F6D26] shrink-0" />
                    <span className="font-medium text-sm text-[#122B21] truncate">{ws.title}</span>
                  </div>
                  {safeUrl && (
                    <a
                      href={safeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[#1B4332] hover:underline break-all"
                    >
                      <span>{safeUrl}</span>
                      <ExternalLink className="w-3 h-3 shrink-0" />
                    </a>
                  )}
                  <p className="text-[11px] text-[#5E7068] tabular-nums">
                    Approval:{' '}
                    <span
                      className={
                        ws.approvalStatus === 'approved'
                          ? 'text-[#166534] font-medium'
                          : ws.approvalStatus === 'rejected'
                            ? 'text-[#991B1B] font-medium'
                            : 'text-[#8F6400] font-medium'
                      }
                    >
                      {ws.approvalStatus}
                    </span>{' '}
                    · {ws.sourceType} · Last fetched: {formatDate(ws.lastFetchedAt)} · {ws.snapshotCount ?? 0} snapshot
                    {ws.snapshotCount === 1 ? '' : 's'}
                  </p>
                  {ws.lastError && <p className="text-[11px] text-[#842029]">{ws.lastError}</p>}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <select
                    aria-label="Schedule"
                    value={ws.refreshSchedule}
                    onChange={(e) => handleScheduleChange(ws, e.target.value as 'manual' | 'daily' | 'weekly')}
                    className="px-2 py-1 text-[11px] border border-[#DDE4DF] rounded bg-[#FAFBF9]"
                  >
                    <option value="manual">Manual</option>
                    <option value="daily">Daily</option>
                    <option value="weekly">Weekly</option>
                  </select>
                  {ws.approvalStatus !== 'approved' ? (
                    <button
                      type="button"
                      onClick={() => handleApproval(ws, 'approved')}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-white bg-[#1B4332] hover:bg-[#143326] rounded"
                    >
                      <Check className="w-3 h-3" /> Approve
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleApproval(ws, 'pending')}
                      className="px-2.5 py-1 text-[#4E6058] border border-[#DDE4DF] hover:bg-[#F3F6F4] rounded"
                    >
                      Pause
                    </button>
                  )}
                  {ws.documentId && (
                    <button
                      type="button"
                      onClick={() => onOpenDocument(ws.documentId!)}
                      title="Open snapshot"
                      className="p-1.5 text-[#3C4D45] hover:bg-[#EAEFEA] rounded"
                    >
                      <Eye className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => openSnapshots(ws)}
                    title="Compare snapshot versions"
                    className="p-1.5 text-[#3C4D45] hover:bg-[#EAEFEA] rounded"
                  >
                    <GitCompare className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={refreshingId === ws.id}
                    onClick={() => handleRefresh(ws)}
                    title="Refresh now"
                    className="p-1.5 text-[#3C4D45] hover:bg-[#EAEFEA] rounded disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${refreshingId === ws.id ? 'animate-spin' : ''}`} />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(ws)}
                    title="Delete"
                    className="p-1.5 text-[#842029] hover:bg-[#FDF2F2] rounded"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Snapshot comparison modal */}
      {diffSource && (
        <div className="fixed inset-0 z-50 bg-black/35 flex items-center justify-center p-4">
          <div className="bg-white border border-[#DDE4DF] rounded-xl w-full max-w-3xl max-h-[85vh] flex flex-col">
            <div className="px-5 py-3.5 border-b border-[#DDE4DF] flex items-center justify-between">
              <h3 className="font-display text-lg font-medium text-[#122B21] truncate pr-2">
                Snapshots &amp; diff — {diffSource.title}
              </h3>
              <button type="button" onClick={() => setDiffSource(null)} className="p-1 text-[#51625A]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto space-y-4 text-xs">
              <div className="space-y-1">
                <p className="font-semibold text-[#122B21]">Stored versions ({snapshots.length})</p>
                {snapshots.map((s) => (
                  <p key={s.id} className="text-[#5E7068] tabular-nums">
                    v{s.versionNumber} · {formatDate(s.fetchedAt)} · HTTP {s.httpStatus ?? '—'} ·{' '}
                    <span className="font-mono">{s.sha256.slice(0, 12)}</span>
                  </p>
                ))}
              </div>
              {snapshots.length < 2 ? (
                <p className="text-[#5E7068]">
                  Only one snapshot exists so far. Refresh the source later to compare changes between versions.
                </p>
              ) : (
                <div className="border border-[#DDE4DF] rounded-lg overflow-hidden font-mono text-[11px]">
                  {diffLines.map((line, i) => (
                    <div
                      key={i}
                      className={`px-3 py-1 ${
                        line.type === 'added'
                          ? 'bg-[#ECFDF3] text-[#14532D]'
                          : line.type === 'removed'
                            ? 'bg-[#FEF2F2] text-[#7F1D1D] line-through'
                            : 'bg-white text-[#4E6058]'
                      }`}
                    >
                      {line.type === 'added' ? '+ ' : line.type === 'removed' ? '- ' : '  '}
                      {line.text}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
