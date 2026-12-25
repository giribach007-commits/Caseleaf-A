import express from 'express';
import { z } from 'zod';
import { HttpError } from './lib/auth-types.ts';
import { getPublicConfig, isSupabaseConfigured } from './lib/env.ts';
import { discoverGeminiModels, sanitizeModelId, testGeminiConnection } from './lib/gemini.ts';
import { getStore, previewStore } from './lib/store.ts';
import { asyncHandler, errorHandler, extractBearer, requireAuth } from './middleware.ts';
import { documentsRouter } from './routes/documents.ts';
import { researchRouter } from './routes/research.ts';

export function createApiApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '4mb' }));

  // Public runtime configuration (ONLY public keys — never exposes SUPABASE_SECRET_KEY or GEMINI_API_KEY)
  app.get('/api/config', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(getPublicConfig());
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, mode: isSupabaseConfigured() ? 'live' : 'preview' });
  });

  // --- Preview-only local auth routes (disabled immediately when Supabase is configured) ---
  app.post('/api/auth/register', async (req, res, next) => {
    try {
      if (isSupabaseConfigured()) {
        res.status(403).json({ error: 'Use Supabase email registration in live mode.' });
        return;
      }
      const body = z
        .object({
          email: z.string().email(),
          password: z.string().min(8, 'Password must be at least 8 characters.'),
          fullName: z.string().max(120).optional(),
          roleLabel: z.string().max(80).optional(),
        })
        .parse(req.body);
      const auth = await previewStore.registerLocalUser(body);
      res.status(201).json({ accessToken: auth.accessToken, user: auth.user });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/login', async (req, res, next) => {
    try {
      if (isSupabaseConfigured()) {
        res.status(403).json({ error: 'Use Supabase sign-in in live mode.' });
        return;
      }
      const body = z
        .object({
          email: z.string().email(),
          password: z.string().min(1),
        })
        .parse(req.body);
      const auth = await previewStore.loginLocalUser(body.email, body.password);
      res.json({ accessToken: auth.accessToken, user: auth.user });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/demo-session', async (_req, res, next) => {
    try {
      if (isSupabaseConfigured()) {
        res.status(403).json({ error: 'Preview demo sessions are disabled when Supabase is configured.' });
        return;
      }
      const auth = await previewStore.createDemoSession();
      res.status(201).json({ accessToken: auth.accessToken, user: auth.user });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/logout', (req, res) => {
    if (!isSupabaseConfigured()) {
      const token = extractBearer(req);
      if (token) previewStore.revokeSession(token);
    }
    res.json({ ok: true });
  });

  app.get(
    '/api/auth/me',
    requireAuth,
    asyncHandler(async (req, res) => {
      const profile = await getStore().getProfile(req.auth);
      res.json({ user: profile });
    })
  );

  // --- Profile & Settings ---
  app.patch(
    '/api/profile',
    requireAuth,
    asyncHandler(async (req, res) => {
      const body = z
        .object({
          fullName: z.string().min(1).max(120).optional(),
          roleLabel: z.string().min(1).max(80).optional(),
        })
        .parse(req.body);
      const user = await getStore().updateProfile(req.auth, body);
      res.json({ user });
    })
  );

  app.get(
    '/api/settings',
    requireAuth,
    asyncHandler(async (req, res) => {
      const settings = await getStore().getSettings(req.auth);
      res.json({ settings });
    })
  );

  app.patch(
    '/api/settings',
    requireAuth,
    asyncHandler(async (req, res) => {
      const body = z
        .object({
          chatModel: z.string().optional(),
          visionModel: z.string().optional(),
          thinkingLevel: z.enum(['low', 'medium', 'high']).optional(),
          defaultLanguage: z.enum(['auto', 'en', 'hi', 'hinglish']).optional(),
          includeContrary: z.boolean().optional(),
          enableVisionOcr: z.boolean().optional(),
          maxPassages: z.number().int().min(3).max(24).optional(),
        })
        .parse(req.body);
      const settings = await getStore().updateSettings(req.auth, {
        ...body,
        chatModel: body.chatModel ? sanitizeModelId(body.chatModel) : undefined,
        visionModel: body.visionModel ? sanitizeModelId(body.visionModel) : undefined,
      });
      res.json({ settings });
    })
  );

  app.get(
    '/api/settings/gemini/models',
    requireAuth,
    asyncHandler(async (_req, res) => {
      const result = await discoverGeminiModels();
      res.json(result);
    })
  );

  app.post(
    '/api/settings/gemini/test',
    requireAuth,
    asyncHandler(async (req, res) => {
      const body = z.object({ model: z.string().optional() }).parse(req.body ?? {});
      const settings = await getStore().getSettings(req.auth);
      const result = await testGeminiConnection(body.model || settings.chatModel);
      res.status(result.ok ? 200 : 503).json(result);
    })
  );

  // --- Cases & Membership ---
  app.get(
    '/api/cases',
    requireAuth,
    asyncHandler(async (req, res) => {
      const includeArchived = req.query.includeArchived === 'true';
      const cases = await getStore().listCases(req.auth, includeArchived);
      res.json({ cases });
    })
  );

  app.post(
    '/api/cases',
    requireAuth,
    asyncHandler(async (req, res) => {
      const body = z
        .object({
          title: z.string().min(2, 'Enter a case title.').max(180),
          referenceNo: z.string().max(80).optional(),
          jurisdiction: z.string().max(120).optional(),
          forum: z.string().max(120).optional(),
          description: z.string().max(1200).optional(),
          relevantFrom: z.string().nullable().optional(),
          relevantTo: z.string().nullable().optional(),
        })
        .parse(req.body);
      const created = await getStore().createCase(req.auth, body);
      res.status(201).json({ caseRecord: created });
    })
  );

  app.post(
    '/api/cases/sample',
    requireAuth,
    asyncHandler(async (req, res) => {
      const sample = await getStore().ensureSampleCase(req.auth);
      res.status(201).json({ caseRecord: sample });
    })
  );

  app.get(
    '/api/cases/:id',
    requireAuth,
    asyncHandler(async (req, res) => {
      const record = await getStore().getCase(req.auth, req.params.id);
      if (!record) throw new HttpError(404, 'Case not found.');
      res.json({ caseRecord: record });
    })
  );

  app.patch(
    '/api/cases/:id',
    requireAuth,
    asyncHandler(async (req, res) => {
      const body = z
        .object({
          title: z.string().min(2).max(180).optional(),
          referenceNo: z.string().max(80).optional(),
          jurisdiction: z.string().max(120).optional(),
          forum: z.string().max(120).optional(),
          description: z.string().max(1200).optional(),
          relevantFrom: z.string().nullable().optional(),
          relevantTo: z.string().nullable().optional(),
          isArchived: z.boolean().optional(),
        })
        .parse(req.body);
      const updated = await getStore().updateCase(req.auth, req.params.id, body);
      res.json({ caseRecord: updated });
    })
  );

  app.delete(
    '/api/cases/:id',
    requireAuth,
    asyncHandler(async (req, res) => {
      await getStore().deleteCase(req.auth, req.params.id);
      res.json({ deleted: true });
    })
  );

  app.get(
    '/api/cases/:id/members',
    requireAuth,
    asyncHandler(async (req, res) => {
      const members = await getStore().listCaseMembers(req.auth, req.params.id);
      res.json({ members });
    })
  );

  app.post(
    '/api/cases/:id/members',
    requireAuth,
    asyncHandler(async (req, res) => {
      const body = z
        .object({
          email: z.string().email(),
          role: z.enum(['editor', 'viewer']),
        })
        .parse(req.body);
      const member = await getStore().addCaseMember(req.auth, req.params.id, body.email, body.role);
      res.status(201).json({ member });
    })
  );

  app.delete(
    '/api/cases/:id/members/:userId',
    requireAuth,
    asyncHandler(async (req, res) => {
      await getStore().removeCaseMember(req.auth, req.params.id, req.params.userId);
      res.json({ deleted: true });
    })
  );

  // Domain routers
  app.use('/api', documentsRouter);
  app.use('/api', researchRouter);

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  app.use(errorHandler);
  return app;
}
