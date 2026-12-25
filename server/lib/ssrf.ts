import dns from 'node:dns/promises';
import net from 'node:net';

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MB
const FETCH_TIMEOUT_MS = 8000;
const MAX_REDIRECTS = 3;

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
]);

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 192 && b === 0 && (parts[2] === 0 || parts[2] === 2)) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true; // multicast/reserved
  return false;
}

function isPrivateIpv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === '::' || lower === '::1') return true;
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA fc00::/7
  if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
    return true; // link-local fe80::/10
  }
  if (lower.startsWith('::ffff:')) {
    const mapped = lower.slice('::ffff:'.length);
    if (net.isIPv4(mapped)) return isPrivateIpv4(mapped);
  }
  return false;
}

export function isBlockedIp(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, '');
  const version = net.isIP(clean);
  if (version === 4) return isPrivateIpv4(clean);
  if (version === 6) return isPrivateIpv6(clean);
  return true;
}

export function validatePublicUrlSyntax(rawUrl: string): { ok: true; url: URL } | { ok: false; reason: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) {
    return { ok: false, reason: 'URL is empty or too long.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: 'Enter a valid http:// or https:// URL.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'Only public http:// and https:// URLs are allowed.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'URLs containing credentials are not permitted.' };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || BLOCKED_HOSTNAMES.has(host) || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.localhost')) {
    return { ok: false, reason: 'Local and private network hostnames are blocked.' };
  }
  if (net.isIP(host) && isBlockedIp(host)) {
    return { ok: false, reason: 'Private, loopback, and metadata IP addresses are blocked.' };
  }
  if (parsed.port && !['80', '443'].includes(parsed.port)) {
    return { ok: false, reason: 'Only standard HTTP (80) and HTTPS (443) ports are allowed.' };
  }
  return { ok: true, url: parsed };
}

export async function assertPublicUrl(rawUrl: string): Promise<URL> {
  const check = validatePublicUrlSyntax(rawUrl);
  if (!check.ok) {
    throw new Error(check.reason);
  }
  const host = check.url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    if (isBlockedIp(host)) {
      throw new Error('Private network IP addresses are blocked.');
    }
    return check.url;
  }
  const records = await dns.lookup(host, { all: true }).catch(() => []);
  if (records.length === 0) {
    throw new Error('Could not resolve that hostname.');
  }
  for (const rec of records) {
    if (isBlockedIp(rec.address)) {
      throw new Error('That hostname resolves to a private network address and is blocked.');
    }
  }
  return check.url;
}

async function checkRobotsAllowed(target: URL): Promise<boolean> {
  try {
    const robotsUrl = new URL('/robots.txt', target.origin);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const res = await fetch(robotsUrl.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers: { 'User-Agent': 'CaseleafAI-ResearchBot/1.0' },
    }).finally(() => clearTimeout(timer));

    if (!res.ok) return true;
    const text = (await res.text()).slice(0, 64 * 1024);
    const lines = text.split(/\r?\n/);
    let appliesToAll = false;
    const disallowed: string[] = [];

    for (const rawLine of lines) {
      const line = rawLine.replace(/#.*$/, '').trim();
      if (!line) continue;
      const [key, ...rest] = line.split(':');
      const val = rest.join(':').trim();
      if (/^user-agent$/i.test(key.trim())) {
        appliesToAll = val === '*' || /caseleaf/i.test(val);
      } else if (appliesToAll && /^disallow$/i.test(key.trim()) && val) {
        disallowed.push(val);
      }
    }
    return !disallowed.some((rule) => rule === '/' || target.pathname.startsWith(rule));
  } catch {
    return true;
  }
}

export async function safeFetchPublicText(rawUrl: string): Promise<{
  finalUrl: string;
  status: number;
  contentType: string;
  body: string;
}> {
  let currentUrl = await assertPublicUrl(rawUrl);
  const allowedByRobots = await checkRobotsAllowed(currentUrl);
  if (!allowedByRobots) {
    throw new Error('Access disallowed by the site robots.txt policy.');
  }

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    const res = await fetch(currentUrl.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        'User-Agent': 'CaseleafAI-ResearchBot/1.0',
        Accept: 'text/html,application/xhtml+xml,application/xml,text/plain;q=0.9',
      },
    }).finally(() => clearTimeout(timer));

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) throw new Error('Redirect without a destination header.');
      if (hop === MAX_REDIRECTS) throw new Error('Too many redirects.');
      const next = new URL(location, currentUrl);
      currentUrl = await assertPublicUrl(next.toString());
      continue;
    }

    const contentLength = Number(res.headers.get('content-length') ?? '0');
    if (contentLength > MAX_RESPONSE_BYTES) {
      throw new Error('Remote page exceeds the 2 MB import limit.');
    }
    const contentType = res.headers.get('content-type') ?? 'text/plain';
    const reader = res.body?.getReader();
    if (!reader) {
      return { finalUrl: currentUrl.toString(), status: res.status, contentType, body: '' };
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        reader.cancel().catch(() => undefined);
        throw new Error('Remote page exceeded the 2 MB import limit.');
      }
      chunks.push(value);
    }
    const merged = Buffer.concat(chunks).toString('utf8');
    return { finalUrl: currentUrl.toString(), status: res.status, contentType, body: merged };
  }

  throw new Error('Could not complete fetch.');
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_, num) => {
      const code = Number(num);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

export function extractHtmlReadableText(html: string, fallbackUrl: string): { title: string; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1].replace(/\s+/g, ' ').trim()) : fallbackUrl;

  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<(?:nav|footer|header|aside)[\s\S]*?<\/(?:nav|footer|header|aside)>/gi, ' ')
    .replace(/<\/(?:p|div|h1|h2|h3|h4|h5|h6|li|tr|section|article|blockquote|br)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  const text = decodeHtmlEntities(stripped)
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n\n')
    .slice(0, 120_000);

  return { title: title.slice(0, 200), text };
}

export function extractSitemapUrls(xml: string, limit = 10): string[] {
  const urls: string[] = [];
  const matches = xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi);
  for (const m of matches) {
    const candidate = decodeHtmlEntities(m[1].trim());
    const check = validatePublicUrlSyntax(candidate);
    if (check.ok) {
      urls.push(check.url.toString());
    }
    if (urls.length >= limit) break;
  }
  return Array.from(new Set(urls));
}

export interface DiffLine {
  type: 'same' | 'added' | 'removed';
  text: string;
}

export function computeSimpleLineDiff(oldText: string, newText: string): DiffLine[] {
  const oldLines = oldText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const newLines = newText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const oldSet = new Set(oldLines);
  const newSet = new Set(newLines);
  const diff: DiffLine[] = [];

  for (const line of oldLines) {
    if (!newSet.has(line)) {
      diff.push({ type: 'removed', text: line });
    }
  }
  for (const line of newLines) {
    if (!oldSet.has(line)) {
      diff.push({ type: 'added', text: line });
    } else {
      diff.push({ type: 'same', text: line });
    }
  }
  return diff.slice(0, 250);
}
