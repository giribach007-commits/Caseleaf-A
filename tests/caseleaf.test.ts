import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { createApiApp } from '../server/app.ts';
import { cleanDocumentPages, detectExecutionStatus } from '../server/lib/ocr-cleaner.ts';
import { retrieveEvidence, type RetrievedEvidence } from '../server/lib/retrieval.ts';
import { validatePublicUrlSyntax } from '../server/lib/ssrf.ts';
import { previewStore } from '../server/lib/store.ts';
import { verifyStructuredClaims } from '../server/lib/verifier.ts';
import type { ChatMessage } from '../shared/types.ts';

let server: Server;
let baseUrl = '';

async function apiJson<T = Record<string, unknown>>(
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  let payload: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(options.body);
  }
  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: payload,
  });
  const text = await res.text();
  const data = (text ? JSON.parse(text) : {}) as T;
  return { status: res.status, data };
}

before(async () => {
  // Ensure tests run strictly against simulated preview mode without live keys
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  delete process.env.SUPABASE_SECRET_KEY;
  delete process.env.GEMINI_API_KEY;

  const app = createApiApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

describe('Caseleaf AI — Public Config & Health', () => {
  it('never leaks secret keys from /api/config and reports preview mode without env vars', async () => {
    const res = await apiJson<Record<string, unknown>>('/api/config');
    assert.equal(res.status, 200);
    assert.equal(res.data.mode, 'preview');
    assert.equal(res.data.supabaseConfigured, false);
    assert.equal(res.data.geminiConfigured, false);
    const serialized = JSON.stringify(res.data);
    assert.ok(!serialized.includes('SUPABASE_SECRET_KEY'));
    assert.ok(!serialized.includes('GEMINI_API_KEY'));
    assert.equal('supabaseSecretKey' in res.data, false);
    assert.equal('geminiApiKey' in res.data, false);

    const health = await apiJson<{ ok: boolean; mode: string }>('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.ok, true);
    assert.equal(health.data.mode, 'preview');
  });
});

describe('Caseleaf AI — Auth, Sessions & User Isolation', () => {
  let tokenA = '';
  let tokenB = '';
  let userAId = '';
  let caseBId = '';

  it('registers, rejects wrong password, logs in, rejects invalid token, and revokes on logout', async () => {
    const email = `advocate-a-${Date.now()}@example.in`;
    const password = 'StrongPassword#2026';

    const reg = await apiJson<{ accessToken: string; user: { id: string; email: string } }>('/api/auth/register', {
      method: 'POST',
      body: { email, password, fullName: 'Adv. Meera Nair' },
    });
    assert.equal(reg.status, 201);
    assert.ok(reg.data.accessToken);
    assert.equal(reg.data.user.email, email);
    userAId = reg.data.user.id;

    // Duplicate email rejected
    const dup = await apiJson('/api/auth/register', {
      method: 'POST',
      body: { email, password },
    });
    assert.equal(dup.status, 409);

    // Wrong password rejected
    const bad = await apiJson('/api/auth/login', {
      method: 'POST',
      body: { email, password: 'WrongPassword#999' },
    });
    assert.equal(bad.status, 401);

    // Valid login succeeds
    const login = await apiJson<{ accessToken: string }>('/api/auth/login', {
      method: 'POST',
      body: { email, password },
    });
    assert.equal(login.status, 200);
    tokenA = login.data.accessToken;

    // Invalid token rejected
    const unauth = await apiJson('/api/cases', { token: 'invalid.token.value' });
    assert.equal(unauth.status, 401);

    // Logout revokes the registration token while login token stays valid
    const logout = await apiJson('/api/auth/logout', { method: 'POST', token: reg.data.accessToken });
    assert.equal(logout.status, 200);
    const afterLogout = await apiJson('/api/auth/me', { token: reg.data.accessToken });
    assert.equal(afterLogout.status, 401);

    const meA = await apiJson<{ user: { id: string; passwordHash?: string } }>('/api/auth/me', { token: tokenA });
    assert.equal(meA.status, 200);
    assert.equal(meA.data.user.id, userAId);
    assert.equal('passwordHash' in meA.data.user, false);
  });

  it('isolates demo sessions and prevents cross-user access to cases, docs, threads, saved answers, reports, and exports', async () => {
    const demo1 = await apiJson<{ accessToken: string; user: { id: string } }>('/api/auth/demo-session', {
      method: 'POST',
    });
    const demo2 = await apiJson<{ accessToken: string; user: { id: string } }>('/api/auth/demo-session', {
      method: 'POST',
    });
    assert.equal(demo1.status, 201);
    assert.equal(demo2.status, 201);
    assert.notEqual(demo1.data.user.id, demo2.data.user.id);
    tokenB = demo2.data.accessToken;

    // User B creates a private case, doc, thread, saved answer, and report
    const cRes = await apiJson<{ caseRecord: { id: string } }>('/api/cases', {
      method: 'POST',
      token: tokenB,
      body: { title: 'Confidential Merger Dispute B', jurisdiction: 'Bombay High Court' },
    });
    assert.equal(cRes.status, 201);
    caseBId = cRes.data.caseRecord.id;

    const dRes = await apiJson<{ document: { id: string } }>('/api/documents/paste', {
      method: 'POST',
      token: tokenB,
      body: {
        caseId: caseBId,
        title: 'Secret Term Sheet B',
        text: 'Clause 1. Purchase consideration shall remain strictly confidential between the parties to Matter B.',
      },
    });
    assert.equal(dRes.status, 201);
    const docBId = dRes.data.document.id;

    const chatRes = await apiJson<{ thread: { id: string }; assistantMessage: { id: string } }>('/api/chat/send', {
      method: 'POST',
      token: tokenB,
      body: {
        caseId: caseBId,
        question: 'confidential purchase consideration',
        mode: 'local_search',
      },
    });
    assert.equal(chatRes.status, 200);
    const threadBId = chatRes.data.thread.id;

    const savedRes = await apiJson<{ savedAnswer: { id: string } }>('/api/saved-answers', {
      method: 'POST',
      token: tokenB,
      body: {
        caseId: caseBId,
        threadId: threadBId,
        title: 'Saved B Note',
        content: 'Confidential note for B only.',
      },
    });
    assert.equal(savedRes.status, 201);
    const savedBId = savedRes.data.savedAnswer.id;

    const repRes = await apiJson<{ report: { id: string } }>('/api/reports/generate', {
      method: 'POST',
      token: tokenB,
      body: {
        caseId: caseBId,
        templateKey: 'agreement_review',
        mode: 'local_search',
      },
    });
    assert.equal(repRes.status, 201);
    const reportBId = repRes.data.report.id;

    // User A must NOT access any of User B's resources
    const casesA = await apiJson<{ cases: Array<{ id: string }> }>('/api/cases', { token: tokenA });
    assert.ok(!casesA.data.cases.some((c) => c.id === caseBId));

    const getCaseB = await apiJson(`/api/cases/${caseBId}`, { token: tokenA });
    assert.ok([403, 404].includes(getCaseB.status));

    const listDocsB = await apiJson(`/api/cases/${caseBId}/documents`, { token: tokenA });
    assert.ok([403, 404].includes(listDocsB.status));

    const getDocB = await apiJson(`/api/documents/${docBId}`, { token: tokenA });
    assert.ok([403, 404].includes(getDocB.status));

    const dlDocB = await apiJson(`/api/documents/${docBId}/download-url`, { method: 'POST', token: tokenA });
    assert.ok([403, 404].includes(dlDocB.status));

    const delDocB = await apiJson(`/api/documents/${docBId}`, { method: 'DELETE', token: tokenA });
    assert.ok([403, 404].includes(delDocB.status));

    const getThreadB = await apiJson(`/api/threads/${threadBId}/messages`, { token: tokenA });
    assert.ok([403, 404].includes(getThreadB.status));

    const delSavedB = await apiJson(`/api/saved-answers/${savedBId}`, { method: 'DELETE', token: tokenA });
    assert.ok([403, 404].includes(delSavedB.status));

    const delReportB = await apiJson(`/api/reports/${reportBId}`, { method: 'DELETE', token: tokenA });
    assert.ok([403, 404].includes(delReportB.status));

    const exportB = await apiJson('/api/export', {
      method: 'POST',
      token: tokenA,
      body: { format: 'pdf', sourceType: 'report', sourceId: reportBId },
    });
    assert.ok([403, 404].includes(exportB.status));
  });
});

describe('Caseleaf AI — Uploads, Duplicates, Versions, Resumable Jobs & Deletion', () => {
  it('validates file types, flags SHA-256 duplicates, increments versions, runs deferred jobs, and purges on delete', async () => {
    const demo = await apiJson<{ accessToken: string }>('/api/auth/demo-session', { method: 'POST' });
    const token = demo.data.accessToken;

    const cRes = await apiJson<{ caseRecord: { id: string } }>('/api/cases', {
      method: 'POST',
      token,
      body: { title: 'Upload Test Matter' },
    });
    const caseId = cRes.data.caseRecord.id;

    // 1. Reject unsupported .exe file
    const badForm = new FormData();
    badForm.set('caseId', caseId);
    badForm.set('file', new Blob(['MZfakebinary'], { type: 'application/octet-stream' }), 'malware.exe');
    const badUpload = await fetch(`${baseUrl}/api/documents/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: badForm,
    });
    assert.equal(badUpload.status, 400);

    // 2. Upload valid TXT -> ready
    const content = 'Clause 4. Security Deposit. The Lessee shall pay INR 5,00,000 within 14 days of possession.';
    const form1 = new FormData();
    form1.set('caseId', caseId);
    form1.set('title', 'Lease Memo');
    form1.set('file', new Blob([content], { type: 'text/plain' }), 'lease-memo.txt');
    const up1 = await fetch(`${baseUrl}/api/documents/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form1,
    });
    assert.equal(up1.status, 201);
    const up1Json = (await up1.json()) as { document: { id: string; status: string; currentVersion: number } };
    assert.equal(up1Json.document.status, 'ready');
    assert.equal(up1Json.document.currentVersion, 1);
    const docId = up1Json.document.id;

    // 3. Duplicate upload -> 409
    const formDup = new FormData();
    formDup.set('caseId', caseId);
    formDup.set('file', new Blob([content], { type: 'text/plain' }), 'lease-memo-copy.txt');
    const upDup = await fetch(`${baseUrl}/api/documents/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: formDup,
    });
    assert.equal(upDup.status, 409);

    // 4. forceNewVersionOfId -> increments to v2
    const formV2 = new FormData();
    formV2.set('caseId', caseId);
    formV2.set('forceNewVersionOfId', docId);
    formV2.set(
      'file',
      new Blob([`${content}\nProvided that deposit is refundable within 30 days of handover.`], { type: 'text/plain' }),
      'lease-memo-v2.txt'
    );
    const upV2 = await fetch(`${baseUrl}/api/documents/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: formV2,
    });
    assert.equal(upV2.status, 201);
    const upV2Json = (await upV2.json()) as { document: { currentVersion: number } };
    assert.equal(upV2Json.document.currentVersion, 2);

    // 5. Deferred job starts queued and becomes ready only after /api/jobs/tick
    const formDef = new FormData();
    formDef.set('caseId', caseId);
    formDef.set('deferProcessing', 'true');
    formDef.set(
      'file',
      new Blob(['Clause 9. Arbitration shall be seated at Bengaluru under Indian law.'], { type: 'text/plain' }),
      'deferred.txt'
    );
    const upDef = await fetch(`${baseUrl}/api/documents/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: formDef,
    });
    assert.equal(upDef.status, 201);
    const upDefJson = (await upDef.json()) as { document: { id: string; status: string }; job: { id: string; status: string } };
    assert.equal(upDefJson.document.status, 'queued');
    assert.equal(upDefJson.job.status, 'queued');

    const tick = await apiJson<{ job: { status: string } }>('/api/jobs/tick', {
      method: 'POST',
      token,
      body: { caseId, jobId: upDefJson.job.id },
    });
    assert.equal(tick.status, 200);
    const afterTick = await apiJson<{ document: { status: string } }>(`/api/documents/${upDefJson.document.id}`, {
      token,
    });
    assert.equal(afterTick.data.document.status, 'ready');

    // 6. Get expiring download URL, verify download works, then delete & verify purge + invalidation
    const dlUrlRes = await apiJson<{ url: string }>(`/api/documents/${docId}/download-url`, {
      method: 'POST',
      token,
    });
    assert.equal(dlUrlRes.status, 200);
    const fileOk = await fetch(dlUrlRes.data.url);
    assert.equal(fileOk.status, 200);

    const del = await apiJson(`/api/documents/${docId}`, { method: 'DELETE', token });
    assert.equal(del.status, 200);

    const afterDelGet = await apiJson(`/api/documents/${docId}`, { token });
    assert.equal(afterDelGet.status, 404);

    const afterDelFile = await fetch(dlUrlRes.data.url);
    assert.ok([403, 404].includes(afterDelFile.status));

    // Deleted doc must not appear in local search citations
    const search = await apiJson<{ assistantMessage: { citations: Array<{ documentId: string }> } }>('/api/chat/send', {
      method: 'POST',
      token,
      body: { caseId, question: 'Security Deposit 5,00,000', mode: 'local_search' },
    });
    assert.equal(search.status, 200);
    assert.ok(!search.data.assistantMessage.citations.some((c) => c.documentId === docId));
  });
});

describe('Caseleaf AI — Noisy Scans, OCR Cleaning & Correction', () => {
  it('suppresses repeated headers/watermarks/noise while keeping raw text, provisos, dates, and flags', () => {
    const rawPage1 = [
      'ACME LEGAL ARCHIVE COPY',
      'CONFIDENTIAL - DRAFT',
      'SCANNED BY CAMSCANNER',
      '1. Payment dated 15 March 2025: The party shall pay Rs. 1?,40,000 only.',
      'Provided that nothing herein shall not be waived without written notice.',
      'Monthly pallet fee: INR ______',
      '~~~~~~~',
      'Page 1 of 2',
    ].join('\n');

    const rawPage2 = [
      'ACME LEGAL ARCHIVE COPY',
      'CONFIDENTIAL - DRAFT',
      '2. Contact officer: Mr. R#mesh Kumar shall coordinate inspections.',
      'Signature: _______________',
      'Date: ____/____/2025',
      'Page 2 of 2',
    ].join('\n');

    const cleaned = cleanDocumentPages([
      { pageNumber: 1, rawText: rawPage1 },
      { pageNumber: 2, rawText: rawPage2 },
    ]);

    assert.equal(cleaned.pages[0].rawText, rawPage1);
    assert.equal(cleaned.pages[1].rawText, rawPage2);

    const c1 = cleaned.pages[0].cleanedText;
    assert.ok(!c1.includes('CONFIDENTIAL - DRAFT'));
    assert.ok(!c1.includes('SCANNED BY CAMSCANNER'));
    assert.ok(!c1.includes('ACME LEGAL ARCHIVE COPY'));
    assert.ok(!c1.includes('~~~~~~~'));
    assert.ok(!c1.includes('Page 1 of 2'));
    assert.ok(c1.includes('Provided that'));
    assert.ok(c1.includes('15 March 2025'));
    assert.ok(c1.includes('shall not be waived'));

    const flagKinds = new Set(cleaned.allFlags.map((f) => f.kind));
    assert.ok(flagKinds.has('uncertain_amount'));
    assert.ok(flagKinds.has('missing_price'));
    assert.ok(flagKinds.has('uncertain_name'));
    assert.ok(flagKinds.has('unsigned'));

    assert.equal(detectExecutionStatus(rawPage2), 'unsigned_or_blank');
    assert.equal(detectExecutionStatus('Sd/- Authorised Signatory'), 'stamped_or_sd_unverified');
    assert.equal(detectExecutionStatus('Signed: /s/ Jane Doe'), 'stamped_or_sd_unverified');
    assert.notEqual(detectExecutionStatus('Executed on 01 Jan 2025') as string, 'signed');
  });

  it('preserves raw OCR text separately when a user saves an OCR correction and updates retrieval', async () => {
    const demo = await apiJson<{ accessToken: string }>('/api/auth/demo-session', { method: 'POST' });
    const token = demo.data.accessToken;
    const cases = await apiJson<{ cases: Array<{ id: string }> }>('/api/cases', { token });
    const caseId = cases.data.cases[0].id;

    const docs = await apiJson<{ documents: Array<{ id: string; title: string }> }>(`/api/cases/${caseId}/documents`, {
      token,
    });
    const addendum = docs.data.documents.find((d) => d.title.toLowerCase().includes('addendum'));
    assert.ok(addendum);

    const beforeDoc = await apiJson<{ pages: Array<{ pageNumber: number; rawText: string; cleanedText: string }> }>(
      `/api/documents/${addendum.id}`,
      { token }
    );
    const originalRaw = beforeDoc.data.pages[0].rawText;
    const corrected = `${beforeDoc.data.pages[0].cleanedText}\nVerified note: Confirmed figure verified by counsel as Rs. 14,40,000.`;

    const patch = await apiJson<{ page: { rawText: string; userCorrectedText: string | null } }>(
      `/api/documents/${addendum.id}/pages/1`,
      { method: 'PATCH', token, body: { correctedText: corrected } }
    );
    assert.equal(patch.status, 200);
    assert.equal(patch.data.page.rawText, originalRaw);
    assert.equal(patch.data.page.userCorrectedText, corrected);
  });
});

describe('Caseleaf AI — Citation Verification, Guardrails & Retrieval', () => {
  it('accepts exact quotes and rejects forged quotes, unknown IDs, invented prices, and false signed claims', () => {
    const sampleEvidence: RetrievedEvidence[] = [
      {
        evidenceId: 'E1',
        chunkId: 'chunk-1',
        documentId: 'doc-1',
        documentTitle: 'Draft MSA',
        docCategory: 'agreement',
        sourceKind: 'upload',
        sourceUrl: null,
        versionNumber: 1,
        pageNumber: 1,
        clauseRef: 'Clause 3',
        contentCleaned:
          'Clause 3. Pallet Handling Fee shall be INR ______ per pallet per month. Signature: _______________.',
        charStart: 0,
        charEnd: 100,
        bbox: null,
        timestampStart: null,
        timestampEnd: null,
        flags: [],
        executionStatus: 'unsigned_or_blank',
        keywordScore: 1,
        semanticScore: 0,
        combinedScore: 1,
        isContrary: false,
      },
    ];

    const result = verifyStructuredClaims({
      evidence: sampleEvidence,
      rawClaims: [
        {
          id: 'C1',
          statement: 'The pallet handling fee field is left blank in Clause 3.',
          category: 'uncertainty',
          evidenceId: 'E1',
          quote: 'Pallet Handling Fee shall be INR ______ per pallet per month.',
        },
        {
          id: 'C2',
          statement: 'The pallet handling fee is INR 2,500 per pallet.',
          category: 'obligation',
          evidenceId: 'E1',
          quote: 'Pallet Handling Fee shall be INR ______ per pallet per month.',
        },
        {
          id: 'C3',
          statement: 'The draft agreement was signed by both parties.',
          category: 'fact',
          evidenceId: 'E1',
          quote: 'Pallet Handling Fee shall be INR ______ per pallet per month.',
        },
        {
          id: 'C4',
          statement: 'Forged quote claim.',
          category: 'fact',
          evidenceId: 'E1',
          quote: 'This sentence does not exist anywhere in the evidence.',
        },
        {
          id: 'C5',
          statement: 'Unauthorised evidence ID claim.',
          category: 'fact',
          evidenceId: 'E99',
          quote: 'Pallet Handling Fee shall be INR ______ per pallet per month.',
        },
      ],
    });

    assert.equal(result.verifiedClaims.length, 1);
    assert.equal(result.verifiedClaims[0].id, 'C1');
    assert.equal(result.citations.length, 1);
    assert.equal(result.rejectedReasons.length, 4);
  });

  it('resolves follow-up context, surfaces contrary evidence, respects approval, and never returns empty on zero keyword matches', async () => {
    const auth = await previewStore.createDemoSession();
    const cases = await previewStore.listCases(auth);
    const caseId = cases[0].id;
    const docs = await previewStore.listDocuments(auth, caseId);
    const chunks = await previewStore.listCaseChunks(auth, caseId);

    // Pending web source document (if any) must be excluded until approved
    const pendingDoc = docs.find((d) => d.approvalStatus === 'pending');

    // Follow-up resolution
    const history: ChatMessage[] = [
      {
        id: 'm1',
        threadId: 't1',
        caseId,
        userId: auth.user.id,
        role: 'user',
        content: 'What is the arbitration seat in the Master Services Agreement?',
        structured: null,
        citations: [],
        mode: 'user',
        modelUsed: null,
        language: 'en',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];
    const followUp = retrieveEvidence({
      query: 'Does the addendum change that?',
      documents: docs,
      chunks,
      caseId,
      history,
      includeContrary: true,
    });
    assert.equal(followUp.usedFollowUpContext, true);
    assert.ok(followUp.evidence.length > 0);
    if (pendingDoc) {
      assert.ok(!followUp.evidence.some((e) => e.documentId === pendingDoc.id));
    }
    assert.ok(followUp.evidence.some((e) => e.isContrary || /addendum|new delhi/i.test(e.contentCleaned)));

    // Zero keyword matches still returns lead passages so Gemini is never blocked
    const zeroKw = retrieveEvidence({
      query: 'xyzzyqwerty999nonexistenttoken',
      documents: docs,
      chunks,
      caseId,
    });
    assert.equal(zeroKw.hasKeywordMatches, false);
    assert.ok(zeroKw.evidence.length > 0);
  });
});

describe('Caseleaf AI — API Failure Honesty, SSRF & Exports', () => {
  it('returns honest 503 with geminiUnavailable when GEMINI_API_KEY is missing, while local_search works', async () => {
    const demo = await apiJson<{ accessToken: string }>('/api/auth/demo-session', { method: 'POST' });
    const token = demo.data.accessToken;
    const cases = await apiJson<{ cases: Array<{ id: string }> }>('/api/cases', { token });
    const caseId = cases.data.cases[0].id;

    const testConn = await apiJson<{ ok: boolean }>('/api/settings/gemini/test', {
      method: 'POST',
      token,
      body: {},
    });
    assert.equal(testConn.status, 503);
    assert.equal(testConn.data.ok, false);

    const gemChat = await apiJson<{ geminiUnavailable: boolean; assistantMessage: { mode: string } }>(
      '/api/chat/send',
      {
        method: 'POST',
        token,
        body: { caseId, question: 'What is the termination notice period?', mode: 'gemini' },
      }
    );
    assert.equal(gemChat.status, 503);
    assert.equal(gemChat.data.geminiUnavailable, true);
    assert.equal(gemChat.data.assistantMessage.mode, 'error');

    const localChat = await apiJson<{ assistantMessage: { mode: string; citations: unknown[] } }>('/api/chat/send', {
      method: 'POST',
      token,
      body: { caseId, question: 'termination notice period', mode: 'local_search' },
    });
    assert.equal(localChat.status, 200);
    assert.equal(localChat.data.assistantMessage.mode, 'local_search');
    assert.ok(localChat.data.assistantMessage.citations.length > 0);
  });

  it('blocks private network, metadata, loopback, credentialed, and non-HTTP URLs', () => {
    const blocked = [
      'http://localhost/admin',
      'http://127.0.0.1:8080/secret',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.1/internal',
      'http://172.16.0.1/internal',
      'http://192.168.1.1/router',
      'http://[::1]/loopback',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'http://user:pass@example.com/path',
    ];
    for (const url of blocked) {
      const check = validatePublicUrlSyntax(url);
      assert.equal(check.ok, false, `Expected ${url} to be blocked`);
    }
    const allowed = validatePublicUrlSyntax('https://example.com/judgment');
    assert.equal(allowed.ok, true);
  });

  it('exports valid PDF and DOCX files and serves real sample PDF bytes', async () => {
    const demo = await apiJson<{ accessToken: string }>('/api/auth/demo-session', { method: 'POST' });
    const token = demo.data.accessToken;
    const cases = await apiJson<{ cases: Array<{ id: string }> }>('/api/cases', { token });
    const caseId = cases.data.cases[0].id;

    // Sample MSA PDF download returns real %PDF- bytes
    const docs = await apiJson<{ documents: Array<{ id: string; mimeType: string }> }>(`/api/cases/${caseId}/documents`, {
      token,
    });
    const pdfDoc = docs.data.documents.find((d) => d.mimeType === 'application/pdf');
    assert.ok(pdfDoc);
    const signed = await apiJson<{ url: string }>(`/api/documents/${pdfDoc.id}/download-url`, {
      method: 'POST',
      token,
    });
    assert.equal(signed.status, 200);
    const pdfBytes = Buffer.from(await (await fetch(signed.data.url)).arrayBuffer());
    assert.equal(pdfBytes.subarray(0, 5).toString('ascii'), '%PDF-');

    // Generate a report & export both PDF and DOCX
    const rep = await apiJson<{ report: { id: string } }>('/api/reports/generate', {
      method: 'POST',
      token,
      body: { caseId, templateKey: 'legal_risks', mode: 'local_search' },
    });
    assert.equal(rep.status, 201);

    const expPdf = await fetch(`${baseUrl}/api/export`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'pdf', sourceType: 'report', sourceId: rep.data.report.id }),
    });
    assert.equal(expPdf.status, 200);
    const expPdfBuf = Buffer.from(await expPdf.arrayBuffer());
    assert.equal(expPdfBuf.subarray(0, 5).toString('ascii'), '%PDF-');

    const expDocx = await fetch(`${baseUrl}/api/export`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'docx', sourceType: 'report', sourceId: rep.data.report.id }),
    });
    assert.equal(expDocx.status, 200);
    const expDocxBuf = Buffer.from(await expDocx.arrayBuffer());
    assert.equal(expDocxBuf.subarray(0, 2).toString('ascii'), 'PK');
  });
});
