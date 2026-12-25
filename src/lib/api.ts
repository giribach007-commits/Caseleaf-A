import type { ClaimCategory, DocCategory, DocStatus, ExecutionStatus } from '../../shared/types';

export class ApiError extends Error {
  status: number;
  data: Record<string, unknown>;

  constructor(message: string, status: number, data: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

export async function apiFetch<T>(
  path: string,
  options: {
    method?: string;
    token?: string | null;
    body?: unknown;
    formData?: FormData;
  } = {}
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  let body: BodyInit | undefined;
  if (options.formData) {
    body = options.formData;
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  const res = await fetch(path, {
    method: options.method ?? 'GET',
    headers,
    body,
  });

  const contentType = res.headers.get('content-type') ?? '';
  const data = contentType.includes('application/json') ? await res.json().catch(() => ({})) : {};

  if (!res.ok) {
    throw new ApiError(
      typeof data.error === 'string' ? data.error : `Request failed (${res.status}).`,
      res.status,
      data
    );
  }
  return data as T;
}

export async function downloadExportFile(params: {
  token: string;
  format: 'pdf' | 'docx';
  sourceType: 'report' | 'saved_answer' | 'message';
  sourceId: string;
  fileName: string;
}): Promise<void> {
  const res = await fetch('/api/export', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      format: params.format,
      sourceType: params.sourceType,
      sourceId: params.sourceId,
    }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(data.error || 'Export failed.', res.status, data);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${params.fileName.replace(/[^a-zA-Z0-9._\-\s]/g, '_').slice(0, 80)}.${params.format}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export async function computeFileSha256(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function safeExternalHref(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    if (raw.startsWith('/api/')) return raw;
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function formatTimestamp(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || Number.isNaN(sec)) return '';
  const total = Math.max(0, Math.floor(sec));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function categoryLabel(cat: DocCategory): string {
  const map: Record<DocCategory, string> = {
    agreement: 'Agreement',
    legislation: 'Legislation',
    judgment: 'Judgment',
    case_record: 'Case record',
    spreadsheet: 'Spreadsheet',
    web_snapshot: 'Web snapshot',
    transcript: 'Transcript',
    other: 'Document',
  };
  return map[cat] ?? 'Document';
}

export function statusLabel(status: DocStatus): { text: string; tone: string } {
  switch (status) {
    case 'ready':
      return { text: 'Ready', tone: 'text-[#166534]' };
    case 'needs_review':
      return { text: 'Needs review', tone: 'text-[#8F6400]' };
    case 'queued':
      return { text: 'Queued', tone: 'text-[#4E6058]' };
    case 'extracting':
      return { text: 'Extracting', tone: 'text-[#1B4332]' };
    case 'indexing':
      return { text: 'Indexing', tone: 'text-[#1B4332]' };
    case 'failed':
      return { text: 'Failed', tone: 'text-[#991B1B]' };
  }
}

export function executionLabel(status: ExecutionStatus): string {
  switch (status) {
    case 'unsigned_or_blank':
      return 'Unsigned / blank signature lines';
    case 'stamped_or_sd_unverified':
      return 'Sd/- or stamp only (unverified)';
    case 'appears_dated_only':
      return 'Dated text only (signature unverified)';
    case 'unknown':
      return 'Not verified';
  }
}

export function claimCategoryLabel(cat: ClaimCategory): { label: string; tone: string } {
  const map: Record<ClaimCategory, { label: string; tone: string }> = {
    obligation: { label: 'Obligation', tone: 'text-[#1B4332]' },
    finding: { label: 'Finding', tone: 'text-[#166534]' },
    allegation: { label: 'Allegation', tone: 'text-[#8F6400]' },
    optional: { label: 'Optional service', tone: 'text-[#4E6058]' },
    target: { label: 'Target (non-binding)', tone: 'text-[#4E6058]' },
    proposal: { label: 'Proposal', tone: 'text-[#4E6058]' },
    fact: { label: 'Record fact', tone: 'text-[#14221C]' },
    exception: { label: 'Exception / proviso', tone: 'text-[#7B5D1F]' },
    conflict: { label: 'Conflict', tone: 'text-[#991B1B]' },
    uncertainty: { label: 'Uncertain / gap', tone: 'text-[#8F6400]' },
  };
  return map[cat] ?? { label: 'Note', tone: 'text-[#4E6058]' };
}
