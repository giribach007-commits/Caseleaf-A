import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { DocumentPage, DocumentRecord, VerifiedCitation } from '../../shared/types';
import {
  apiFetch,
  categoryLabel,
  executionLabel,
  formatTimestamp,
  safeExternalHref,
} from '../lib/api';
import { PdfPageCanvas } from './PdfPageCanvas';

export interface SourceViewerTarget {
  documentId: string;
  pageNumber?: number;
  citation?: VerifiedCitation | null;
}

interface SourceViewerProps {
  token: string;
  target: SourceViewerTarget | null;
  onClose: () => void;
}

type ViewerTab = 'original' | 'cleaned' | 'raw';

function renderHighlightedText(text: string, quote?: string) {
  if (!quote || quote.trim().length < 6) {
    return <span>{text}</span>;
  }
  const needle = quote.trim().slice(0, 120);
  const lowerText = text.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  let idx = lowerText.indexOf(lowerNeedle);
  let matchLen = needle.length;

  // Fallback to first 36-char anchor when quote has minor whitespace variance
  if (idx < 0 && lowerNeedle.length > 36) {
    const anchor = lowerNeedle.slice(0, 36);
    idx = lowerText.indexOf(anchor);
    matchLen = Math.min(needle.length, text.length - Math.max(0, idx));
  }

  if (idx < 0) return <span>{text}</span>;

  return (
    <>
      <span>{text.slice(0, idx)}</span>
      <mark className="bg-[#F4E3B5] text-[#14221C] px-0.5 rounded-[2px]">
        {text.slice(idx, idx + matchLen)}
      </mark>
      <span>{text.slice(idx + matchLen)}</span>
    </>
  );
}

export function SourceViewer({ token, target, onClose }: SourceViewerProps) {
  const [doc, setDoc] = useState<DocumentRecord | null>(null);
  const [pages, setPages] = useState<DocumentPage[]>([]);
  const [pageNumber, setPageNumber] = useState(1);
  const [tab, setTab] = useState<ViewerTab>('original');
  const [signedUrl, setSignedUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const mediaRef = useRef<HTMLAudioElement | HTMLVideoElement | null>(null);

  useEffect(() => {
    if (!target) return;
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError('');
      setSignedUrl(null);
      try {
        const res = await apiFetch<{ document: DocumentRecord; pages: DocumentPage[] }>(
          `/api/documents/${target!.documentId}`,
          { token }
        );
        if (cancelled) return;
        setDoc(res.document);
        setPages(res.pages);
        const startPage = target!.pageNumber ?? target!.citation?.pageNumber ?? 1;
        setPageNumber(Math.min(Math.max(1, startPage), Math.max(1, res.pages.length)));

        const isPdf = res.document.mimeType === 'application/pdf';
        const isImage = res.document.mimeType.startsWith('image/');
        const isMedia =
          res.document.mimeType.startsWith('audio/') || res.document.mimeType.startsWith('video/');

        if (res.document.hasBinary && (isPdf || isImage || isMedia)) {
          try {
            const dl = await apiFetch<{ url: string; expiresIn: number }>(
              `/api/documents/${res.document.id}/download-url`,
              { method: 'POST', token }
            );
            if (!cancelled) {
              setSignedUrl(safeExternalHref(dl.url));
              setTab(isPdf || isImage ? 'original' : 'cleaned');
            }
          } catch {
            if (!cancelled) setTab('cleaned');
          }
        } else {
          setTab('cleaned');
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Unable to load document.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [target?.documentId, target?.pageNumber, target?.citation?.refNumber, token]);

  useEffect(() => {
    if (target?.citation?.timestampStart !== null && target?.citation?.timestampStart !== undefined && mediaRef.current) {
      mediaRef.current.currentTime = target.citation.timestampStart;
    }
  }, [target?.citation?.timestampStart, signedUrl]);

  const currentPage = useMemo(
    () => pages.find((p) => p.pageNumber === pageNumber) ?? pages[0] ?? null,
    [pages, pageNumber]
  );

  if (!target) return null;

  const isPdf = doc?.mimeType === 'application/pdf';
  const isImage = doc?.mimeType.startsWith('image/');
  const isAudio = doc?.mimeType.startsWith('audio/');
  const isVideo = doc?.mimeType.startsWith('video/');
  const cite = target.citation ?? null;
  const activeBbox =
    cite && cite.pageNumber === pageNumber && cite.bbox ? cite.bbox : null;
  const safeSourceUrl = safeExternalHref(doc?.sourceUrl);

  const jumpToTimestamp = (sec: number) => {
    if (mediaRef.current) {
      mediaRef.current.currentTime = sec;
      mediaRef.current.play().catch(() => undefined);
    }
  };

  return (
    <aside
      aria-label="Source viewer"
      className="fixed inset-y-0 right-0 z-40 w-full sm:w-[430px] xl:w-[470px] lg:static lg:z-auto bg-white border-l border-[#DDE4DF] flex flex-col h-full shrink-0"
    >
      {/* Header */}
      <div className="px-4 py-3.5 border-b border-[#DDE4DF] flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <FileText className="w-4 h-4 text-[#1B4332] shrink-0" />
            <h3 className="font-display text-base font-medium text-[#122B21] truncate">
              {doc?.title ?? 'Loading source…'}
            </h3>
          </div>
          {doc && (
            <p className="mt-0.5 text-xs text-[#5E7068] truncate tabular-nums">
              {categoryLabel(doc.docCategory)} · v{doc.currentVersion} · {pages.length} page
              {pages.length === 1 ? '' : 's'}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close source viewer"
          className="p-1.5 text-[#51625A] hover:text-[#14221C] hover:bg-[#F2F6F3] rounded-md shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Controls */}
      {doc && (
        <div className="px-4 py-2.5 border-b border-[#EAEFEA] bg-[#FAFBF9] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1 p-0.5 bg-[#EAEFEA] rounded-md text-xs">
            {(isPdf || isImage) && signedUrl && (
              <button
                type="button"
                onClick={() => setTab('original')}
                className={`px-2.5 py-1 rounded font-medium transition-colors whitespace-nowrap ${
                  tab === 'original' ? 'bg-white text-[#122B21]' : 'text-[#4E6058] hover:text-[#122B21]'
                }`}
              >
                Original
              </button>
            )}
            <button
              type="button"
              onClick={() => setTab('cleaned')}
              className={`px-2.5 py-1 rounded font-medium transition-colors whitespace-nowrap ${
                tab === 'cleaned' ? 'bg-white text-[#122B21]' : 'text-[#4E6058] hover:text-[#122B21]'
              }`}
            >
              Cleaned text
            </button>
            <button
              type="button"
              onClick={() => setTab('raw')}
              className={`px-2.5 py-1 rounded font-medium transition-colors whitespace-nowrap ${
                tab === 'raw' ? 'bg-white text-[#122B21]' : 'text-[#4E6058] hover:text-[#122B21]'
              }`}
            >
              Raw OCR
            </button>
          </div>

          <div className="flex items-center gap-2">
            {pages.length > 1 && (
              <div className="flex items-center gap-1 text-xs tabular-nums text-[#1F312A]">
                <button
                  type="button"
                  disabled={pageNumber <= 1}
                  onClick={() => setPageNumber((p) => Math.max(1, p - 1))}
                  aria-label="Previous page"
                  className="p-1 hover:bg-[#EAEFEA] disabled:opacity-40 rounded"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span>
                  {pageNumber} / {pages.length}
                </span>
                <button
                  type="button"
                  disabled={pageNumber >= pages.length}
                  onClick={() => setPageNumber((p) => Math.min(pages.length, p + 1))}
                  aria-label="Next page"
                  className="p-1 hover:bg-[#EAEFEA] disabled:opacity-40 rounded"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {signedUrl && (
              <a
                href={signedUrl.includes('?') ? `${signedUrl}&download=1` : signedUrl}
                download={doc.fileName}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs text-[#1B4332] hover:underline whitespace-nowrap"
                title="Expiring private download link"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Original</span>
              </a>
            )}
          </div>
        </div>
      )}

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {loading && <p className="text-sm text-[#4E6058]">Loading source pages…</p>}
        {error && (
          <div className="p-3 text-sm text-[#842029] bg-[#FDF2F2] border border-[#F1C9CC] rounded-lg">
            {error}
          </div>
        )}

        {/* Citation verification box */}
        {cite && doc && (
          <div className="p-3 bg-[#FBF7EC] border border-[#E3D1A3] rounded-lg space-y-1.5 text-xs">
            <div className="flex items-center justify-between gap-2 text-[#7B5D1F] font-semibold">
              <span className="font-mono tabular-nums">
                Reference [{cite.refNumber}] · Page {cite.pageNumber}
                {cite.timestampStart !== null ? ` · ${formatTimestamp(cite.timestampStart)}` : ''}
              </span>
              <span>
                {cite.versionNumber === doc.currentVersion
                  ? `Matches v${doc.currentVersion}`
                  : `Cited v${cite.versionNumber}`}
              </span>
            </div>
            <p className="text-[#2C2412] italic leading-relaxed">“{cite.quote}”</p>
            <p className="text-[11px] text-[#6B5424]">
              Quote match: {cite.matchPrecision} ·{' '}
              {cite.coordinatePrecision === 'bbox'
                ? 'Region highlighted on original page'
                : 'Exact coordinate precision is unavailable; showing highlighted quote in page text.'}
            </p>
          </div>
        )}

        {/* Web snapshot info */}
        {doc?.sourceKind === 'web_snapshot' && (
          <div className="p-3 bg-[#F3F6F4] border border-[#DDE4DF] rounded-lg text-xs space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-[#122B21]">Web snapshot</span>
              <span className="text-[#4E6058]">Approval: {doc.approvalStatus}</span>
            </div>
            {safeSourceUrl && (
              <a
                href={safeSourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[#1B4332] hover:underline break-all"
              >
                <span>{safeSourceUrl}</span>
                <ExternalLink className="w-3 h-3 shrink-0" />
              </a>
            )}
          </div>
        )}

        {/* Execution & review flags */}
        {doc && (doc.executionStatus !== 'unknown' || (currentPage?.flags.length ?? 0) > 0) && (
          <div className="p-3 bg-[#FAFBF9] border border-[#DDE4DF] rounded-lg text-xs space-y-1.5">
            {doc.executionStatus !== 'unknown' && (
              <p className="text-[#4E3B14]">
                <span className="font-semibold">Execution status:</span> {executionLabel(doc.executionStatus)}
              </p>
            )}
            {currentPage?.flags.map((flag, idx) => (
              <div key={idx} className="flex items-start gap-1.5 text-[#7B5D1F]">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>
                  {flag.label} <span className="font-mono text-[11px] text-[#5E7068]">({flag.excerpt})</span>
                </span>
              </div>
            ))}
          </div>
        )}

        {/* Media player if audio/video binary is present */}
        {signedUrl && isAudio && (
          <audio ref={mediaRef as never} controls src={signedUrl} className="w-full" />
        )}
        {signedUrl && isVideo && (
          <video ref={mediaRef as never} controls src={signedUrl} className="w-full rounded-lg border border-[#DDE4DF]" />
        )}

        {/* Main renderer */}
        {!loading && doc && tab === 'original' && signedUrl && isPdf && (
          <div className="space-y-2">
            <PdfPageCanvas
              url={signedUrl}
              pageNumber={pageNumber}
              highlightBox={activeBbox}
              onError={() => setTab('cleaned')}
            />
            {!activeBbox && cite && cite.pageNumber === pageNumber && (
              <p className="text-[11px] text-[#5E7068]">
                Exact bounding-box coordinates are unavailable for this passage. Switch to Cleaned text to view the highlighted quote.
              </p>
            )}
          </div>
        )}

        {!loading && doc && tab === 'original' && signedUrl && isImage && (
          <div className="relative border border-[#DDE4DF] rounded-lg overflow-hidden bg-[#FAFBF9]">
            <img
              src={signedUrl}
              alt={doc.title}
              referrerPolicy="no-referrer"
              className="w-full h-auto block"
            />
            {activeBbox && (
              <div
                className="pointer-events-none absolute border border-[#B08938] bg-[#E8C56B]/30"
                style={{
                  left: `${activeBbox.x * 100}%`,
                  top: `${activeBbox.y * 100}%`,
                  width: `${activeBbox.width * 100}%`,
                  height: `${activeBbox.height * 100}%`,
                }}
              />
            )}
          </div>
        )}

        {!loading && currentPage && (tab === 'cleaned' || tab === 'raw') && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#5E7068] tabular-nums">
              <span>
                Method: {currentPage.ocrMethod.replace('_', ' ')} · Clarity:{' '}
                {Math.round(currentPage.qualityScore * 100)}%
              </span>
              {currentPage.userCorrectedText !== null && tab === 'cleaned' && (
                <span className="text-[#166534] font-medium">Includes manual OCR correction</span>
              )}
            </div>

            {tab === 'cleaned' && doc?.docCategory === 'transcript' ? (
              <div className="space-y-2.5 text-[13px] leading-relaxed text-[#1F312A]">
                {(currentPage.userCorrectedText ?? currentPage.cleanedText)
                  .split(/\n+/)
                  .filter(Boolean)
                  .map((line, i) => {
                    const tsMatch = line.match(/^\[(\d{1,2}):(\d{2})(?::(\d{2}))?\]\s*(.*)$/);
                    if (!tsMatch) {
                      return (
                        <p key={i} className="whitespace-pre-wrap">
                          {renderHighlightedText(line, cite?.quote)}
                        </p>
                      );
                    }
                    const secs =
                      tsMatch[3] !== undefined
                        ? Number(tsMatch[1]) * 3600 + Number(tsMatch[2]) * 60 + Number(tsMatch[3])
                        : Number(tsMatch[1]) * 60 + Number(tsMatch[2]);
                    return (
                      <div key={i} className="flex items-start gap-2.5">
                        <button
                          type="button"
                          onClick={() => jumpToTimestamp(secs)}
                          className="font-mono text-[11px] tabular-nums text-[#7B5D1F] hover:underline shrink-0 pt-0.5"
                        >
                          {formatTimestamp(secs)}
                        </button>
                        <p className="flex-1">{renderHighlightedText(tsMatch[4], cite?.quote)}</p>
                      </div>
                    );
                  })}
              </div>
            ) : (
              <pre className="whitespace-pre-wrap font-sans text-[13px] leading-[1.68] text-[#1F312A] bg-[#FAFBF9] border border-[#EAEFEA] rounded-lg p-3.5">
                {tab === 'raw'
                  ? renderHighlightedText(currentPage.rawText || '(No raw text extracted)', cite?.quote)
                  : renderHighlightedText(
                      currentPage.userCorrectedText ?? currentPage.cleanedText ?? '(Empty page)',
                      cite?.quote
                    )}
              </pre>
            )}

            {tab === 'raw' && currentPage.suppressedNoise.length > 0 && (
              <div className="text-xs text-[#5E7068] space-y-1 pt-1">
                <p className="font-medium text-[#1F312A]">
                  Suppressed from cleaned view ({currentPage.suppressedNoise.length})
                </p>
                <ul className="list-disc pl-4 space-y-0.5 text-[11px]">
                  {currentPage.suppressedNoise.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
