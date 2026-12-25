import crypto from 'node:crypto';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import type { BoundingBox, SourceKind } from '../../shared/types.ts';
import { isGeminiConfigured, MAX_UPLOAD_BYTES } from './env.ts';
import { ocrMediaWithVision, transcribeMedia } from './gemini.ts';
import { assessTextQuality } from './ocr-cleaner.ts';

export const ALLOWED_EXTENSIONS = new Set([
  'pdf',
  'docx',
  'txt',
  'md',
  'markdown',
  'csv',
  'xlsx',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'mp3',
  'wav',
  'm4a',
  'mp4',
  'webm',
]);

export const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
  'text/markdown',
  'text/x-markdown',
  'text/csv',
  'application/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'image/png',
  'image/jpeg',
  'image/webp',
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/mp4',
  'audio/x-m4a',
  'audio/webm',
  'video/mp4',
  'video/webm',
  'application/octet-stream', // checked against extension
]);

export interface ValidatedFile {
  safeName: string;
  extension: string;
  mimeType: string;
  sourceKind: SourceKind;
}

export function sanitizeFileName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? 'document.txt';
  const cleaned = base.replace(/[^a-zA-Z0-9._\-\s()]/g, '_').replace(/\s+/g, ' ').trim();
  return (cleaned || 'document.txt').slice(0, 140);
}

export function validateUploadMeta(params: {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}): { ok: true; file: ValidatedFile } | { ok: false; error: string } {
  const safeName = sanitizeFileName(params.fileName);
  const extension = safeName.includes('.') ? safeName.split('.').pop()!.toLowerCase() : '';
  if (!extension || !ALLOWED_EXTENSIONS.has(extension)) {
    return {
      ok: false,
      error: `Unsupported file type ".${extension || 'unknown'}". Supported formats: PDF, DOCX, TXT, MD, CSV, XLSX, PNG, JPG, WEBP, MP3, WAV, M4A, MP4, WEBM.`,
    };
  }
  if (!Number.isFinite(params.sizeBytes) || params.sizeBytes <= 0) {
    return { ok: false, error: 'File appears to be empty.' };
  }
  if (params.sizeBytes > MAX_UPLOAD_BYTES) {
    return { ok: false, error: 'File exceeds the 25 MB upload limit.' };
  }
  const normalizedMime = (params.mimeType || 'application/octet-stream').toLowerCase().split(';')[0].trim();
  if (!ALLOWED_MIME_TYPES.has(normalizedMime)) {
    return { ok: false, error: `MIME type "${normalizedMime}" is not allowed.` };
  }

  const inferredMime = inferMimeFromExtension(extension);
  const finalMime = normalizedMime === 'application/octet-stream' ? inferredMime : normalizedMime;
  const isMedia = ['mp3', 'wav', 'm4a', 'mp4', 'webm'].includes(extension);

  return {
    ok: true,
    file: {
      safeName,
      extension,
      mimeType: finalMime,
      sourceKind: isMedia ? 'media' : 'upload',
    },
  };
}

export function inferMimeFromExtension(ext: string): string {
  switch (ext.toLowerCase()) {
    case 'pdf':
      return 'application/pdf';
    case 'docx':
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    case 'md':
    case 'markdown':
      return 'text/markdown';
    case 'csv':
      return 'text/csv';
    case 'xlsx':
      return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    case 'mp3':
      return 'audio/mpeg';
    case 'wav':
      return 'audio/wav';
    case 'm4a':
      return 'audio/mp4';
    case 'mp4':
      return 'video/mp4';
    case 'webm':
      return 'video/webm';
    default:
      return 'text/plain';
  }
}

export function sha256Buffer(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export interface ExtractedPage {
  pageNumber: number;
  rawText: string;
  ocrMethod: 'native' | 'gemini_vision' | 'transcription' | 'manual' | 'web' | 'spreadsheet';
  bboxHints?: Array<{ match: string; bbox: BoundingBox }>;
}

export interface ExtractionResult {
  pages: ExtractedPage[];
  warning?: string;
}

function splitLongTextIntoPages(text: string, charsPerPage = 3200): string[] {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [''];
  if (normalized.includes('\f')) {
    return normalized
      .split('\f')
      .map((p) => p.trim())
      .filter(Boolean);
  }
  const pages: string[] = [];
  let cursor = 0;
  while (cursor < normalized.length) {
    let end = Math.min(normalized.length, cursor + charsPerPage);
    if (end < normalized.length) {
      const breakAt = normalized.lastIndexOf('\n\n', end);
      if (breakAt > cursor + charsPerPage * 0.55) {
        end = breakAt;
      }
    }
    pages.push(normalized.slice(cursor, end).trim());
    cursor = end;
  }
  return pages.length > 0 ? pages : [''];
}

function decodeXml(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

async function extractXlsxPages(buffer: Buffer): Promise<ExtractedPage[]> {
  const zip = await JSZip.loadAsync(buffer);
  const sharedStringsFile = zip.file('xl/sharedStrings.xml');
  const sharedStrings: string[] = [];
  if (sharedStringsFile) {
    const xml = await sharedStringsFile.async('string');
    const siMatches = xml.matchAll(/<si[\s>][\s\S]*?<\/si>/g);
    for (const m of siMatches) {
      const parts = Array.from(m[0].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)).map((t) => decodeXml(t[1]));
      sharedStrings.push(parts.join(''));
    }
  }

  const sheetPaths = Object.keys(zip.files)
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .slice(0, 15);

  const pages: ExtractedPage[] = [];
  let pageNumber = 1;
  for (const sheetPath of sheetPaths) {
    const sheetXml = await zip.file(sheetPath)!.async('string');
    const rows: string[] = [];
    const rowMatches = sheetXml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g);
    for (const rm of rowMatches) {
      const cells: string[] = [];
      const cellMatches = rm[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g);
      for (const cm of cellMatches) {
        const attrs = cm[1];
        const inner = cm[2];
        const isShared = /t="s"/.test(attrs);
        const isInline = /t="inlineStr"/.test(attrs);
        let value = '';
        if (isInline) {
          const t = inner.match(/<t[^>]*>([\s\S]*?)<\/t>/);
          value = t ? decodeXml(t[1]) : '';
        } else {
          const v = inner.match(/<v>([\s\S]*?)<\/v>/);
          if (v) {
            value = isShared ? (sharedStrings[Number(v[1])] ?? '') : decodeXml(v[1]);
          }
        }
        cells.push(value.replace(/\s+/g, ' ').trim());
      }
      if (cells.some(Boolean)) {
        rows.push(cells.join(' | '));
      }
      if (rows.length >= 250) break;
    }
    const label = sheetPath.split('/').pop()?.replace('.xml', '') ?? `Sheet ${pageNumber}`;
    pages.push({
      pageNumber: pageNumber++,
      rawText: `Schedule ${label.toUpperCase()}\n\n${rows.join('\n')}`,
      ocrMethod: 'spreadsheet',
    });
  }
  return pages.length > 0 ? pages : [{ pageNumber: 1, rawText: '', ocrMethod: 'spreadsheet' }];
}

async function extractPdfPages(
  buffer: Buffer,
  options: { enableVisionOcr: boolean; visionModel?: string }
): Promise<ExtractionResult> {
  const pages: ExtractedPage[] = [];
  let warning: string | undefined;

  try {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const loadingTask = pdfjs.getDocument({
      data: new Uint8Array(buffer),
      useSystemFonts: true,
      disableFontFace: true,
    });
    const pdfDoc = await loadingTask.promise;
    const total = Math.min(pdfDoc.numPages, 60);
    if (pdfDoc.numPages > 60) {
      warning = `Indexed first 60 of ${pdfDoc.numPages} pages to stay within processing limits.`;
    }

    for (let i = 1; i <= total; i++) {
      const page = await pdfDoc.getPage(i);
      const textContent = await page.getTextContent();
      const lines: string[] = [];
      let currentLine = '';
      for (const item of textContent.items) {
        if ('str' in item) {
          currentLine += item.str;
          if ('hasEOL' in item && item.hasEOL) {
            lines.push(currentLine.trimEnd());
            currentLine = '';
          } else {
            currentLine += ' ';
          }
        }
      }
      if (currentLine.trim()) lines.push(currentLine.trimEnd());
      const rawText = lines.join('\n').trim();
      pages.push({ pageNumber: i, rawText, ocrMethod: 'native' });
    }
  } catch {
    // Graceful fallback if PDF cannot be parsed natively (e.g., encrypted or scanned binary)
    pages.push({ pageNumber: 1, rawText: '', ocrMethod: 'native' });
    warning = 'Native PDF text could not be read directly.';
  }

  // Check if entire PDF looks scanned/unclear and vision OCR is enabled & available
  const unclearPages = pages.filter((p) => assessTextQuality(p.rawText).needsVision);
  if (unclearPages.length > 0 && options.enableVisionOcr && isGeminiConfigured() && buffer.byteLength <= 10 * 1024 * 1024) {
    try {
      const visionText = await ocrMediaWithVision({
        base64Data: buffer.toString('base64'),
        mimeType: 'application/pdf',
        model: options.visionModel,
      });
      if (visionText.length > 40) {
        const split = splitLongTextIntoPages(visionText, 3200);
        return {
          pages: split.map((txt, idx) => ({
            pageNumber: idx + 1,
            rawText: txt,
            ocrMethod: 'gemini_vision',
          })),
          warning,
        };
      }
    } catch {
      warning = 'Gemini vision OCR could not run for unclear pages; native text preserved for review.';
    }
  } else if (unclearPages.length === pages.length && pages.every((p) => p.rawText.trim().length < 20)) {
    warning = isGeminiConfigured()
      ? 'This PDF appears to be scanned with little embedded text. Review and edit extracted pages in Knowledge base.'
      : 'This PDF appears to be scanned with little embedded text. Connect GEMINI_API_KEY for vision OCR or paste corrected text manually.';
  }

  return { pages, warning };
}

export async function extractDocumentContent(params: {
  buffer: Buffer;
  extension: string;
  mimeType: string;
  enableVisionOcr: boolean;
  visionModel?: string;
}): Promise<ExtractionResult> {
  const ext = params.extension.toLowerCase();

  if (ext === 'txt' || ext === 'md' || ext === 'markdown' || ext === 'csv') {
    const raw = params.buffer.toString('utf8');
    const chunks = splitLongTextIntoPages(raw, 3400);
    return {
      pages: chunks.map((text, idx) => ({
        pageNumber: idx + 1,
        rawText: text,
        ocrMethod: ext === 'csv' ? 'spreadsheet' : 'native',
      })),
    };
  }

  if (ext === 'docx') {
    const result = await mammoth.extractRawText({ buffer: params.buffer });
    const chunks = splitLongTextIntoPages(result.value ?? '', 3400);
    return {
      pages: chunks.map((text, idx) => ({
        pageNumber: idx + 1,
        rawText: text,
        ocrMethod: 'native',
      })),
    };
  }

  if (ext === 'xlsx') {
    const pages = await extractXlsxPages(params.buffer);
    return { pages };
  }

  if (ext === 'pdf') {
    return extractPdfPages(params.buffer, {
      enableVisionOcr: params.enableVisionOcr,
      visionModel: params.visionModel,
    });
  }

  if (['png', 'jpg', 'jpeg', 'webp'].includes(ext)) {
    if (params.enableVisionOcr && isGeminiConfigured()) {
      try {
        const text = await ocrMediaWithVision({
          base64Data: params.buffer.toString('base64'),
          mimeType: params.mimeType,
          model: params.visionModel,
        });
        return {
          pages: [{ pageNumber: 1, rawText: text, ocrMethod: 'gemini_vision' }],
        };
      } catch {
        return {
          pages: [{ pageNumber: 1, rawText: '', ocrMethod: 'manual' }],
          warning: 'Gemini vision OCR failed on this image. Enter text manually in Correct OCR or retry later.',
        };
      }
    }
    return {
      pages: [{ pageNumber: 1, rawText: '', ocrMethod: 'manual' }],
      warning: 'Image stored safely. Connect GEMINI_API_KEY for automatic OCR or add a transcript via Correct OCR.',
    };
  }

  if (['mp3', 'wav', 'm4a', 'mp4', 'webm'].includes(ext)) {
    if (isGeminiConfigured()) {
      try {
        const text = await transcribeMedia({
          base64Data: params.buffer.toString('base64'),
          mimeType: params.mimeType,
        });
        const chunks = splitLongTextIntoPages(text, 3400);
        return {
          pages: chunks.map((t, idx) => ({
            pageNumber: idx + 1,
            rawText: t,
            ocrMethod: 'transcription',
          })),
        };
      } catch {
        return {
          pages: [{ pageNumber: 1, rawText: '', ocrMethod: 'manual' }],
          warning: 'Audio/video transcription failed. Retry or paste a transcript via Correct OCR.',
        };
      }
    }
    return {
      pages: [{ pageNumber: 1, rawText: '', ocrMethod: 'manual' }],
      warning: 'Media stored safely. Connect GEMINI_API_KEY for timestamped transcription or add text via Correct OCR.',
    };
  }

  return {
    pages: [{ pageNumber: 1, rawText: params.buffer.toString('utf8'), ocrMethod: 'native' }],
  };
}
