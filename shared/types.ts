export type WorkspaceMode = 'live' | 'preview';

export type CaseRole = 'owner' | 'editor' | 'viewer';

export type DocCategory =
  | 'agreement'
  | 'legislation'
  | 'judgment'
  | 'case_record'
  | 'spreadsheet'
  | 'web_snapshot'
  | 'transcript'
  | 'other';

export type SourceKind = 'upload' | 'pasted' | 'web_snapshot' | 'media';

export type DocStatus =
  | 'queued'
  | 'extracting'
  | 'indexing'
  | 'ready'
  | 'needs_review'
  | 'failed';

export type ExecutionStatus =
  | 'unsigned_or_blank'
  | 'stamped_or_sd_unverified'
  | 'appears_dated_only'
  | 'unknown';

export type ApprovalStatus = 'approved' | 'pending' | 'rejected';

export type LanguagePref = 'auto' | 'en' | 'hi' | 'hinglish';

export type ClaimCategory =
  | 'obligation'
  | 'finding'
  | 'allegation'
  | 'optional'
  | 'target'
  | 'proposal'
  | 'fact'
  | 'exception'
  | 'conflict'
  | 'uncertainty';

export interface PublicConfig {
  supabaseUrl: string;
  supabasePublishableKey: string;
  supabaseConfigured: boolean;
  geminiConfigured: boolean;
  mode: WorkspaceMode;
}

export interface UserProfile {
  id: string;
  email: string;
  fullName: string;
  roleLabel: string;
  emailConfirmed?: boolean;
  isDemo?: boolean;
}

export interface UserSettings {
  userId: string;
  chatModel: string;
  visionModel: string;
  thinkingLevel: 'low' | 'medium' | 'high';
  defaultLanguage: LanguagePref;
  includeContrary: boolean;
  enableVisionOcr: boolean;
  maxPassages: number;
  updatedAt: string;
}

export interface CaseMember {
  caseId: string;
  userId: string;
  email: string;
  fullName: string;
  role: CaseRole;
  addedAt: string;
}

export interface CaseRecord {
  id: string;
  ownerId: string;
  title: string;
  referenceNo: string;
  jurisdiction: string;
  forum: string;
  description: string;
  relevantFrom: string | null;
  relevantTo: string | null;
  isSample: boolean;
  isArchived: boolean;
  createdAt: string;
  updatedAt: string;
  role: CaseRole;
  documentCount?: number;
}

export interface ReviewFlag {
  kind: 'uncertain_amount' | 'uncertain_name' | 'missing_price' | 'unsigned' | 'noisy_scan' | 'conflict_hint';
  label: string;
  excerpt: string;
  pageNumber?: number;
}

export interface BoundingBox {
  x: number; // 0..1 normalized
  y: number;
  width: number;
  height: number;
}

export interface DocumentVersion {
  id: string;
  documentId: string;
  versionNumber: number;
  fileName: string;
  sha256: string;
  sizeBytes: number;
  note: string;
  createdAt: string;
}

export interface DocumentPage {
  id: string;
  documentId: string;
  versionNumber: number;
  pageNumber: number;
  rawText: string;
  cleanedText: string;
  userCorrectedText: string | null;
  ocrMethod: 'native' | 'gemini_vision' | 'transcription' | 'manual' | 'web' | 'spreadsheet';
  qualityScore: number;
  needsVision: boolean;
  suppressedNoise: string[];
  flags: ReviewFlag[];
}

export interface DocumentChunk {
  id: string;
  documentId: string;
  caseId: string;
  versionNumber: number;
  pageNumber: number;
  chunkIndex: number;
  clauseRef: string;
  contentCleaned: string;
  charStart: number;
  charEnd: number;
  bbox: BoundingBox | null;
  timestampStart: number | null;
  timestampEnd: number | null;
  flags: ReviewFlag[];
  embedding?: number[] | null;
}

export interface DocumentRecord {
  id: string;
  caseId: string;
  uploadedBy: string;
  title: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sourceKind: SourceKind;
  docCategory: DocCategory;
  collectionName: string;
  tags: string[];
  jurisdiction: string;
  documentDate: string | null;
  storagePath: string | null;
  sha256: string;
  currentVersion: number;
  pageCount: number;
  status: DocStatus;
  progress: number;
  errorMessage: string | null;
  executionStatus: ExecutionStatus;
  reviewFlags: ReviewFlag[];
  approvalStatus: ApprovalStatus;
  sourceUrl: string | null;
  hasBinary?: boolean;
  isDeleted: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface IngestionJob {
  id: string;
  caseId: string;
  documentId: string;
  documentTitle: string;
  jobType: 'ingest' | 'reprocess' | 'web_refresh';
  stage: 'queued' | 'extracting' | 'cleaning' | 'chunking' | 'embedding' | 'completed' | 'failed';
  status: 'queued' | 'running' | 'paused' | 'completed' | 'failed';
  cursorIndex: number;
  totalItems: number;
  batchSize: number;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  nextRunAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface WebSnapshot {
  id: string;
  webSourceId: string;
  versionNumber: number;
  title: string;
  extractedText: string;
  sha256: string;
  httpStatus: number | null;
  fetchedAt: string;
}

export interface WebSource {
  id: string;
  caseId: string;
  url: string;
  sourceType: 'page' | 'sitemap';
  title: string;
  refreshSchedule: 'manual' | 'daily' | 'weekly';
  lastFetchedAt: string | null;
  lastStatus: string;
  lastError: string | null;
  approvalStatus: ApprovalStatus;
  documentId: string | null;
  snapshotCount?: number;
  latestSnapshot?: WebSnapshot | null;
  createdAt: string;
  updatedAt: string;
}

export interface VerifiedCitation {
  refNumber: number;
  claimId: string;
  evidenceId: string;
  chunkId: string;
  documentId: string;
  documentTitle: string;
  docCategory: DocCategory;
  sourceKind: SourceKind;
  sourceUrl: string | null;
  versionNumber: number;
  pageNumber: number;
  clauseRef: string;
  quote: string;
  charStart: number;
  charEnd: number;
  bbox: BoundingBox | null;
  timestampStart: number | null;
  timestampEnd: number | null;
  matchPrecision: 'exact' | 'normalized' | 'approximate';
  coordinatePrecision: 'bbox' | 'text_offset' | 'page_only';
  executionStatus: ExecutionStatus;
  flags: ReviewFlag[];
}

export interface AnswerSection {
  heading: string;
  format: 'paragraphs' | 'list' | 'table';
  paragraphs?: string[];
  items?: string[];
  tableHeaders?: string[];
  tableRows?: string[][];
}

export interface VerifiedClaim {
  id: string;
  statement: string;
  category: ClaimCategory;
  citationRefs: number[];
  uncertain: boolean;
}

export interface StructuredAnswer {
  greeting?: string;
  directAnswer: string;
  language: 'en' | 'hi' | 'hinglish';
  sections: AnswerSection[];
  claims: VerifiedClaim[];
  contraryNotes: string[];
  gapsAndUncertainties: string[];
  followUpSuggestions: string[];
  verificationSummary?: {
    checked: number;
    verified: number;
    omitted: number;
    retried: boolean;
  };
  batchCoverage?: {
    isBroadSummary: boolean;
    batchesProcessed: number;
    totalChunks: number;
  };
}

export interface ChatThread {
  id: string;
  caseId: string;
  userId: string;
  title: string;
  selectedDocumentIds: string[];
  createdAt: string;
  updatedAt: string;
  messageCount?: number;
  lastSnippet?: string;
}

export interface ChatMessage {
  id: string;
  threadId: string;
  caseId: string;
  userId: string;
  role: 'user' | 'assistant';
  content: string;
  structured: StructuredAnswer | null;
  citations: VerifiedCitation[];
  mode: 'gemini' | 'local_search' | 'error' | 'user';
  modelUsed: string | null;
  language: 'en' | 'hi' | 'hinglish';
  createdAt: string;
  updatedAt: string;
}

export interface SavedAnswer {
  id: string;
  caseId: string;
  userId: string;
  threadId: string | null;
  messageId: string | null;
  title: string;
  question: string;
  content: string;
  structured: StructuredAnswer | null;
  citations: VerifiedCitation[];
  note: string;
  createdAt: string;
}

export interface ReportTemplate {
  id: string;
  key: string;
  name: string;
  description: string;
  instructions: string;
  isBuiltIn: boolean;
}

export interface ReportRecord {
  id: string;
  caseId: string;
  userId: string;
  templateKey: string;
  title: string;
  selectedDocumentIds: string[];
  structured: StructuredAnswer | null;
  citations: VerifiedCitation[];
  mode: 'gemini' | 'local_search' | 'error';
  modelUsed: string | null;
  createdAt: string;
}

export interface DiscoveredModel {
  id: string;
  displayName: string;
  description: string;
  tierHint: 'standard' | 'paid' | 'specialized';
  recommended?: boolean;
}

export type ActiveNav =
  | 'research'
  | 'history'
  | 'saved'
  | 'knowledge'
  | 'cases'
  | 'websites'
  | 'reports'
  | 'settings';
