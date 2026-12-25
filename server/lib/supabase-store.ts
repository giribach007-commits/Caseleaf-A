import crypto from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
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
import { getServerEnv, STORAGE_BUCKET } from './env.ts';
import { extractDocumentContent, sanitizeFileName, sha256Buffer } from './extractor.ts';
import { DEFAULT_CHAT_MODEL, DEFAULT_VISION_MODEL, embedTexts } from './gemini.ts';
import { cleanDocumentPages } from './ocr-cleaner.ts';
import { SAMPLE_CASE_META, SAMPLE_DOCUMENTS, SAMPLE_WEB_SOURCES } from './sample-case.ts';
import { BUILT_IN_TEMPLATES } from './verifier.ts';

function adminClient(): SupabaseClient {
  const { supabaseUrl, supabaseSecretKey } = getServerEnv();
  return createClient(supabaseUrl, supabaseSecretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function userClient(accessToken: string): SupabaseClient {
  const { supabaseUrl, supabasePublishableKey } = getServerEnv();
  return createClient(supabaseUrl, supabasePublishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
}

function mapDoc(row: Record<string, unknown>): DocumentRecord {
  return {
    id: String(row.id),
    caseId: String(row.case_id),
    uploadedBy: String(row.uploaded_by),
    title: String(row.title),
    fileName: String(row.file_name),
    mimeType: String(row.mime_type),
    sizeBytes: Number(row.size_bytes ?? 0),
    sourceKind: row.source_kind as DocumentRecord['sourceKind'],
    docCategory: row.doc_category as DocumentRecord['docCategory'],
    collectionName: String(row.collection_name ?? 'General'),
    tags: Array.isArray(row.tags) ? (row.tags as string[]) : [],
    jurisdiction: String(row.jurisdiction ?? 'India — General'),
    documentDate: (row.document_date as string | null) ?? null,
    storagePath: (row.storage_path as string | null) ?? null,
    sha256: String(row.sha256 ?? ''),
    currentVersion: Number(row.current_version ?? 1),
    pageCount: Number(row.page_count ?? 0),
    status: row.status as DocumentRecord['status'],
    progress: Number(row.progress ?? 0),
    errorMessage: (row.error_message as string | null) ?? null,
    executionStatus: (row.execution_status as DocumentRecord['executionStatus']) ?? 'unknown',
    reviewFlags: Array.isArray(row.review_flags) ? (row.review_flags as DocumentRecord['reviewFlags']) : [],
    approvalStatus: (row.approval_status as DocumentRecord['approvalStatus']) ?? 'approved',
    sourceUrl: (row.source_url as string | null) ?? null,
    hasBinary: Boolean(row.storage_path),
    isDeleted: Boolean(row.is_deleted),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapJob(row: Record<string, unknown>, title = ''): IngestionJob {
  return {
    id: String(row.id),
    caseId: String(row.case_id),
    documentId: String(row.document_id),
    documentTitle: title || String((row.documents as { title?: string } | null)?.title ?? 'Document'),
    jobType: row.job_type as IngestionJob['jobType'],
    stage: row.stage as IngestionJob['stage'],
    status: row.status as IngestionJob['status'],
    cursorIndex: Number(row.cursor_index ?? 0),
    totalItems: Number(row.total_items ?? 4),
    batchSize: Number(row.batch_size ?? 5),
    attempts: Number(row.attempts ?? 0),
    maxAttempts: Number(row.max_attempts ?? 3),
    lastError: (row.last_error as string | null) ?? null,
    nextRunAt: String(row.next_run_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export class SupabaseStore implements WorkspaceStore {
  readonly mode = 'live' as const;

  async verifyBearerToken(token: string): Promise<AuthContext | null> {
    if (!token || token.startsWith('cl_prev_')) return null;
    try {
      const admin = adminClient();
      const { data, error } = await admin.auth.getUser(token);
      if (error || !data.user) return null;
      const u = data.user;
      return {
        accessToken: token,
        user: {
          id: u.id,
          email: u.email ?? '',
          fullName: String(u.user_metadata?.full_name ?? u.email?.split('@')[0] ?? 'User'),
          roleLabel: String(u.user_metadata?.role_label ?? 'Advocate'),
          emailConfirmed: Boolean(u.email_confirmed_at),
        },
      };
    } catch {
      return null;
    }
  }

  async getProfile(auth: AuthContext): Promise<UserProfile> {
    const db = userClient(auth.accessToken);
    const { data } = await db.from('profiles').select('*').eq('id', auth.user.id).maybeSingle();
    if (!data) return auth.user;
    return {
      id: data.id,
      email: data.email || auth.user.email,
      fullName: data.full_name || auth.user.fullName,
      roleLabel: data.role_label || 'Advocate',
      emailConfirmed: auth.user.emailConfirmed,
    };
  }

  async updateProfile(auth: AuthContext, patch: { fullName?: string; roleLabel?: string }): Promise<UserProfile> {
    const db = userClient(auth.accessToken);
    const { error } = await db.from('profiles').upsert({
      id: auth.user.id,
      email: auth.user.email,
      full_name: patch.fullName ?? auth.user.fullName,
      role_label: patch.roleLabel ?? auth.user.roleLabel,
      updated_at: new Date().toISOString(),
    });
    if (error) throw new HttpError(400, error.message);
    return this.getProfile(auth);
  }

  async getSettings(auth: AuthContext): Promise<UserSettings> {
    const db = userClient(auth.accessToken);
    const { data } = await db.from('user_settings').select('*').eq('user_id', auth.user.id).maybeSingle();
    if (!data) {
      return {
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
    }
    return {
      userId: data.user_id,
      chatModel: data.chat_model,
      visionModel: data.vision_model,
      thinkingLevel: data.thinking_level,
      defaultLanguage: data.default_language,
      includeContrary: data.include_contrary,
      enableVisionOcr: data.enable_vision_ocr,
      maxPassages: data.max_passages,
      updatedAt: data.updated_at,
    };
  }

  async updateSettings(
    auth: AuthContext,
    patch: Partial<Omit<UserSettings, 'userId' | 'updatedAt'>>
  ): Promise<UserSettings> {
    const current = await this.getSettings(auth);
    const db = userClient(auth.accessToken);
    const { error } = await db.from('user_settings').upsert({
      user_id: auth.user.id,
      chat_model: patch.chatModel ?? current.chatModel,
      vision_model: patch.visionModel ?? current.visionModel,
      thinking_level: patch.thinkingLevel ?? current.thinkingLevel,
      default_language: patch.defaultLanguage ?? current.defaultLanguage,
      include_contrary: patch.includeContrary ?? current.includeContrary,
      enable_vision_ocr: patch.enableVisionOcr ?? current.enableVisionOcr,
      max_passages: Math.min(24, Math.max(3, Number(patch.maxPassages ?? current.maxPassages))),
      updated_at: new Date().toISOString(),
    });
    if (error) throw new HttpError(400, error.message);
    return this.getSettings(auth);
  }

  async assertCaseRole(auth: AuthContext, caseId: string, minRole: CaseRole): Promise<CaseRole> {
    const db = userClient(auth.accessToken);
    const { data, error } = await db
      .from('case_members')
      .select('role')
      .eq('case_id', caseId)
      .eq('user_id', auth.user.id)
      .maybeSingle();
    if (error || !data) throw new HttpError(403, 'You do not have permission to access this case.');
    const role = data.role as CaseRole;
    if (roleRank(role) < roleRank(minRole)) {
      throw new HttpError(403, 'Insufficient permissions for this case action.');
    }
    return role;
  }

  async listCases(auth: AuthContext, includeArchived = false): Promise<CaseRecord[]> {
    const db = userClient(auth.accessToken);
    const { data: memberships, error } = await db
      .from('case_members')
      .select('role, cases(*)')
      .eq('user_id', auth.user.id);
    if (error) throw new HttpError(400, error.message);

    const out: CaseRecord[] = [];
    for (const row of memberships ?? []) {
      const c = row.cases as unknown as Record<string, unknown> | null;
      if (!c) continue;
      if (!includeArchived && Boolean(c.is_archived)) continue;
      out.push({
        id: String(c.id),
        ownerId: String(c.owner_id),
        title: String(c.title),
        referenceNo: String(c.reference_no ?? ''),
        jurisdiction: String(c.jurisdiction ?? 'India — General'),
        forum: String(c.forum ?? ''),
        description: String(c.description ?? ''),
        relevantFrom: (c.relevant_from as string | null) ?? null,
        relevantTo: (c.relevant_to as string | null) ?? null,
        isSample: Boolean(c.is_sample),
        isArchived: Boolean(c.is_archived),
        createdAt: String(c.created_at),
        updatedAt: String(c.updated_at),
        role: row.role as CaseRole,
      });
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getCase(auth: AuthContext, caseId: string): Promise<CaseRecord | null> {
    const all = await this.listCases(auth, true);
    return all.find((c) => c.id === caseId) ?? null;
  }

  async createCase(auth: AuthContext, input: CreateCaseInput): Promise<CaseRecord> {
    const db = userClient(auth.accessToken);
    const { data, error } = await db
      .from('cases')
      .insert({
        owner_id: auth.user.id,
        title: input.title.trim().slice(0, 180),
        reference_no: (input.referenceNo ?? '').trim(),
        jurisdiction: (input.jurisdiction ?? '').trim() || 'India — General',
        forum: (input.forum ?? '').trim(),
        description: (input.description ?? '').trim(),
        relevant_from: input.relevantFrom ?? null,
        relevant_to: input.relevantTo ?? null,
        is_sample: Boolean(input.isSample),
      })
      .select('*')
      .single();
    if (error || !data) throw new HttpError(400, error?.message ?? 'Could not create case.');
    return {
      id: data.id,
      ownerId: data.owner_id,
      title: data.title,
      referenceNo: data.reference_no ?? '',
      jurisdiction: data.jurisdiction ?? 'India — General',
      forum: data.forum ?? '',
      description: data.description ?? '',
      relevantFrom: data.relevant_from,
      relevantTo: data.relevant_to,
      isSample: data.is_sample,
      isArchived: data.is_archived,
      createdAt: data.created_at,
      updatedAt: data.updated_at,
      role: 'owner',
      documentCount: 0,
    };
  }

  async updateCase(
    auth: AuthContext,
    caseId: string,
    patch: Partial<CreateCaseInput> & { isArchived?: boolean }
  ): Promise<CaseRecord> {
    await this.assertCaseRole(auth, caseId, 'editor');
    const db = userClient(auth.accessToken);
    const updateObj: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (patch.title !== undefined) updateObj.title = patch.title.trim();
    if (patch.referenceNo !== undefined) updateObj.reference_no = patch.referenceNo.trim();
    if (patch.jurisdiction !== undefined) updateObj.jurisdiction = patch.jurisdiction.trim();
    if (patch.forum !== undefined) updateObj.forum = patch.forum.trim();
    if (patch.description !== undefined) updateObj.description = patch.description.trim();
    if (patch.relevantFrom !== undefined) updateObj.relevant_from = patch.relevantFrom;
    if (patch.relevantTo !== undefined) updateObj.relevant_to = patch.relevantTo;
    if (patch.isArchived !== undefined) updateObj.is_archived = patch.isArchived;
    const { error } = await db.from('cases').update(updateObj).eq('id', caseId);
    if (error) throw new HttpError(400, error.message);
    return (await this.getCase(auth, caseId))!;
  }

  async deleteCase(auth: AuthContext, caseId: string): Promise<void> {
    await this.assertCaseRole(auth, caseId, 'owner');
    const docs = await this.listDocuments(auth, caseId);
    for (const d of docs) {
      await this.deleteDocumentAndPurge(auth, d.id);
    }
    const db = userClient(auth.accessToken);
    const { error } = await db.from('cases').delete().eq('id', caseId);
    if (error) throw new HttpError(400, error.message);
  }

  async listCaseMembers(auth: AuthContext, caseId: string): Promise<CaseMember[]> {
    await this.assertCaseRole(auth, caseId, 'viewer');
    const admin = adminClient();
    const { data, error } = await admin
      .from('case_members')
      .select('case_id, user_id, role, added_at, profiles(email, full_name)')
      .eq('case_id', caseId);
    if (error) throw new HttpError(400, error.message);
    return (data ?? []).map((row) => {
      const p = row.profiles as unknown as { email?: string; full_name?: string } | null;
      return {
        caseId: row.case_id,
        userId: row.user_id,
        email: p?.email ?? '',
        fullName: p?.full_name ?? 'Member',
        role: row.role as CaseRole,
        addedAt: row.added_at,
      };
    });
  }

  async addCaseMember(
    auth: AuthContext,
    caseId: string,
    email: string,
    role: 'editor' | 'viewer'
  ): Promise<CaseMember> {
    await this.assertCaseRole(auth, caseId, 'owner');
    const admin = adminClient();
    const { data: profile } = await admin
      .from('profiles')
      .select('id, email, full_name')
      .ilike('email', email.trim())
      .maybeSingle();
    if (!profile) throw new HttpError(404, 'No registered Caseleaf user found with that email.');
    const { error } = await admin
      .from('case_members')
      .upsert({ case_id: caseId, user_id: profile.id, role });
    if (error) throw new HttpError(400, error.message);
    return {
      caseId,
      userId: profile.id,
      email: profile.email,
      fullName: profile.full_name || profile.email,
      role,
      addedAt: new Date().toISOString(),
    };
  }

  async removeCaseMember(auth: AuthContext, caseId: string, targetUserId: string): Promise<void> {
    await this.assertCaseRole(auth, caseId, 'owner');
    if (targetUserId === auth.user.id) throw new HttpError(400, 'Owner cannot remove themselves.');
    const db = userClient(auth.accessToken);
    const { error } = await db.from('case_members').delete().eq('case_id', caseId).eq('user_id', targetUserId);
    if (error) throw new HttpError(400, error.message);
  }

  async ensureSampleCase(auth: AuthContext): Promise<CaseRecord> {
    const existing = (await this.listCases(auth, true)).find((c) => c.isSample);
    if (existing) return existing;
    const sampleCase = await this.createCase(auth, { ...SAMPLE_CASE_META, isSample: true });

    for (const bp of SAMPLE_DOCUMENTS) {
      const combinedRaw = bp.pages.map((p) => p.rawText).join('\n\f\n');
      const cleaned = cleanDocumentPages(bp.pages.map((p) => ({ pageNumber: p.pageNumber, rawText: p.rawText })));
      const doc = await this.createDocument(auth, {
        caseId: sampleCase.id,
        title: bp.title,
        fileName: bp.fileName,
        mimeType: bp.mimeType,
        sizeBytes: Buffer.byteLength(combinedRaw, 'utf8'),
        sourceKind: bp.sourceKind,
        docCategory: bp.docCategory,
        collectionName: bp.collectionName,
        tags: bp.tags,
        jurisdiction: bp.jurisdiction,
        documentDate: bp.documentDate,
        sha256: sha256Buffer(combinedRaw),
        approvalStatus: 'approved',
      });
      await this.saveDocumentPages(
        auth,
        sampleCase.id,
        doc.id,
        1,
        cleaned.pages.map((cp, i) => ({
          pageNumber: cp.pageNumber,
          rawText: cp.rawText,
          cleanedText: cp.cleanedText,
          userCorrectedText: null,
          ocrMethod: bp.pages[i].ocrMethod,
          qualityScore: cp.qualityScore,
          needsVision: cp.needsVision,
          suppressedNoise: cp.suppressedNoise,
          flags: cp.flags,
        }))
      );
      await this.replaceDocumentChunks(
        auth,
        sampleCase.id,
        doc.id,
        1,
        buildDocumentChunks({
          caseId: sampleCase.id,
          documentId: doc.id,
          versionNumber: 1,
          pages: cleaned.pages.map((cp, i) => ({
            pageNumber: cp.pageNumber,
            text: cp.cleanedText,
            bboxHints: bp.pages[i].bboxHints,
          })),
        })
      );
      await this.updateDocumentProcessing(auth, doc.id, {
        status: bp.key === 'addendum' ? 'needs_review' : 'ready',
        progress: 100,
        pageCount: cleaned.pages.length,
        executionStatus: cleaned.executionStatus,
        reviewFlags: cleaned.allFlags,
      });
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
      const doc = await this.createDocument(auth, {
        caseId: sampleCase.id,
        title: ws.title,
        fileName: `${sanitizeFileName(ws.title)}.txt`,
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
          cleanedText: ws.extractedText,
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
          pages: [{ pageNumber: 1, text: ws.extractedText }],
        })
      );
      await this.updateDocumentProcessing(auth, doc.id, { status: 'ready', progress: 100, pageCount: 1 });
      await this.updateWebSource(auth, source.id, {
        lastFetchedAt: snap.fetchedAt,
        lastStatus: 'fetched',
        approvalStatus: ws.approvalStatus,
        documentId: doc.id,
      });
    }
    return sampleCase;
  }

  async listDocuments(auth: AuthContext, caseId: string): Promise<DocumentRecord[]> {
    await this.assertCaseRole(auth, caseId, 'viewer');
    const db = userClient(auth.accessToken);
    const { data, error } = await db
      .from('documents')
      .select('*')
      .eq('case_id', caseId)
      .eq('is_deleted', false)
      .order('created_at', { ascending: false });
    if (error) throw new HttpError(400, error.message);
    return (data ?? []).map((r) => mapDoc(r as Record<string, unknown>));
  }

  async getDocument(auth: AuthContext, documentId: string): Promise<DocumentRecord | null> {
    const db = userClient(auth.accessToken);
    const { data } = await db
      .from('documents')
      .select('*')
      .eq('id', documentId)
      .eq('is_deleted', false)
      .maybeSingle();
    return data ? mapDoc(data as Record<string, unknown>) : null;
  }

  async findDuplicateByHash(auth: AuthContext, caseId: string, sha256: string): Promise<DocumentRecord | null> {
    await this.assertCaseRole(auth, caseId, 'viewer');
    if (!sha256) return null;
    const db = userClient(auth.accessToken);
    const { data } = await db
      .from('documents')
      .select('*')
      .eq('case_id', caseId)
      .eq('sha256', sha256)
      .eq('is_deleted', false)
      .maybeSingle();
    return data ? mapDoc(data as Record<string, unknown>) : null;
  }

  async createDocument(
    auth: AuthContext,
    input: CreateDocumentInput,
    binary?: Buffer | null
  ): Promise<DocumentRecord> {
    await this.assertCaseRole(auth, input.caseId, 'editor');
    const db = userClient(auth.accessToken);
    const admin = adminClient();

    if (input.forceNewVersionOfId) {
      const existing = await this.getDocument(auth, input.forceNewVersionOfId);
      if (existing && existing.caseId === input.caseId) {
        const nextVer = existing.currentVersion + 1;
        let storagePath = input.storagePath ?? existing.storagePath;
        if (binary) {
          storagePath = `${input.caseId}/${existing.id}/v${nextVer}-${sanitizeFileName(input.fileName)}`;
          await admin.storage.from(STORAGE_BUCKET).upload(storagePath, binary, {
            contentType: input.mimeType,
            upsert: true,
          });
        }
        await db
          .from('documents')
          .update({
            current_version: nextVer,
            file_name: input.fileName,
            mime_type: input.mimeType,
            size_bytes: input.sizeBytes,
            sha256: input.sha256,
            storage_path: storagePath,
            status: 'queued',
            progress: 0,
            error_message: null,
            updated_at: new Date().toISOString(),
          })
          .eq('id', existing.id);
        await db.from('document_versions').insert({
          document_id: existing.id,
          case_id: input.caseId,
          version_number: nextVer,
          file_name: input.fileName,
          storage_path: storagePath,
          sha256: input.sha256,
          size_bytes: input.sizeBytes,
          note: `Uploaded version ${nextVer}`,
          created_by: auth.user.id,
        });
        return (await this.getDocument(auth, existing.id))!;
      }
    }

    const docId = crypto.randomUUID();
    let storagePath = input.storagePath ?? null;
    if (binary) {
      storagePath = `${input.caseId}/${docId}/v1-${sanitizeFileName(input.fileName)}`;
      const { error: upErr } = await admin.storage.from(STORAGE_BUCKET).upload(storagePath, binary, {
        contentType: input.mimeType,
        upsert: true,
      });
      if (upErr) throw new HttpError(400, `Storage upload failed: ${upErr.message}`);
    }

    const { data, error } = await db
      .from('documents')
      .insert({
        id: docId,
        case_id: input.caseId,
        uploaded_by: auth.user.id,
        title: input.title.trim().slice(0, 200),
        file_name: input.fileName,
        mime_type: input.mimeType,
        size_bytes: input.sizeBytes,
        source_kind: input.sourceKind,
        doc_category: input.docCategory ?? 'other',
        collection_name: input.collectionName ?? 'General',
        tags: input.tags ?? [],
        jurisdiction: input.jurisdiction ?? 'India — General',
        document_date: input.documentDate ?? null,
        storage_path: storagePath,
        sha256: input.sha256,
        approval_status: input.approvalStatus ?? 'approved',
        source_url: input.sourceUrl ?? null,
      })
      .select('*')
      .single();
    if (error || !data) throw new HttpError(400, error?.message ?? 'Could not save document metadata.');

    await db.from('document_versions').insert({
      document_id: docId,
      case_id: input.caseId,
      version_number: 1,
      file_name: input.fileName,
      storage_path: storagePath,
      sha256: input.sha256,
      size_bytes: input.sizeBytes,
      note: 'Initial upload',
      created_by: auth.user.id,
    });

    return mapDoc(data as Record<string, unknown>);
  }

  async updateDocumentMeta(auth: AuthContext, documentId: string, patch: Record<string, unknown>): Promise<DocumentRecord> {
    const doc = await this.getDocument(auth, documentId);
    if (!doc) throw new HttpError(404, 'Document not found.');
    await this.assertCaseRole(auth, doc.caseId, 'editor');
    const db = userClient(auth.accessToken);
    const updateObj: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (patch.title !== undefined) updateObj.title = patch.title;
    if (patch.collectionName !== undefined) updateObj.collection_name = patch.collectionName;
    if (patch.tags !== undefined) updateObj.tags = patch.tags;
    if (patch.jurisdiction !== undefined) updateObj.jurisdiction = patch.jurisdiction;
    if (patch.documentDate !== undefined) updateObj.document_date = patch.documentDate;
    if (patch.docCategory !== undefined) updateObj.doc_category = patch.docCategory;
    if (patch.approvalStatus !== undefined) updateObj.approval_status = patch.approvalStatus;
    const { error } = await db.from('documents').update(updateObj).eq('id', documentId);
    if (error) throw new HttpError(400, error.message);
    return (await this.getDocument(auth, documentId))!;
  }

  async updateDocumentProcessing(auth: AuthContext, documentId: string, patch: Record<string, unknown>): Promise<void> {
    const db = userClient(auth.accessToken);
    const updateObj: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (patch.status !== undefined) updateObj.status = patch.status;
    if (patch.progress !== undefined) updateObj.progress = patch.progress;
    if (patch.errorMessage !== undefined) updateObj.error_message = patch.errorMessage;
    if (patch.pageCount !== undefined) updateObj.page_count = patch.pageCount;
    if (patch.docCategory !== undefined) updateObj.doc_category = patch.docCategory;
    if (patch.executionStatus !== undefined) updateObj.execution_status = patch.executionStatus;
    if (patch.reviewFlags !== undefined) updateObj.review_flags = patch.reviewFlags;
    if (patch.sha256 !== undefined) updateObj.sha256 = patch.sha256;
    if (patch.sizeBytes !== undefined) updateObj.size_bytes = patch.sizeBytes;
    await db.from('documents').update(updateObj).eq('id', documentId);
  }

  async listDocumentVersions(auth: AuthContext, documentId: string): Promise<DocumentVersion[]> {
    const db = userClient(auth.accessToken);
    const { data, error } = await db
      .from('document_versions')
      .select('*')
      .eq('document_id', documentId)
      .order('version_number', { ascending: false });
    if (error) throw new HttpError(400, error.message);
    return (data ?? []).map((r) => ({
      id: r.id,
      documentId: r.document_id,
      versionNumber: r.version_number,
      fileName: r.file_name,
      sha256: r.sha256 ?? '',
      sizeBytes: Number(r.size_bytes ?? 0),
      note: r.note ?? '',
      createdAt: r.created_at,
    }));
  }

  async listDocumentPages(auth: AuthContext, documentId: string): Promise<DocumentPage[]> {
    const doc = await this.getDocument(auth, documentId);
    if (!doc) throw new HttpError(404, 'Document not found.');
    const db = userClient(auth.accessToken);
    const { data, error } = await db
      .from('document_pages')
      .select('*')
      .eq('document_id', documentId)
      .eq('version_number', doc.currentVersion)
      .order('page_number', { ascending: true });
    if (error) throw new HttpError(400, error.message);
    return (data ?? []).map((r) => ({
      id: r.id,
      documentId: r.document_id,
      versionNumber: r.version_number,
      pageNumber: r.page_number,
      rawText: r.raw_text ?? '',
      cleanedText: r.cleaned_text ?? '',
      userCorrectedText: r.user_corrected_text ?? null,
      ocrMethod: r.ocr_method,
      qualityScore: Number(r.quality_score ?? 1),
      needsVision: Boolean(r.needs_vision),
      suppressedNoise: Array.isArray(r.suppressed_noise) ? r.suppressed_noise : [],
      flags: Array.isArray(r.flags) ? r.flags : [],
    }));
  }

  async saveDocumentPages(
    auth: AuthContext,
    caseId: string,
    documentId: string,
    versionNumber: number,
    pages: Array<Omit<DocumentPage, 'id' | 'documentId' | 'versionNumber'>>
  ): Promise<void> {
    const db = userClient(auth.accessToken);
    await db.from('document_pages').delete().eq('document_id', documentId).eq('version_number', versionNumber);
    if (pages.length === 0) return;
    const { error } = await db.from('document_pages').insert(
      pages.map((p) => ({
        document_id: documentId,
        case_id: caseId,
        version_number: versionNumber,
        page_number: p.pageNumber,
        raw_text: p.rawText,
        cleaned_text: p.cleanedText,
        user_corrected_text: p.userCorrectedText,
        ocr_method: p.ocrMethod,
        quality_score: p.qualityScore,
        needs_vision: p.needsVision,
        suppressed_noise: p.suppressedNoise,
        flags: p.flags,
      }))
    );
    if (error) throw new HttpError(400, error.message);
  }

  async updatePageCorrection(
    auth: AuthContext,
    documentId: string,
    pageNumber: number,
    correctedText: string
  ): Promise<DocumentPage> {
    const doc = await this.getDocument(auth, documentId);
    if (!doc) throw new HttpError(404, 'Document not found.');
    const db = userClient(auth.accessToken);
    const { error } = await db
      .from('document_pages')
      .upsert(
        {
          document_id: documentId,
          case_id: doc.caseId,
          version_number: doc.currentVersion,
          page_number: pageNumber,
          user_corrected_text: correctedText,
        },
        { onConflict: 'document_id,version_number,page_number' }
      );
    if (error) throw new HttpError(400, error.message);
    const pages = await this.listDocumentPages(auth, documentId);
    return pages.find((p) => p.pageNumber === pageNumber)!;
  }

  async replaceDocumentChunks(
    auth: AuthContext,
    caseId: string,
    documentId: string,
    versionNumber: number,
    chunks: DocumentChunk[]
  ): Promise<void> {
    const db = userClient(auth.accessToken);
    await db.from('document_chunks').delete().eq('document_id', documentId).eq('version_number', versionNumber);
    if (chunks.length === 0) return;
    const { error } = await db.from('document_chunks').insert(
      chunks.map((c) => ({
        document_id: documentId,
        case_id: caseId,
        version_number: versionNumber,
        page_number: c.pageNumber,
        chunk_index: c.chunkIndex,
        clause_ref: c.clauseRef,
        content_cleaned: c.contentCleaned,
        char_start: c.charStart,
        char_end: c.charEnd,
        bbox: c.bbox,
        timestamp_start: c.timestampStart,
        timestamp_end: c.timestampEnd,
        flags: c.flags,
        embedding: c.embedding ?? null,
      }))
    );
    if (error) throw new HttpError(400, error.message);
  }

  async listCaseChunks(auth: AuthContext, caseId: string, documentIds?: string[]): Promise<DocumentChunk[]> {
    await this.assertCaseRole(auth, caseId, 'viewer');
    const db = userClient(auth.accessToken);
    let q = db.from('document_chunks').select('*').eq('case_id', caseId).limit(400);
    if (documentIds && documentIds.length > 0) {
      q = q.in('document_id', documentIds);
    }
    const { data, error } = await q;
    if (error) throw new HttpError(400, error.message);
    return (data ?? []).map((r) => ({
      id: r.id,
      documentId: r.document_id,
      caseId: r.case_id,
      versionNumber: r.version_number,
      pageNumber: r.page_number,
      chunkIndex: r.chunk_index,
      clauseRef: r.clause_ref ?? '',
      contentCleaned: r.content_cleaned,
      charStart: r.char_start ?? 0,
      charEnd: r.char_end ?? 0,
      bbox: r.bbox ?? null,
      timestampStart: r.timestamp_start ?? null,
      timestampEnd: r.timestamp_end ?? null,
      flags: Array.isArray(r.flags) ? r.flags : [],
      embedding: typeof r.embedding === 'string' ? (JSON.parse(r.embedding) as number[]) : r.embedding ?? null,
    }));
  }

  async getDocumentBinary(auth: AuthContext, documentId: string): Promise<{ buffer: Buffer; mimeType: string; fileName: string } | null> {
    const doc = await this.getDocument(auth, documentId);
    if (!doc || !doc.storagePath) return null;
    const admin = adminClient();
    const { data, error } = await admin.storage.from(STORAGE_BUCKET).download(doc.storagePath);
    if (error || !data) return null;
    return { buffer: Buffer.from(await data.arrayBuffer()), mimeType: doc.mimeType, fileName: doc.fileName };
  }

  async createSignedUploadUrl(
    auth: AuthContext,
    caseId: string,
    fileName: string
  ): Promise<{ supported: boolean; uploadUrl?: string; storagePath?: string }> {
    await this.assertCaseRole(auth, caseId, 'editor');
    const storagePath = `${caseId}/${crypto.randomUUID()}/v1-${sanitizeFileName(fileName)}`;
    const admin = adminClient();
    const { data, error } = await admin.storage.from(STORAGE_BUCKET).createSignedUploadUrl(storagePath);
    if (error || !data) throw new HttpError(400, error?.message ?? 'Could not create signed upload URL.');
    return { supported: true, uploadUrl: data.signedUrl, storagePath };
  }

  async createSignedDownloadUrl(auth: AuthContext, documentId: string): Promise<{ url: string; expiresIn: number }> {
    const doc = await this.getDocument(auth, documentId);
    if (!doc || !doc.storagePath) throw new HttpError(404, 'Original file not found in private storage.');
    const admin = adminClient();
    const expiresIn = 300;
    const { data, error } = await admin.storage.from(STORAGE_BUCKET).createSignedUrl(doc.storagePath, expiresIn);
    if (error || !data) throw new HttpError(400, error?.message ?? 'Could not issue expiring download link.');
    return { url: data.signedUrl, expiresIn };
  }

  async deleteDocumentAndPurge(auth: AuthContext, documentId: string): Promise<void> {
    const doc = await this.getDocument(auth, documentId);
    if (!doc) throw new HttpError(404, 'Document not found.');
    await this.assertCaseRole(auth, doc.caseId, 'editor');
    const db = userClient(auth.accessToken);
    const admin = adminClient();
    await db.from('documents').update({ is_deleted: true, deleted_at: new Date().toISOString() }).eq('id', documentId);
    await db.from('document_chunks').delete().eq('document_id', documentId);
    await db.from('document_pages').delete().eq('document_id', documentId);
    await db.from('ingestion_jobs').delete().eq('document_id', documentId);
    const { data: vers } = await db.from('document_versions').select('storage_path').eq('document_id', documentId);
    const paths = Array.from(
      new Set([doc.storagePath, ...(vers ?? []).map((v) => v.storage_path as string | null)].filter((p): p is string => Boolean(p)))
    );
    if (paths.length > 0) {
      await admin.storage.from(STORAGE_BUCKET).remove(paths).catch(() => undefined);
    }
    await db.from('documents').delete().eq('id', documentId);
  }

  async listJobs(auth: AuthContext, caseId: string): Promise<IngestionJob[]> {
    await this.assertCaseRole(auth, caseId, 'viewer');
    const db = userClient(auth.accessToken);
    const { data, error } = await db
      .from('ingestion_jobs')
      .select('*, documents(title)')
      .eq('case_id', caseId)
      .order('updated_at', { ascending: false })
      .limit(40);
    if (error) throw new HttpError(400, error.message);
    return (data ?? []).map((r) => mapJob(r as Record<string, unknown>));
  }

  async createJob(auth: AuthContext, caseId: string, documentId: string, jobType: IngestionJob['jobType']): Promise<IngestionJob> {
    await this.assertCaseRole(auth, caseId, 'editor');
    const db = userClient(auth.accessToken);
    const { data, error } = await db
      .from('ingestion_jobs')
      .insert({
        case_id: caseId,
        document_id: documentId,
        created_by: auth.user.id,
        job_type: jobType,
        stage: 'queued',
        status: 'queued',
        total_items: 4,
      })
      .select('*, documents(title)')
      .single();
    if (error || !data) throw new HttpError(400, error?.message ?? 'Could not create ingestion job.');
    return mapJob(data as Record<string, unknown>);
  }

  async processNextJobBatch(auth: AuthContext, caseId?: string, jobId?: string): Promise<IngestionJob | null> {
    const db = userClient(auth.accessToken);
    let q = db.from('ingestion_jobs').select('*, documents(title)');
    if (jobId) q = q.eq('id', jobId);
    else {
      q = q.in('status', ['queued', 'paused']).order('created_at', { ascending: true }).limit(1);
      if (caseId) q = q.eq('case_id', caseId);
    }
    const { data: rows } = await q;
    const row = rows?.[0];
    if (!row) return null;
    const job = mapJob(row as Record<string, unknown>);
    const doc = await this.getDocument(auth, job.documentId);
    if (!doc) {
      await db.from('ingestion_jobs').delete().eq('id', job.id);
      return null;
    }

    const attempts = job.attempts + 1;
    await db.from('ingestion_jobs').update({ status: 'running', attempts, updated_at: new Date().toISOString() }).eq('id', job.id);

    try {
      const settings = await this.getSettings(auth);
      const existingPages = await this.listDocumentPages(auth, doc.id);
      if (job.jobType === 'ingest' && existingPages.length === 0) {
        await this.updateDocumentProcessing(auth, doc.id, { status: 'extracting', progress: 25, errorMessage: null });
        const bin = await this.getDocumentBinary(auth, doc.id);
        if (!bin) throw new Error('File not found in private storage.');
        const ext = doc.fileName.split('.').pop()?.toLowerCase() ?? 'txt';
        const extracted = await extractDocumentContent({
          buffer: bin.buffer,
          extension: ext,
          mimeType: doc.mimeType,
          enableVisionOcr: settings.enableVisionOcr,
          visionModel: settings.visionModel,
        });
        const cleaned = cleanDocumentPages(extracted.pages.map((p) => ({ pageNumber: p.pageNumber, rawText: p.rawText })));
        await this.saveDocumentPages(
          auth,
          doc.caseId,
          doc.id,
          doc.currentVersion,
          cleaned.pages.map((cp, i) => ({
            pageNumber: cp.pageNumber,
            rawText: cp.rawText,
            cleanedText: cp.cleanedText,
            userCorrectedText: null,
            ocrMethod: extracted.pages[i]?.ocrMethod ?? 'native',
            qualityScore: cp.qualityScore,
            needsVision: cp.needsVision,
            suppressedNoise: cp.suppressedNoise,
            flags: cp.flags,
          }))
        );
        const category = classifyDocument({
          title: doc.title,
          fileName: doc.fileName,
          sourceKind: doc.sourceKind,
          sampleText: cleaned.pages.map((p) => p.cleanedText).join('\n').slice(0, 3000),
        });
        await this.updateDocumentProcessing(auth, doc.id, {
          pageCount: cleaned.pages.length,
          docCategory: category,
          executionStatus: cleaned.executionStatus,
          reviewFlags: cleaned.allFlags,
          sha256: doc.sha256 || sha256Buffer(bin.buffer),
          errorMessage: extracted.warning ?? null,
          progress: 60,
        });
      }

      await this.updateDocumentProcessing(auth, doc.id, { status: 'indexing', progress: 75 });
      const pages = await this.listDocumentPages(auth, doc.id);
      const chunks = buildDocumentChunks({
        caseId: doc.caseId,
        documentId: doc.id,
        versionNumber: doc.currentVersion,
        pages: pages.map((p) => ({ pageNumber: p.pageNumber, text: (p.userCorrectedText ?? p.cleanedText ?? p.rawText).trim() })),
      });
      if (chunks.length > 0) {
        const vecs = await embedTexts(chunks.map((c) => `${c.clauseRef}\n${c.contentCleaned}`));
        chunks.forEach((c, i) => {
          c.embedding = vecs[i];
        });
      }
      await this.replaceDocumentChunks(auth, doc.caseId, doc.id, doc.currentVersion, chunks);
      const needsReview = pages.every((p) => (p.userCorrectedText ?? p.cleanedText).trim().length < 20);
      await this.updateDocumentProcessing(auth, doc.id, {
        status: needsReview ? 'needs_review' : 'ready',
        progress: 100,
      });
      const { data: done } = await db
        .from('ingestion_jobs')
        .update({ stage: 'completed', status: 'completed', cursor_index: 4, last_error: null, updated_at: new Date().toISOString() })
        .eq('id', job.id)
        .select('*, documents(title)')
        .single();
      return done ? mapJob(done as Record<string, unknown>) : job;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Job failed.';
      const failed = attempts >= job.maxAttempts;
      if (failed) await this.updateDocumentProcessing(auth, doc.id, { status: 'failed', errorMessage: msg });
      const { data: updated } = await db
        .from('ingestion_jobs')
        .update({
          stage: failed ? 'failed' : job.stage,
          status: failed ? 'failed' : 'paused',
          last_error: msg,
          updated_at: new Date().toISOString(),
        })
        .eq('id', job.id)
        .select('*, documents(title)')
        .single();
      return updated ? mapJob(updated as Record<string, unknown>) : job;
    }
  }

  async listWebSources(auth: AuthContext, caseId: string): Promise<WebSource[]> {
    await this.assertCaseRole(auth, caseId, 'viewer');
    const db = userClient(auth.accessToken);
    const { data, error } = await db.from('web_sources').select('*').eq('case_id', caseId).order('created_at', { ascending: false });
    if (error) throw new HttpError(400, error.message);
    return (data ?? []).map((r) => ({
      id: r.id,
      caseId: r.case_id,
      url: r.url,
      sourceType: r.source_type,
      title: r.title,
      refreshSchedule: r.refresh_schedule,
      lastFetchedAt: r.last_fetched_at,
      lastStatus: r.last_status,
      lastError: r.last_error,
      approvalStatus: r.approval_status,
      documentId: r.document_id,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  async getWebSource(auth: AuthContext, webSourceId: string): Promise<WebSource | null> {
    const db = userClient(auth.accessToken);
    const { data } = await db.from('web_sources').select('*').eq('id', webSourceId).maybeSingle();
    if (!data) return null;
    return {
      id: data.id,
      caseId: data.case_id,
      url: data.url,
      sourceType: data.source_type,
      title: data.title,
      refreshSchedule: data.refresh_schedule,
      lastFetchedAt: data.last_fetched_at,
      lastStatus: data.last_status,
      lastError: data.last_error,
      approvalStatus: data.approval_status,
      documentId: data.document_id,
      createdAt: data.created_at,
      updatedAt: data.updated_at,
    };
  }

  async createWebSource(
    auth: AuthContext,
    input: { caseId: string; url: string; sourceType: 'page' | 'sitemap'; title: string; refreshSchedule: 'manual' | 'daily' | 'weekly' }
  ): Promise<WebSource> {
    await this.assertCaseRole(auth, input.caseId, 'editor');
    const db = userClient(auth.accessToken);
    const { data, error } = await db
      .from('web_sources')
      .insert({
        case_id: input.caseId,
        created_by: auth.user.id,
        url: input.url,
        source_type: input.sourceType,
        title: input.title,
        refresh_schedule: input.refreshSchedule,
      })
      .select('*')
      .single();
    if (error || !data) throw new HttpError(400, error?.message ?? 'Could not save web source.');
    return (await this.getWebSource(auth, data.id))!;
  }

  async updateWebSource(auth: AuthContext, webSourceId: string, patch: Record<string, unknown>): Promise<WebSource> {
    const existing = await this.getWebSource(auth, webSourceId);
    if (!existing) throw new HttpError(404, 'Web source not found.');
    const db = userClient(auth.accessToken);
    const u: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (patch.title !== undefined) u.title = patch.title;
    if (patch.refreshSchedule !== undefined) u.refresh_schedule = patch.refreshSchedule;
    if (patch.lastFetchedAt !== undefined) u.last_fetched_at = patch.lastFetchedAt;
    if (patch.lastStatus !== undefined) u.last_status = patch.lastStatus;
    if (patch.lastError !== undefined) u.last_error = patch.lastError;
    if (patch.approvalStatus !== undefined) u.approval_status = patch.approvalStatus;
    if (patch.documentId !== undefined) u.document_id = patch.documentId;
    await db.from('web_sources').update(u).eq('id', webSourceId);
    if (patch.approvalStatus && existing.documentId) {
      await db.from('documents').update({ approval_status: patch.approvalStatus }).eq('id', existing.documentId);
    }
    return (await this.getWebSource(auth, webSourceId))!;
  }

  async deleteWebSource(auth: AuthContext, webSourceId: string): Promise<void> {
    const existing = await this.getWebSource(auth, webSourceId);
    if (!existing) throw new HttpError(404, 'Web source not found.');
    if (existing.documentId) await this.deleteDocumentAndPurge(auth, existing.documentId).catch(() => undefined);
    const db = userClient(auth.accessToken);
    await db.from('web_sources').delete().eq('id', webSourceId);
  }

  async listWebSnapshots(auth: AuthContext, webSourceId: string): Promise<WebSnapshot[]> {
    const db = userClient(auth.accessToken);
    const { data, error } = await db
      .from('web_snapshots')
      .select('*')
      .eq('web_source_id', webSourceId)
      .order('version_number', { ascending: false });
    if (error) throw new HttpError(400, error.message);
    return (data ?? []).map((r) => ({
      id: r.id,
      webSourceId: r.web_source_id,
      versionNumber: r.version_number,
      title: r.title,
      extractedText: r.extracted_text,
      sha256: r.sha256,
      httpStatus: r.http_status,
      fetchedAt: r.fetched_at,
    }));
  }

  async addWebSnapshot(
    auth: AuthContext,
    caseId: string,
    webSourceId: string,
    input: { title: string; extractedText: string; sha256: string; httpStatus: number | null }
  ): Promise<WebSnapshot> {
    const existing = await this.listWebSnapshots(auth, webSourceId);
    const db = userClient(auth.accessToken);
    const { data, error } = await db
      .from('web_snapshots')
      .insert({
        web_source_id: webSourceId,
        case_id: caseId,
        version_number: existing.length + 1,
        title: input.title,
        extracted_text: input.extractedText,
        sha256: input.sha256,
        http_status: input.httpStatus,
      })
      .select('*')
      .single();
    if (error || !data) throw new HttpError(400, error?.message ?? 'Could not save snapshot.');
    return {
      id: data.id,
      webSourceId: data.web_source_id,
      versionNumber: data.version_number,
      title: data.title,
      extractedText: data.extracted_text,
      sha256: data.sha256,
      httpStatus: data.http_status,
      fetchedAt: data.fetched_at,
    };
  }

  async listThreads(auth: AuthContext, caseId?: string, search?: string): Promise<ChatThread[]> {
    const db = userClient(auth.accessToken);
    let q = db.from('chat_threads').select('*').eq('user_id', auth.user.id).order('updated_at', { ascending: false });
    if (caseId) q = q.eq('case_id', caseId);
    const { data, error } = await q;
    if (error) throw new HttpError(400, error.message);
    const needle = (search ?? '').trim().toLowerCase();
    return (data ?? [])
      .map((r) => ({
        id: r.id,
        caseId: r.case_id,
        userId: r.user_id,
        title: r.title,
        selectedDocumentIds: Array.isArray(r.selected_document_ids) ? r.selected_document_ids : [],
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      }))
      .filter((t) => (!needle ? true : t.title.toLowerCase().includes(needle)));
  }

  async getThread(auth: AuthContext, threadId: string): Promise<ChatThread | null> {
    const db = userClient(auth.accessToken);
    const { data } = await db.from('chat_threads').select('*').eq('id', threadId).eq('user_id', auth.user.id).maybeSingle();
    if (!data) return null;
    return {
      id: data.id,
      caseId: data.case_id,
      userId: data.user_id,
      title: data.title,
      selectedDocumentIds: Array.isArray(data.selected_document_ids) ? data.selected_document_ids : [],
      createdAt: data.created_at,
      updatedAt: data.updated_at,
    };
  }

  async createThread(auth: AuthContext, caseId: string, title: string, selectedDocumentIds: string[]): Promise<ChatThread> {
    const db = userClient(auth.accessToken);
    const { data, error } = await db
      .from('chat_threads')
      .insert({ case_id: caseId, user_id: auth.user.id, title, selected_document_ids: selectedDocumentIds })
      .select('*')
      .single();
    if (error || !data) throw new HttpError(400, error?.message ?? 'Could not create conversation.');
    return (await this.getThread(auth, data.id))!;
  }

  async updateThread(auth: AuthContext, threadId: string, patch: { title?: string; selectedDocumentIds?: string[] }): Promise<ChatThread> {
    const db = userClient(auth.accessToken);
    const u: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (patch.title !== undefined) u.title = patch.title;
    if (patch.selectedDocumentIds !== undefined) u.selected_document_ids = patch.selectedDocumentIds;
    await db.from('chat_threads').update(u).eq('id', threadId).eq('user_id', auth.user.id);
    return (await this.getThread(auth, threadId))!;
  }

  async deleteThread(auth: AuthContext, threadId: string): Promise<void> {
    const db = userClient(auth.accessToken);
    await db.from('chat_threads').delete().eq('id', threadId).eq('user_id', auth.user.id);
  }

  async listMessages(auth: AuthContext, threadId: string): Promise<ChatMessage[]> {
    const db = userClient(auth.accessToken);
    const { data, error } = await db
      .from('chat_messages')
      .select('*')
      .eq('thread_id', threadId)
      .eq('user_id', auth.user.id)
      .eq('is_deleted', false)
      .order('created_at', { ascending: true });
    if (error) throw new HttpError(400, error.message);
    return (data ?? []).map((r) => ({
      id: r.id,
      threadId: r.thread_id,
      caseId: r.case_id,
      userId: r.user_id,
      role: r.role,
      content: r.content,
      structured: r.structured ?? null,
      citations: Array.isArray(r.citations) ? r.citations : [],
      mode: r.mode,
      modelUsed: r.model_used,
      language: r.language ?? 'en',
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  async getMessage(auth: AuthContext, messageId: string): Promise<ChatMessage | null> {
    const db = userClient(auth.accessToken);
    const { data } = await db.from('chat_messages').select('*').eq('id', messageId).eq('user_id', auth.user.id).maybeSingle();
    if (!data) return null;
    return {
      id: data.id,
      threadId: data.thread_id,
      caseId: data.case_id,
      userId: data.user_id,
      role: data.role,
      content: data.content,
      structured: data.structured ?? null,
      citations: Array.isArray(data.citations) ? data.citations : [],
      mode: data.mode,
      modelUsed: data.model_used,
      language: data.language ?? 'en',
      createdAt: data.created_at,
      updatedAt: data.updated_at,
    };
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
    const db = userClient(auth.accessToken);
    const { data, error } = await db
      .from('chat_messages')
      .insert({
        thread_id: input.threadId,
        case_id: input.caseId,
        user_id: auth.user.id,
        role: input.role,
        content: input.content,
        structured: input.structured,
        citations: input.citations,
        mode: input.mode,
        model_used: input.modelUsed,
        language: input.language,
      })
      .select('*')
      .single();
    if (error || !data) throw new HttpError(400, error?.message ?? 'Could not save message.');
    await db.from('chat_threads').update({ updated_at: new Date().toISOString() }).eq('id', input.threadId);
    return (await this.getMessage(auth, data.id))!;
  }

  async updateMessage(auth: AuthContext, messageId: string, content: string): Promise<ChatMessage> {
    const db = userClient(auth.accessToken);
    await db.from('chat_messages').update({ content, updated_at: new Date().toISOString() }).eq('id', messageId).eq('user_id', auth.user.id);
    return (await this.getMessage(auth, messageId))!;
  }

  async deleteMessage(auth: AuthContext, messageId: string): Promise<void> {
    const db = userClient(auth.accessToken);
    await db.from('chat_messages').delete().eq('id', messageId).eq('user_id', auth.user.id);
  }

  async deleteMessagesAfter(auth: AuthContext, threadId: string, messageId: string): Promise<void> {
    const msgs = await this.listMessages(auth, threadId);
    const idx = msgs.findIndex((m) => m.id === messageId);
    if (idx < 0) return;
    const toDelete = msgs.slice(idx + 1).map((m) => m.id);
    if (toDelete.length === 0) return;
    const db = userClient(auth.accessToken);
    await db.from('chat_messages').delete().in('id', toDelete).eq('user_id', auth.user.id);
  }

  async listSavedAnswers(auth: AuthContext, caseId?: string, search?: string): Promise<SavedAnswer[]> {
    const db = userClient(auth.accessToken);
    let q = db.from('saved_answers').select('*').eq('user_id', auth.user.id).order('created_at', { ascending: false });
    if (caseId) q = q.eq('case_id', caseId);
    const { data, error } = await q;
    if (error) throw new HttpError(400, error.message);
    const needle = (search ?? '').trim().toLowerCase();
    return (data ?? [])
      .map((r) => ({
        id: r.id,
        caseId: r.case_id,
        userId: r.user_id,
        threadId: r.thread_id,
        messageId: r.message_id,
        title: r.title,
        question: r.question,
        content: r.content,
        structured: r.structured ?? null,
        citations: Array.isArray(r.citations) ? r.citations : [],
        note: r.note ?? '',
        createdAt: r.created_at,
      }))
      .filter((s) => (!needle ? true : `${s.title} ${s.question} ${s.content}`.toLowerCase().includes(needle)));
  }

  async getSavedAnswer(auth: AuthContext, id: string): Promise<SavedAnswer | null> {
    const db = userClient(auth.accessToken);
    const { data } = await db.from('saved_answers').select('*').eq('id', id).eq('user_id', auth.user.id).maybeSingle();
    if (!data) return null;
    return {
      id: data.id,
      caseId: data.case_id,
      userId: data.user_id,
      threadId: data.thread_id,
      messageId: data.message_id,
      title: data.title,
      question: data.question,
      content: data.content,
      structured: data.structured ?? null,
      citations: Array.isArray(data.citations) ? data.citations : [],
      note: data.note ?? '',
      createdAt: data.created_at,
    };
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
    const db = userClient(auth.accessToken);
    const { data, error } = await db
      .from('saved_answers')
      .insert({
        case_id: input.caseId,
        user_id: auth.user.id,
        thread_id: input.threadId ?? null,
        message_id: input.messageId ?? null,
        title: input.title,
        question: input.question,
        content: input.content,
        structured: input.structured,
        citations: input.citations,
        note: input.note ?? '',
      })
      .select('*')
      .single();
    if (error || !data) throw new HttpError(400, error?.message ?? 'Could not save answer.');
    return (await this.getSavedAnswer(auth, data.id))!;
  }

  async deleteSavedAnswer(auth: AuthContext, id: string): Promise<void> {
    const db = userClient(auth.accessToken);
    await db.from('saved_answers').delete().eq('id', id).eq('user_id', auth.user.id);
  }

  async listTemplates(auth: AuthContext): Promise<ReportTemplate[]> {
    const db = userClient(auth.accessToken);
    const { data } = await db.from('report_templates').select('*').eq('user_id', auth.user.id).order('created_at', { ascending: true });
    const custom: ReportTemplate[] = (data ?? []).map((r) => ({
      id: r.id,
      key: `custom_${r.id}`,
      name: r.name,
      description: r.description ?? '',
      instructions: r.instructions,
      isBuiltIn: false,
    }));
    return [...BUILT_IN_TEMPLATES, ...custom];
  }

  async createTemplate(auth: AuthContext, input: { name: string; description: string; instructions: string }): Promise<ReportTemplate> {
    const db = userClient(auth.accessToken);
    const { data, error } = await db
      .from('report_templates')
      .insert({ user_id: auth.user.id, name: input.name, description: input.description, instructions: input.instructions })
      .select('*')
      .single();
    if (error || !data) throw new HttpError(400, error?.message ?? 'Could not save template.');
    return {
      id: data.id,
      key: `custom_${data.id}`,
      name: data.name,
      description: data.description ?? '',
      instructions: data.instructions,
      isBuiltIn: false,
    };
  }

  async deleteTemplate(auth: AuthContext, id: string): Promise<void> {
    const db = userClient(auth.accessToken);
    await db.from('report_templates').delete().eq('id', id).eq('user_id', auth.user.id);
  }

  async listReports(auth: AuthContext, caseId: string): Promise<ReportRecord[]> {
    await this.assertCaseRole(auth, caseId, 'viewer');
    const db = userClient(auth.accessToken);
    const { data, error } = await db
      .from('reports')
      .select('*')
      .eq('case_id', caseId)
      .eq('user_id', auth.user.id)
      .order('created_at', { ascending: false });
    if (error) throw new HttpError(400, error.message);
    return (data ?? []).map((r) => ({
      id: r.id,
      caseId: r.case_id,
      userId: r.user_id,
      templateKey: r.template_key,
      title: r.title,
      selectedDocumentIds: Array.isArray(r.selected_document_ids) ? r.selected_document_ids : [],
      structured: r.structured ?? null,
      citations: Array.isArray(r.citations) ? r.citations : [],
      mode: r.mode,
      modelUsed: r.model_used,
      createdAt: r.created_at,
    }));
  }

  async getReport(auth: AuthContext, id: string): Promise<ReportRecord | null> {
    const db = userClient(auth.accessToken);
    const { data } = await db.from('reports').select('*').eq('id', id).eq('user_id', auth.user.id).maybeSingle();
    if (!data) return null;
    return {
      id: data.id,
      caseId: data.case_id,
      userId: data.user_id,
      templateKey: data.template_key,
      title: data.title,
      selectedDocumentIds: Array.isArray(data.selected_document_ids) ? data.selected_document_ids : [],
      structured: data.structured ?? null,
      citations: Array.isArray(data.citations) ? data.citations : [],
      mode: data.mode,
      modelUsed: data.model_used,
      createdAt: data.created_at,
    };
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
    const db = userClient(auth.accessToken);
    const { data, error } = await db
      .from('reports')
      .insert({
        case_id: input.caseId,
        user_id: auth.user.id,
        template_key: input.templateKey,
        title: input.title,
        selected_document_ids: input.selectedDocumentIds,
        structured: input.structured,
        citations: input.citations,
        mode: input.mode,
        model_used: input.modelUsed,
      })
      .select('*')
      .single();
    if (error || !data) throw new HttpError(400, error?.message ?? 'Could not save report.');
    return (await this.getReport(auth, data.id))!;
  }

  async deleteReport(auth: AuthContext, id: string): Promise<void> {
    const db = userClient(auth.accessToken);
    await db.from('reports').delete().eq('id', id).eq('user_id', auth.user.id);
  }
}
