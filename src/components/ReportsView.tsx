import { Download, FileSpreadsheet, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import type {
  CaseRecord,
  DocumentRecord,
  LanguagePref,
  ReportRecord,
  ReportTemplate,
  VerifiedCitation,
} from '../../shared/types';
import { apiFetch, downloadExportFile, formatDate } from '../lib/api';
import { StructuredAnswerView } from './StructuredAnswerView';

interface ReportsViewProps {
  token: string;
  activeCase: CaseRecord | null;
  documents: DocumentRecord[];
  selectedDocIds: string[];
  geminiConfigured: boolean;
  defaultLanguage: LanguagePref;
  onOpenCitation: (citation: VerifiedCitation) => void;
}

export function ReportsView({
  token,
  activeCase,
  documents,
  selectedDocIds,
  geminiConfigured,
  defaultLanguage,
  onOpenCitation,
}: ReportsViewProps) {
  const [templates, setTemplates] = useState<ReportTemplate[]>([]);
  const [reports, setReports] = useState<ReportRecord[]>([]);
  const [selectedTemplateKey, setSelectedTemplateKey] = useState('agreement_review');
  const [focusNote, setFocusNote] = useState('');
  const [mode, setMode] = useState<'gemini' | 'local_search'>(geminiConfigured ? 'gemini' : 'local_search');
  const [language, setLanguage] = useState<LanguagePref>(defaultLanguage);
  const [generating, setGenerating] = useState(false);
  const [activeReportId, setActiveReportId] = useState<string | null>(null);
  const [error, setError] = useState('');

  // Custom template modal
  const [tplOpen, setTplOpen] = useState(false);
  const [tplName, setTplName] = useState('');
  const [tplDesc, setTplDesc] = useState('');
  const [tplInstructions, setTplInstructions] = useState('');

  const load = async () => {
    if (!activeCase) return;
    const [tRes, rRes] = await Promise.all([
      apiFetch<{ templates: ReportTemplate[] }>('/api/templates', { token }),
      apiFetch<{ reports: ReportRecord[] }>(`/api/cases/${activeCase.id}/reports`, { token }),
    ]);
    setTemplates(tRes.templates);
    setReports(rRes.reports);
    if (rRes.reports.length > 0 && !activeReportId) setActiveReportId(rRes.reports[0].id);
  };

  useEffect(() => {
    load().catch(() => undefined);
  }, [activeCase?.id, token]);

  const approvedCount = documents.filter(
    (d) => !d.isDeleted && d.approvalStatus === 'approved' && (d.status === 'ready' || d.status === 'needs_review')
  ).length;

  const handleGenerate = async () => {
    if (!activeCase) return;
    setGenerating(true);
    setError('');
    try {
      const res = await apiFetch<{ report: ReportRecord }>('/api/reports/generate', {
        method: 'POST',
        token,
        body: {
          caseId: activeCase.id,
          templateKey: selectedTemplateKey,
          focusNote,
          selectedDocumentIds: selectedDocIds,
          mode,
          language,
        },
      });
      setFocusNote('');
      await load();
      setActiveReportId(res.report.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Report generation failed.');
    } finally {
      setGenerating(false);
    }
  };

  const handleCreateTemplate = async (e: FormEvent) => {
    e.preventDefault();
    if (!tplName.trim() || tplInstructions.trim().length < 10) return;
    await apiFetch('/api/templates', {
      method: 'POST',
      token,
      body: { name: tplName.trim(), description: tplDesc.trim(), instructions: tplInstructions.trim() },
    });
    setTplOpen(false);
    setTplName('');
    setTplDesc('');
    setTplInstructions('');
    await load();
  };

  const handleDeleteTemplate = async (id: string) => {
    await apiFetch(`/api/templates/${id}`, { method: 'DELETE', token });
    await load();
  };

  const handleDeleteReport = async (id: string) => {
    await apiFetch(`/api/reports/${id}`, { method: 'DELETE', token });
    if (activeReportId === id) setActiveReportId(null);
    await load();
  };

  const handleExport = async (r: ReportRecord, format: 'pdf' | 'docx') => {
    setError('');
    try {
      await downloadExportFile({
        token,
        format,
        sourceType: 'report',
        sourceId: r.id,
        fileName: r.title,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed.');
    }
  };

  if (!activeCase) return <div className="p-8 text-sm text-[#4E6058]">Select a case first.</div>;

  const activeReport = reports.find((r) => r.id === activeReportId) ?? reports[0] ?? null;

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-6xl mx-auto space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="font-display text-2xl font-medium text-[#122B21]">Reports &amp; drafting tools</h1>
          <p className="text-sm text-[#4E6058]">
            Generate structured agreement reviews, risk registers, timelines, student explanations, or opposing arguments with verified references and PDF/DOCX export.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setTplOpen(true)}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#122B21] bg-white border border-[#CED7D1] hover:bg-[#F3F6F4] rounded-lg whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5" /> Custom template
        </button>
      </div>

      {error && (
        <div role="alert" className="p-3.5 text-sm text-[#842029] bg-[#FDF2F2] border border-[#F1C9CC] rounded-lg">
          {error}
        </div>
      )}

      {/* Template selector */}
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {templates.map((tpl) => {
          const active = tpl.key === selectedTemplateKey;
          return (
            <div
              key={tpl.id}
              onClick={() => setSelectedTemplateKey(tpl.key)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') setSelectedTemplateKey(tpl.key);
              }}
              className={`p-4 rounded-xl border text-left transition-colors cursor-pointer ${
                active ? 'bg-[#F2F6F3] border-[#1B4332]' : 'bg-white border-[#DDE4DF] hover:bg-[#FAFBF9]'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <h2 className="font-medium text-sm text-[#122B21]">{tpl.name}</h2>
                {!tpl.isBuiltIn && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteTemplate(tpl.id);
                    }}
                    title="Delete custom template"
                    className="p-1 text-[#842029] hover:bg-[#FDF2F2] rounded"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                )}
              </div>
              <p className="mt-1 text-xs text-[#4E6058] leading-relaxed">{tpl.description || 'Custom prompt template'}</p>
            </div>
          );
        })}
      </div>

      {/* Generator bar */}
      <div className="bg-white border border-[#DDE4DF] rounded-xl p-4 space-y-3">
        <textarea
          value={focusNote}
          onChange={(e) => setFocusNote(e.target.value)}
          rows={2}
          placeholder="Optional focus instruction (e.g. 'Focus especially on the seat of arbitration and Section 73 damages')…"
          className="w-full px-3 py-2 text-sm border border-[#CED7D1] rounded-lg"
        />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-[#5E7068] tabular-nums">
              Scope: {selectedDocIds.length === 0 ? `All ${approvedCount} approved sources` : `${selectedDocIds.length} selected`}
            </span>
            <span className="text-[#8A9A92]">·</span>
            <div className="inline-flex p-0.5 bg-[#EEF2EF] rounded-md">
              <button
                type="button"
                onClick={() => setMode('gemini')}
                className={`px-2.5 py-1 rounded font-medium ${mode === 'gemini' ? 'bg-white text-[#122B21]' : 'text-[#4E6058]'}`}
              >
                Gemini
              </button>
              <button
                type="button"
                onClick={() => setMode('local_search')}
                className={`px-2.5 py-1 rounded font-medium ${mode === 'local_search' ? 'bg-white text-[#122B21]' : 'text-[#4E6058]'}`}
              >
                Local digest
              </button>
            </div>
            <select
              aria-label="Report language"
              value={language}
              onChange={(e) => setLanguage(e.target.value as LanguagePref)}
              className="px-2 py-1 border border-[#DDE4DF] rounded-md bg-[#FAFBF9]"
            >
              <option value="auto">Auto</option>
              <option value="en">English</option>
              <option value="hi">Hindi</option>
              <option value="hinglish">Hinglish</option>
            </select>
          </div>
          <button
            type="button"
            disabled={generating || approvedCount === 0}
            onClick={handleGenerate}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#1B4332] hover:bg-[#143326] disabled:opacity-50 rounded-lg whitespace-nowrap"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            {generating ? 'Generating…' : mode === 'gemini' ? 'Generate with Gemini' : 'Compile local digest'}
          </button>
        </div>
      </div>

      {/* Saved reports split */}
      {reports.length > 0 && (
        <div className="grid lg:grid-cols-12 gap-5 items-start">
          <div className="lg:col-span-4 bg-white border border-[#DDE4DF] rounded-xl divide-y divide-[#EAEFEA]">
            {reports.map((r) => (
              <div
                key={r.id}
                className={`p-3.5 flex items-start justify-between gap-2 ${
                  activeReport?.id === r.id ? 'bg-[#F2F6F3]' : 'hover:bg-[#FAFBF9]'
                }`}
              >
                <button type="button" onClick={() => setActiveReportId(r.id)} className="text-left min-w-0 flex-1">
                  <p className="text-xs font-medium text-[#122B21] truncate">{r.title}</p>
                  <p className="text-[11px] text-[#5E7068] tabular-nums mt-0.5">
                    {r.mode === 'gemini' ? r.modelUsed ?? 'Gemini' : 'Local digest'} · {r.citations.length} refs · {formatDate(r.createdAt)}
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => handleDeleteReport(r.id)}
                  className="p-1 text-[#842029] hover:bg-[#FDF2F2] rounded"
                  title="Delete report"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>

          <div className="lg:col-span-8 bg-white border border-[#DDE4DF] rounded-xl p-5 space-y-4">
            {activeReport && (
              <>
                <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-[#EAEFEA]">
                  <div>
                    <h2 className="font-display text-xl font-medium text-[#122B21]">{activeReport.title}</h2>
                    <p className="text-xs text-[#5E7068] tabular-nums">
                      {activeReport.mode === 'gemini'
                        ? `Generated by ${activeReport.modelUsed ?? 'Gemini'} · Verified citations`
                        : 'Local passage digest — not generated by Gemini'}{' '}
                      · {formatDate(activeReport.createdAt)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 text-xs">
                    <button
                      type="button"
                      onClick={() => handleExport(activeReport, 'pdf')}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-[#122B21] border border-[#CED7D1] hover:bg-[#F3F6F4] rounded-md"
                    >
                      <Download className="w-3.5 h-3.5" /> Export PDF
                    </button>
                    <button
                      type="button"
                      onClick={() => handleExport(activeReport, 'docx')}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-[#122B21] border border-[#CED7D1] hover:bg-[#F3F6F4] rounded-md"
                    >
                      <Download className="w-3.5 h-3.5" /> Export DOCX
                    </button>
                  </div>
                </div>
                {activeReport.structured && (
                  <StructuredAnswerView
                    structured={activeReport.structured}
                    citations={activeReport.citations}
                    onOpenCitation={onOpenCitation}
                  />
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* Custom template modal */}
      {tplOpen && (
        <div className="fixed inset-0 z-50 bg-black/35 flex items-center justify-center p-4">
          <form onSubmit={handleCreateTemplate} className="bg-white border border-[#DDE4DF] rounded-xl w-full max-w-lg p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-medium text-[#122B21]">New custom report template</h3>
              <button type="button" onClick={() => setTplOpen(false)} className="p-1 text-[#51625A]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <input
              type="text"
              required
              value={tplName}
              onChange={(e) => setTplName(e.target.value)}
              placeholder="Template name (e.g. Bail checklist)"
              className="w-full px-3 py-2 text-sm border border-[#CED7D1] rounded-lg"
            />
            <input
              type="text"
              value={tplDesc}
              onChange={(e) => setTplDesc(e.target.value)}
              placeholder="Short description"
              className="w-full px-3 py-2 text-sm border border-[#CED7D1] rounded-lg"
            />
            <textarea
              required
              minLength={10}
              value={tplInstructions}
              onChange={(e) => setTplInstructions(e.target.value)}
              rows={5}
              placeholder="Describe the exact sections, table columns, and distinctions you want the report to check…"
              className="w-full px-3 py-2 text-sm border border-[#CED7D1] rounded-lg"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setTplOpen(false)} className="px-3.5 py-2 text-xs text-[#4E6058]">
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-medium text-white bg-[#1B4332] hover:bg-[#143326] rounded-lg"
              >
                Save template
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
