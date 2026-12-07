#!/usr/bin/env node
import type { PrismaClient } from '@prisma/client';
import { Command, InvalidArgumentError } from 'commander';
import { resolveJob } from './add-url.js';
import { loadConfig, logger, UserError, type Config } from './config.js';
import { OWNER, withDb } from './db.js';
import { onboard } from './profile.js';
import { rankedQueue, scoreJobs } from './scoring.js';
import { readBoards, saveJob, sources } from './sources.js';

const cli = new Command('jobagent').description('Curate local job applications.').showHelpAfterError();

async function saveProfile(edit: boolean) {
  const config = await loadConfig();
  await withDb(config.dataDir, db => onboard(db, config, edit));
  logger(config).info(edit ? 'Profile updated.' : 'Profile saved.');
}

cli.command('init').description('Create your local profile').action(() => saveProfile(false));
cli.command('profile').description('Manage your local profile')
  .command('edit').description('Edit your local profile').action(() => saveProfile(true));

async function withOwner<T>(action: (db: PrismaClient, config: Config) => Promise<T>) {
  const config = await loadConfig();
  return withDb(config.dataDir, async db => {
    if (!(await db.user.findUnique({ where: { id: OWNER }, select: { id: true } }))) {
      throw new UserError('Run jobagent init first.');
    }
    return action(db, config);
  });
}

const oneLine = (text: string) => text.replace(/\p{C}/gu, ' ').replace(/\s+/g, ' ').trim();

cli.command('discover').description('Import postings from public ATS boards').action(() => withOwner(async (db, config) => {
  const boards = await readBoards(config.companiesFile);
  if (!boards.length) throw new UserError('Add at least one board to companies.yml.');
  let imported = 0;
  let duplicates = 0;
  let failed = 0;
  const log = logger(config);
  for (const board of boards) {
    let jobs;
    try {
      jobs = await sources[board.type].list(board);
    } catch (error) {
      failed++;
      log.warn({ type: board.type, board: board.token }, error instanceof UserError ? error.message : 'Could not read ATS board.');
      continue;
    }
    for (const job of jobs) {
      const { saved } = await saveJob(db, job);
      if (saved) imported++;
      else duplicates++;
    }
  }
  process.stdout.write(`Imported ${imported} jobs. Skipped ${duplicates} duplicates. ${failed} of ${boards.length} boards failed.\n`);
  if (failed === boards.length) throw new UserError('No ATS boards could be read. Check the board tokens and your connection.');
}));

cli.command('add-url <url>').description('Import a public job URL or save it for manual review').action((url: string) => withOwner(async (db, config) => {
  const boards = await readBoards(config.companiesFile).catch(() => []);
  const resolved = await resolveJob(url, (type, token) => boards.find(board => board.type === type && board.token === token)?.company);
  const { job, saved } = await saveJob(db, resolved);
  const message = job.status === 'manual' ? 'Manual review required' : saved ? 'Added' : 'Already saved';
  process.stdout.write(`${message}: ${oneLine(job.title || job.url)} [${job.id}]\n  ${job.applyUrl ?? job.url}\n`);
}));

cli.command('score').description('Filter and score unscored jobs with Claude Haiku')
  .option('--limit <n>', 'limit the number of new model scores this run', (input: string) => {
    const value = Number(input);
    if (!/^\d+$/.test(input) || !Number.isSafeInteger(value) || value < 1) {
      throw new InvalidArgumentError('Use a positive integer.');
    }
    return value;
  })
  .action(({ limit }: { limit?: number }) => withOwner(async (db, config) => {
    const result = await scoreJobs(db, config, limit);
    process.stdout.write(`Scored ${result.scored} jobs. Queued ${result.queued}. Filtered out ${result.filtered}.\n`);
  }));

cli.command('queue').description('Show eligible jobs by descending fit score').action(() => withOwner(async db => {
  const entries = await rankedQueue(db);
  if (!entries.length) process.stdout.write('No jobs meet your current fit threshold.\n');
  for (const { job, fitScore, rationale } of entries) {
    const location = job.location ? ` · ${oneLine(job.location)}` : '';
    process.stdout.write(`${fitScore}/100  ${oneLine(job.title)} · ${oneLine(job.company)}${location}\n  ${oneLine(rationale)}\n  ${job.applyUrl ?? job.url}\n`);
  }
}));

try {
  await cli.parseAsync();
} catch (error) {
  const message = error instanceof UserError ? error.message : 'Unexpected error. Check the configuration and local database permissions.';
  process.stderr.write(`jobagent: ${message}\n`);
  process.exitCode = 1;
}
