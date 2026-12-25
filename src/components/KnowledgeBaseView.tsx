import {
  AlertTriangle,
  Download,
  Eye,
  FilePlus2,
  History,
  Play,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import { useMemo, useRef, useState, type DragEvent } from 'react';
import type {
  CaseRecord,
  DocumentPage,
  DocumentRecord,
  DocumentVersion,
  IngestionJob,
} from '../../shared/types';
import {
  apiFetch,
  ApiError,
  categoryLabel,
  computeFileSha256,
  formatBytes,
  formatDate,
  safeExternalHref,
  statusLabel,
} from '../lib/api';

interface KnowledgeBaseViewProps {
  token: string;
  activeCase: CaseRecord | null;
  documents: DocumentRecord[];
  jobs: IngestionJob[];
  selectedDocIds: string[];
  onChangeSelectedDocIds: (ids: string[]) => void;
  onRefresh: () => Promise<void>;
  onOpenDocument: (documentId: string) => void;
}

export function KnowledgeBaseView({
  token,
  activeCase,
  documents,
  jobs,
  selectedDocIds,
  onChangeSelectedDocIds,
  onRefresh,
  onOpenDocument,
}: KnowledgeBaseViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadCollection, setUploadCollection] = useState('General');
  const [uploadTags, setUploadTags] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [duplicatePrompt, setDuplicatePrompt] = useState<{
    file: File;
    existing: DocumentRecord;
  } | null>(null);

  // Filters
  const [query, setQuery] = useState('');
  const [collectionFilter, setCollectionFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');

  // Paste modal
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteTitle, setPasteTitle] = useState('');
  const [pasteText, setPasteText] = useState('');
  const [pasteCollection, setPasteCollection] = useState('Pasted Notes');

  // OCR correction modal
  const [ocrDoc, setOcrDoc] = useState<DocumentRecord | null>(null);
  const [ocrPages, setOcrPages] = useState<DocumentPage[]>([]);
  const [ocrPageIdx, setOcrPageIdx] = useState(0);
  const [ocrDraft, setOcrDraft] = useState('');
  const [ocrSaving, setOcrSaving] = useState(false);

  // Versions modal
  const [verDoc, setVerDoc] = useState<DocumentRecord | null>(null);
  const [versions, setVersions] = useState<DocumentVersion[]>([]);

  const collections = useMemo(() => {
    const set = new Set<string>(['General', 'Contracts', 'Pleadings & Notices', 'Evidence & Audio']);
    for (const d of documents) set.add(d.collectionName);
    return Array.from(set).sort();
  }, [documents]);

  const filteredDocs = useMemo(() => {
    const q = query.trim().toLowerCase();
    return documents.filter((d) => {
      if (d.isDeleted) return false;
      if (collectionFilter !== 'all' && d.collectionName !== collectionFilter) return false;
      if (statusFilter !== 'all' && d.status !== statusFilter) return false;
      if (q) {
        const hay = `${d.title} ${d.fileName} ${d.collectionName} ${d.tags.join(' ')} ${d.docCategory}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [documents, query, collectionFilter, statusFilter]);

  const uploadSingleFile = async (file: File, forceNewVersionOfId?: string) => {
    if (!activeCase) return;
    setError('');
    setNotice('');
    setUploading(true);
    try {
      // Try direct-to-storage signed URL first (live Supabase mode)
      const init = await apiFetch<{ supported: boolean; uploadUrl?: string; storagePath?: string }>(
        '/api/documents/upload-url',
        {
          method: 'POST',
          token,
          body: {
            caseId: activeCase.id,
            fileName: file.name,
            mimeType: file.type || 'application/octet-stream',
            sizeBytes: file.size,
          },
        }
      );

      if (init.supported && init.uploadUrl && init.storagePath) {
        const hash = await computeFileSha256(file);
        const putRes = await fetch(init.uploadUrl, {
          method: 'PUT',
          headers: { 'Content-Type': file.type || 'application/octet-stream' },
          body: file,
        });
        if (!putRes.ok) throw new Error('Direct upload to private storage failed.');
        await apiFetch('/api/documents/complete', {
          method: 'POST',
          token,
          body: {
            caseId: activeCase.id,
            fileName: file.name,
            mimeType: file.type || 'application/octet-stream',
            sizeBytes: file.size,
            storagePath: init.storagePath,
            sha256: hash,
            collectionName: uploadCollection.trim() || 'General',
            tags: uploadTags.split(',').map((t) => t.trim()).filter(Boolean),
            forceNewVersionOfId,
          },
        });
      } else {
        const form = new FormData();
        form.append('file', file);
        form.append('caseId', activeCase.id);
        form.append('collectionName', uploadCollection.trim() || 'General');
        form.append('tags', uploadTags);
        if (forceNewVersionOfId) form.append('forceNewVersionOfId', forceNewVersionOfId);
        await apiFetch('/api/documents/upload', { method: 'POST', token, formData: form });
      }

      setDuplicatePrompt(null);
      setNotice(`Uploaded "${file.name}" and updated index.`);
      await onRefresh();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.data.duplicateOf) {
        setDuplicatePrompt({ file, existing: err.data.duplicateOf as DocumentRecord });
      } else {
        setError(err instanceof Error ? err.message : 'Upload failed.');
      }
    } finally {
      setUploading(false);
    }
  };

  const handleFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    for (const file of Array.from(fileList)) {
      await uploadSingleFile(file);
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    handleFiles(e.dataTransfer.files);
  };

  const handlePasteSubmit = async () => {
    if (!activeCase || !pasteTitle.trim() || pasteText.trim().length < 10) return;
    setError('');
    setUploading(true);
    try {
      await apiFetch('/api/documents/paste', {
        method: 'POST',
        token,
        body: {
          caseId: activeCase.id,
          title: pasteTitle.trim(),
          text: pasteText.trim(),
          collectionName: pasteCollection.trim() || 'Pasted Notes',
          tags: ['Pasted'],
        },
      });
      setPasteOpen(false);
      setPasteTitle('');
      setPasteText('');
      setNotice('Pasted text indexed.');
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save pasted text.');
    } finally {
      setUploading(false);
    }
  };

  const openOcrModal = async (doc: DocumentRecord) => {
    setError('');
    try {
      const res = await apiFetch<{ pages: DocumentPage[] }>(`/api/documents/${doc.id}`, { token });
      setOcrDoc(doc);
      setOcrPages(res.pages);
      setOcrPageIdx(0);
      const first = res.pages[0];
      setOcrDraft(first ? (first.userCorrectedText ?? first.cleanedText ?? first.rawText) : '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load pages.');
    }
  };

  const saveOcrAndReprocess = async () => {
    if (!ocrDoc) return;
    setOcrSaving(true);
    setError('');
    try {
      const targetPage = ocrPages[ocrPageIdx];
      const pageNum = targetPage?.pageNumber ?? 1;
      await apiFetch(`/api/documents/${ocrDoc.id}/pages/${pageNum}`, {
        method: 'PATCH',
        token,
        body: { correctedText: ocrDraft },
      });
      await apiFetch(`/api/documents/${ocrDoc.id}/reprocess`, { method: 'POST', token });
      setNotice(`Saved correction on Page ${pageNum} of "${ocrDoc.title}" and re-indexed.`);
      setOcrDoc(null);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save OCR correction.');
    } finally {
      setOcrSaving(false);
    }
  };

  const openVersionsModal = async (doc: DocumentRecord) => {
    try {
      const res = await apiFetch<{ versions: DocumentVersion[] }>(`/api/documents/${doc.id}`, { token });
      setVerDoc(doc);
      setVersions(res.versions);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load version history.');
    }
  };

  const handleDownload = async (doc: DocumentRecord) => {
    setError('');
    try {
      const signed = await apiFetch<{ url: string }>(`/api/documents/${doc.id}/download-url`, {
        method: 'POST',
        token,
      });
      const safe = safeExternalHref(signed.url);
      if (!safe) throw new Error('Invalid download URL.');
      const a = document.createElement('a');
      a.href = safe.includes('?') ? `${safe}&download=1` : safe;
      a.download = doc.fileName;
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not issue expiring download link.');
    }
  };

  const handleReprocess = async (doc: DocumentRecord) => {
    setError('');
    try {
      await apiFetch(`/api/documents/${doc.id}/reprocess`, { method: 'POST', token });
      setNotice(`Reprocessed "${doc.title}".`);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reprocessing failed.');
    }
  };

  const handleDelete = async (doc: DocumentRecord) => {
    setError('');
    try {
      await apiFetch(`/api/documents/${doc.id}`, { method: 'DELETE', token });
      onChangeSelectedDocIds(selectedDocIds.filter((id) => id !== doc.id));
      setNotice(`Deleted "${doc.title}" and purged derived index data.`);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete document.');
    }
  };

  const handleTickJob = async (jobId?: string) => {
    if (!activeCase) return;
    setError('');
    try {
      await apiFetch('/api/jobs/tick', {
        method: 'POST',
        token,
        body: { caseId: activeCase.id, jobId },
      });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not process job batch.');
    }
  };

  const toggleSelect = (id: string) => {
    if (selectedDocIds.includes(id)) {
      onChangeSelectedDocIds(selectedDocIds.filter((x) => x !== id));
    } else {
      onChangeSelectedDocIds([...selectedDocIds, id]);
    }
  };

  if (!activeCase) {
    return (
      <div className="p-8 text-sm text-[#4E6058]">Select or create a case to manage documents.</div>
    );
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-6xl mx-auto space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="font-display text-2xl font-medium text-[#122B21]">Knowledge base</h1>
          <p className="text-sm text-[#4E6058]">
            Upload files privately for <span className="text-[#14221C] font-medium">{activeCase.title}</span>. Documents become Ready only after extraction and indexing complete.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setPasteOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#122B21] bg-white border border-[#CED7D1] hover:bg-[#F3F6F4] rounded-lg whitespace-nowrap"
          >
            <FilePlus2 className="w-3.5 h-3.5" /> Paste text
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#1B4332] hover:bg-[#143326] disabled:opacity-60 rounded-lg whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" /> {uploading ? 'Uploading…' : 'Upload files'}
          </button>
        </div>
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

      {duplicatePrompt && (
        <div className="p-4 bg-[#FBF7EC] border border-[#E2CFA0] rounded-lg flex flex-wrap items-center justify-between gap-3 text-sm">
          <div>
            <p className="font-medium text-[#4E3B14]">
              Duplicate file detected: “{duplicatePrompt.existing.title}” (v{duplicatePrompt.existing.currentVersion})
            </p>
            <p className="text-xs text-[#6B5424]">
              This file matches the exact SHA-256 fingerprint of an existing document in this case.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setDuplicatePrompt(null)}
              className="px-3 py-1.5 text-xs text-[#4E3B14] hover:underline"
            >
              Skip
            </button>
            <button
              type="button"
              onClick={() => uploadSingleFile(duplicatePrompt.file, duplicatePrompt.existing.id)}
              className="px-3 py-1.5 text-xs font-medium text-white bg-[#1B4332] hover:bg-[#143326] rounded-md"
            >
              Save as v{duplicatePrompt.existing.currentVersion + 1}
            </button>
          </div>
        </div>
      )}

      {/* Drag and drop zone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className={`p-5 border border-dashed rounded-xl transition-colors ${
          dragging ? 'border-[#1B4332] bg-[#EFF5F1]' : 'border-[#C6D1CA] bg-white'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          onChange={(e) => handleFiles(e.target.files)}
          accept=".pdf,.docx,.txt,.md,.markdown,.csv,.xlsx,.png,.jpg,.jpeg,.webp,.mp3,.wav,.m4a,.mp4,.webm"
          className="hidden"
        />
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <p className="text-sm font-medium text-[#122B21]">
              Drag and drop documents here, or choose files
            </p>
            <p className="text-xs text-[#5E7068]">
              PDF, scanned PDF, DOCX, TXT, Markdown, XLSX, CSV, images (PNG/JPG/WEBP), and audio/video (MP3/WAV/M4A/MP4/WEBM) · Max 25 MB each.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={uploadCollection}
              onChange={(e) => setUploadCollection(e.target.value)}
              placeholder="Collection (e.g. Contracts)"
              aria-label="Collection name for upload"
              className="px-3 py-1.5 text-xs bg-[#FAFBF9] border border-[#DDE4DF] rounded-md w-40"
            />
            <input
              type="text"
              value={uploadTags}
              onChange={(e) => setUploadTags(e.target.value)}
              placeholder="Tags (comma-separated)"
              aria-label="Tags for upload"
              className="px-3 py-1.5 text-xs bg-[#FAFBF9] border border-[#DDE4DF] rounded-md w-44"
            />
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-3.5 h-3.5 text-[#5E7068] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by title, tag, or filename…"
            className="w-full pl-8 pr-3 py-2 text-xs bg-white border border-[#DDE4DF] rounded-lg"
          />
        </div>
        <select
          aria-label="Filter by collection"
          value={collectionFilter}
          onChange={(e) => setCollectionFilter(e.target.value)}
          className="px-3 py-2 text-xs bg-white border border-[#DDE4DF] rounded-lg"
        >
          <option value="all">All collections</option>
          {collections.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-3 py-2 text-xs bg-white border border-[#DDE4DF] rounded-lg"
        >
          <option value="all">All statuses</option>
          <option value="ready">Ready</option>
          <option value="needs_review">Needs review</option>
          <option value="queued">Queued / Processing</option>
          <option value="failed">Failed</option>
        </select>
      </div>

      {/* Document table */}
      <div className="bg-white border border-[#DDE4DF] rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-[#F3F6F4] border-b border-[#DDE4DF] text-[#122B21]">
                <th className="py-2.5 pl-4 pr-2 w-8">
                  <span className="sr-only">Select</span>
                </th>
                <th className="py-2.5 px-3 font-semibold">Document</th>
                <th className="py-2.5 px-3 font-semibold">Collection &amp; tags</th>
                <th className="py-2.5 px-3 font-semibold">Status</th>
                <th className="py-2.5 px-3 font-semibold">Review flags</th>
                <th className="py-2.5 pl-3 pr-4 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EAEFEA]">
              {filteredDocs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-sm text-[#5E7068]">
                    No documents match your filter.
                  </td>
                </tr>
              ) : (
                filteredDocs.map((doc) => {
                  const st = statusLabel(doc.status);
                  const checked = selectedDocIds.includes(doc.id);
                  return (
                    <tr key={doc.id} className="hover:bg-[#FAFBF9]">
                      <td className="py-3 pl-4 pr-2 align-top">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={doc.approvalStatus !== 'approved' || doc.status === 'failed'}
                          onChange={() => toggleSelect(doc.id)}
                          aria-label={`Select ${doc.title} for research`}
                          className="mt-0.5 accent-[#1B4332]"
                        />
                      </td>
                      <td className="py-3 px-3 align-top max-w-xs">
                        <button
                          type="button"
                          onClick={() => onOpenDocument(doc.id)}
                          className="font-medium text-[#122B21] hover:underline text-left block truncate max-w-full"
                        >
                          {doc.title}
                        </button>
                        <p className="mt-0.5 text-[11px] text-[#5E7068] tabular-nums">
                          {categoryLabel(doc.docCategory)} · v{doc.currentVersion} · {doc.pageCount}p ·{' '}
                          {formatBytes(doc.sizeBytes)} · {formatDate(doc.createdAt)}
                        </p>
                        {doc.approvalStatus !== 'approved' && (
                          <p className="mt-0.5 text-[11px] text-[#8F6400]">
                            Web snapshot ({doc.approvalStatus}) — excluded from chat until approved
                          </p>
                        )}
                      </td>
                      <td className="py-3 px-3 align-top text-[#3C4D45]">
                        <p className="font-medium">{doc.collectionName}</p>
                        {doc.tags.length > 0 && (
                          <p className="mt-0.5 text-[11px] text-[#5E7068]">{doc.tags.join(' · ')}</p>
                        )}
                      </td>
                      <td className="py-3 px-3 align-top tabular-nums">
                        <span className={`font-medium ${st.tone}`}>
                          {st.text}
                          {doc.status !== 'ready' && doc.status !== 'failed' ? ` (${doc.progress}%)` : ''}
                        </span>
                        {doc.errorMessage && (
                          <p className="mt-0.5 text-[11px] text-[#842029] max-w-[200px]">{doc.errorMessage}</p>
                        )}
                      </td>
                      <td className="py-3 px-3 align-top text-[#5E7068] tabular-nums">
                        {doc.reviewFlags.length === 0 ? (
                          <span>None</span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[#7B5D1F]">
                            <AlertTriangle className="w-3 h-3 shrink-0" />
                            {doc.reviewFlags.length} item{doc.reviewFlags.length === 1 ? '' : 's'}
                          </span>
                        )}
                      </td>
                      <td className="py-3 pl-3 pr-4 align-top text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => onOpenDocument(doc.id)}
                            title="Preview"
                            className="p-1.5 text-[#3C4D45] hover:bg-[#EAEFEA] rounded"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openOcrModal(doc)}
                            title="Correct OCR"
                            className="p-1.5 text-[#3C4D45] hover:bg-[#EAEFEA] rounded"
                          >
                            <Wrench className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleReprocess(doc)}
                            title="Reprocess"
                            className="p-1.5 text-[#3C4D45] hover:bg-[#EAEFEA] rounded"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openVersionsModal(doc)}
                            title="Version history"
                            className="p-1.5 text-[#3C4D45] hover:bg-[#EAEFEA] rounded"
                          >
                            <History className="w-3.5 h-3.5" />
                          </button>
                          {doc.hasBinary && (
                            <button
                              type="button"
                              onClick={() => handleDownload(doc)}
                              title="Download original (expiring link)"
                              className="p-1.5 text-[#3C4D45] hover:bg-[#EAEFEA] rounded"
                            >
                              <Download className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleDelete(doc)}
                            title="Delete and purge index"
                            className="p-1.5 text-[#842029] hover:bg-[#FDF2F2] rounded"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Persistent Resumable Jobs panel */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-display text-lg font-medium text-[#122B21]">
            Indexing jobs ({jobs.length})
          </h2>
          <button
            type="button"
            onClick={() => handleTickJob()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#122B21] bg-white border border-[#DDE4DF] hover:bg-[#F3F6F4] rounded-md"
          >
            <Play className="w-3 h-3" /> Process next batch
          </button>
        </div>
        {jobs.length === 0 ? (
          <p className="text-xs text-[#5E7068]">
            No recent ingestion jobs. Uploads run automatically in bounded, resumable batches with up to 3 retries.
          </p>
        ) : (
          <div className="bg-white border border-[#DDE4DF] rounded-xl divide-y divide-[#EAEFEA]">
            {jobs.slice(0, 10).map((job) => (
              <div key={job.id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
                <div>
                  <span className="font-medium text-[#122B21]">{job.documentTitle}</span>
                  <span className="mx-2 text-[#8A9A92]">·</span>
                  <span className="text-[#4E6058]">
                    {job.jobType} · stage: {job.stage} · batch {job.cursorIndex}/{job.totalItems} · attempt {job.attempts}/{job.maxAttempts}
                  </span>
                  {job.lastError && <p className="text-[#842029] text-[11px] mt-0.5">{job.lastError}</p>}
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className={
                      job.status === 'completed'
                        ? 'text-[#166534] font-medium'
                        : job.status === 'failed'
                          ? 'text-[#991B1B] font-medium'
                          : 'text-[#7B5D1F] font-medium'
                    }
                  >
                    {job.status}
                  </span>
                  {(job.status === 'queued' || job.status === 'paused') && (
                    <button
                      type="button"
                      onClick={() => handleTickJob(job.id)}
                      className="text-[#1B4332] hover:underline"
                    >
                      Resume
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Paste text modal */}
      {pasteOpen && (
        <div className="fixed inset-0 z-50 bg-black/35 flex items-center justify-center p-4">
          <div className="bg-white border border-[#DDE4DF] rounded-xl w-full max-w-xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-medium text-[#122B21]">Paste legal text</h3>
              <button type="button" onClick={() => setPasteOpen(false)} className="p-1 text-[#51625A]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid sm:grid-cols-2 gap-3">
              <input
                type="text"
                value={pasteTitle}
                onChange={(e) => setPasteTitle(e.target.value)}
                placeholder="Document title"
                className="px-3 py-2 text-sm border border-[#CED7D1] rounded-lg"
              />
              <input
                type="text"
                value={pasteCollection}
                onChange={(e) => setPasteCollection(e.target.value)}
                placeholder="Collection"
                className="px-3 py-2 text-sm border border-[#CED7D1] rounded-lg"
              />
            </div>
            <textarea
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              rows={9}
              placeholder="Paste clause excerpts, notices, transcripts, or statutory text…"
              className="w-full px-3 py-2 text-sm border border-[#CED7D1] rounded-lg font-sans"
            />
            <div className="flex items-center justify-end gap-2">
              <button type="button" onClick={() => setPasteOpen(false)} className="px-3.5 py-2 text-xs text-[#4E6058]">
                Cancel
              </button>
              <button
                type="button"
                disabled={uploading || !pasteTitle.trim() || pasteText.trim().length < 10}
                onClick={handlePasteSubmit}
                className="px-4 py-2 text-xs font-medium text-white bg-[#1B4332] hover:bg-[#143326] disabled:opacity-50 rounded-lg"
              >
                Save &amp; index
              </button>
            </div>
          </div>
        </div>
      )}

      {/* OCR correction modal */}
      {ocrDoc && (
        <div className="fixed inset-0 z-50 bg-black/35 flex items-center justify-center p-4">
          <div className="bg-white border border-[#DDE4DF] rounded-xl w-full max-w-4xl max-h-[88vh] flex flex-col">
            <div className="px-5 py-3.5 border-b border-[#DDE4DF] flex items-center justify-between gap-3">
              <div>
                <h3 className="font-display text-lg font-medium text-[#122B21]">
                  Correct extracted text — {ocrDoc.title}
                </h3>
                <p className="text-xs text-[#5E7068]">
                  The original raw OCR text on the left is preserved untouched. Your edit updates the cleaned indexed version.
                </p>
              </div>
              <button type="button" onClick={() => setOcrDoc(null)} className="p-1 text-[#51625A]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto space-y-4 flex-1">
              {ocrPages.length > 1 && (
                <div className="flex items-center gap-2 text-xs">
                  <span>Page:</span>
                  {ocrPages.map((p, i) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        setOcrPageIdx(i);
                        setOcrDraft(p.userCorrectedText ?? p.cleanedText ?? p.rawText);
                      }}
                      className={`px-2.5 py-1 rounded border tabular-nums ${
                        i === ocrPageIdx
                          ? 'bg-[#1B4332] text-white border-[#1B4332]'
                          : 'bg-white text-[#14221C] border-[#CED7D1]'
                      }`}
                    >
                      {p.pageNumber}
                    </button>
                  ))}
                </div>
              )}

              {ocrPages[ocrPageIdx]?.flags.length ? (
                <div className="p-3 bg-[#FBF7EC] border border-[#E2CFA0] rounded-lg text-xs text-[#6B5424] space-y-1">
                  <p className="font-semibold">Flagged spans on this page:</p>
                  {ocrPages[ocrPageIdx].flags.map((f, idx) => (
                    <p key={idx}>
                      • {f.label}: <span className="font-mono">{f.excerpt}</span>
                    </p>
                  ))}
                </div>
              ) : null}

              <div className="grid md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-[#4E6058]">Raw original (read-only)</label>
                  <pre className="h-72 overflow-y-auto p-3 text-xs bg-[#FAFBF9] border border-[#DDE4DF] rounded-lg whitespace-pre-wrap font-mono">
                    {ocrPages[ocrPageIdx]?.rawText || '(Empty)'}
                  </pre>
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-[#122B21]">Corrected text (indexed)</label>
                  <textarea
                    value={ocrDraft}
                    onChange={(e) => setOcrDraft(e.target.value)}
                    className="w-full h-72 p-3 text-xs bg-white border border-[#CED7D1] rounded-lg font-sans leading-relaxed"
                  />
                </div>
              </div>
            </div>
            <div className="px-5 py-3 border-t border-[#DDE4DF] flex items-center justify-end gap-2">
              <button type="button" onClick={() => setOcrDoc(null)} className="px-3.5 py-2 text-xs text-[#4E6058]">
                Cancel
              </button>
              <button
                type="button"
                disabled={ocrSaving}
                onClick={saveOcrAndReprocess}
                className="px-4 py-2 text-xs font-medium text-white bg-[#1B4332] hover:bg-[#143326] disabled:opacity-50 rounded-lg"
              >
                {ocrSaving ? 'Re-indexing…' : 'Save correction & reprocess'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Version history modal */}
      {verDoc && (
        <div className="fixed inset-0 z-50 bg-black/35 flex items-center justify-center p-4">
          <div className="bg-white border border-[#DDE4DF] rounded-xl w-full max-w-lg p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-medium text-[#122B21]">
                Versions — {verDoc.title}
              </h3>
              <button type="button" onClick={() => setVerDoc(null)} className="p-1 text-[#51625A]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="divide-y divide-[#EAEFEA] border border-[#DDE4DF] rounded-lg">
              {versions.map((v) => (
                <div key={v.id} className="p-3 text-xs flex items-center justify-between gap-3 tabular-nums">
                  <div>
                    <p className="font-medium text-[#122B21]">
                      Version {v.versionNumber} · {v.fileName}
                    </p>
                    <p className="text-[#5E7068]">
                      {v.note} · {formatBytes(v.sizeBytes)} · {formatDate(v.createdAt)}
                    </p>
                  </div>
                  <span className="font-mono text-[11px] text-[#5E7068]">
                    {v.sha256 ? v.sha256.slice(0, 10) : '—'}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
