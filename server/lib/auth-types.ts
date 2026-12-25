import type {
  ApprovalStatus,
  CaseMember,
  CaseRecord,
  CaseRole,
  ChatMessage,
  ChatThread,
  DocCategory,
  DocumentChunk,
  DocumentPage,
  DocumentRecord,
  DocumentVersion,
  IngestionJob,
  ReportRecord,
  ReportTemplate,
  SavedAnswer,
  StructuredAnswer,
  UserProfile,
  UserSettings,
  VerifiedCitation,
  WebSnapshot,
  WebSource,
} from '../../shared/types.ts';

export interface AuthContext {
  user: UserProfile;
  accessToken: string;
}

export interface CreateCaseInput {
  title: string;
  referenceNo?: string;
  jurisdiction?: string;
  forum?: string;
  description?: string;
  relevantFrom?: string | null;
  relevantTo?: string | null;
  isSample?: boolean;
}

export interface CreateDocumentInput {
  caseId: string;
  title: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sourceKind: 'upload' | 'pasted' | 'web_snapshot' | 'media';
  collectionName?: string;
  tags?: string[];
  jurisdiction?: string;
  documentDate?: string | null;
  sha256: string;
  approvalStatus?: ApprovalStatus;
  sourceUrl?: string | null;
  storagePath?: string | null;
  docCategory?: DocCategory;
  forceNewVersionOfId?: string;
}

export interface WorkspaceStore {
  readonly mode: 'live' | 'preview';

  // Auth & Profile
  verifyBearerToken(token: string): Promise<AuthContext | null>;
  getProfile(auth: AuthContext): Promise<UserProfile>;
  updateProfile(auth: AuthContext, patch: { fullName?: string; roleLabel?: string }): Promise<UserProfile>;
  getSettings(auth: AuthContext): Promise<UserSettings>;
  updateSettings(auth: AuthContext, patch: Partial<Omit<UserSettings, 'userId' | 'updatedAt'>>): Promise<UserSettings>;

  // Cases & Membership
  listCases(auth: AuthContext, includeArchived?: boolean): Promise<CaseRecord[]>;
  getCase(auth: AuthContext, caseId: string): Promise<CaseRecord | null>;
  assertCaseRole(auth: AuthContext, caseId: string, minRole: CaseRole): Promise<CaseRole>;
  createCase(auth: AuthContext, input: CreateCaseInput): Promise<CaseRecord>;
  updateCase(auth: AuthContext, caseId: string, patch: Partial<CreateCaseInput> & { isArchived?: boolean }): Promise<CaseRecord>;
  deleteCase(auth: AuthContext, caseId: string): Promise<void>;
  listCaseMembers(auth: AuthContext, caseId: string): Promise<CaseMember[]>;
  addCaseMember(auth: AuthContext, caseId: string, email: string, role: 'editor' | 'viewer'): Promise<CaseMember>;
  removeCaseMember(auth: AuthContext, caseId: string, targetUserId: string): Promise<void>;
  ensureSampleCase(auth: AuthContext): Promise<CaseRecord>;

  // Documents, Versions, Pages, Chunks
  listDocuments(auth: AuthContext, caseId: string): Promise<DocumentRecord[]>;
  getDocument(auth: AuthContext, documentId: string): Promise<DocumentRecord | null>;
  findDuplicateByHash(auth: AuthContext, caseId: string, sha256: string): Promise<DocumentRecord | null>;
  createDocument(auth: AuthContext, input: CreateDocumentInput, binary?: Buffer | null): Promise<DocumentRecord>;
  updateDocumentMeta(
    auth: AuthContext,
    documentId: string,
    patch: {
      title?: string;
      collectionName?: string;
      tags?: string[];
      jurisdiction?: string;
      documentDate?: string | null;
      docCategory?: DocCategory;
      approvalStatus?: ApprovalStatus;
    }
  ): Promise<DocumentRecord>;
  updateDocumentProcessing(
    auth: AuthContext,
    documentId: string,
    patch: Partial<
      Pick<
        DocumentRecord,
        | 'status'
        | 'progress'
        | 'errorMessage'
        | 'pageCount'
        | 'docCategory'
        | 'executionStatus'
        | 'reviewFlags'
        | 'sha256'
        | 'sizeBytes'
      >
    >
  ): Promise<void>;
  listDocumentVersions(auth: AuthContext, documentId: string): Promise<DocumentVersion[]>;
  listDocumentPages(auth: AuthContext, documentId: string): Promise<DocumentPage[]>;
  saveDocumentPages(
    auth: AuthContext,
    caseId: string,
    documentId: string,
    versionNumber: number,
    pages: Array<Omit<DocumentPage, 'id' | 'documentId' | 'versionNumber'>>
  ): Promise<void>;
  updatePageCorrection(auth: AuthContext, documentId: string, pageNumber: number, correctedText: string): Promise<DocumentPage>;
  replaceDocumentChunks(auth: AuthContext, caseId: string, documentId: string, versionNumber: number, chunks: DocumentChunk[]): Promise<void>;
  listCaseChunks(auth: AuthContext, caseId: string, documentIds?: string[]): Promise<DocumentChunk[]>;
  getDocumentBinary(auth: AuthContext, documentId: string): Promise<{ buffer: Buffer; mimeType: string; fileName: string } | null>;
  createSignedUploadUrl(
    auth: AuthContext,
    caseId: string,
    fileName: string,
    mimeType: string
  ): Promise<{ supported: boolean; uploadUrl?: string; storagePath?: string }>;
  createSignedDownloadUrl(auth: AuthContext, documentId: string, origin: string): Promise<{ url: string; expiresIn: number }>;
  deleteDocumentAndPurge(auth: AuthContext, documentId: string): Promise<void>;

  // Ingestion Jobs
  listJobs(auth: AuthContext, caseId: string): Promise<IngestionJob[]>;
  createJob(auth: AuthContext, caseId: string, documentId: string, jobType: IngestionJob['jobType']): Promise<IngestionJob>;
  processNextJobBatch(auth: AuthContext, caseId?: string, jobId?: string): Promise<IngestionJob | null>;

  // Website Sources
  listWebSources(auth: AuthContext, caseId: string): Promise<WebSource[]>;
  getWebSource(auth: AuthContext, webSourceId: string): Promise<WebSource | null>;
  createWebSource(
    auth: AuthContext,
    input: { caseId: string; url: string; sourceType: 'page' | 'sitemap'; title: string; refreshSchedule: 'manual' | 'daily' | 'weekly' }
  ): Promise<WebSource>;
  updateWebSource(
    auth: AuthContext,
    webSourceId: string,
    patch: Partial<Pick<WebSource, 'title' | 'refreshSchedule' | 'lastFetchedAt' | 'lastStatus' | 'lastError' | 'approvalStatus' | 'documentId'>>
  ): Promise<WebSource>;
  deleteWebSource(auth: AuthContext, webSourceId: string): Promise<void>;
  listWebSnapshots(auth: AuthContext, webSourceId: string): Promise<WebSnapshot[]>;
  addWebSnapshot(
    auth: AuthContext,
    caseId: string,
    webSourceId: string,
    input: { title: string; extractedText: string; sha256: string; httpStatus: number | null }
  ): Promise<WebSnapshot>;

  // Chat & History
  listThreads(auth: AuthContext, caseId?: string, search?: string): Promise<ChatThread[]>;
  getThread(auth: AuthContext, threadId: string): Promise<ChatThread | null>;
  createThread(auth: AuthContext, caseId: string, title: string, selectedDocumentIds: string[]): Promise<ChatThread>;
  updateThread(auth: AuthContext, threadId: string, patch: { title?: string; selectedDocumentIds?: string[] }): Promise<ChatThread>;
  deleteThread(auth: AuthContext, threadId: string): Promise<void>;
  listMessages(auth: AuthContext, threadId: string): Promise<ChatMessage[]>;
  getMessage(auth: AuthContext, messageId: string): Promise<ChatMessage | null>;
  addMessage(
    auth: AuthContext,
    input: {
      threadId: string;
      caseId: string;
      role: 'user' | 'assistant';
      content: string;
      structured: StructuredAnswer | null;
      citations: VerifiedCitation[];
      mode: ChatMessage['mode'];
      modelUsed: string | null;
      language: 'en' | 'hi' | 'hinglish';
    }
  ): Promise<ChatMessage>;
  updateMessage(auth: AuthContext, messageId: string, content: string): Promise<ChatMessage>;
  deleteMessage(auth: AuthContext, messageId: string): Promise<void>;
  deleteMessagesAfter(auth: AuthContext, threadId: string, messageId: string): Promise<void>;

  // Saved Answers
  listSavedAnswers(auth: AuthContext, caseId?: string, search?: string): Promise<SavedAnswer[]>;
  getSavedAnswer(auth: AuthContext, id: string): Promise<SavedAnswer | null>;
  createSavedAnswer(
    auth: AuthContext,
    input: {
      caseId: string;
      threadId?: string | null;
      messageId?: string | null;
      title: string;
      question: string;
      content: string;
      structured: StructuredAnswer | null;
      citations: VerifiedCitation[];
      note?: string;
    }
  ): Promise<SavedAnswer>;
  deleteSavedAnswer(auth: AuthContext, id: string): Promise<void>;

  // Reports & Templates
  listTemplates(auth: AuthContext): Promise<ReportTemplate[]>;
  createTemplate(auth: AuthContext, input: { name: string; description: string; instructions: string }): Promise<ReportTemplate>;
  deleteTemplate(auth: AuthContext, id: string): Promise<void>;
  listReports(auth: AuthContext, caseId: string): Promise<ReportRecord[]>;
  getReport(auth: AuthContext, id: string): Promise<ReportRecord | null>;
  createReport(
    auth: AuthContext,
    input: {
      caseId: string;
      templateKey: string;
      title: string;
      selectedDocumentIds: string[];
      structured: StructuredAnswer | null;
      citations: VerifiedCitation[];
      mode: ReportRecord['mode'];
      modelUsed: string | null;
    }
  ): Promise<ReportRecord>;
  deleteReport(auth: AuthContext, id: string): Promise<void>;
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

export function roleRank(role: CaseRole): number {
  if (role === 'owner') return 3;
  if (role === 'editor') return 2;
  return 1;
}
