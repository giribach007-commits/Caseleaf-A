import crypto from 'node:crypto';
import type {
  CaseMember,
  CaseRecord,
  CaseRole,
  ChatMessage,
  ChatThread,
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
import type { AuthContext, CreateCaseInput, CreateDocumentInput, WorkspaceStore } from './auth-types.ts';
import { HttpError, roleRank } from './auth-types.ts';
import { buildDocumentChunks, classifyDocument } from './chunker.ts';
import { renderPagesToPdfBuffer } from './exporter.ts';
import { extractDocumentContent, sha256Buffer } from './extractor.ts';
import { DEFAULT_CHAT_MODEL, DEFAULT_VISION_MODEL, embedTexts } from './gemini.ts';
import { cleanDocumentPages } from './ocr-cleaner.ts';
import { SAMPLE_CASE_META, SAMPLE_DOCUMENTS, SAMPLE_WEB_SOURCES } from './sample-case.ts';
import { BUILT_IN_TEMPLATES } from './verifier.ts';

interface LocalUserRecord {
  id: string;
  email: string;
  fullName: string;
  roleLabel: string;
  passwordSalt: string;
  passwordHash: string;
  emailConfirmed: boolean;
  isDemo: boolean;
  createdAt: string;
}

interface LocalSession {
  token: string;
  userId: string;
  expiresAt: number;
}

interface StoredBinary {
  buffer: Buffer;
  mimeType: string;
  fileName: string;
}

interface StoredCase extends Omit<CaseRecord, 'role' | 'documentCount'> {}

interface StoredMember {
  caseId: string;
  userId: string;
  role: CaseRole;
  addedAt: string;
}

function hashPassword(password: string, salt?: string): { salt: string; hash: string } {
  const actualSalt = salt ?? crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, actualSalt, 64).toString('hex');
  return { salt: actualSalt, hash };
}

function verifyPassword(password: string, salt: string, expectedHash: string): boolean {
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export class PreviewStore implements WorkspaceStore {
  readonly mode = 'preview' as const;

  private readonly signingSecret = crypto.randomBytes(32);
  private users = new Map<string, LocalUserRecord>();
  private usersByEmail = new Map<string, string>();
  private sessions = new Map<string, LocalSession>();
  private settings = new Map<string, UserSettings>();
  private cases = new Map<string, StoredCase>();
  private members: StoredMember[] = [];
  private documents = new Map<string, DocumentRecord>();
  private versions = new Map<string, DocumentVersion[]>();
  private pages = new Map<string, DocumentPage[]>();
  private chunks = new Map<string, DocumentChunk[]>(); // keyed by documentId
  private binaries = new Map<string, StoredBinary>();
  private jobs = new Map<string, IngestionJob>();
  private webSources = new Map<string, WebSource>();
  private webSnapshots = new Map<string, WebSnapshot[]>();
  private threads = new Map<string, ChatThread>();
  private messages = new Map<string, ChatMessage[]>(); // keyed by threadId
  private savedAnswers = new Map<string, SavedAnswer>();
  private templates = new Map<string, ReportTemplate[]>(); // keyed by userId
  private reports = new Map<string, ReportRecord>();
  private downloadTokens = new Map<string, { documentId: string; userId: string; expiresAt: number }>();

  // --- Preview Auth helpers (only active when Supabase is unconfigured) ---

  async registerLocalUser(params: {
    email: string;
    password: string;
    fullName?: string;
    roleLabel?: string;
    isDemo?: boolean;
  }): Promise<AuthContext> {
    const email = params.email.trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new HttpError(400, 'Enter a valid email address.');
    }
    if (!params.password || params.password.length < 8) {
      throw new HttpError(400, 'Password must be at least 8 characters.');
    }
    if (this.usersByEmail.has(email)) {
      throw new HttpError(409, 'An account with this email already exists in this preview workspace.');
    }
    const id = crypto.randomUUID();
    const { salt, hash } = hashPassword(params.password);
    const record: LocalUserRecord = {
      id,
      email,
      fullName: (params.fullName ?? '').trim() || email.split('@')[0],
      roleLabel: (params.roleLabel ?? '').trim() || 'Advocate',
      passwordSalt: salt,
      passwordHash: hash,
      emailConfirmed: true,
      isDemo: Boolean(params.isDemo),
      createdAt: new Date().toISOString(),
    };
    this.users.set(id, record);
    this.usersByEmail.set(email, id);
    const auth = this.issueSession(record);
    await this.ensureSampleCase(auth);
    return auth;
  }

  async loginLocalUser(emailRaw: string, password: string): Promise<AuthContext> {
    const email = emailRaw.trim().toLowerCase();
    const userId = this.usersByEmail.get(email);
    if (!userId) {
      throw new HttpError(401, 'Invalid email or password.');
    }
    const user = this.users.get(userId);
    if (!user || !verifyPassword(password, user.passwordSalt, user.passwordHash)) {
      throw new HttpError(401, 'Invalid email or password.');
    }
    return this.issueSession(user);
  }

  async createDemoSession(): Promise<AuthContext> {
    const suffix = crypto.randomBytes(4).toString('hex');
    const tempPass = crypto.randomBytes(18).toString('base64url');
    return this.registerLocalUser({
      email: `preview-${suffix}@caseleaf.local`,
      password: tempPass,
      fullName: 'Preview Counsel',
      roleLabel: 'Advocate (Preview)',
      isDemo: true,
    });
  }

  revokeSession(token: string): void {
    this.sessions.delete(token);
  }

  verifyDownloadToken(token: string): { documentId: string; userId: string } | null {
    const entry = this.downloadTokens.get(token);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.downloadTokens.delete(token);
      return null;
    }
    return { documentId: entry.documentId, userId: entry.userId };
  }

  async getBinaryForVerifiedDownload(documentId: string, userId: string): Promise<StoredBinary | null> {
    const doc = this.documents.get(documentId);
    if (!doc || doc.isDeleted) return null;
    const isMember = this.members.some((m) => m.caseId === doc.caseId && m.userId === userId);
    if (!isMember) return null;
    const existing = this.binaries.get(documentId);
    if (existing) return existing;
    if (doc.mimeType === 'application/pdf') {
      const docPages = this.pages.get(documentId) ?? [];
      if (docPages.length > 0) {
        const buffer = await renderPagesToPdfBuffer({
          title: doc.title,
          subtitle: `${doc.jurisdiction} | Fictional sample record (v${doc.currentVersion})`,
          pages: docPages.map((p) => ({ pageNumber: p.pageNumber, text: p.rawText })),
        });
        const generated = { buffer, mimeType: 'application/pdf', fileName: doc.fileName };
        this.binaries.set(documentId, generated);
        return generated;
      }
    }
    return null;
  }

  private issueSession(user: LocalUserRecord): AuthContext {
    const raw = crypto.randomBytes(32).toString('base64url');
    const sig = crypto.createHmac('sha256', this.signingSecret).update(raw).digest('base64url');
    const token = `cl_prev_${raw}.${sig}`;
    this.sessions.set(token, {
      token,
      userId: user.id,
      expiresAt: Date.now() + 24 * 60 * 60 * 1000,
    });
    return {
      accessToken: token,
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        roleLabel: user.roleLabel,
        emailConfirmed: user.emailConfirmed,
        isDemo: user.isDemo,
      },
    };
  }

  // --- WorkspaceStore implementation ---

  async verifyBearerToken(token: string): Promise<AuthContext | null> {
    const session = this.sessions.get(token);
    if (!session) return null;
    if (Date.now() > session.expiresAt) {
      this.sessions.delete(token);
      return null;
    }
    const user = this.users.get(session.userId);
    if (!user) return null;
    return {
      accessToken: token,
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        roleLabel: user.roleLabel,
        emailConfirmed: user.emailConfirmed,
        isDemo: user.isDemo,
      },
    };
  }

  async getProfile(auth: AuthContext): Promise<UserProfile> {
    const u = this.users.get(auth.user.id);
    if (!u) throw new HttpError(404, 'Profile not found.');
    return {
      id: u.id,
      email: u.email,
      fullName: u.fullName,
      roleLabel: u.roleLabel,
      emailConfirmed: u.emailConfirmed,
      isDemo: u.isDemo,
    };
  }

  async updateProfile(auth: AuthContext, patch: { fullName?: string; roleLabel?: string }): Promise<UserProfile> {
    const u = this.users.get(auth.user.id);
    if (!u) throw new HttpError(404, 'Profile not found.');
    if (patch.fullName !== undefined) u.fullName = patch.fullName.trim().slice(0, 120) || u.fullName;
    if (patch.roleLabel !== undefined) u.roleLabel = patch.roleLabel.trim().slice(0, 80) || u.roleLabel;
    return this.getProfile(auth);
  }

  async getSettings(auth: AuthContext): Promise<UserSettings> {
    const existing = this.settings.get(auth.user.id);
    if (existing) return existing;
    const defaults: UserSettings = {
      userId: auth.user.id,
      chatModel: DEFAULT_CHAT_MODEL,
      visionModel: DEFAULT_VISION_MODEL,
      thinkingLevel: 'medium',
      defaultLanguage: 'auto',
      includeContrary: true,
      enableVisionOcr: true,
      maxPassages: 10,
      updatedAt: new Date().toISOString(),
    };
    this.settings.set(auth.user.id, defaults);
    return defaults;
  }

  async updateSettings(
    auth: AuthContext,
    patch: Partial<Omit<UserSettings, 'userId' | 'updatedAt'>>
  ): Promise<UserSettings> {
    const current = await this.getSettings(auth);
    const updated: UserSettings = {
      ...current,
      ...patch,
      maxPassages: Math.min(24, Math.max(3, Number(patch.maxPassages ?? current.maxPassages))),
      userId: auth.user.id,
      updatedAt: new Date().toISOString(),
    };
    this.settings.set(auth.user.id, updated);
    return updated;
  }

  async assertCaseRole(auth: AuthContext, caseId: string, minRole: CaseRole): Promise<CaseRole> {
    const membership = this.members.find((m) => m.caseId === caseId && m.userId === auth.user.id);
    if (!membership || roleRank(membership.role) < roleRank(minRole)) {
      throw new HttpError(403, 'You do not have permission to access this case.');
    }
    return membership.role;
  }

  async listCases(auth: AuthContext, includeArchived = false): Promise<CaseRecord[]> {
    const result: CaseRecord[] = [];
    for (const m of this.members) {
      if (m.userId !== auth.user.id) continue;
      const c = this.cases.get(m.caseId);
      if (!c) continue;
      if (!includeArchived && c.isArchived) continue;
      const docCount = Array.from(this.documents.values()).filter(
        (d) => d.caseId === c.id && !d.isDeleted
      ).length;
      result.push({ ...c, role: m.role, documentCount: docCount });
    }
    return result.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getCase(auth: AuthContext, caseId: string): Promise<CaseRecord | null> {
    const m = this.members.find((x) => x.caseId === caseId && x.userId === auth.user.id);
    if (!m) return null;
    const c = this.cases.get(caseId);
    if (!c) return null;
    const docCount = Array.from(this.documents.values()).filter(
      (d) => d.caseId === c.id && !d.isDeleted
    ).length;
    return { ...c, role: m.role, documentCount: docCount };
  }

  async createCase(auth: AuthContext, input: CreateCaseInput): Promise<CaseRecord> {
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const record: StoredCase = {
      id,
      ownerId: auth.user.id,
      title: input.title.trim().slice(0, 180),
      referenceNo: (input.referenceNo ?? '').trim().slice(0, 80),
      jurisdiction: (input.jurisdiction ?? '').trim().slice(0, 120) || 'India — General',
      forum: (input.forum ?? '').trim().slice(0, 120),
      description: (input.description ?? '').trim().slice(0, 1200),
      relevantFrom: input.relevantFrom ?? null,
      relevantTo: input.relevantTo ?? null,
      isSample: Boolean(input.isSample),
      isArchived: false,
      createdAt: now,
      updatedAt: now,
    };
    this.cases.set(id, record);
    this.members.push({ caseId: id, userId: auth.user.id, role: 'owner', addedAt: now });
    return { ...record, role: 'owner', documentCount: 0 };
  }

  async updateCase(
    auth: AuthContext,
    caseId: string,
    patch: Partial<CreateCaseInput> & { isArchived?: boolean }
  ): Promise<CaseRecord> {
    const role = await this.assertCaseRole(auth, caseId, 'editor');
    const existing = this.cases.get(caseId);
    if (!existing) throw new HttpError(404, 'Case not found.');
    const updated: StoredCase = {
      ...existing,
      title: patch.title !== undefined ? patch.title.trim().slice(0, 180) || existing.title : existing.title,
      referenceNo: patch.referenceNo !== undefined ? patch.referenceNo.trim().slice(0, 80) : existing.referenceNo,
      jurisdiction: patch.jurisdiction !== undefined ? patch.jurisdiction.trim().slice(0, 120) : existing.jurisdiction,
      forum: patch.forum !== undefined ? patch.forum.trim().slice(0, 120) : existing.forum,
      description: patch.description !== undefined ? patch.description.trim().slice(0, 1200) : existing.description,
      relevantFrom: patch.relevantFrom !== undefined ? patch.relevantFrom : existing.relevantFrom,
      relevantTo: patch.relevantTo !== undefined ? patch.relevantTo : existing.relevantTo,
      isArchived: patch.isArchived !== undefined ? patch.isArchived : existing.isArchived,
      updatedAt: new Date().toISOString(),
    };
    this.cases.set(caseId, updated);
    return { ...updated, role };
  }

  async deleteCase(auth: AuthContext, caseId: string): Promise<void> {
    await this.assertCaseRole(auth, caseId, 'owner');
    const docs = Array.from(this.documents.values()).filter((d) => d.caseId === caseId);
    for (const d of docs) {
      await this.deleteDocumentAndPurge(auth, d.id);
    }
    this.cases.delete(caseId);
    this.members = this.members.filter((m) => m.caseId !== caseId);
    for (const [tid, t] of this.threads.entries()) {
      if (t.caseId === caseId) {
        this.threads.delete(tid);
        this.messages.delete(tid);
      }
    }
    for (const [wid, w] of this.webSources.entries()) {
      if (w.caseId === caseId) {
        this.webSources.delete(wid);
        this.webSnapshots.delete(wid);
      }
    }
    for (const [rid, r] of this.reports.entries()) {
      if (r.caseId === caseId) this.reports.delete(rid);
    }
    for (const [sid, s] of this.savedAnswers.entries()) {
      if (s.caseId === caseId) this.savedAnswers.delete(sid);
    }
  }

  async listCaseMembers(auth: AuthContext, caseId: string): Promise<CaseMember[]> {
    await this.assertCaseRole(auth, caseId, 'viewer');
    return this.members
      .filter((m) => m.caseId === caseId)
      .map((m) => {
        const u = this.users.get(m.userId);
        return {
          caseId,
          userId: m.userId,
          email: u?.email ?? 'unknown',
          fullName: u?.fullName ?? 'Member',
          role: m.role,
          addedAt: m.addedAt,
        };
      });
  }

  async addCaseMember(
    auth: AuthContext,
    caseId: string,
    emailRaw: string,
    role: 'editor' | 'viewer'
  ): Promise<CaseMember> {
    await this.assertCaseRole(auth, caseId, 'owner');
    const targetId = this.usersByEmail.get(emailRaw.trim().toLowerCase());
    if (!targetId) {
      throw new HttpError(404, 'No registered user found with that email in this workspace.');
    }
    const existing = this.members.find((m) => m.caseId === caseId && m.userId === targetId);
    if (existing) {
      if (existing.role === 'owner') throw new HttpError(400, 'Cannot downgrade the case owner.');
      existing.role = role;
    } else {
      this.members.push({ caseId, userId: targetId, role, addedAt: new Date().toISOString() });
    }
    const u = this.users.get(targetId)!;
    return { caseId, userId: targetId, email: u.email, fullName: u.fullName, role, addedAt: new Date().toISOString() };
  }

  async removeCaseMember(auth: AuthContext, caseId: string, targetUserId: string): Promise<void> {
    await this.assertCaseRole(auth, caseId, 'owner');
    if (targetUserId === auth.user.id) throw new HttpError(400, 'Owner cannot remove themselves.');
    this.members = this.members.filter((m) => !(m.caseId === caseId && m.userId === targetUserId));
  }

  async ensureSampleCase(auth: AuthContext): Promise<CaseRecord> {
    const existing = (await this.listCases(auth, true)).find((c) => c.isSample);
    if (existing) return existing;

    const sampleCase = await this.createCase(auth, {
      ...SAMPLE_CASE_META,
      isSample: true,
    });

    for (const bp of SAMPLE_DOCUMENTS) {
      const combinedRaw = bp.pages.map((p) => p.rawText).join('\n\f\n');
      const cleaned = cleanDocumentPages(bp.pages.map((p) => ({ pageNumber: p.pageNumber, rawText: p.rawText })));
      const doc = await this.createDocument(auth, {
        caseId: sampleCase.id,
        title: bp.title,
        fileName: bp.fileName,
        mimeType: bp.mimeType,
        sizeBytes: Buffer.byteLength(combinedRaw, 'utf8') + (bp.generatePdfBinary ? 4800 : 0),
        sourceKind: bp.sourceKind,
        docCategory: bp.docCategory,
        collectionName: bp.collectionName,
        tags: bp.tags,
        jurisdiction: bp.jurisdiction,
        documentDate: bp.documentDate,
        sha256: sha256Buffer(combinedRaw),
        approvalStatus: 'approved',
      });

      const docPages: Array<Omit<DocumentPage, 'id' | 'documentId' | 'versionNumber'>> = cleaned.pages.map((cp, i) => ({
        pageNumber: cp.pageNumber,
        rawText: cp.rawText,
        cleanedText: cp.cleanedText,
        userCorrectedText: null,
        ocrMethod: bp.pages[i].ocrMethod,
        qualityScore: cp.qualityScore,
        needsVision: cp.needsVision,
        suppressedNoise: cp.suppressedNoise,
        flags: cp.flags,
      }));
      await this.saveDocumentPages(auth, sampleCase.id, doc.id, 1, docPages);

      const docChunks = buildDocumentChunks({
        caseId: sampleCase.id,
        documentId: doc.id,
        versionNumber: 1,
        pages: cleaned.pages.map((cp, i) => ({
          pageNumber: cp.pageNumber,
          text: cp.cleanedText,
          bboxHints: bp.pages[i].bboxHints,
        })),
      });
      await this.replaceDocumentChunks(auth, sampleCase.id, doc.id, 1, docChunks);

      await this.updateDocumentProcessing(auth, doc.id, {
        status: bp.key === 'addendum' ? 'needs_review' : 'ready',
        progress: 100,
        pageCount: docPages.length,
        executionStatus: cleaned.executionStatus,
        reviewFlags: cleaned.allFlags,
      });

      if (bp.generatePdfBinary) {
        const storedDoc = this.documents.get(doc.id);
        if (storedDoc) storedDoc.hasBinary = true;
      }
    }

    for (const ws of SAMPLE_WEB_SOURCES) {
      const source = await this.createWebSource(auth, {
        caseId: sampleCase.id,
        url: ws.url,
        sourceType: 'page',
        title: ws.title,
        refreshSchedule: 'weekly',
      });
      const snap = await this.addWebSnapshot(auth, sampleCase.id, source.id, {
        title: ws.title,
        extractedText: ws.extractedText,
        sha256: sha256Buffer(ws.extractedText),
        httpStatus: 200,
      });
      const cleaned = cleanDocumentPages([{ pageNumber: 1, rawText: ws.extractedText }]);
      const doc = await this.createDocument(auth, {
        caseId: sampleCase.id,
        title: ws.title,
        fileName: `${ws.title.replace(/[^a-zA-Z0-9]+/g, '_').slice(0, 60)}.txt`,
        mimeType: 'text/plain',
        sizeBytes: Buffer.byteLength(ws.extractedText, 'utf8'),
        sourceKind: 'web_snapshot',
        docCategory: ws.docCategory,
        collectionName: 'Web References',
        tags: ['Statute', 'Web snapshot'],
        jurisdiction: 'India — Central',
        sha256: snap.sha256,
        approvalStatus: ws.approvalStatus,
        sourceUrl: ws.url,
      });
      await this.saveDocumentPages(auth, sampleCase.id, doc.id, 1, [
        {
          pageNumber: 1,
          rawText: ws.extractedText,
          cleanedText: cleaned.pages[0].cleanedText,
          userCorrectedText: null,
          ocrMethod: 'web',
          qualityScore: 1,
          needsVision: false,
          suppressedNoise: [],
          flags: [],
        },
      ]);
      await this.replaceDocumentChunks(
        auth,
        sampleCase.id,
        doc.id,
        1,
        buildDocumentChunks({
          caseId: sampleCase.id,
          documentId: doc.id,
          versionNumber: 1,
          pages: [{ pageNumber: 1, text: cleaned.pages[0].cleanedText }],
        })
      );
      await this.updateDocumentProcessing(auth, doc.id, {
        status: 'ready',
        progress: 100,
        pageCount: 1,
        executionStatus: 'unknown',
        reviewFlags: [],
      });
      await this.updateWebSource(auth, source.id, {
        lastFetchedAt: snap.fetchedAt,
        lastStatus: 'fetched',
        approvalStatus: ws.approvalStatus,
        documentId: doc.id,
      });
    }

    return (await this.getCase(auth, sampleCase.id))!;
  }

  async listDocuments(auth: AuthContext, caseId: string): Promise<DocumentRecord[]> {
    await this.assertCaseRole(auth, caseId, 'viewer');
    return Array.from(this.documents.values())
      .filter((d) => d.caseId === caseId && !d.isDeleted)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getDocument(auth: AuthContext, documentId: string): Promise<DocumentRecord | null> {
    const doc = this.documents.get(documentId);
    if (!doc || doc.isDeleted) return null;
    try {
      await this.assertCaseRole(auth, doc.caseId, 'viewer');
      return doc;
    } catch {
      return null;
    }
  }

  async findDuplicateByHash(auth: AuthContext, caseId: string, sha256: string): Promise<DocumentRecord | null> {
    await this.assertCaseRole(auth, caseId, 'viewer');
    if (!sha256) return null;
    return (
      Array.from(this.documents.values()).find(
        (d) => d.caseId === caseId && !d.isDeleted && d.sha256 === sha256
      ) ?? null
    );
  }

  async createDocument(
    auth: AuthContext,
    input: CreateDocumentInput,
    binary?: Buffer | null
  ): Promise<DocumentRecord> {
    await this.assertCaseRole(auth, input.caseId, 'editor');
    const now = new Date().toISOString();

    if (input.forceNewVersionOfId) {
      const existing = this.documents.get(input.forceNewVersionOfId);
      if (existing && existing.caseId === input.caseId && !existing.isDeleted) {
        const nextVer = existing.currentVersion + 1;
        existing.currentVersion = nextVer;
        existing.fileName = input.fileName;
        existing.mimeType = input.mimeType;
        existing.sizeBytes = input.sizeBytes;
        existing.sha256 = input.sha256;
        existing.status = 'queued';
        existing.progress = 0;
        existing.errorMessage = null;
        existing.updatedAt = now;
        const list = this.versions.get(existing.id) ?? [];
        list.unshift({
          id: crypto.randomUUID(),
          documentId: existing.id,
          versionNumber: nextVer,
          fileName: input.fileName,
          sha256: input.sha256,
          sizeBytes: input.sizeBytes,
          note: `Uploaded version ${nextVer}`,
          createdAt: now,
        });
        this.versions.set(existing.id, list);
        if (binary) {
          this.binaries.set(existing.id, { buffer: binary, mimeType: input.mimeType, fileName: input.fileName });
          existing.hasBinary = true;
        }
        return existing;
      }
    }

    const id = crypto.randomUUID();
    const record: DocumentRecord = {
      id,
      caseId: input.caseId,
      uploadedBy: auth.user.id,
      title: input.title.trim().slice(0, 200),
      fileName: input.fileName,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      sourceKind: input.sourceKind,
      docCategory: input.docCategory ?? 'other',
      collectionName: (input.collectionName ?? 'General').trim() || 'General',
      tags: (input.tags ?? []).map((t) => t.trim()).filter(Boolean).slice(0, 12),
      jurisdiction: (input.jurisdiction ?? 'India — General').trim() || 'India — General',
      documentDate: input.documentDate ?? null,
      storagePath: input.storagePath ?? `${input.caseId}/${id}/v1-${input.fileName}`,
      sha256: input.sha256,
      currentVersion: 1,
      pageCount: 0,
      status: 'queued',
      progress: 0,
      errorMessage: null,
      executionStatus: 'unknown',
      reviewFlags: [],
      approvalStatus: input.approvalStatus ?? 'approved',
      sourceUrl: input.sourceUrl ?? null,
      hasBinary: Boolean(binary),
      isDeleted: false,
      createdAt: now,
      updatedAt: now,
    };
    this.documents.set(id, record);
    this.versions.set(id, [
      {
        id: crypto.randomUUID(),
        documentId: id,
        versionNumber: 1,
        fileName: input.fileName,
        sha256: input.sha256,
        sizeBytes: input.sizeBytes,
        note: 'Initial upload',
        createdAt: now,
      },
    ]);
    if (binary) {
      this.binaries.set(id, { buffer: binary, mimeType: input.mimeType, fileName: input.fileName });
    }
    const c = this.cases.get(input.caseId);
    if (c) c.updatedAt = now;
    return record;
  }

  async updateDocumentMeta(
    auth: AuthContext,
    documentId: string,
    patch: {
      title?: string;
      collectionName?: string;
      tags?: string[];
      jurisdiction?: string;
      documentDate?: string | null;
      docCategory?: DocumentRecord['docCategory'];
      approvalStatus?: DocumentRecord['approvalStatus'];
    }
  ): Promise<DocumentRecord> {
    const doc = this.documents.get(documentId);
    if (!doc || doc.isDeleted) throw new HttpError(404, 'Document not found.');
    await this.assertCaseRole(auth, doc.caseId, 'editor');
    if (patch.title !== undefined) doc.title = patch.title.trim().slice(0, 200) || doc.title;
    if (patch.collectionName !== undefined) doc.collectionName = patch.collectionName.trim() || 'General';
    if (patch.tags !== undefined) doc.tags = patch.tags.map((t) => t.trim()).filter(Boolean).slice(0, 12);
    if (patch.jurisdiction !== undefined) doc.jurisdiction = patch.jurisdiction.trim() || 'India — General';
    if (patch.documentDate !== undefined) doc.documentDate = patch.documentDate;
    if (patch.docCategory !== undefined) doc.docCategory = patch.docCategory;
    if (patch.approvalStatus !== undefined) doc.approvalStatus = patch.approvalStatus;
    doc.updatedAt = new Date().toISOString();
    return doc;
  }

  async updateDocumentProcessing(
    auth: AuthContext,
    documentId: string,
    patch: Partial<DocumentRecord>
  ): Promise<void> {
    const doc = this.documents.get(documentId);
    if (!doc) return;
    await this.assertCaseRole(auth, doc.caseId, 'editor');
    Object.assign(doc, patch, { updatedAt: new Date().toISOString() });
  }

  async listDocumentVersions(auth: AuthContext, documentId: string): Promise<DocumentVersion[]> {
    const doc = await this.getDocument(auth, documentId);
    if (!doc) throw new HttpError(404, 'Document not found.');
    return this.versions.get(documentId) ?? [];
  }

  async listDocumentPages(auth: AuthContext, documentId: string): Promise<DocumentPage[]> {
    const doc = await this.getDocument(auth, documentId);
    if (!doc) throw new HttpError(404, 'Document not found.');
    return (this.pages.get(documentId) ?? [])
      .filter((p) => p.versionNumber === doc.currentVersion)
      .sort((a, b) => a.pageNumber - b.pageNumber);
  }

  async saveDocumentPages(
    auth: AuthContext,
    caseId: string,
    documentId: string,
    versionNumber: number,
    pages: Array<Omit<DocumentPage, 'id' | 'documentId' | 'versionNumber'>>
  ): Promise<void> {
    await this.assertCaseRole(auth, caseId, 'editor');
    const existing = (this.pages.get(documentId) ?? []).filter((p) => p.versionNumber !== versionNumber);
    const created: DocumentPage[] = pages.map((p) => ({
      ...p,
      id: crypto.randomUUID(),
      documentId,
      versionNumber,
    }));
    this.pages.set(documentId, [...existing, ...created]);
  }

  async updatePageCorrection(
    auth: AuthContext,
    documentId: string,
    pageNumber: number,
    correctedText: string
  ): Promise<DocumentPage> {
    const doc = this.documents.get(documentId);
    if (!doc || doc.isDeleted) throw new HttpError(404, 'Document not found.');
    await this.assertCaseRole(auth, doc.caseId, 'editor');
    const list = this.pages.get(documentId) ?? [];
    let page = list.find((p) => p.versionNumber === doc.currentVersion && p.pageNumber === pageNumber);
    if (!page) {
      page = {
        id: crypto.randomUUID(),
        documentId,
        versionNumber: doc.currentVersion,
        pageNumber,
        rawText: '',
        cleanedText: correctedText,
        userCorrectedText: correctedText,
        ocrMethod: 'manual',
        qualityScore: 1,
        needsVision: false,
        suppressedNoise: [],
        flags: [],
      };
      list.push(page);
      this.pages.set(documentId, list);
    } else {
      page.userCorrectedText = correctedText;
    }
    return page;
  }

  async replaceDocumentChunks(
    auth: AuthContext,
    caseId: string,
    documentId: string,
    versionNumber: number,
    newChunks: DocumentChunk[]
  ): Promise<void> {
    await this.assertCaseRole(auth, caseId, 'editor');
    const existing = (this.chunks.get(documentId) ?? []).filter((c) => c.versionNumber !== versionNumber);
    this.chunks.set(documentId, [...existing, ...newChunks]);
  }

  async listCaseChunks(auth: AuthContext, caseId: string, documentIds?: string[]): Promise<DocumentChunk[]> {
    await this.assertCaseRole(auth, caseId, 'viewer');
    const docs = await this.listDocuments(auth, caseId);
    const idSet = documentIds && documentIds.length > 0 ? new Set(documentIds) : null;
    const out: DocumentChunk[] = [];
    for (const d of docs) {
      if (idSet && !idSet.has(d.id)) continue;
      const list = this.chunks.get(d.id) ?? [];
      for (const c of list) {
        if (c.versionNumber === d.currentVersion) out.push(c);
      }
    }
    return out;
  }

  async getDocumentBinary(
    auth: AuthContext,
    documentId: string
  ): Promise<{ buffer: Buffer; mimeType: string; fileName: string } | null> {
    return this.getBinaryForVerifiedDownload(documentId, auth.user.id);
  }

  async createSignedUploadUrl(): Promise<{ supported: boolean }> {
    return { supported: false };
  }

  async createSignedDownloadUrl(
    auth: AuthContext,
    documentId: string,
    origin: string
  ): Promise<{ url: string; expiresIn: number }> {
    const doc = await this.getDocument(auth, documentId);
    if (!doc) throw new HttpError(404, 'Document not found.');
    const token = crypto.randomBytes(24).toString('base64url');
    const expiresIn = 300; // 5 minutes
    this.downloadTokens.set(token, {
      documentId,
      userId: auth.user.id,
      expiresAt: Date.now() + expiresIn * 1000,
    });
    const base = origin.replace(/\/$/, '');
    return { url: `${base}/api/documents/${documentId}/file?token=${encodeURIComponent(token)}`, expiresIn };
  }

  async deleteDocumentAndPurge(auth: AuthContext, documentId: string): Promise<void> {
    const doc = this.documents.get(documentId);
    if (!doc) throw new HttpError(404, 'Document not found.');
    await this.assertCaseRole(auth, doc.caseId, 'editor');
    // Immediately disable & purge all derived data and binary
    doc.isDeleted = true;
    this.pages.delete(documentId);
    this.chunks.delete(documentId);
    this.binaries.delete(documentId);
    this.versions.delete(documentId);
    this.documents.delete(documentId);
    for (const [jid, job] of this.jobs.entries()) {
      if (job.documentId === documentId) this.jobs.delete(jid);
    }
    for (const [tok, info] of this.downloadTokens.entries()) {
      if (info.documentId === documentId) this.downloadTokens.delete(tok);
    }
  }

  async listJobs(auth: AuthContext, caseId: string): Promise<IngestionJob[]> {
    await this.assertCaseRole(auth, caseId, 'viewer');
    return Array.from(this.jobs.values())
      .filter((j) => j.caseId === caseId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async createJob(
    auth: AuthContext,
    caseId: string,
    documentId: string,
    jobType: IngestionJob['jobType']
  ): Promise<IngestionJob> {
    await this.assertCaseRole(auth, caseId, 'editor');
    const doc = this.documents.get(documentId);
    if (!doc || doc.isDeleted) throw new HttpError(404, 'Document not found.');
    const now = new Date().toISOString();
    const job: IngestionJob = {
      id: crypto.randomUUID(),
      caseId,
      documentId,
      documentTitle: doc.title,
      jobType,
      stage: 'queued',
      status: 'queued',
      cursorIndex: 0,
      totalItems: 4,
      batchSize: 5,
      attempts: 0,
      maxAttempts: 3,
      lastError: null,
      nextRunAt: now,
      createdAt: now,
      updatedAt: now,
    };
    this.jobs.set(job.id, job);
    return job;
  }

  async processNextJobBatch(auth: AuthContext, caseId?: string, jobId?: string): Promise<IngestionJob | null> {
    let job: IngestionJob | undefined;
    if (jobId) {
      job = this.jobs.get(jobId);
      if (job) await this.assertCaseRole(auth, job.caseId, 'editor');
    } else if (caseId) {
      await this.assertCaseRole(auth, caseId, 'editor');
      job = Array.from(this.jobs.values()).find(
        (j) => j.caseId === caseId && (j.status === 'queued' || j.status === 'paused')
      );
    } else {
      const userCases = new Set((await this.listCases(auth, true)).filter((c) => c.role !== 'viewer').map((c) => c.id));
      job = Array.from(this.jobs.values()).find(
        (j) => userCases.has(j.caseId) && (j.status === 'queued' || j.status === 'paused')
      );
    }
    if (!job) return null;
    if (job.status === 'completed' || job.status === 'failed') return job;

    const doc = this.documents.get(job.documentId);
    if (!doc || doc.isDeleted) {
      this.jobs.delete(job.id);
      return null;
    }

    job.status = 'running';
    job.attempts += 1;
    job.updatedAt = new Date().toISOString();

    try {
      const userSettings = await this.getSettings(auth);

      // Step 1: Extract (unless reprocessing from corrected pages)
      if (job.jobType === 'ingest' && (this.pages.get(doc.id)?.filter((p) => p.versionNumber === doc.currentVersion).length ?? 0) === 0) {
        job.stage = 'extracting';
        job.cursorIndex = 1;
        await this.updateDocumentProcessing(auth, doc.id, { status: 'extracting', progress: 25, errorMessage: null });

        const bin = this.binaries.get(doc.id);
        const ext = doc.fileName.split('.').pop()?.toLowerCase() ?? 'txt';
        if (!bin) throw new Error('Uploaded file bytes were not found.');

        const extracted = await extractDocumentContent({
          buffer: bin.buffer,
          extension: ext,
          mimeType: doc.mimeType,
          enableVisionOcr: userSettings.enableVisionOcr,
          visionModel: userSettings.visionModel,
        });

        const cleaned = cleanDocumentPages(extracted.pages.map((p) => ({ pageNumber: p.pageNumber, rawText: p.rawText })));
        await this.saveDocumentPages(
          auth,
          doc.caseId,
          doc.id,
          doc.currentVersion,
          cleaned.pages.map((cp, idx) => ({
            pageNumber: cp.pageNumber,
            rawText: cp.rawText,
            cleanedText: cp.cleanedText,
            userCorrectedText: null,
            ocrMethod: extracted.pages[idx]?.ocrMethod ?? 'native',
            qualityScore: cp.qualityScore,
            needsVision: cp.needsVision,
            suppressedNoise: cp.suppressedNoise,
            flags: cp.flags,
          }))
        );

        const sampleText = cleaned.pages.map((p) => p.cleanedText).join('\n').slice(0, 3000);
        const category = classifyDocument({
          title: doc.title,
          fileName: doc.fileName,
          sourceKind: doc.sourceKind,
          sampleText,
        });

        await this.updateDocumentProcessing(auth, doc.id, {
          pageCount: cleaned.pages.length,
          docCategory: category,
          executionStatus: cleaned.executionStatus,
          reviewFlags: cleaned.allFlags,
          errorMessage: extracted.warning ?? null,
          progress: 55,
        });
      }

      // Step 2: Re-clean & chunk
      job.stage = 'chunking';
      job.cursorIndex = 2;
      await this.updateDocumentProcessing(auth, doc.id, { status: 'indexing', progress: 70 });

      const currentPages = await this.listDocumentPages(auth, doc.id);
      const effectivePages = currentPages.map((p) => ({
        pageNumber: p.pageNumber,
        text: (p.userCorrectedText ?? p.cleanedText ?? p.rawText).trim(),
      }));

      const totalChars = effectivePages.reduce((sum, p) => sum + p.text.length, 0);
      const builtChunks = buildDocumentChunks({
        caseId: doc.caseId,
        documentId: doc.id,
        versionNumber: doc.currentVersion,
        pages: effectivePages,
      });

      // Step 3: Optional embeddings (when Gemini key is present)
      job.stage = 'embedding';
      job.cursorIndex = 3;
      if (builtChunks.length > 0) {
        const vectors = await embedTexts(builtChunks.map((c) => `${c.clauseRef}\n${c.contentCleaned}`));
        for (let i = 0; i < builtChunks.length; i++) {
          builtChunks[i].embedding = vectors[i];
        }
      }

      await this.replaceDocumentChunks(auth, doc.caseId, doc.id, doc.currentVersion, builtChunks);

      // Step 4: Mark Ready ONLY after indexing (or Needs Review if empty/low clarity)
      const latestDoc = this.documents.get(doc.id);
      if (!latestDoc || latestDoc.isDeleted) {
        this.jobs.delete(job.id);
        return null;
      }

      const needsReview =
        totalChars < 20 ||
        currentPages.some((p) => p.needsVision && !p.userCorrectedText) ||
        latestDoc.reviewFlags.some((f) => f.kind === 'uncertain_amount' || f.kind === 'noisy_scan');

      await this.updateDocumentProcessing(auth, doc.id, {
        status: needsReview ? 'needs_review' : 'ready',
        progress: 100,
      });

      job.stage = 'completed';
      job.status = 'completed';
      job.cursorIndex = 4;
      job.lastError = null;
      job.updatedAt = new Date().toISOString();
      return job;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Processing failed.';
      job.lastError = msg;
      job.updatedAt = new Date().toISOString();
      if (job.attempts >= job.maxAttempts) {
        job.stage = 'failed';
        job.status = 'failed';
        await this.updateDocumentProcessing(auth, doc.id, { status: 'failed', errorMessage: msg });
      } else {
        job.status = 'paused';
        job.nextRunAt = new Date(Date.now() + 2000 * job.attempts).toISOString();
      }
      return job;
    }
  }

  // --- Website Sources ---

  async listWebSources(auth: AuthContext, caseId: string): Promise<WebSource[]> {
    await this.assertCaseRole(auth, caseId, 'viewer');
    return Array.from(this.webSources.values())
      .filter((w) => w.caseId === caseId)
      .map((w) => {
        const snaps = this.webSnapshots.get(w.id) ?? [];
        return { ...w, snapshotCount: snaps.length, latestSnapshot: snaps[0] ?? null };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getWebSource(auth: AuthContext, webSourceId: string): Promise<WebSource | null> {
    const ws = this.webSources.get(webSourceId);
    if (!ws) return null;
    try {
      await this.assertCaseRole(auth, ws.caseId, 'viewer');
      const snaps = this.webSnapshots.get(ws.id) ?? [];
      return { ...ws, snapshotCount: snaps.length, latestSnapshot: snaps[0] ?? null };
    } catch {
      return null;
    }
  }

  async createWebSource(
    auth: AuthContext,
    input: { caseId: string; url: string; sourceType: 'page' | 'sitemap'; title: string; refreshSchedule: 'manual' | 'daily' | 'weekly' }
  ): Promise<WebSource> {
    await this.assertCaseRole(auth, input.caseId, 'editor');
    const now = new Date().toISOString();
    const record: WebSource = {
      id: crypto.randomUUID(),
      caseId: input.caseId,
      url: input.url,
      sourceType: input.sourceType,
      title: input.title || input.url,
      refreshSchedule: input.refreshSchedule,
      lastFetchedAt: null,
      lastStatus: 'pending',
      lastError: null,
      approvalStatus: 'pending',
      documentId: null,
      createdAt: now,
      updatedAt: now,
    };
    this.webSources.set(record.id, record);
    this.webSnapshots.set(record.id, []);
    return record;
  }

  async updateWebSource(
    auth: AuthContext,
    webSourceId: string,
    patch: Partial<WebSource>
  ): Promise<WebSource> {
    const ws = this.webSources.get(webSourceId);
    if (!ws) throw new HttpError(404, 'Website source not found.');
    await this.assertCaseRole(auth, ws.caseId, 'editor');
    Object.assign(ws, patch, { updatedAt: new Date().toISOString() });
    if (patch.approvalStatus && ws.documentId) {
      const doc = this.documents.get(ws.documentId);
      if (doc && !doc.isDeleted) doc.approvalStatus = patch.approvalStatus;
    }
    return ws;
  }

  async deleteWebSource(auth: AuthContext, webSourceId: string): Promise<void> {
    const ws = this.webSources.get(webSourceId);
    if (!ws) throw new HttpError(404, 'Website source not found.');
    await this.assertCaseRole(auth, ws.caseId, 'editor');
    if (ws.documentId && this.documents.has(ws.documentId)) {
      await this.deleteDocumentAndPurge(auth, ws.documentId);
    }
    this.webSources.delete(webSourceId);
    this.webSnapshots.delete(webSourceId);
  }

  async listWebSnapshots(auth: AuthContext, webSourceId: string): Promise<WebSnapshot[]> {
    const ws = await this.getWebSource(auth, webSourceId);
    if (!ws) throw new HttpError(404, 'Website source not found.');
    return this.webSnapshots.get(webSourceId) ?? [];
  }

  async addWebSnapshot(
    auth: AuthContext,
    caseId: string,
    webSourceId: string,
    input: { title: string; extractedText: string; sha256: string; httpStatus: number | null }
  ): Promise<WebSnapshot> {
    await this.assertCaseRole(auth, caseId, 'editor');
    const list = this.webSnapshots.get(webSourceId) ?? [];
    const snap: WebSnapshot = {
      id: crypto.randomUUID(),
      webSourceId,
      versionNumber: list.length + 1,
      title: input.title,
      extractedText: input.extractedText,
      sha256: input.sha256,
      httpStatus: input.httpStatus,
      fetchedAt: new Date().toISOString(),
    };
    list.unshift(snap);
    this.webSnapshots.set(webSourceId, list);
    return snap;
  }

  // --- Chat ---

  async listThreads(auth: AuthContext, caseId?: string, search?: string): Promise<ChatThread[]> {
    const q = (search ?? '').trim().toLowerCase();
    const out: ChatThread[] = [];
    for (const t of this.threads.values()) {
      if (t.userId !== auth.user.id) continue;
      if (caseId && t.caseId !== caseId) continue;
      const msgs = this.messages.get(t.id) ?? [];
      if (q) {
        const hitTitle = t.title.toLowerCase().includes(q);
        const hitMsg = msgs.some((m) => m.content.toLowerCase().includes(q));
        if (!hitTitle && !hitMsg) continue;
      }
      const last = msgs[msgs.length - 1];
      out.push({
        ...t,
        messageCount: msgs.length,
        lastSnippet: last ? last.content.slice(0, 120) : '',
      });
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getThread(auth: AuthContext, threadId: string): Promise<ChatThread | null> {
    const t = this.threads.get(threadId);
    if (!t || t.userId !== auth.user.id) return null;
    try {
      await this.assertCaseRole(auth, t.caseId, 'viewer');
      return t;
    } catch {
      return null;
    }
  }

  async createThread(
    auth: AuthContext,
    caseId: string,
    title: string,
    selectedDocumentIds: string[]
  ): Promise<ChatThread> {
    await this.assertCaseRole(auth, caseId, 'viewer');
    const now = new Date().toISOString();
    const t: ChatThread = {
      id: crypto.randomUUID(),
      caseId,
      userId: auth.user.id,
      title: title.trim().slice(0, 140) || 'New research',
      selectedDocumentIds,
      createdAt: now,
      updatedAt: now,
    };
    this.threads.set(t.id, t);
    this.messages.set(t.id, []);
    return t;
  }

  async updateThread(
    auth: AuthContext,
    threadId: string,
    patch: { title?: string; selectedDocumentIds?: string[] }
  ): Promise<ChatThread> {
    const t = await this.getThread(auth, threadId);
    if (!t) throw new HttpError(404, 'Conversation not found.');
    if (patch.title !== undefined) t.title = patch.title.trim().slice(0, 140) || t.title;
    if (patch.selectedDocumentIds !== undefined) t.selectedDocumentIds = patch.selectedDocumentIds;
    t.updatedAt = new Date().toISOString();
    return t;
  }

  async deleteThread(auth: AuthContext, threadId: string): Promise<void> {
    const t = await this.getThread(auth, threadId);
    if (!t) throw new HttpError(404, 'Conversation not found.');
    this.threads.delete(threadId);
    this.messages.delete(threadId);
  }

  async listMessages(auth: AuthContext, threadId: string): Promise<ChatMessage[]> {
    const t = await this.getThread(auth, threadId);
    if (!t) throw new HttpError(404, 'Conversation not found.');
    return [...(this.messages.get(threadId) ?? [])];
  }

  async getMessage(auth: AuthContext, messageId: string): Promise<ChatMessage | null> {
    for (const [tid, list] of this.messages.entries()) {
      const found = list.find((m) => m.id === messageId);
      if (found) {
        const t = this.threads.get(tid);
        if (t && t.userId === auth.user.id) return found;
        return null;
      }
    }
    return null;
  }

  async addMessage(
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
  ): Promise<ChatMessage> {
    const t = await this.getThread(auth, input.threadId);
    if (!t) throw new HttpError(404, 'Conversation not found.');
    const now = new Date().toISOString();
    const msg: ChatMessage = {
      id: crypto.randomUUID(),
      threadId: input.threadId,
      caseId: input.caseId,
      userId: auth.user.id,
      role: input.role,
      content: input.content,
      structured: input.structured,
      citations: input.citations,
      mode: input.mode,
      modelUsed: input.modelUsed,
      language: input.language,
      createdAt: now,
      updatedAt: now,
    };
    const list = this.messages.get(input.threadId) ?? [];
    list.push(msg);
    this.messages.set(input.threadId, list);
    t.updatedAt = now;
    return msg;
  }

  async updateMessage(auth: AuthContext, messageId: string, content: string): Promise<ChatMessage> {
    const msg = await this.getMessage(auth, messageId);
    if (!msg) throw new HttpError(404, 'Message not found.');
    msg.content = content.trim();
    msg.updatedAt = new Date().toISOString();
    return msg;
  }

  async deleteMessage(auth: AuthContext, messageId: string): Promise<void> {
    const msg = await this.getMessage(auth, messageId);
    if (!msg) throw new HttpError(404, 'Message not found.');
    const list = (this.messages.get(msg.threadId) ?? []).filter((m) => m.id !== messageId);
    this.messages.set(msg.threadId, list);
  }

  async deleteMessagesAfter(auth: AuthContext, threadId: string, messageId: string): Promise<void> {
    const t = await this.getThread(auth, threadId);
    if (!t) throw new HttpError(404, 'Conversation not found.');
    const list = this.messages.get(threadId) ?? [];
    const idx = list.findIndex((m) => m.id === messageId);
    if (idx >= 0) {
      this.messages.set(threadId, list.slice(0, idx + 1));
    }
  }

  // --- Saved Answers ---

  async listSavedAnswers(auth: AuthContext, caseId?: string, search?: string): Promise<SavedAnswer[]> {
    const q = (search ?? '').trim().toLowerCase();
    return Array.from(this.savedAnswers.values())
      .filter((s) => {
        if (s.userId !== auth.user.id) return false;
        if (caseId && s.caseId !== caseId) return false;
        if (q) {
          return (
            s.title.toLowerCase().includes(q) ||
            s.question.toLowerCase().includes(q) ||
            s.content.toLowerCase().includes(q)
          );
        }
        return true;
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getSavedAnswer(auth: AuthContext, id: string): Promise<SavedAnswer | null> {
    const s = this.savedAnswers.get(id);
    if (!s || s.userId !== auth.user.id) return null;
    return s;
  }

  async createSavedAnswer(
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
  ): Promise<SavedAnswer> {
    await this.assertCaseRole(auth, input.caseId, 'viewer');
    const record: SavedAnswer = {
      id: crypto.randomUUID(),
      caseId: input.caseId,
      userId: auth.user.id,
      threadId: input.threadId ?? null,
      messageId: input.messageId ?? null,
      title: input.title.trim().slice(0, 180) || 'Saved answer',
      question: input.question,
      content: input.content,
      structured: input.structured,
      citations: input.citations,
      note: input.note ?? '',
      createdAt: new Date().toISOString(),
    };
    this.savedAnswers.set(record.id, record);
    return record;
  }

  async deleteSavedAnswer(auth: AuthContext, id: string): Promise<void> {
    const s = this.savedAnswers.get(id);
    if (!s || s.userId !== auth.user.id) throw new HttpError(404, 'Saved answer not found.');
    this.savedAnswers.delete(id);
  }

  // --- Reports & Templates ---

  async listTemplates(auth: AuthContext): Promise<ReportTemplate[]> {
    const custom = this.templates.get(auth.user.id) ?? [];
    return [...BUILT_IN_TEMPLATES, ...custom];
  }

  async createTemplate(
    auth: AuthContext,
    input: { name: string; description: string; instructions: string }
  ): Promise<ReportTemplate> {
    const tpl: ReportTemplate = {
      id: crypto.randomUUID(),
      key: `custom_${crypto.randomBytes(4).toString('hex')}`,
      name: input.name.trim().slice(0, 100),
      description: input.description.trim().slice(0, 240),
      instructions: input.instructions.trim().slice(0, 2000),
      isBuiltIn: false,
    };
    const list = this.templates.get(auth.user.id) ?? [];
    list.push(tpl);
    this.templates.set(auth.user.id, list);
    return tpl;
  }

  async deleteTemplate(auth: AuthContext, id: string): Promise<void> {
    const list = (this.templates.get(auth.user.id) ?? []).filter((t) => t.id !== id);
    this.templates.set(auth.user.id, list);
  }

  async listReports(auth: AuthContext, caseId: string): Promise<ReportRecord[]> {
    await this.assertCaseRole(auth, caseId, 'viewer');
    return Array.from(this.reports.values())
      .filter((r) => r.userId === auth.user.id && r.caseId === caseId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getReport(auth: AuthContext, id: string): Promise<ReportRecord | null> {
    const r = this.reports.get(id);
    if (!r || r.userId !== auth.user.id) return null;
    try {
      await this.assertCaseRole(auth, r.caseId, 'viewer');
      return r;
    } catch {
      return null;
    }
  }

  async createReport(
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
  ): Promise<ReportRecord> {
    await this.assertCaseRole(auth, input.caseId, 'viewer');
    const record: ReportRecord = {
      id: crypto.randomUUID(),
      caseId: input.caseId,
      userId: auth.user.id,
      templateKey: input.templateKey,
      title: input.title.trim().slice(0, 180),
      selectedDocumentIds: input.selectedDocumentIds,
      structured: input.structured,
      citations: input.citations,
      mode: input.mode,
      modelUsed: input.modelUsed,
      createdAt: new Date().toISOString(),
    };
    this.reports.set(record.id, record);
    return record;
  }

  async deleteReport(auth: AuthContext, id: string): Promise<void> {
    const r = this.reports.get(id);
    if (!r || r.userId !== auth.user.id) throw new HttpError(404, 'Report not found.');
    this.reports.delete(id);
  }
}
