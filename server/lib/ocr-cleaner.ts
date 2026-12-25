import type { ExecutionStatus, ReviewFlag } from '../../shared/types.ts';

export interface CleanedPageResult {
  pageNumber: number;
  rawText: string;
  cleanedText: string;
  qualityScore: number;
  needsVision: boolean;
  suppressedNoise: string[];
  flags: ReviewFlag[];
}

const WATERMARK_PATTERNS = [
  /^\s*(confidential|draft|sample copy|for review only|do not distribute|without prejudice|internal use only|watermark|true copy|scanned by camscanner|scanned with camscanner|camscanner)\s*[-–—]*\s*(draft|confidential|copy)?\s*$/i,
  /^\s*page\s+\d+\s+of\s+\d+\s*$/i,
  /^\s*[-_=~*•·]{4,}\s*$/,
];

const SIGNATURE_NOISE_PATTERNS = [
  /^\s*[~`^/\\|_*#]{5,}\s*$/,
  /^\s*\[?\s*(scribble|handwritten mark|stamp|seal|thumb impression)\s*\]?\s*$/i,
];

const LEGAL_PRESERVE_KEYWORDS =
  /\b(provided\s+that|notwithstanding|save\s+as|except|shall\s+not|must\s+not|may\s+not|unless|subject\s+to|proviso|explanation|neither|nor|never|without|void|null|dated|w\.e\.f\.|section|clause|article|schedule)\b/i;

export function assessTextQuality(rawText: string): { qualityScore: number; needsVision: boolean } {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) {
    return { qualityScore: 0, needsVision: true };
  }
  const chars = Array.from(trimmed);
  const nonSpace = chars.filter((c) => !/\s/.test(c));
  if (nonSpace.length < 25) {
    return { qualityScore: 0.25, needsVision: true };
  }

  let validCount = 0;
  let weirdCount = 0;
  for (const ch of nonSpace) {
    // Allow Latin, digits, Devanagari, common legal punctuation, and INR symbol
    if (/[\p{L}\p{N}\p{M}.,;:'"()[\]{}\-–—/%₹$£€&@+§¶!?]/u.test(ch)) {
      validCount++;
    } else {
      weirdCount++;
    }
  }

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const singleCharTokens = tokens.filter(
    (t) => t.length === 1 && !/^[aAI0-9()\-–—§]$/.test(t)
  ).length;
  const brokenRatio = tokens.length > 0 ? singleCharTokens / tokens.length : 1;
  const garbledTokens = tokens.filter((t) => /[?#_*~]{2,}|[A-Za-z][0-9?#_][A-Za-z]/.test(t)).length;
  const garbledRatio = tokens.length > 0 ? garbledTokens / tokens.length : 0;

  const validRatio = validCount / nonSpace.length;
  const weirdRatio = weirdCount / nonSpace.length;

  const score = Math.max(
    0,
    Math.min(1, validRatio - weirdRatio * 2.2 - brokenRatio * 0.9 - garbledRatio * 1.4)
  );
  const rounded = Math.round(score * 1000) / 1000;
  return {
    qualityScore: rounded,
    needsVision: rounded < 0.76 || garbledRatio > 0.08 || trimmed.length < 60,
  };
}

export function detectExecutionStatus(text: string): ExecutionStatus {
  const hasBlankSignature =
    /(signature|signed\s+by|authorised\s+signatory|authorized\s+signatory|for\s+and\s+on\s+behalf)\s*:?\s*[_\-.]{3,}/i.test(
      text
    ) ||
    /date\s*:\s*_{2,}\s*\/\s*_{2,}/i.test(text) ||
    /\bunsigned\s+draft\b/i.test(text);

  if (hasBlankSignature) return 'unsigned_or_blank';

  const hasSdOrStamp =
    /(?:^|[\s([,;])(?:sd\/-|\/s\/|stamped|seal\s+affixed|digitally\s+signed)(?=$|[\s)\],;:.])/i.test(text);
  if (hasSdOrStamp) return 'stamped_or_sd_unverified';

  const hasExecutionDate = /\b(executed\s+on|dated\s+this|in\s+witness\s+whereof)\b/i.test(text);
  if (hasExecutionDate) return 'appears_dated_only';

  return 'unknown';
}

export function extractReviewFlags(text: string, pageNumber: number): ReviewFlag[] {
  const flags: ReviewFlag[] = [];
  const seen = new Set<string>();

  const add = (kind: ReviewFlag['kind'], label: string, excerpt: string) => {
    const key = `${kind}:${excerpt.slice(0, 60)}`;
    if (seen.has(key)) return;
    seen.add(key);
    flags.push({ kind, label, excerpt: excerpt.trim().slice(0, 140), pageNumber });
  };

  // Uncertain/garbled amounts (e.g. Rs. 1?,40,000 or INR 4,O0,000 or [illegible])
  const amountRegex = /(?:Rs\.?|INR|₹)\s*[0-9,OIlS?#*_\s]{1,20}(?:\[illegible\]|lakhs?|crores?)?/gi;
  let match: RegExpExecArray | null;
  while ((match = amountRegex.exec(text)) !== null) {
    const snippet = match[0];
    if (/[?#*]|\[illegible\]|\d[OIl]\d/i.test(snippet)) {
      add('uncertain_amount', 'Unclear scanned amount — verify against original', snippet);
    } else if (/_{2,}/.test(snippet)) {
      add('missing_price', 'Blank or missing price field — never estimate', snippet);
    }
  }

  // Missing price / TBD phrasing
  const missingPriceRegex =
    /(?:to\s+be\s+mutually\s+agreed|price\s+to\s+be\s+decided|rate\s+tbd|fees?\s*:?\s*(?:tbd|n\/a|blank|\[?\s*to\s+be\s+inserted\s*\]?))/gi;
  while ((match = missingPriceRegex.exec(text)) !== null) {
    add('missing_price', 'Unstated or deferred price/fee', match[0]);
  }

  // Garbled names (e.g. Mr. R#mesh, Smt. K. V_rma, Shri A?jun)
  const nameRegex = /\b(?:Mr\.?|Mrs\.?|Ms\.?|Smt\.?|Shri|Adv\.?|Justice)\s+[A-Za-z][A-Za-z.\s?#_*~]{2,32}/g;
  while ((match = nameRegex.exec(text)) !== null) {
    if (/[?#_*~]/.test(match[0])) {
      add('uncertain_name', 'Unclear name in scan — confirm spelling', match[0]);
    }
  }

  // Explicit [illegible] / [inaudible]
  if (/\[(illegible|inaudible|unclear)\]/i.test(text)) {
    add('noisy_scan', 'Contains marked illegible/inaudible text', '[illegible / inaudible]');
  }

  // Blank signature lines
  const execStatus = detectExecutionStatus(text);
  if (execStatus === 'unsigned_or_blank') {
    add('unsigned', 'Blank signature or date block — do not assume signed', 'Signature / Date blank');
  } else if (execStatus === 'stamped_or_sd_unverified') {
    add(
      'unsigned',
      'Contains Sd/- or stamp mark — execution is unverified',
      'Sd/- or stamp marker present'
    );
  }

  return flags;
}

export function cleanDocumentPages(
  rawPages: Array<{ pageNumber: number; rawText: string }>
): { pages: CleanedPageResult[]; allFlags: ReviewFlag[]; executionStatus: ExecutionStatus } {
  // Identify repeated header/footer lines across pages (when >= 2 pages, repeated on >= 60% of pages and >= 2 pages)
  const lineFreq = new Map<string, number>();
  for (const page of rawPages) {
    const lines = page.rawText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length >= 4 && l.length <= 120);
    const edgeLines = new Set([...lines.slice(0, 3), ...lines.slice(-3)]);
    for (const line of edgeLines) {
      const normalized = line.replace(/\d+/g, '#').toLowerCase();
      lineFreq.set(normalized, (lineFreq.get(normalized) ?? 0) + 1);
    }
  }

  const repeatedEdges = new Set<string>();
  const minRepeat = rawPages.length >= 3 ? Math.ceil(rawPages.length * 0.6) : 2;
  if (rawPages.length >= 2) {
    for (const [norm, count] of lineFreq.entries()) {
      if (count >= minRepeat && !LEGAL_PRESERVE_KEYWORDS.test(norm)) {
        repeatedEdges.add(norm);
      }
    }
  }

  const cleanedPages: CleanedPageResult[] = [];
  const allFlags: ReviewFlag[] = [];
  let combinedForExec = '';

  for (const page of rawPages) {
    const { qualityScore, needsVision } = assessTextQuality(page.rawText);
    const rawLines = page.rawText.split(/\r?\n/);
    const keptLines: string[] = [];
    const suppressed: string[] = [];

    for (let i = 0; i < rawLines.length; i++) {
      const line = rawLines[i];
      const trimmed = line.trim();
      if (!trimmed) {
        keptLines.push('');
        continue;
      }

      const normEdge = trimmed.replace(/\d+/g, '#').toLowerCase();
      const isEdge = i < 3 || i >= rawLines.length - 3;

      if (WATERMARK_PATTERNS.some((p) => p.test(trimmed))) {
        suppressed.push(`Watermark/page marker: ${trimmed.slice(0, 50)}`);
        continue;
      }
      if (SIGNATURE_NOISE_PATTERNS.some((p) => p.test(trimmed))) {
        suppressed.push(`Signature/scan noise: ${trimmed.slice(0, 50)}`);
        continue;
      }
      if (isEdge && repeatedEdges.has(normEdge)) {
        suppressed.push(`Repeated header/footer: ${trimmed.slice(0, 60)}`);
        continue;
      }
      // Drop isolated broken fragment lines like "x  !  ;" unless they carry legal meaning or digits
      if (
        trimmed.length <= 5 &&
        !/\d/.test(trimmed) &&
        !/^(yes|no|and|or|to|by|in|of|sd\/-|end|nil)$/i.test(trimmed) &&
        /[^A-Za-z\s.]/.test(trimmed)
      ) {
        suppressed.push(`Broken fragment: ${trimmed}`);
        continue;
      }

      // Normalize repeated inline spaces without altering punctuation, negations, dates, or offsets drastically
      const cleanedLine = trimmed.replace(/\s{2,}/g, ' ');
      keptLines.push(cleanedLine);
    }

    const cleanedText = keptLines
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    const flags = extractReviewFlags(cleanedText || page.rawText, page.pageNumber);
    if (needsVision && page.rawText.trim().length > 0) {
      flags.push({
        kind: 'noisy_scan',
        label: `Low scan clarity (${Math.round(qualityScore * 100)}%) — verify key figures`,
        excerpt: (cleanedText || page.rawText).slice(0, 100),
        pageNumber: page.pageNumber,
      });
    }

    allFlags.push(...flags);
    combinedForExec += `\n${page.rawText}`;

    cleanedPages.push({
      pageNumber: page.pageNumber,
      rawText: page.rawText,
      cleanedText,
      qualityScore,
      needsVision,
      suppressedNoise: suppressed,
      flags,
    });
  }

  return {
    pages: cleanedPages,
    allFlags,
    executionStatus: detectExecutionStatus(combinedForExec),
  };
}
