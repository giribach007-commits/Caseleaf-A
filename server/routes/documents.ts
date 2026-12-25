import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { HttpError } from '../lib/auth-types.ts';
import { isSupabaseConfigured, MAX_UPLOAD_BYTES } from '../lib/env.ts';
import { sha256Buffer, validateUploadMeta } from '../lib/extractor.ts';
import { getStore, previewStore } from '../lib/store.ts';
import { asyncHandler, getRequestOrigin, requireAuth, safeDownloadHeaderName } from '../middleware.ts';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES },
});

export const documentsRouter = Router();

// Signed upload URL init (used in live Supabase mode for direct-to-storage upload)
documentsRouter.post(
  '/documents/upload-url',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = z
      .object({
        caseId: z.string().min(1),
        fileName: z.string().min(1),
        mimeType: z.string().default('application/octet-stream'),
        sizeBytes: z.number().int().positive(),
      })
      .parse(req.body);

    const validated = validateUploadMeta(body);
    if (!validated.ok) throw new HttpError(400, validated.error);

    const signed = await getStore().createSignedUploadUrl(
      req.auth,
      body.caseId,
      validated.file.safeName,
      validated.file.mimeType
    );
    res.json({ ...signed, validated: validated.file });
  })
);

// Complete a direct-to-storage upload (live Supabase mode)
documentsRouter.post(
  '/documents/complete',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = z
      .object({
        caseId: z.string().min(1),
        title: z.string().min(1).optional(),
        fileName: z.string().min(1),
        mimeType: z.string().default('application/octet-stream'),
        sizeBytes: z.number().int().positive(),
        storagePath: z.string().min(1),
        sha256: z.string().default(''),
        collectionName: z.string().default('General'),
        tags: z.array(z.string()).default([]),
        jurisdiction: z.string().default('India — General'),
        documentDate: z.string().nullable().optional(),
        forceNewVersionOfId: z.string().optional(),
      })
      .parse(req.body);

    const validated = validateUploadMeta(body);
    if (!validated.ok) throw new HttpError(400, validated.error);
    if (!body.storagePath.startsWith(`${body.caseId}/`)) {
      throw new HttpError(403, 'Storage path does not match the authorised case.');
    }

    const store = getStore();
    if (body.sha256 && !body.forceNewVersionOfId) {
      const dup = await store.findDuplicateByHash(req.auth, body.caseId, body.sha256);
      if (dup) {
        res.status(409).json({
          error: `Duplicate detected: "${dup.title}" (v${dup.currentVersion}) has the exact same file hash.`,
          duplicateOf: dup,
        });
        return;
      }
    }

    const doc = await store.createDocument(req.auth, {
      caseId: body.caseId,
      title: (body.title ?? '').trim() || validated.file.safeName.replace(/\.[^.]+$/, ''),
      fileName: validated.file.safeName,
      mimeType: validated.file.mimeType,
      sizeBytes: body.sizeBytes,
      sourceKind: validated.file.sourceKind,
      collectionName: body.collectionName,
      tags: body.tags,
      jurisdiction: body.jurisdiction,
      documentDate: body.documentDate ?? null,
      sha256: body.sha256,
      storagePath: body.storagePath,
      forceNewVersionOfId: body.forceNewVersionOfId,
    });

    const job = await store.createJob(req.auth, body.caseId, doc.id, 'ingest');
    const updatedJob = await store.processNextJobBatch(req.auth, body.caseId, job.id);
    const updatedDoc = await store.getDocument(req.auth, doc.id);
    res.status(201).json({ document: updatedDoc ?? doc, job: updatedJob ?? job });
  })
);

// Multipart file upload (preview mode & fallback)
documentsRouter.post(
  '/documents/upload',
  requireAuth,
  upload.single('file'),
  asyncHandler(async (req, res) => {
    const file = req.file;
    if (!file) throw new HttpError(400, 'Please choose a file to upload.');

    const caseId = String(req.body.caseId ?? '').trim();
    if (!caseId) throw new HttpError(400, 'caseId is required.');

    const validated = validateUploadMeta({
      fileName: file.originalname,
      mimeType: file.mimetype,
      sizeBytes: file.size,
    });
    if (!validated.ok) throw new HttpError(400, validated.error);

    const hash = sha256Buffer(file.buffer);
    const forceNewVersionOfId = String(req.body.forceNewVersionOfId ?? '').trim() || undefined;
    const allowDuplicate = String(req.body.allowDuplicate ?? '') === 'true';
    const store = getStore();

    if (!forceNewVersionOfId && !allowDuplicate) {
      const dup = await store.findDuplicateByHash(req.auth, caseId, hash);
      if (dup) {
        res.status(409).json({
          error: `Duplicate detected: "${dup.title}" (v${dup.currentVersion}) has identical contents.`,
          duplicateOf: dup,
        });
        return;
      }
    }

    const rawTags = String(req.body.tags ?? '');
    const tags = rawTags
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

    const doc = await store.createDocument(
      req.auth,
      {
        caseId,
        title: String(req.body.title ?? '').trim() || validated.file.safeName.replace(/\.[^.]+$/, ''),
        fileName: validated.file.safeName,
        mimeType: validated.file.mimeType,
        sizeBytes: file.size,
        sourceKind: validated.file.sourceKind,
        collectionName: String(req.body.collectionName ?? 'General').trim() || 'General',
        tags,
        jurisdiction: String(req.body.jurisdiction ?? 'India — General').trim() || 'India — General',
        documentDate: String(req.body.documentDate ?? '').trim() || null,
        sha256: hash,
        forceNewVersionOfId,
      },
      file.buffer
    );

    const job = await store.createJob(req.auth, caseId, doc.id, 'ingest');
    const runImmediately = String(req.body.deferProcessing ?? '') !== 'true';
    const updatedJob = runImmediately
      ? await store.processNextJobBatch(req.auth, caseId, job.id)
      : job;
    const updatedDoc = await store.getDocument(req.auth, doc.id);

    res.status(201).json({ document: updatedDoc ?? doc, job: updatedJob ?? job });
  })
);

// Paste text directly as a document
documentsRouter.post(
  '/documents/paste',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = z
      .object({
        caseId: z.string().min(1),
        title: z.string().min(1).max(200),
        text: z.string().min(10, 'Paste at least 10 characters of text.').max(250_000),
        collectionName: z.string().default('Pasted Notes'),
        tags: z.array(z.string()).default([]),
        jurisdiction: z.string().default('India — General'),
        documentDate: z.string().nullable().optional(),
      })
      .parse(req.body);

    const buf = Buffer.from(body.text, 'utf8');
    const hash = sha256Buffer(buf);
    const store = getStore();
    const dup = await store.findDuplicateByHash(req.auth, body.caseId, hash);
    if (dup) {
      res.status(409).json({
        error: `Identical text already exists in "${dup.title}".`,
        duplicateOf: dup,
      });
      return;
    }

    const doc = await store.createDocument(
      req.auth,
      {
        caseId: body.caseId,
        title: body.title,
        fileName: `${safeDownloadHeaderName(body.title)}.txt`,
        mimeType: 'text/plain',
        sizeBytes: buf.byteLength,
        sourceKind: 'pasted',
        collectionName: body.collectionName,
        tags: body.tags,
        jurisdiction: body.jurisdiction,
        documentDate: body.documentDate ?? null,
        sha256: hash,
      },
      buf
    );

    const job = await store.createJob(req.auth, body.caseId, doc.id, 'ingest');
    const updatedJob = await store.processNextJobBatch(req.auth, body.caseId, job.id);
    const updatedDoc = await store.getDocument(req.auth, doc.id);
    res.status(201).json({ document: updatedDoc ?? doc, job: updatedJob ?? job });
  })
);

documentsRouter.get(
  '/cases/:caseId/documents',
  requireAuth,
  asyncHandler(async (req, res) => {
    const docs = await getStore().listDocuments(req.auth, req.params.caseId);
    res.json({ documents: docs });
  })
);

documentsRouter.get(
  '/documents/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const doc = await getStore().getDocument(req.auth, req.params.id);
    if (!doc) throw new HttpError(404, 'Document not found.');
    const pages = await getStore().listDocumentPages(req.auth, doc.id);
    const versions = await getStore().listDocumentVersions(req.auth, doc.id);
    res.json({ document: doc, pages, versions });
  })
);

documentsRouter.patch(
  '/documents/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const patch = z
      .object({
        title: z.string().min(1).max(200).optional(),
        collectionName: z.string().min(1).max(80).optional(),
        tags: z.array(z.string()).optional(),
        jurisdiction: z.string().max(120).optional(),
        documentDate: z.string().nullable().optional(),
        docCategory: z
          .enum(['agreement', 'legislation', 'judgment', 'case_record', 'spreadsheet', 'web_snapshot', 'transcript', 'other'])
          .optional(),
        approvalStatus: z.enum(['approved', 'pending', 'rejected']).optional(),
      })
      .parse(req.body);

    const updated = await getStore().updateDocumentMeta(req.auth, req.params.id, patch);
    res.json({ document: updated });
  })
);

documentsRouter.patch(
  '/documents/:id/pages/:pageNumber',
  requireAuth,
  asyncHandler(async (req, res) => {
    const pageNumber = Number(req.params.pageNumber);
    if (!Number.isInteger(pageNumber) || pageNumber < 1) {
      throw new HttpError(400, 'Invalid page number.');
    }
    const body = z.object({ correctedText: z.string().max(120_000) }).parse(req.body);
    const page = await getStore().updatePageCorrection(req.auth, req.params.id, pageNumber, body.correctedText);
    res.json({ page });
  })
);

documentsRouter.post(
  '/documents/:id/reprocess',
  requireAuth,
  asyncHandler(async (req, res) => {
    const store = getStore();
    const doc = await store.getDocument(req.auth, req.params.id);
    if (!doc) throw new HttpError(404, 'Document not found.');
    const job = await store.createJob(req.auth, doc.caseId, doc.id, 'reprocess');
    const updatedJob = await store.processNextJobBatch(req.auth, doc.caseId, job.id);
    const updatedDoc = await store.getDocument(req.auth, doc.id);
    res.json({ document: updatedDoc ?? doc, job: updatedJob ?? job });
  })
);

documentsRouter.post(
  '/documents/:id/download-url',
  requireAuth,
  asyncHandler(async (req, res) => {
    const signed = await getStore().createSignedDownloadUrl(req.auth, req.params.id, getRequestOrigin(req));
    res.json(signed);
  })
);

// Preview-mode expiring signed binary file download (verifies short-lived token bound to user & document)
documentsRouter.get(
  '/documents/:id/file',
  async (req, res, next) => {
    try {
      if (isSupabaseConfigured()) {
        res.status(403).json({ error: 'Use expiring Supabase Storage signed URLs in live mode.' });
        return;
      }
      const token = String(req.query.token ?? '').trim();
      if (!token) {
        res.status(401).json({ error: 'Expiring download token is required.' });
        return;
      }
      const verified = previewStore.verifyDownloadToken(token);
      if (!verified || verified.documentId !== req.params.id) {
        res.status(403).json({ error: 'Download link is invalid or has expired.' });
        return;
      }
      const bin = await previewStore.getBinaryForVerifiedDownload(verified.documentId, verified.userId);
      if (!bin) {
        res.status(404).json({ error: 'Original binary file is not stored for this source.' });
        return;
      }
      const disposition = req.query.download === '1' ? 'attachment' : 'inline';
      res.setHeader('Content-Type', bin.mimeType);
      res.setHeader('Content-Disposition', `${disposition}; filename="${safeDownloadHeaderName(bin.fileName)}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=180');
      res.send(bin.buffer);
    } catch (err) {
      next(err);
    }
  }
);

documentsRouter.delete(
  '/documents/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    await getStore().deleteDocumentAndPurge(req.auth, req.params.id);
    res.json({ deleted: true });
  })
);

// Resumable jobs
documentsRouter.get(
  '/cases/:caseId/jobs',
  requireAuth,
  asyncHandler(async (req, res) => {
    const jobs = await getStore().listJobs(req.auth, req.params.caseId);
    res.json({ jobs });
  })
);

documentsRouter.post(
  '/jobs/tick',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = z
      .object({
        caseId: z.string().optional(),
        jobId: z.string().optional(),
      })
      .parse(req.body ?? {});
    const job = await getStore().processNextJobBatch(req.auth, body.caseId, body.jobId);
    res.json({ job });
  })
);
