import type {
  BoundingBox,
  ChatMessage,
  DocCategory,
  DocumentChunk,
  DocumentRecord,
  ExecutionStatus,
  ReviewFlag,
  SourceKind,
} from '../../shared/types.ts';

export interface RetrievedEvidence {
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
  contentCleaned: string;
  charStart: number;
  charEnd: number;
  bbox: BoundingBox | null;
  timestampStart: number | null;
  timestampEnd: number | null;
  flags: ReviewFlag[];
  executionStatus: ExecutionStatus;
  keywordScore: number;
  semanticScore: number;
  combinedScore: number;
  isContrary: boolean;
}

const STOP_WORDS = new Set([
  'the', 'is', 'at', 'which', 'on', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'for', 'with',
  'by', 'from', 'as', 'that', 'this', 'these', 'those', 'it', 'its', 'be', 'are', 'was',
  'were', 'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would',
  'should', 'could', 'can', 'may', 'might', 'what', 'when', 'where', 'who', 'why', 'how',
  'about', 'into', 'than', 'then', 'there', 'their', 'they', 'them', 'we', 'our', 'you',
  'your', 'please', 'tell', 'me', 'kya', 'hai', 'hain', 'ka', 'ki', 'ke', 'mein', 'ko',
  'se', 'par', 'aur', 'ya', 'batao', 'bataiye', 'karo',
]);

// Light Hinglish/Hindi-to-English legal hint expansions for local keyword matching
const HINGLISH_EXPANSIONS: Record<string, string[]> = {
  kiraya: ['rent', 'fee', 'pallet', 'storage', 'charge'],
  keemat: ['price', 'fee', 'amount', 'cost', 'rate'],
  daam: ['price', 'fee', 'rate'],
  shart: ['clause', 'condition', 'term', 'proviso'],
  notice: ['notice', 'termination', 'days'],
  khatam: ['termination', 'terminate', 'cancel', 'expiry'],
  vivad: ['dispute', 'arbitration', 'seat', 'claim'],
  nuksan: ['damage', 'loss', 'spoilage', 'compensation', 'section 73'],
  harjana: ['damages', 'compensation', 'penalty', 'liquidated'],
  hastakshar: ['signature', 'signed', 'execution', 'blank'],
  dastakhat: ['signature', 'signed', 'execution'],
  tarikh: ['date', 'dated'],
  jamanat: ['deposit', 'security'],
  bijli: ['generator', 'backup', 'power', 'cooling', 'outage'],
  thanda: ['temperature', 'cooling', 'cold', 'blast'],
};

const CONTRARY_CUES = [
  'however', 'notwithstanding', 'provided that', 'except', 'dispute', 'denies', 'denied',
  'contrary', 'amended', 'amendment', 'superseded', 'cancelled', 'revised', 'instead',
  'addendum', 'conflict', 'contradict', 'tripped', 'less than', 'reduced', 'new delhi',
];

export function tokenize(text: string): string[] {
  const raw = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}.₹]+/gu, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/^\.+|\.+$/g, ''))
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));

  const expanded: string[] = [];
  for (const token of raw) {
    expanded.push(token);
    const extras = HINGLISH_EXPANSIONS[token];
    if (extras) {
      for (const ex of extras) expanded.push(ex);
    }
  }
  return Array.from(new Set(expanded));
}

export function cosineSimilarity(a: number[] | null | undefined, b: number[] | null | undefined): number {
  if (!a || !b || a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export function isBroadSummaryQuery(query: string): boolean {
  return /\b(summari[sz]e\s+(all|everything|the\s+entire|whole|case|matter|every)|full\s+(summary|overview|review)|overview\s+of\s+(all|the\s+case|the\s+documents)|entire\s+(file|record|case)|sabhi\s+documents?|poora\s+case|timeline\s+of\s+events|all\s+risks|all\s+contradictions|compare\s+all)\b/i.test(
    query
  );
}

export function isSimpleGreeting(query: string): boolean {
  const cleaned = query.trim().toLowerCase().replace(/[!.,?]+$/g, '');
  return /^(hi|hello|hey|namaste|namaskar|good\s+(morning|afternoon|evening)|hola|hii+|helo)$/.test(cleaned);
}

export function resolveFollowUpQuery(currentQuery: string, history: ChatMessage[]): {
  effectiveQuery: string;
  usedContext: boolean;
} {
  const trimmed = currentQuery.trim();
  const recentUsers = history
    .filter((m) => m.role === 'user' && m.content.trim().length > 0)
    .slice(-2);

  if (recentUsers.length === 0) {
    return { effectiveQuery: trimmed, usedContext: false };
  }

  const looksLikeFollowUp =
    trimmed.length < 75 ||
    /^(what about|and |also |how about|does it|is it|was it|are they|what is its|what does that|explain that|usme|uska|aur |toh |phir |can you explain|who signed|any exception|contradict)/i.test(
      trimmed
    ) ||
    /\b(it|its|that|this|those|them|therein|same|above|clause|addendum|notice)\b/i.test(trimmed);

  if (!looksLikeFollowUp) {
    return { effectiveQuery: trimmed, usedContext: false };
  }

  const contextTokens = recentUsers.map((m) => m.content.trim().slice(0, 140)).join(' ');
  return {
    effectiveQuery: `${trimmed} ${contextTokens}`.trim(),
    usedContext: true,
  };
}

export function filterAuthorizedDocuments(params: {
  documents: DocumentRecord[];
  caseId: string;
  selectedDocumentIds?: string[];
  jurisdiction?: string;
  dateFrom?: string | null;
  dateTo?: string | null;
}): DocumentRecord[] {
  const selectedSet =
    params.selectedDocumentIds && params.selectedDocumentIds.length > 0
      ? new Set(params.selectedDocumentIds)
      : null;

  return params.documents.filter((doc) => {
    if (doc.caseId !== params.caseId) return false;
    if (doc.isDeleted) return false;
    if (doc.approvalStatus !== 'approved') return false;
    if (doc.status !== 'ready' && doc.status !== 'needs_review') return false;
    if (selectedSet && !selectedSet.has(doc.id)) return false;
    if (
      params.jurisdiction &&
      params.jurisdiction.trim() &&
      !doc.jurisdiction.toLowerCase().includes(params.jurisdiction.trim().toLowerCase())
    ) {
      return false;
    }
    if (params.dateFrom && doc.documentDate && doc.documentDate < params.dateFrom) return false;
    if (params.dateTo && doc.documentDate && doc.documentDate > params.dateTo) return false;
    return true;
  });
}

export function retrieveEvidence(params: {
  query: string;
  queryEmbedding?: number[] | null;
  documents: DocumentRecord[];
  chunks: DocumentChunk[];
  caseId: string;
  selectedDocumentIds?: string[];
  jurisdiction?: string;
  dateFrom?: string | null;
  dateTo?: string | null;
  maxPassages?: number;
  includeContrary?: boolean;
  history?: ChatMessage[];
}): {
  evidence: RetrievedEvidence[];
  hasKeywordMatches: boolean;
  usedFollowUpContext: boolean;
  isBroadSummary: boolean;
  totalCandidateChunks: number;
  allowedDocumentCount: number;
} {
  const allowedDocs = filterAuthorizedDocuments({
    documents: params.documents,
    caseId: params.caseId,
    selectedDocumentIds: params.selectedDocumentIds,
    jurisdiction: params.jurisdiction,
    dateFrom: params.dateFrom,
    dateTo: params.dateTo,
  });

  const docMap = new Map(allowedDocs.map((d) => [d.id, d]));
  const allowedChunks = params.chunks.filter((chunk) => {
    const doc = docMap.get(chunk.documentId);
    if (!doc) return false;
    return chunk.caseId === params.caseId && chunk.versionNumber === doc.currentVersion;
  });

  const { effectiveQuery, usedContext } = resolveFollowUpQuery(params.query, params.history ?? []);
  const broad = isBroadSummaryQuery(params.query);
  const limit = Math.min(Math.max(params.maxPassages ?? 10, 3), broad ? 24 : 18);

  if (allowedChunks.length === 0) {
    return {
      evidence: [],
      hasKeywordMatches: false,
      usedFollowUpContext: usedContext,
      isBroadSummary: broad,
      totalCandidateChunks: 0,
      allowedDocumentCount: allowedDocs.length,
    };
  }

  const queryTokens = tokenize(effectiveQuery);
  const lowerQuery = effectiveQuery.toLowerCase();

  // Compute IDF across allowed chunks
  const df = new Map<string, number>();
  const tokenizedChunks = allowedChunks.map((chunk) => {
    const doc = docMap.get(chunk.documentId)!;
    const text = `${doc.title} ${chunk.clauseRef} ${chunk.contentCleaned}`;
    const lower = text.toLowerCase();
    const tokens = tokenize(text);
    const unique = new Set(tokens);
    for (const t of unique) {
      df.set(t, (df.get(t) ?? 0) + 1);
    }
    return { chunk, doc, lower, tokens, unique };
  });

  const nDocs = allowedChunks.length;
  const avgLen =
    tokenizedChunks.reduce((sum, item) => sum + item.tokens.length, 0) / Math.max(1, nDocs);
  const k1 = 1.4;
  const b = 0.65;

  const scored = tokenizedChunks.map((item) => {
    let bm25 = 0;
    for (const qt of queryTokens) {
      const freq = item.tokens.filter((t) => t === qt || (qt.length >= 5 && t.startsWith(qt.slice(0, 5)))).length;
      if (freq === 0) continue;
      const docFreq = df.get(qt) ?? 1;
      const idf = Math.log(1 + (nDocs - docFreq + 0.5) / (docFreq + 0.5));
      bm25 += (idf * (freq * (k1 + 1))) / (freq + k1 * (1 - b + (b * item.tokens.length) / Math.max(1, avgLen)));
    }

    // Exact phrase & clause/section boost
    const clauseMatch = lowerQuery.match(/\b(clause|section|article|schedule)\s+[0-9a-z.]+/i);
    if (clauseMatch && item.lower.includes(clauseMatch[0].toLowerCase())) {
      bm25 += 4.5;
    }
    // Currency/date/price boost
    if (/\b(price|fee|cost|rate|rs|inr|₹|deposit|amount|signed|signature|date|seat|delhi|bengaluru|notice)\b/i.test(lowerQuery)) {
      if (/(inr|rs\.?|₹|______|signature|sd\/-|bengaluru|new delhi|days)/i.test(item.lower)) {
        bm25 += 0.6;
      }
    }

    const semantic = cosineSimilarity(params.queryEmbedding, item.chunk.embedding);
    return {
      ...item,
      keywordScore: bm25,
      semanticScore: semantic,
    };
  });

  const hasKeywordMatches = scored.some((s) => s.keywordScore > 0.05);

  // Reciprocal Rank Fusion
  const byKeyword = [...scored].sort((a, b) => b.keywordScore - a.keywordScore);
  const bySemantic = [...scored].sort((a, b) => b.semanticScore - a.semanticScore);
  const kwRank = new Map(byKeyword.map((s, idx) => [s.chunk.id, idx + 1]));
  const semRank = new Map(bySemantic.map((s, idx) => [s.chunk.id, idx + 1]));

  const ranked = scored
    .map((s) => {
      const hasSem = s.semanticScore > 0.01;
      const hasKw = s.keywordScore > 0.05;
      const rrf =
        (hasKw ? 1 / (25 + (kwRank.get(s.chunk.id) ?? nDocs)) : 0) +
        (hasSem ? 1.2 / (25 + (semRank.get(s.chunk.id) ?? nDocs)) : 0);
      const combined = rrf * 20 + s.keywordScore * 0.15 + s.semanticScore * 2.5;
      return { ...s, combinedScore: combined };
    })
    .sort((a, b) => b.combinedScore - a.combinedScore);

  const chosenIds = new Set<string>();
  const chosen: Array<(typeof ranked)[number] & { isContrary: boolean }> = [];

  if (broad) {
    // Round-robin across documents so broad summaries review all selected files fairly
    const byDoc = new Map<string, Array<(typeof ranked)[number]>>();
    for (const item of ranked) {
      const list = byDoc.get(item.doc.id) ?? [];
      list.push(item);
      byDoc.set(item.doc.id, list);
    }
    // Sort within each doc by page/chunk order for coherent batch reading
    for (const list of byDoc.values()) {
      list.sort((a, b) => a.chunk.pageNumber - b.chunk.pageNumber || a.chunk.chunkIndex - b.chunk.chunkIndex);
    }
    let round = 0;
    let added = true;
    while (chosen.length < limit && added) {
      added = false;
      for (const list of byDoc.values()) {
        const item = list[round];
        if (item && !chosenIds.has(item.chunk.id) && chosen.length < limit) {
          chosenIds.add(item.chunk.id);
          chosen.push({ ...item, isContrary: false });
          added = true;
        }
      }
      round++;
    }
  } else if (!hasKeywordMatches && !ranked.some((r) => r.semanticScore > 0.05)) {
    // Zero keyword matches alone must NEVER block Gemini: provide representative lead chunks from each document
    const byDoc = new Map<string, Array<(typeof ranked)[number]>>();
    for (const item of ranked) {
      const list = byDoc.get(item.doc.id) ?? [];
      list.push(item);
      byDoc.set(item.doc.id, list);
    }
    for (const list of byDoc.values()) {
      list.sort((a, b) => a.chunk.pageNumber - b.chunk.pageNumber || a.chunk.chunkIndex - b.chunk.chunkIndex);
      for (const item of list.slice(0, 2)) {
        if (chosen.length < limit && !chosenIds.has(item.chunk.id)) {
          chosenIds.add(item.chunk.id);
          chosen.push({ ...item, isContrary: false });
        }
      }
    }
  } else {
    const primaryTarget = params.includeContrary === false ? limit : Math.max(2, limit - 2);
    for (const item of ranked) {
      if (chosen.length >= primaryTarget) break;
      if (item.combinedScore <= 0 && chosen.length >= 2) break;
      chosenIds.add(item.chunk.id);
      chosen.push({ ...item, isContrary: false });
    }

    // Contrary evidence pass
    if (params.includeContrary !== false && chosen.length < limit) {
      const contraryCandidates = ranked
        .filter((item) => !chosenIds.has(item.chunk.id))
        .map((item) => {
          const cueHits = CONTRARY_CUES.filter((cue) => item.lower.includes(cue)).length;
          const overlap = queryTokens.filter((t) => item.unique.has(t)).length;
          return { item, score: cueHits * 1.5 + overlap * 0.9 };
        })
        .filter((c) => c.score >= 2.2)
        .sort((a, b) => b.score - a.score);

      for (const cand of contraryCandidates.slice(0, limit - chosen.length)) {
        chosenIds.add(cand.item.chunk.id);
        chosen.push({ ...cand.item, isContrary: true });
      }
    }
  }

  const evidence: RetrievedEvidence[] = chosen.map((item, idx) => ({
    evidenceId: `EV-${idx + 1}`,
    chunkId: item.chunk.id,
    documentId: item.doc.id,
    documentTitle: item.doc.title,
    docCategory: item.doc.docCategory,
    sourceKind: item.doc.sourceKind,
    sourceUrl: item.doc.sourceUrl,
    versionNumber: item.doc.currentVersion,
    pageNumber: item.chunk.pageNumber,
    clauseRef: item.chunk.clauseRef,
    contentCleaned: item.chunk.contentCleaned,
    charStart: item.chunk.charStart,
    charEnd: item.chunk.charEnd,
    bbox: item.chunk.bbox,
    timestampStart: item.chunk.timestampStart,
    timestampEnd: item.chunk.timestampEnd,
    flags: item.chunk.flags,
    executionStatus: item.doc.executionStatus,
    keywordScore: Math.round(item.keywordScore * 1000) / 1000,
    semanticScore: Math.round(item.semanticScore * 1000) / 1000,
    combinedScore: Math.round(item.combinedScore * 1000) / 1000,
    isContrary: item.isContrary,
  }));

  return {
    evidence,
    hasKeywordMatches,
    usedFollowUpContext: usedContext,
    isBroadSummary: broad,
    totalCandidateChunks: allowedChunks.length,
    allowedDocumentCount: allowedDocs.length,
  };
}

export function buildSuggestedQuestions(documents: DocumentRecord[]): string[] {
  if (documents.length === 0) {
    return [
      'Upload a contract, bare act, judgment, or scanned notice to start researching.',
    ];
  }
  const categories = new Set(documents.map((d) => d.docCategory));
  const titles = documents.map((d) => d.title.toLowerCase()).join(' ');
  const hasMissingPrice = documents.some((d) => d.reviewFlags.some((f) => f.kind === 'missing_price'));
  const hasUnsigned = documents.some((d) => d.executionStatus === 'unsigned_or_blank');
  const hasNoisy = documents.some((d) =>
    d.reviewFlags.some((f) => f.kind === 'uncertain_amount' || f.kind === 'noisy_scan')
  );

  const suggestions: string[] = [];

  if (documents.length >= 2 && (categories.has('agreement') || categories.has('case_record'))) {
    suggestions.push('List every contradiction across the selected documents, including dates, seat of arbitration, and notice periods.');
  }
  if (hasMissingPrice || titles.includes('agreement') || titles.includes('msa')) {
    suggestions.push('What are the monthly storage fees and optional service charges? Flag any missing or blank prices.');
  }
  if (hasUnsigned) {
    suggestions.push('Check whether the agreement appears signed and summarize termination obligations versus provisos.');
  }
  if (hasNoisy) {
    suggestions.push('Which amounts or terms in the scanned copy are unclear and require manual verification?');
  }
  if (categories.has('transcript')) {
    suggestions.push('Does the call transcript contradict the reply notice regarding the backup generator outage?');
  }
  if (categories.has('judgment')) {
    suggestions.push('Summarize the core issue, holding, and ratio decidendi cited in the judgment.');
  }
  if (categories.has('legislation') || titles.includes('contract act')) {
    suggestions.push('Explain how the cited statutory sections apply to the claimed damages in simple terms.');
  }
  if (suggestions.length < 4) {
    suggestions.push('Prepare a chronological timeline of key events, separating allegations from documented facts.');
  }
  if (suggestions.length < 4) {
    suggestions.push('Summarize all selected documents and highlight any gaps or missing schedules.');
  }

  return suggestions.slice(0, 4);
}
