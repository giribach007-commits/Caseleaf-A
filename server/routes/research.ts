import { Router } from 'express';
import { z } from 'zod';
import type { StructuredAnswer, VerifiedCitation } from '../../shared/types.ts';
import { HttpError, type AuthContext } from '../lib/auth-types.ts';
import { buildDocumentChunks } from '../lib/chunker.ts';
import { exportResearchToDocx, exportResearchToPdf } from '../lib/exporter.ts';
import { sanitizeFileName, sha256Buffer } from '../lib/extractor.ts';
import { embedTexts, GeminiUnavailableError } from '../lib/gemini.ts';
import { cleanDocumentPages } from '../lib/ocr-cleaner.ts';
import {
  buildSuggestedQuestions,
  filterAuthorizedDocuments,
  isSimpleGreeting,
  retrieveEvidence,
} from '../lib/retrieval.ts';
import {
  computeSimpleLineDiff,
  extractHtmlReadableText,
  extractSitemapUrls,
  safeFetchPublicText,
  validatePublicUrlSyntax,
} from '../lib/ssrf.ts';
import { getStore } from '../lib/store.ts';
import { buildLocalSearchResult, generateVerifiedAnswer } from '../lib/verifier.ts';
import { asyncHandler, requireAuth, safeDownloadHeaderName } from '../middleware.ts';

export const researchRouter = Router();

// --- Suggested questions tailored to selected docs ---
researchRouter.post(
  '/cases/:caseId/suggestions',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = z
      .object({ selectedDocumentIds: z.array(z.string()).default([]) })
      .parse(req.body ?? {});
    const docs = await getStore().listDocuments(req.auth, req.params.caseId);
    const active = filterAuthorizedDocuments({
      documents: docs,
      caseId: req.params.caseId,
      selectedDocumentIds: body.selectedDocumentIds,
    });
    res.json({ suggestions: buildSuggestedQuestions(active) });
  })
);

// --- Chat threads & history ---
researchRouter.get(
  '/threads',
  requireAuth,
  asyncHandler(async (req, res) => {
    const caseId = typeof req.query.caseId === 'string' && req.query.caseId ? req.query.caseId : undefined;
    const search = typeof req.query.q === 'string' ? req.query.q : undefined;
    const threads = await getStore().listThreads(req.auth, caseId, search);
    res.json({ threads });
  })
);

researchRouter.post(
  '/threads',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = z
      .object({
        caseId: z.string().min(1),
        title: z.string().default('New research'),
        selectedDocumentIds: z.array(z.string()).default([]),
      })
      .parse(req.body);
    const thread = await getStore().createThread(req.auth, body.caseId, body.title, body.selectedDocumentIds);
    res.status(201).json({ thread });
  })
);

researchRouter.patch(
  '/threads/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = z
      .object({
        title: z.string().min(1).max(140).optional(),
        selectedDocumentIds: z.array(z.string()).optional(),
      })
      .parse(req.body);
    const thread = await getStore().updateThread(req.auth, req.params.id, body);
    res.json({ thread });
  })
);

researchRouter.delete(
  '/threads/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    await getStore().deleteThread(req.auth, req.params.id);
    res.json({ deleted: true });
  })
);

researchRouter.get(
  '/threads/:id/messages',
  requireAuth,
  asyncHandler(async (req, res) => {
    const thread = await getStore().getThread(req.auth, req.params.id);
    if (!thread) throw new HttpError(404, 'Conversation not found.');
    const messages = await getStore().listMessages(req.auth, thread.id);
    res.json({ thread, messages });
  })
);

// Helper executing either Gemini verified synthesis or Local keyword search
async function executeResearchTurn(params: {
  auth: AuthContext;
  caseId: string;
  question: string;
  selectedDocumentIds: string[];
  mode: 'gemini' | 'local_search';
  language?: 'auto' | 'en' | 'hi' | 'hinglish';
  history: Awaited<ReturnType<ReturnType<typeof getStore>['listMessages']>>;
  extraInstructions?: string;
  templateTitle?: string;
}) {
  const store = getStore();
  const settings = await store.getSettings(params.auth);
  const documents = await store.listDocuments(params.auth, params.caseId);
  const chunks = await store.listCaseChunks(
    params.auth,
    params.caseId,
    params.selectedDocumentIds.length > 0 ? params.selectedDocumentIds : undefined
  );

  let queryEmbedding: number[] | null = null;
  if (params.mode === 'gemini' && chunks.some((c) => Array.isArray(c.embedding) && c.embedding.length > 0)) {
    const [vec] = await embedTexts([params.question]);
    queryEmbedding = vec;
  }

  const retrieval = retrieveEvidence({
    query: params.question,
    queryEmbedding,
    documents,
    chunks,
    caseId: params.caseId,
    selectedDocumentIds: params.selectedDocumentIds,
    maxPassages: settings.maxPassages,
    includeContrary: settings.includeContrary,
    history: params.history,
  });

  if (params.mode === 'local_search') {
    if (isSimpleGreeting(params.question) && !params.templateTitle) {
      return {
        mode: 'local_search' as const,
        modelUsed: null,
        structured: {
          greeting: 'Namaste — Local search is active.',
          directAnswer:
            'Enter a legal term, clause number, party name, date, or amount to search exact passages inside your selected documents. Switch to Gemini when an API key is connected for full natural-language synthesis.',
          language: 'en' as const,
          sections: [],
          claims: [],
          contraryNotes: [],
          gapsAndUncertainties: [],
          followUpSuggestions: [],
        },
        citations: [],
      };
    }
    const local = buildLocalSearchResult({
      question: params.question,
      evidence: retrieval.evidence,
      hasKeywordMatches: retrieval.hasKeywordMatches,
      allowedDocumentCount: retrieval.allowedDocumentCount,
      templateTitle: params.templateTitle,
    });
    return {
      mode: 'local_search' as const,
      modelUsed: null,
      structured: local.structured,
      citations: local.citations,
    };
  }

  // Gemini mode — never blocked by zero keyword matches alone; never silently faked on missing key/error
  const result = await generateVerifiedAnswer({
    question: params.question,
    evidence: retrieval.evidence,
    history: params.history,
    model: settings.chatModel,
    thinkingLevel: settings.thinkingLevel,
    language: params.language ?? settings.defaultLanguage,
    extraInstructions: params.extraInstructions,
    isBroadSummary: retrieval.isBroadSummary,
    totalCandidateChunks: retrieval.totalCandidateChunks,
    hasKeywordMatches: retrieval.hasKeywordMatches,
  });

  return {
    mode: 'gemini' as const,
    modelUsed: result.modelUsed,
    structured: result.structured,
    citations: result.citations,
  };
}

researchRouter.post(
  '/chat/send',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = z
      .object({
        caseId: z.string().min(1),
        threadId: z.string().optional(),
        question: z.string().min(1, 'Enter a question or prompt.').max(8000),
        selectedDocumentIds: z.array(z.string()).default([]),
        mode: z.enum(['gemini', 'local_search']).default('gemini'),
        language: z.enum(['auto', 'en', 'hi', 'hinglish']).optional(),
        editMessageId: z.string().optional(),
      })
      .parse(req.body);

    const store = getStore();
    await store.assertCaseRole(req.auth, body.caseId, 'viewer');

    let thread = body.threadId ? await store.getThread(req.auth, body.threadId) : null;
    if (thread && thread.caseId !== body.caseId) {
      throw new HttpError(403, 'Conversation does not belong to the selected case.');
    }
    if (!thread) {
      const title = body.question.trim().slice(0, 72) + (body.question.trim().length > 72 ? '…' : '');
      thread = await store.createThread(req.auth, body.caseId, title, body.selectedDocumentIds);
    } else {
      await store.updateThread(req.auth, thread.id, { selectedDocumentIds: body.selectedDocumentIds });
    }

    let userMessage;
    if (body.editMessageId) {
      const existingMsg = await store.getMessage(req.auth, body.editMessageId);
      if (!existingMsg || existingMsg.threadId !== thread.id || existingMsg.caseId !== body.caseId) {
        throw new HttpError(404, 'Message to edit was not found in this conversation.');
      }
      userMessage = await store.updateMessage(req.auth, body.editMessageId, body.question.trim());
      await store.deleteMessagesAfter(req.auth, thread.id, userMessage.id);
    } else {
      userMessage = await store.addMessage(req.auth, {
        threadId: thread.id,
        caseId: body.caseId,
        role: 'user',
        content: body.question.trim(),
        structured: null,
        citations: [],
        mode: 'user',
        modelUsed: null,
        language: body.language && body.language !== 'auto' ? body.language : 'en',
      });
    }

    const history = (await store.listMessages(req.auth, thread.id)).filter((m) => m.id !== userMessage.id);

    try {
      const turn = await executeResearchTurn({
        auth: req.auth,
        caseId: body.caseId,
        question: body.question.trim(),
        selectedDocumentIds: body.selectedDocumentIds,
        mode: body.mode,
        language: body.language,
        history,
      });

      const assistantMessage = await store.addMessage(req.auth, {
        threadId: thread.id,
        caseId: body.caseId,
        role: 'assistant',
        content: turn.structured.directAnswer,
        structured: turn.structured,
        citations: turn.citations,
        mode: turn.mode,
        modelUsed: turn.modelUsed,
        language: turn.structured.language,
      });

      res.json({ thread, userMessage, assistantMessage });
    } catch (err) {
      if (err instanceof GeminiUnavailableError) {
        const errorMessage = await store.addMessage(req.auth, {
          threadId: thread.id,
          caseId: body.caseId,
          role: 'assistant',
          content: err.message,
          structured: null,
          citations: [],
          mode: 'error',
          modelUsed: null,
          language: 'en',
        });
        res.status(err.statusCode).json({
          error: err.message,
          geminiUnavailable: true,
          code: err.code,
          thread,
          userMessage,
          assistantMessage: errorMessage,
        });
        return;
      }
      throw err;
    }
  })
);

researchRouter.delete(
  '/messages/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    await getStore().deleteMessage(req.auth, req.params.id);
    res.json({ deleted: true });
  })
);

// --- Saved Answers ---
researchRouter.get(
  '/saved-answers',
  requireAuth,
  asyncHandler(async (req, res) => {
    const caseId = typeof req.query.caseId === 'string' && req.query.caseId ? req.query.caseId : undefined;
    const search = typeof req.query.q === 'string' ? req.query.q : undefined;
    const items = await getStore().listSavedAnswers(req.auth, caseId, search);
    res.json({ savedAnswers: items });
  })
);

researchRouter.post(
  '/saved-answers',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = z
      .object({
        caseId: z.string().min(1),
        threadId: z.string().nullable().optional(),
        messageId: z.string().nullable().optional(),
        title: z.string().min(1).max(180),
        question: z.string().default(''),
        content: z.string().default(''),
        structured: z.any().nullable().optional(),
        citations: z.array(z.any()).default([]),
        note: z.string().max(1000).default(''),
      })
      .parse(req.body);
    const saved = await getStore().createSavedAnswer(req.auth, {
      caseId: body.caseId,
      threadId: body.threadId ?? null,
      messageId: body.messageId ?? null,
      title: body.title,
      question: body.question,
      content: body.content,
      structured: body.structured ?? null,
      citations: body.citations ?? [],
      note: body.note,
    });
    res.status(201).json({ savedAnswer: saved });
  })
);

researchRouter.delete(
  '/saved-answers/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    await getStore().deleteSavedAnswer(req.auth, req.params.id);
    res.json({ deleted: true });
  })
);

// --- Website Sources & Snapshots (SSRF-protected) ---
researchRouter.get(
  '/cases/:caseId/web-sources',
  requireAuth,
  asyncHandler(async (req, res) => {
    const sources = await getStore().listWebSources(req.auth, req.params.caseId);
    res.json({ webSources: sources });
  })
);

async function fetchAndSnapshotWebSource(
  auth: AuthContext,
  webSourceId: string
) {
  const store = getStore();
  const ws = await store.getWebSource(auth, webSourceId);
  if (!ws) throw new HttpError(404, 'Website source not found.');

  try {
    const fetched = await safeFetchPublicText(ws.url);
    if (fetched.status >= 400) {
      throw new Error(`Remote server returned HTTP ${fetched.status}.`);
    }

    if (ws.sourceType === 'sitemap' || fetched.contentType.includes('xml') && /<urlset/i.test(fetched.body)) {
      const urls = extractSitemapUrls(fetched.body, 8);
      if (urls.length === 0) throw new Error('No permitted public URLs found in sitemap.');
      const imported: string[] = [];
      for (const childUrl of urls) {
        try {
          const child = await store.createWebSource(auth, {
            caseId: ws.caseId,
            url: childUrl,
            sourceType: 'page',
            title: childUrl,
            refreshSchedule: ws.refreshSchedule,
          });
          await fetchAndSnapshotWebSource(auth, child.id);
          imported.push(childUrl);
        } catch {
          // Skip individual failing URL inside sitemap
        }
      }
      await store.updateWebSource(auth, ws.id, {
        lastFetchedAt: new Date().toISOString(),
        lastStatus: `imported_${imported.length}_pages`,
        lastError: null,
      });
      return store.getWebSource(auth, ws.id);
    }

    const extracted = extractHtmlReadableText(fetched.body, ws.url);
    if (extracted.text.length < 20) {
      throw new Error('Could not extract readable text from that page.');
    }
    const hash = sha256Buffer(extracted.text);
    const snap = await store.addWebSnapshot(auth, ws.caseId, ws.id, {
      title: extracted.title,
      extractedText: extracted.text,
      sha256: hash,
      httpStatus: fetched.status,
    });

    const cleaned = cleanDocumentPages([{ pageNumber: 1, rawText: extracted.text }]);
    const doc = await store.createDocument(auth, {
      caseId: ws.caseId,
      title: extracted.title || ws.title,
      fileName: `${sanitizeFileName(extracted.title || 'web_snapshot')}.txt`,
      mimeType: 'text/plain',
      sizeBytes: Buffer.byteLength(extracted.text, 'utf8'),
      sourceKind: 'web_snapshot',
      docCategory: 'web_snapshot',
      collectionName: 'Web References',
      tags: ['Web snapshot'],
      jurisdiction: 'India — General',
      sha256: hash,
      approvalStatus: ws.approvalStatus, // stays pending until user explicitly approves!
      sourceUrl: ws.url,
      forceNewVersionOfId: ws.documentId ?? undefined,
    });

    await store.saveDocumentPages(auth, ws.caseId, doc.id, doc.currentVersion, [
      {
        pageNumber: 1,
        rawText: extracted.text,
        cleanedText: cleaned.pages[0].cleanedText,
        userCorrectedText: null,
        ocrMethod: 'web',
        qualityScore: 1,
        needsVision: false,
        suppressedNoise: [],
        flags: cleaned.allFlags,
      },
    ]);

    await store.replaceDocumentChunks(
      auth,
      ws.caseId,
      doc.id,
      doc.currentVersion,
      buildDocumentChunks({
        caseId: ws.caseId,
        documentId: doc.id,
        versionNumber: doc.currentVersion,
        pages: [{ pageNumber: 1, text: cleaned.pages[0].cleanedText }],
      })
    );

    await store.updateDocumentProcessing(auth, doc.id, {
      status: 'ready',
      progress: 100,
      pageCount: 1,
      executionStatus: cleaned.executionStatus,
      reviewFlags: cleaned.allFlags,
    });

    return store.updateWebSource(auth, ws.id, {
      title: extracted.title || ws.title,
      lastFetchedAt: snap.fetchedAt,
      lastStatus: 'fetched',
      lastError: null,
      documentId: doc.id,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Fetch failed.';
    await store.updateWebSource(auth, ws.id, {
      lastFetchedAt: new Date().toISOString(),
      lastStatus: 'error',
      lastError: msg,
    });
    throw new HttpError(400, msg);
  }
}

researchRouter.post(
  '/web-sources',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = z
      .object({
        caseId: z.string().min(1),
        url: z.string().min(1),
        sourceType: z.enum(['page', 'sitemap']).default('page'),
        title: z.string().max(200).optional(),
        refreshSchedule: z.enum(['manual', 'daily', 'weekly']).default('manual'),
        fetchNow: z.boolean().default(true),
      })
      .parse(req.body);

    const syntax = validatePublicUrlSyntax(body.url);
    if (!syntax.ok) throw new HttpError(400, syntax.reason);

    const ws = await getStore().createWebSource(req.auth, {
      caseId: body.caseId,
      url: syntax.url.toString(),
      sourceType: body.sourceType,
      title: (body.title ?? '').trim() || syntax.url.hostname + syntax.url.pathname,
      refreshSchedule: body.refreshSchedule,
    });

    if (body.fetchNow) {
      try {
        const updated = await fetchAndSnapshotWebSource(req.auth, ws.id);
        res.status(201).json({ webSource: updated });
        return;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Saved source, but initial fetch failed.';
        const current = await getStore().getWebSource(req.auth, ws.id);
        res.status(201).json({ webSource: current ?? ws, warning: msg });
        return;
      }
    }
    res.status(201).json({ webSource: ws });
  })
);

researchRouter.post(
  '/web-sources/:id/refresh',
  requireAuth,
  asyncHandler(async (req, res) => {
    const updated = await fetchAndSnapshotWebSource(req.auth, req.params.id);
    res.json({ webSource: updated });
  })
);

researchRouter.patch(
  '/web-sources/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = z
      .object({
        approvalStatus: z.enum(['pending', 'approved', 'rejected']).optional(),
        refreshSchedule: z.enum(['manual', 'daily', 'weekly']).optional(),
        title: z.string().min(1).max(200).optional(),
      })
      .parse(req.body);
    const updated = await getStore().updateWebSource(req.auth, req.params.id, body);
    res.json({ webSource: updated });
  })
);

researchRouter.get(
  '/web-sources/:id/snapshots',
  requireAuth,
  asyncHandler(async (req, res) => {
    const snapshots = await getStore().listWebSnapshots(req.auth, req.params.id);
    const diff =
      snapshots.length >= 2
        ? computeSimpleLineDiff(snapshots[1].extractedText, snapshots[0].extractedText)
        : [];
    res.json({ snapshots, diff });
  })
);

researchRouter.delete(
  '/web-sources/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    await getStore().deleteWebSource(req.auth, req.params.id);
    res.json({ deleted: true });
  })
);

// --- Templates & Reports ---
researchRouter.get(
  '/templates',
  requireAuth,
  asyncHandler(async (req, res) => {
    const templates = await getStore().listTemplates(req.auth);
    res.json({ templates });
  })
);

researchRouter.post(
  '/templates',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = z
      .object({
        name: z.string().min(2).max(100),
        description: z.string().max(240).default(''),
        instructions: z.string().min(10).max(2000),
      })
      .parse(req.body);
    const template = await getStore().createTemplate(req.auth, body);
    res.status(201).json({ template });
  })
);

researchRouter.delete(
  '/templates/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    await getStore().deleteTemplate(req.auth, req.params.id);
    res.json({ deleted: true });
  })
);

researchRouter.get(
  '/cases/:caseId/reports',
  requireAuth,
  asyncHandler(async (req, res) => {
    const reports = await getStore().listReports(req.auth, req.params.caseId);
    res.json({ reports });
  })
);

researchRouter.post(
  '/reports/generate',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = z
      .object({
        caseId: z.string().min(1),
        templateKey: z.string().min(1),
        title: z.string().max(180).optional(),
        focusNote: z.string().max(1000).default(''),
        selectedDocumentIds: z.array(z.string()).default([]),
        mode: z.enum(['gemini', 'local_search']).default('gemini'),
        language: z.enum(['auto', 'en', 'hi', 'hinglish']).optional(),
      })
      .parse(req.body);

    const store = getStore();
    await store.assertCaseRole(req.auth, body.caseId, 'viewer');
    const templates = await store.listTemplates(req.auth);
    const tpl = templates.find((t) => t.key === body.templateKey);
    if (!tpl) throw new HttpError(404, 'Report template not found.');

    const prompt = [
      `Prepare a complete "${tpl.name}" report covering all selected documents in this matter.`,
      body.focusNote.trim() ? `Additional focus: ${body.focusNote.trim()}` : '',
    ]
      .filter(Boolean)
      .join(' ');

    const turn = await executeResearchTurn({
      auth: req.auth,
      caseId: body.caseId,
      question: prompt,
      selectedDocumentIds: body.selectedDocumentIds,
      mode: body.mode,
      language: body.language,
      history: [],
      extraInstructions: tpl.instructions,
      templateTitle: tpl.name,
    });

    const report = await store.createReport(req.auth, {
      caseId: body.caseId,
      templateKey: tpl.key,
      title: (body.title ?? '').trim() || `${tpl.name} — ${new Date().toISOString().slice(0, 10)}`,
      selectedDocumentIds: body.selectedDocumentIds,
      structured: turn.structured,
      citations: turn.citations,
      mode: turn.mode,
      modelUsed: turn.modelUsed,
    });

    res.status(201).json({ report });
  })
);

researchRouter.delete(
  '/reports/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    await getStore().deleteReport(req.auth, req.params.id);
    res.json({ deleted: true });
  })
);

// --- PDF & DOCX Exports (strictly verified ownership) ---
researchRouter.post(
  '/export',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = z
      .object({
        format: z.enum(['pdf', 'docx']),
        sourceType: z.enum(['report', 'saved_answer', 'message']),
        sourceId: z.string().min(1),
      })
      .parse(req.body);

    const store = getStore();
    let title = 'Legal Research Note';
    let caseId = '';
    let createdAt = new Date().toISOString();
    let modeLabel = 'Caseleaf AI';
    let structured: StructuredAnswer | null = null;
    let citations: VerifiedCitation[] = [];

    if (body.sourceType === 'report') {
      const r = await store.getReport(req.auth, body.sourceId);
      if (!r) throw new HttpError(404, 'Report not found.');
      title = r.title;
      caseId = r.caseId;
      createdAt = r.createdAt;
      modeLabel = r.mode === 'gemini' ? `Gemini (${r.modelUsed ?? 'verified'})` : 'Local keyword search';
      structured = r.structured;
      citations = r.citations;
    } else if (body.sourceType === 'saved_answer') {
      const s = await store.getSavedAnswer(req.auth, body.sourceId);
      if (!s) throw new HttpError(404, 'Saved answer not found.');
      title = s.title;
      caseId = s.caseId;
      createdAt = s.createdAt;
      modeLabel = 'Saved research answer';
      structured = s.structured ?? {
        directAnswer: s.content,
        language: 'en',
        sections: [],
        claims: [],
        contraryNotes: [],
        gapsAndUncertainties: [],
        followUpSuggestions: [],
      };
      citations = s.citations;
    } else {
      const m = await store.getMessage(req.auth, body.sourceId);
      if (!m) throw new HttpError(404, 'Message not found.');
      title = 'Research Response';
      caseId = m.caseId;
      createdAt = m.createdAt;
      modeLabel = m.mode === 'gemini' ? `Gemini (${m.modelUsed ?? 'verified'})` : 'Local keyword search';
      structured = m.structured ?? {
        directAnswer: m.content,
        language: m.language,
        sections: [],
        claims: [],
        contraryNotes: [],
        gapsAndUncertainties: [],
        followUpSuggestions: [],
      };
      citations = m.citations;
    }

    const caseRec = await store.getCase(req.auth, caseId);
    if (!caseRec) throw new HttpError(403, 'You do not have permission to export this record.');
    if (!structured) throw new HttpError(400, 'Nothing structured to export.');

    const payload = {
      title,
      caseTitle: caseRec.title,
      jurisdiction: caseRec.jurisdiction,
      generatedAt: createdAt,
      modeLabel,
      structured,
      citations,
    };

    if (body.format === 'pdf') {
      const buf = await exportResearchToPdf(payload);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${safeDownloadHeaderName(title)}.pdf"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(buf);
      return;
    }

    const buf = await exportResearchToDocx(payload);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    );
    res.setHeader('Content-Disposition', `attachment; filename="${safeDownloadHeaderName(title)}.docx"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(buf);
  })
);
