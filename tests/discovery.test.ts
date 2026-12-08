import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { jobLinks, resolveJob, robotsAllows } from '../src/add-url.js';
import { loadConfig } from '../src/config.js';
import { OWNER, withDb } from '../src/db.js';
import { profileSchema } from '../src/profile.js';
import { hardFilter, rankedQueue, scoreJobs, scoreSchema } from '../src/scoring.js';
import { canonical, identify, readBoards, saveJob, sources, webUrl, type NormalizedJob } from '../src/sources.js';

const directories: string[] = [];
const temp = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jobagent-discovery-'));
  directories.push(dir);
  return dir;
};
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await Promise.all(directories.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

const profile = profileSchema.parse({
  email: 'person@example.invalid', phone: '5551234', targetRoles: ['Backend Engineer'], seniority: 'senior',
  skills: ['TypeScript'], countries: ['US'], cities: [], workAuthorization: { US: true, GB: false },
  remoteOnly: true, relocation: false, sponsorshipNeeded: true, salaryFloor: 120_000, currency: 'USD',
  answers: { 'Private detail': 'do not send' }, excludedCompanies: ['NoCorp'], excludedIndustries: ['Gambling'],
  excludedCountries: ['GB'], excludedKeywords: ['commission only'], dailyCap: 15, fitThreshold: 75,
  approvalMode: 'important', neverAutoAnswer: ['legal'],
});

const gh = { id: 1, title: 'Senior Backend Engineer', company_name: 'Example', location: { name: 'Remote - US' }, content: '&amp;lt;p&amp;gt;TypeScript &amp;amp; SQLite&amp;lt;/p&amp;gt;' };
const lever = {
  id: 'uuid-1', text: 'Senior API Engineer', country: 'US', workplaceType: 'remote',
  categories: { allLocations: ['Remote - US'] }, hostedUrl: 'https://jobs.lever.co/example/uuid-1',
  applyUrl: 'https://jobs.lever.co/example/uuid-1/apply', descriptionPlain: 'REST and TypeScript.',
  lists: [{ text: 'Requirements', content: '<li>SQL</li>' }],
  salaryRange: { interval: 'per-year', currency: 'USD', min: 120_000, max: 200_000 },
};
const assessment = {
  fit_score: 91, matched_skills: ['TypeScript'], missing_skills: ['SQLite'], red_flags: [],
  seniority_match: 'match', rationale: 'TypeScript matches the backend role.',
};
const greenhouse = { type: 'greenhouse' as const, token: 'example', company: 'Example' };

test('normalizes public ATS feeds, strips trackers, and resolves a pasted ATS link', async () => {
  const fetch = vi.fn(async (input: string) => {
    if (input.includes('/jobs/1?')) return Response.json(gh);
    return Response.json(input.includes('greenhouse') ? { jobs: [gh] } : [lever]);
  });
  vi.stubGlobal('fetch', fetch);
  const [a] = await sources.greenhouse.list(greenhouse);
  const [b] = await sources.lever.list({ ...greenhouse, type: 'lever' });
  expect(a).toMatchObject({ externalId: '1', remote: true, description: 'TypeScript & SQLite' });
  expect(b).toMatchObject({ atsType: 'lever', remote: true, salaryMax: 200_000, description: expect.stringContaining('SQL') });
  expect(identify(new URL('https://jobs.eu.lever.co/example/uuid-1/apply'))).toMatchObject({ type: 'lever-eu', id: 'uuid-1' });
  expect(canonical(new URL('https://company.example/job?utm_medium=email&job=1#section'))).toBe('https://company.example/job?job=1');
  expect(() => webUrl('https://company.example/job?api_key=test-only')).toThrow('without credentials');
  const job = await resolveJob('https://www.linkedin.com/jobs/view/1?apply=https%3A%2F%2Fboards.greenhouse.io%2Fexample%2Fjobs%2F1', () => undefined);
  expect(job).toEqual(a);
  expect((await resolveJob('https://www.naukri.com/job-listings/test', () => undefined)).status).toBe('manual');
  expect(fetch).toHaveBeenCalledTimes(3);
});

test('does not follow blocked paths or pick among ambiguous ATS links', () => {
  const robots = 'User-agent: *\nDisallow: /jobs/*\nAllow: /jobs/public$\n';
  expect(robotsAllows(robots, '/jobs/private')).toBe(false);
  expect(robotsAllows(robots, '/jobs/public')).toBe(true);
  expect(robotsAllows(robots, '/jobs/public?foo=1')).toBe(false);
  const page = new URL('https://example.invalid/engineering');
  const metadata = '<script type="application/ld+json">{"@type":"JobPosting","title":"Engineer","hiringOrganization":{"name":"Example"}}</script>';
  const link = '<a href="https://jobs.lever.co/example/uuid-1/apply">Apply</a>';
  expect(jobLinks(metadata + link, page)).toMatchObject({ metadata: { title: 'Engineer', company: 'Example' }, url: expect.any(URL) });
  expect(jobLinks(metadata + link + link.replace('uuid-1', 'uuid-2'), page).url).toBeUndefined();
});

test('applies deterministic exclusions, salary, visa, location and seniority checks', async () => {
  const dir = await temp();
  await withDb(dir, async db => {
    await db.user.create({ data: { id: OWNER, name: 'Example' } });
    const { job } = await saveJob(db, {
      source: 'lever', title: 'Senior Backend Engineer', location: 'Remote - US', remote: true,
      url: lever.hostedUrl, company: 'Example', description: 'TypeScript.', status: 'discovered',
    });
    expect(hardFilter(job, profile)).toBeUndefined();
    expect(hardFilter({ ...job, company: 'NOcorp' }, profile)).toBe('Excluded company');
    expect(hardFilter({ ...job, description: 'Industry: Online Gambling' }, profile)).toBe('Excluded industry');
    expect(hardFilter({ ...job, description: 'Commission only role' }, profile)).toBe('Excluded keyword');
    expect(hardFilter({ ...job, remote: false }, profile)).toBe('Remote work not confirmed');
    expect(hardFilter({ ...job, location: 'Remote - United Kingdom' }, profile)).toBe('Excluded country');
    expect(hardFilter({ ...job, location: 'Remote - France' }, profile)).toBe('Outside target countries');
    expect(hardFilter({ ...job, location: 'US-Remote' }, { ...profile, countries: ['IN'] })).toBe('Outside target countries');
    expect(hardFilter({ ...job, location: 'Remote in the US' }, { ...profile, countries: ['IN'] })).toBe('Outside target countries');
    expect(hardFilter({ ...job, location: 'San Francisco, CA' }, profile)).toBeUndefined();
    expect(hardFilter({ ...job, location: 'Remote - Worldwide', description: 'We do not provide sponsorship.' }, profile)).toBe('Sponsorship unavailable');
    expect(hardFilter({ ...job, title: 'Junior Backend Engineer' }, profile)).toBe('Different seniority');
    expect(hardFilter({ ...job, currency: 'USD', salaryMax: 110_000, details: { salaryInterval: 'per-year' } }, profile)).toBe('Annual salary range below floor');
    expect(hardFilter({ ...job, currency: 'USD', salaryMax: 90, details: { salaryInterval: 'hourly' } }, profile)).toBeUndefined();
  });
});

test('dedupes discovery, validates real SDK tool requests, and ranks eligible scores', async () => {
  const dir = await temp();
  const config = await loadConfig({}, dir);
  const calls: Array<{ body: string; version: string | null }> = [];
  vi.stubEnv('ANTHROPIC_API_KEY', 'test-only');
  vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo, options?: RequestInit) => {
    const body = String(options?.body);
    calls.push({ body, version: new Headers(options?.headers).get('anthropic-version') });
    const fit = body.includes('Senior Backend Engineer') ? 91 : body.includes('Below Threshold') ? 60 : 79;
    return Response.json({
      id: 'msg_fixture', model: 'claude-haiku-4-5-20251001', type: 'message', role: 'assistant', stop_reason: 'tool_use',
      content: [{ type: 'tool_use', name: 'record_score', id: 'tool_fixture', input: { ...assessment, fit_score: fit } }],
      usage: { input_tokens: 100, output_tokens: 30 },
    });
  }));
  const A: NormalizedJob = {
    source: 'greenhouse', title: 'Senior Backend Engineer', company: 'Example',
    url: 'https://job-boards.greenhouse.io/example/jobs/1', description: 'TypeScript.', status: 'discovered', remote: true, location: 'Remote - US',
  };
  await withDb(config.dataDir, async db => {
    await db.user.create({ data: { id: OWNER, name: 'Example', profile: { create: { json: profile } } } });
    expect((await saveJob(db, A)).saved).toBe(true);
    expect((await saveJob(db, { ...A, url: `${A.url}?utm_medium=email` })).saved).toBe(false);
    expect((await saveJob(db, { ...A, company: 'example', url: lever.hostedUrl })).saved).toBe(false);
    await saveJob(db, { ...A, title: 'Senior API Engineer', url: lever.hostedUrl });
    await saveJob(db, { ...A, title: 'Below Threshold', url: `${A.url}1` });
    await saveJob(db, { ...A, title: 'Should not ask Claude', company: 'NoCorp', url: `${A.url}2` });
    expect(await scoreJobs(db, config, 1)).toMatchObject({ scored: 1 });
    expect(await scoreJobs(db, config)).toMatchObject({ scored: 2 });
    expect((await rankedQueue(db)).map(entry => [entry.job.title, entry.fitScore, entry.rationale])).toEqual([
      ['Senior Backend Engineer', 91, assessment.rationale], ['Senior API Engineer', 79, assessment.rationale],
    ]);
    expect(await db.apiUsage.count()).toBe(3);
    expect(await db.job.count({ where: { status: 'filtered_out' } })).toBe(1);
    expect(await scoreJobs(db, config)).toMatchObject({ scored: 0 });
    expect(calls).toHaveLength(3);
    expect(calls[0].body).toContain('"temperature":0');
    expect(calls[0].version).toBe('2023-06-01');
    const requestPayload = JSON.parse(calls[0].body);
    const schemaJson = JSON.stringify(requestPayload.tools[0].input_schema);
    expect(requestPayload.tools[0].strict).toBe(true);
    expect(schemaJson).not.toMatch(/"(?:minimum|maximum|minLength|maxLength|maxItems|\$schema)"/);
    expect(calls.map(c => c.body).join()).not.toMatch(/person@example|5551234|do not send|Should not ask Claude/);
  });
});

test('surfaces Anthropic API error details on HTTP 400', async () => {
  const dir = await temp();
  const config = await loadConfig({}, dir);
  vi.stubEnv('ANTHROPIC_API_KEY', 'test-only');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(
    JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low.' } }),
    { status: 400, headers: { 'content-type': 'application/json' } },
  )));
  await withDb(config.dataDir, async db => {
    await db.user.create({ data: { id: OWNER, name: 'Example', profile: { create: { json: profile } } } });
    await saveJob(db, {
      source: 'greenhouse', title: 'Senior Backend Engineer', company: 'Example',
      url: 'https://job-boards.greenhouse.io/example/jobs/1', description: 'TypeScript.', status: 'discovered', remote: true, location: 'Remote - US',
    });
    await expect(scoreJobs(db, config, 1)).rejects.toThrow('HTTP 400): Your credit balance is too low.');
  });
});

test('invalid model scores and malformed boards are rejected', async () => {
  expect(scoreSchema.safeParse({ ...assessment, fit_score: 101 }).success).toBe(false);
  expect(scoreSchema.safeParse({ ...assessment, action: 'apply' }).success).toBe(false);
  const dir = await temp();
  const file = join(dir, 'companies.yml');
  await writeFile(file, 'greenhouse:\n  sample-company: Example Co # optional notes\n');
  expect(await readBoards(file)).toEqual([{ type: 'greenhouse', token: 'sample-company', company: 'Example Co' }]);
  await writeFile(file, 'greenhouse:\n sample-company: Example Co\n');
  await expect(readBoards(file)).rejects.toThrow('line 2');
});
