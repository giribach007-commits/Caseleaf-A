import crypto from 'node:crypto';
import type { BoundingBox, DocCategory, DocumentChunk, ReviewFlag, SourceKind } from '../../shared/types.ts';
import { extractReviewFlags } from './ocr-cleaner.ts';

export function classifyDocument(params: {
  title: string;
  fileName: string;
  sourceKind: SourceKind;
  sampleText: string;
}): DocCategory {
  if (params.sourceKind === 'web_snapshot') return 'web_snapshot';
  if (params.sourceKind === 'media') return 'transcript';

  const ext = params.fileName.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'xlsx' || ext === 'csv' || ext === 'xls') return 'spreadsheet';

  const combined = `${params.title} ${params.fileName} ${params.sampleText.slice(0, 2500)}`.toLowerCase();

  if (/\[\d{2}:\d{2}(?::\d{2})?\]/.test(params.sampleText) || /\btranscript\b/.test(combined)) {
    return 'transcript';
  }
  if (
    /\b(supreme court of india|high court of|hon'ble|coram:|appellant|respondent|writ petition|criminal appeal|civil appeal|judgment|judgement|order dated|nclt|nclat|scc\b|air\s+\d{4})\b/.test(
      combined
    )
  ) {
    return 'judgment';
  }
  if (
    /\b(act,\s*\d{4}|enacted by parliament|be it enacted|bare act|gazette of india|notification no\.|rules,\s*\d{4}|regulations,\s*\d{4}|indian contract act|bharatiya nyaya|arbitration and conciliation act)\b/.test(
      combined
    )
  ) {
    return 'legislation';
  }
  if (
    /\b(agreement|deed|memorandum of understanding|mou\b|lease|addendum|master services|nda\b|non-disclosure|indemnity|whereas|in witness whereof|party of the first part|hereby agrees)\b/.test(
      combined
    )
  ) {
    return 'agreement';
  }
  if (
    /\b(legal notice|reply notice|affidavit|plaint|written statement|arbitration petition|claimant|exhibit|annexure|fir\b|charge sheet|vakalatnama|email confirmation|ledger|log summary)\b/.test(
      combined
    )
  ) {
    return 'case_record';
  }
  return 'other';
}

const CLAUSE_HEADING_RE =
  /^(?:(clause|section|sec\.|article|art\.|schedule|annexure|part|chapter|rule|para(?:graph)?)\s+[0-9A-Za-z.()-]+|\d+(?:\.\d+){0,2}[.)]\s+[A-Z]|\[(\d{2}:\d{2}(?::\d{2})?)\])/i;

function parseTimestamp(label: string): number | null {
  const m = label.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  if (m[3] !== undefined) {
    return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  }
  return Number(m[1]) * 60 + Number(m[2]);
}

function detectClauseRef(paragraph: string, fallback: string): string {
  const firstLine = paragraph.split('\n')[0]?.trim() ?? '';
  const m = firstLine.match(
    /^((?:Clause|Section|Sec\.|Article|Schedule|Annexure|Part|Rule)\s+[0-9A-Za-z.()-]+(?:\s*[:—-]\s*[^.]{0,45})?|\d+(?:\.\d+){1,2}\.?\s+[A-Za-z][A-Za-z\s]{0,40})/i
  );
  if (m) return m[1].trim();
  const ts = firstLine.match(/^\[(\d{2}:\d{2}(?::\d{2})?)\]/);
  if (ts) return `Timestamp ${ts[1]}`;
  return fallback;
}

export function buildDocumentChunks(params: {
  caseId: string;
  documentId: string;
  versionNumber: number;
  pages: Array<{
    pageNumber: number;
    text: string;
    bboxHints?: Array<{ match: string; bbox: BoundingBox }>;
  }>;
  maxChunkChars?: number;
  overlapChars?: number;
}): DocumentChunk[] {
  const maxChars = params.maxChunkChars ?? 1050;
  const overlap = params.overlapChars ?? 160;
  const chunks: DocumentChunk[] = [];
  let chunkIndex = 0;

  for (const page of params.pages) {
    const text = page.text.trim();
    if (!text) continue;

    // Split into paragraphs while keeping provisos attached to their parent clause where possible
    const rawParas = text
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);

    const blocks: string[] = [];
    for (const para of rawParas) {
      const isProviso = /^(provided\s+that|provided\s+further|explanation|illustration)/i.test(para);
      if (isProviso && blocks.length > 0 && blocks[blocks.length - 1].length + para.length < maxChars * 1.25) {
        blocks[blocks.length - 1] = `${blocks[blocks.length - 1]}\n\n${para}`;
      } else {
        blocks.push(para);
      }
    }

    let current = '';
    let currentClause = `Page ${page.pageNumber}`;
    let searchCursor = 0;

    const flush = (content: string, clauseRef: string) => {
      const trimmed = content.trim();
      if (!trimmed) return;
      const anchor = trimmed.slice(0, Math.min(48, trimmed.length));
      const foundAt = text.indexOf(anchor, Math.max(0, searchCursor - overlap));
      const charStart = foundAt >= 0 ? foundAt : searchCursor;
      const charEnd = Math.min(text.length, charStart + trimmed.length);
      searchCursor = Math.max(searchCursor, charEnd - overlap);

      const timestamps = Array.from(trimmed.matchAll(/\[(\d{1,2}:\d{2}(?::\d{2})?)\]/g))
        .map((m) => parseTimestamp(m[1]))
        .filter((v): v is number => v !== null);
      const timestampStart = timestamps.length > 0 ? timestamps[0] : null;
      const timestampEnd = timestamps.length > 1 ? timestamps[timestamps.length - 1] : timestampStart;

      let bbox: BoundingBox | null = null;
      if (page.bboxHints) {
        const lower = trimmed.toLowerCase();
        const hit = page.bboxHints.find((h) => lower.includes(h.match.toLowerCase()));
        if (hit) bbox = hit.bbox;
      }

      const flags: ReviewFlag[] = extractReviewFlags(trimmed, page.pageNumber);

      chunks.push({
        id: crypto.randomUUID(),
        documentId: params.documentId,
        caseId: params.caseId,
        versionNumber: params.versionNumber,
        pageNumber: page.pageNumber,
        chunkIndex: chunkIndex++,
        clauseRef,
        contentCleaned: trimmed,
        charStart,
        charEnd,
        bbox,
        timestampStart,
        timestampEnd,
        flags,
        embedding: null,
      });
    };

    for (const block of blocks) {
      const startsNewClause = CLAUSE_HEADING_RE.test(block);
      const blockClause = detectClauseRef(block, currentClause);

      if (current && (current.length + block.length + 2 > maxChars || (startsNewClause && current.length > 420))) {
        flush(current, currentClause);
        const tail = current.length > overlap ? current.slice(-overlap).trim() : '';
        current = tail && !startsNewClause ? `${tail}\n\n${block}` : block;
        currentClause = blockClause;
      } else {
        if (!current) currentClause = blockClause;
        current = current ? `${current}\n\n${block}` : block;
      }

      // Hard-split unusually long single blocks
      while (current.length > maxChars * 1.4) {
        const splitAt = current.lastIndexOf(' ', maxChars);
        const cut = splitAt > 300 ? splitAt : maxChars;
        flush(current.slice(0, cut), currentClause);
        current = current.slice(Math.max(0, cut - overlap)).trim();
      }
    }

    if (current) {
      flush(current, currentClause);
    }
  }

  return chunks;
}
