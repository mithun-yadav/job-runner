import { lookup } from 'node:dns';
import { request } from 'node:https';
import { isIP } from 'node:net';
import { canonical, decodeHtml, identify, plainText, sources, webUrl, type NormalizedJob } from './sources.js';

const agent = 'JobAgent';
const manualDomains = /(?:^|\.)(?:linkedin|glassdoor|indeed|naukri|simplyhired|ziprecruiter|monster)\./i;
const directAts = /^(?:jobs\.ashbyhq\.com|apply\.workable\.com)$/i;

function publicAddress(ip: string): boolean {
  const [a, b, c] = ip.split('.').map(Number);
  return a > 0 && a < 224 && a !== 10 && a !== 127
    && !(a === 169 && b === 254) && !(a === 172 && b >= 16 && b <= 31)
    && !(a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99)))
    && !(a === 100 && b >= 64 && b <= 127) && !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100)))
    && !(a === 203 && b === 0 && c === 113);
}

type Page = { status: number; body: string; location?: string };

function permittedHost(url: URL) {
  return url.protocol === 'https:' && (!url.port || url.port === '443') && !isIP(url.hostname.replace(/^\[|\]$/g, ''))
    && url.hostname.includes('.') && !manualDomains.test(url.hostname);
}

function fetchPage(url: URL): Promise<Page> {
  if (!permittedHost(url)) return Promise.reject(new Error('Unsupported public page host.'));
  return new Promise((resolve, reject) => {
    const req = request(url, {
      agent: false, family: 4, signal: AbortSignal.timeout(8_000),
      headers: { 'User-Agent': agent, Accept: 'text/html, text/plain' },
      lookup(host, _options, done) {
        lookup(host, { family: 4 }, (error, ip) => {
          if (error) done(error, '', 4);
          else if (!publicAddress(ip)) done(new Error('Private address.'), '', 4);
          else done(null, ip, 4);
        });
      },
    }, response => {
      const status = response.statusCode ?? 0;
      const location = response.headers.location;
      if (status !== 200) {
        response.destroy();
        resolve({ status, location, body: '' });
        return;
      }
      let size = 0;
      const chunks: Buffer[] = [];
      response.on('error', reject);
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > 2_000_000) {
          req.destroy(new Error('Public page exceeds size limit.'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => resolve({ status, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

export function robotsAllows(body: string, path: string): boolean {
  const groups: Array<{ agents: string[]; rules: Array<[boolean, string]> }> = [];
  let group: typeof groups[number] | undefined;
  let foundRule = false;
  for (const line of body.split(/\r?\n/)) {
    const match = line.split('#', 1)[0].match(/^\s*(user-agent|allow|disallow)\s*:\s*(.*?)\s*$/i);
    if (!match) continue;
    const name = match[1].toLowerCase();
    if (name === 'user-agent') {
      if (!group || foundRule) {
        group = { agents: [], rules: [] };
        groups.push(group);
        foundRule = false;
      }
      group.agents.push(match[2].toLowerCase());
    } else if (group) {
      foundRule = true;
      if (match[2]) group.rules.push([name === 'allow', match[2]]);
    }
  }
  const exact = groups.filter(g => g.agents.includes(agent.toLowerCase()));
  const selected = exact.length ? exact : groups.filter(g => g.agents.includes('*'));
  let decision = true;
  let longest = -1;
  for (const [allow, pattern] of selected.flatMap(g => g.rules)) {
    const terminal = pattern.endsWith('$');
    const literal = terminal ? pattern.slice(0, -1) : pattern;
    const parts = literal.split('*');
    if (!path.startsWith(parts[0])) continue;
    let offset = parts[0].length;
    let matches = true;
    for (const [index, part] of parts.slice(1).entries()) {
      const last = index === parts.length - 2;
      const found = terminal && last ? path.endsWith(part) ? path.length - part.length : -1 : path.indexOf(part, offset);
      if (found < offset) { matches = false; break; }
      offset = found + part.length;
    }
    if (!matches || (terminal && offset !== path.length)) continue;
    const length = literal.replaceAll('*', '').length;
    if (length > longest || (length === longest && allow)) {
      longest = length;
      decision = allow;
    }
  }
  return decision;
}

function candidate(value: string, base: URL) {
  try {
    return webUrl(new URL(decodeHtml(value), base).href);
  } catch {
    return undefined;
  }
}

function applyCandidate(url?: URL): url is URL {
  return !!url && (identify(url) !== undefined || directAts.test(url.hostname));
}

type Metadata = { title?: string; company?: string; description?: string; location?: string };

export function jobLinks(html: string, base: URL) {
  const matchPosting = (input: unknown): Metadata | undefined => {
    if (Array.isArray(input)) {
      for (const item of input) {
        const match = matchPosting(item);
        if (match) return match;
      }
    } else if (typeof input === 'object' && input !== null) {
      const node = input as Record<string, unknown>;
      if (node['@type'] === 'JobPosting' || (Array.isArray(node['@type']) && node['@type'].includes('JobPosting'))) {
        const org = node.hiringOrganization as { name?: unknown } | null;
        const loc = (Array.isArray(node.jobLocation) ? node.jobLocation[0] : node.jobLocation) as { address?: Record<string, unknown> } | null;
        const address = loc?.address;
        const asText = (value: unknown) => typeof value === 'string' ? plainText(value).slice(0, 30_000) : undefined;
        return {
          title: asText(node.title), company: asText(org?.name), description: asText(node.description),
          location: [address?.addressLocality, address?.addressRegion, address?.addressCountry].map(asText).filter(Boolean).join(', '),
        };
      }
      return matchPosting(node['@graph']);
    }
  };
  let metadata: Metadata | undefined;
  for (const [, content] of html.matchAll(/<script\b[^>]*\btype\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    try { metadata = matchPosting(JSON.parse(content)); } catch { /* Ignore invalid site metadata. */ }
    if (metadata) break;
  }
  const links = new Map<string, URL>();
  const page = html.replace(/<!--[^]*?-->|<(script|style)\b[^>]*>[^]*?<\/\1\s*>/gi, '');
  for (const [, double, single, bare] of page.matchAll(/<(?:a|iframe)\b[^>]*?\s(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    const url = candidate(double ?? single ?? bare, base);
    if (applyCandidate(url)) {
      const job = identify(url);
      links.set(job ? `${job.type}:${job.token}:${job.id}` : canonical(url), url);
    }
  }
  return { metadata, url: links.size === 1 ? [...links.values()][0] : undefined };
}

export async function resolveJob(input: string, companyFor: (type: string, token: string) => string | undefined) {
  const original = webUrl(input);
  let page = original;
  let metadata: Metadata | undefined;
  let apply = applyCandidate(page) ? page : undefined;

  const embedded = [...page.searchParams.values()].map(value => candidate(value, page)).filter(applyCandidate);
  if (!apply && embedded.length === 1) apply = embedded[0];
  const rules = new Map<string, string>();
  if (!apply) {
    try {
      for (let hop = 0; hop < 4; hop++) {
        if (!permittedHost(page)) break;
        if (!rules.has(page.origin)) {
          const response = await fetchPage(new URL('/robots.txt', page));
          if (![200, 404, 410].includes(response.status)) break;
          rules.set(page.origin, response.body);
        }
        if (!robotsAllows(rules.get(page.origin) ?? '', page.pathname + page.search)) break;
        const response = await fetchPage(page);
        if (response.status >= 300 && response.status < 400 && response.location) {
          const redirected = candidate(response.location, page);
          if (!redirected) break;
          page = redirected;
          if (applyCandidate(page)) { apply = page; break; }
        } else {
          if (response.status === 200) {
            const found = jobLinks(response.body, page);
            apply = found.url;
            metadata = found.metadata;
          }
          break;
        }
      }
    } catch {
      // If the public page cannot be read, preserve the original for manual review.
    }
  }

  const posting = apply && identify(apply);
  if (posting) {
    try {
      const company = companyFor(posting.type, posting.token) || metadata?.company || posting.token;
      return await sources[posting.type].get({ ...posting, company }, posting.id);
    } catch {
      // The posting may have expired or the API may be temporarily unavailable.
    }
  }
  const job: NormalizedJob = {
    source: 'manual', url: canonical(original), applyUrl: apply && canonical(apply),
    company: metadata?.company ?? (posting ? companyFor(posting.type, posting.token) ?? posting.token : original.hostname),
    title: metadata?.title ?? '', location: metadata?.location ?? '', description: metadata?.description ?? '', status: 'manual',
  };
  return job;
}
