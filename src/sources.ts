import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Job, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { UserError } from './config.js';
import { OWNER } from './db.js';

const token = /^[a-z\d][a-z\d_-]*$/i;
const greenhouseHost = /^(?:(?:job-)?boards|boards-api)\.greenhouse\.io$/;
const leverHost = /^(?:jobs|api)(\.eu)?\.lever\.co$/;
const key = (s: string) => s.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ');
const tracking = /^(utm_.+|gh_src|lever-source|fbclid|gclid|trk|trackingId|refId)$/i;
export const ats = z.enum(['greenhouse', 'lever', 'lever-eu']);
type Ats = z.infer<typeof ats>;
type Board = { type: Ats; token: string; company: string };

export const jobDetails = z.object({
  country: z.string().regex(/^[A-Z]{2}$/).optional(),
  industry: z.string().optional(),
  salaryInterval: z.string().optional(),
  filterReason: z.string().optional(),
});
export type JobDetails = z.infer<typeof jobDetails>;
export type NormalizedJob = Pick<Job, 'source' | 'url' | 'company' | 'title' | 'location' | 'description' | 'status'>
  & Partial<Pick<Job, 'externalId' | 'applyUrl' | 'remote' | 'salaryMin' | 'salaryMax' | 'currency' | 'atsType'>>
  & { details?: JobDetails };

export type Source = {
  list(board: Board): Promise<NormalizedJob[]>;
  get(board: Board, id: string): Promise<NormalizedJob>;
};

export function webUrl(text: string): URL {
  try {
    const url = new URL(text);
    const secret = /^(?:access_token|auth_token|id_token|refresh_token|api[_-]?key|client_secret|x-amz-signature)$/i;
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || [...url.searchParams.keys()].some(key => secret.test(key))) throw new Error();
    return url;
  } catch {
    throw new UserError('Enter a public HTTP or HTTPS job URL without credentials.');
  }
}

export function canonical(url: URL): string {
  const normalized = new URL(url);
  normalized.hash = '';
  for (const parameter of [...normalized.searchParams.keys()]) {
    if (tracking.test(parameter)) normalized.searchParams.delete(parameter);
  }
  normalized.searchParams.sort();
  normalized.pathname = normalized.pathname.replace(/\/+$/, '') || '/';
  return normalized.href;
}

export function identify(url: URL): { type: Ats; token: string; id: string } | undefined {
  const path = url.pathname.split('/').filter(Boolean);
  if (greenhouseHost.test(url.hostname)) {
    const g = path[0] === 'v1' && path[1] === 'boards' ? path.slice(2) : path;
    const board = g[0] === 'embed' ? url.searchParams.get('for') : g[0];
    const id = g[0] === 'embed' ? url.searchParams.get('token') : g[1] === 'jobs' ? g[2] : undefined;
    if (board && token.test(board) && id && /^\d+$/.test(id)) return { type: 'greenhouse', token: board.toLowerCase(), id };
  }
  const host = url.hostname.match(leverHost);
  if (host) {
    const p = path[0] === 'v0' && path[1] === 'postings' ? path.slice(2) : path;
    if (token.test(p[0] ?? '') && /^[a-z\d-]+$/i.test(p[1] ?? '')) {
      return { type: host[1] ? 'lever-eu' : 'lever', token: p[0].toLowerCase(), id: p[1] };
    }
  }
}

export async function readBoards(path: string): Promise<Board[]> {
  let input: string;
  try {
    input = await readFile(path, 'utf8');
  } catch {
    throw new UserError(`Could not read ${path}. Add your ATS boards to companies.yml.`);
  }
  const boards: Board[] = [];
  let type: Ats | undefined;
  // shortcut: companies.yml is a two-level mapping, use a YAML parser if richer YAML is needed.
  for (const [index, line] of input.split(/\r?\n/).entries()) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const section = ats.safeParse(line.match(/^([a-z-]+):\s*(?:#.*)?$/)?.[1]);
    if (section.success) {
      type = section.data;
      continue;
    }
    const row = line.match(/^ {2}([\w-]+): +([^#]+?)(?: +#.*)?\s*$/);
    if (!type || !row || !token.test(row[1]) || !row[2].trim()) {
      throw new UserError(`Invalid companies.yml at line ${index + 1}. Use two-space indents and a board-token: Company name pair.`);
    }
    const board = { type, token: row[1].toLowerCase(), company: row[2].trim() };
    if (boards.some(b => b.type === board.type && b.token === board.token)) {
      throw new UserError(`Duplicate board in companies.yml at line ${index + 1}.`);
    }
    boards.push(board);
  }
  return boards;
}

export function decodeHtml(s: string) {
  return s.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (full, entity: string) => {
    if (entity.startsWith('#')) {
      const point = /^#x/i.test(entity) ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
      return point > 0 && point <= 0x10FFFF ? String.fromCodePoint(point) : '';
    }
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
    return named[entity.toLowerCase()] ?? full;
  });
}

export function plainText(s: string) {
  return decodeHtml(decodeHtml(decodeHtml(s))
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(?:br\b[^>]*|\/(?:p|li|h[1-6]|div))>/gi, '\n')
    .replace(/<\/?[a-z][^>]*>/gi, ' '))
    .replace(/[^\S\n]+/g, ' ').replace(/ *\n+ */g, '\n').trim();
}

const locationRemote = (location: string) => /\b(?:hybrid|on[ -]?site|in[ -]office)\b/i.test(location) ? false
  : /\b(?:remote|worldwide|work from home|distributed)\b/i.test(location) ? true : undefined;
const text = z.string().nullish();
const nonempty = z.string().trim().min(1);
const greenhouseJob = z.object({
  id: z.number().int().nonnegative(), title: nonempty, content: text, company_name: text,
  location: z.object({ name: text }).nullish(), absolute_url: text,
});
const leverJob = z.object({
  id: nonempty, text: nonempty, country: text, workplaceType: text, hostedUrl: nonempty, applyUrl: nonempty,
  descriptionPlain: text, descriptionBodyPlain: text, openingPlain: text, additionalPlain: text,
  lists: z.array(z.object({ text: text, content: text })).nullish(),
  categories: z.object({ location: text, allLocations: z.array(z.string()).nullish() }).nullish(),
  salaryRange: z.object({ currency: z.string().regex(/^[a-z]{3}$/i), interval: z.string(), min: z.number(), max: z.number() }).nullish().catch(null),
});

async function json<T>(url: string, schema: z.ZodType<T>) {
  const response = await fetch(url, {
    headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new UserError(`ATS API returned HTTP ${response.status}.`);
  const result = schema.safeParse(await response.json());
  if (!result.success) throw new UserError('ATS API returned an unexpected response.');
  return result.data;
}

function normalizeGreenhouse(board: Board, posting: z.infer<typeof greenhouseJob>): NormalizedJob {
  const url = `https://job-boards.greenhouse.io/${board.token}/jobs/${posting.id}`;
  const location = posting.location?.name?.trim() ?? '';
  return {
    source: 'greenhouse', atsType: 'greenhouse', externalId: String(posting.id), url, applyUrl: url,
    company: posting.company_name?.trim() || board.company, title: posting.title, location,
    remote: locationRemote(location), description: plainText(posting.content ?? ''), status: 'discovered',
  };
}

function normalizeLever(board: Board, posting: z.infer<typeof leverJob>): NormalizedJob {
  const url = webUrl(posting.hostedUrl);
  const applyUrl = webUrl(posting.applyUrl);
  if (identify(url)?.id !== posting.id || identify(applyUrl)?.id !== posting.id) {
    throw new UserError('Lever returned a URL that does not match its posting.');
  }
  const location = posting.categories?.allLocations?.filter(Boolean).join('; ') || posting.categories?.location || '';
  const remote = posting.workplaceType === 'remote' ? true
    : ['on-site', 'hybrid'].includes(posting.workplaceType ?? '') ? false : locationRemote(location);
  const country = posting.country && /^[a-z]{2}$/i.test(posting.country) ? posting.country.toUpperCase() : undefined;
  const salary = posting.salaryRange;
  return {
    source: 'lever', atsType: 'lever', externalId: posting.id, url: canonical(url), applyUrl: canonical(applyUrl),
    company: board.company, title: posting.text, location, remote, salaryMin: salary?.min, salaryMax: salary?.max,
    currency: salary?.currency.toUpperCase(), details: { country, salaryInterval: salary?.interval },
    description: [
      posting.descriptionPlain || [posting.openingPlain, posting.descriptionBodyPlain].filter(Boolean).join('\n'),
      ...((posting.lists ?? []).map(item => [item.text, plainText(item.content ?? '')].filter(Boolean).join('\n'))),
      posting.additionalPlain,
    ].filter(Boolean).join('\n\n'), status: 'discovered',
  };
}

const greenhouseEndpoint = (board: Board) => `https://boards-api.greenhouse.io/v1/boards/${board.token}/jobs`;
const leverEndpoint = (board: Board) => `https://api${board.type === 'lever-eu' ? '.eu' : ''}.lever.co/v0/postings/${board.token}`;
const greenhouse: Source = {
  async list(board) {
    const result = await json(`${greenhouseEndpoint(board)}?content=true`, z.object({ jobs: z.array(greenhouseJob) }));
    return result.jobs.map(job => normalizeGreenhouse(board, job));
  },
  async get(board, id) {
    const result = await json(`${greenhouseEndpoint(board)}/${id}?pay_transparency=true`, greenhouseJob.extend({
      pay_input_ranges: z.array(z.object({ min_cents: z.number(), max_cents: z.number(), currency_type: z.string() })).nullish().catch(null),
    }));
    const job = normalizeGreenhouse(board, result);
    const salary = result.pay_input_ranges?.length === 1 ? result.pay_input_ranges[0] : undefined;
    if (salary && /^[A-Z]{3}$/.test(salary.currency_type)) {
      Object.assign(job, { salaryMin: salary.min_cents / 100, salaryMax: salary.max_cents / 100, currency: salary.currency_type });
    }
    return job;
  },
};
const lever: Source = {
  async list(board) {
    return (await json(`${leverEndpoint(board)}?mode=json`, z.array(leverJob))).map(job => normalizeLever(board, job));
  },
  async get(board, id) {
    return normalizeLever(board, await json(`${leverEndpoint(board)}/${id}`, leverJob));
  },
};
export const sources: Record<Ats, Source> = { greenhouse, lever, 'lever-eu': lever };

export function dedupeHash(job: Pick<NormalizedJob, 'company' | 'title' | 'location'>) {
  const parts = [job.company, job.title, job.location].map(key);
  return parts[0] && parts[1] ? createHash('sha256').update(JSON.stringify(parts)).digest('hex') : null;
}

export async function saveJob(db: PrismaClient, job: NormalizedJob) {
  const url = canonical(webUrl(job.url));
  const hash = dedupeHash(job);
  const data = {
    ...job, url, dedupeHash: hash,
    details: job.details && Object.fromEntries(Object.entries(job.details).filter(([, value]) => value !== undefined)),
  };
  return db.$transaction(async tx => {
    const existing = await tx.job.findFirst({
      where: { userId: OWNER, OR: [{ url }, ...(hash ? [{ dedupeHash: hash }] : [])] },
      orderBy: { url: 'asc' },
    });
    if (!existing) {
      return { job: await tx.job.create({ data: { ...data, userId: OWNER } }), saved: true };
    }
    if (existing.status === 'manual' && job.status === 'discovered') {
      return { job: await tx.job.update({ where: { id: existing.id }, data }), saved: true };
    }
    return { job: existing, saved: false };
  });
}
