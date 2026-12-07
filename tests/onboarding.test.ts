import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { afterEach, expect, test } from 'vitest';
import { OWNER, withDb } from '../src/db.js';
import { loadConfig } from '../src/config.js';
import { onboard, readProfile } from '../src/profile.js';

const dirs: string[] = [];
const temp = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jobagent-'));
  dirs.push(dir);
  return dir;
};

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

async function run(dir: string, edit: boolean, lines: string[]) {
  let stdout = '';
  const config = await loadConfig({}, dir);
  await withDb(config.dataDir, db => onboard(db, config, edit, {
    input: Readable.from([`${lines.join('\n')}\n`]),
    output: new Writable({ write(chunk, _encoding, done) { stdout += chunk; done(); } }),
  }));
  return stdout;
}

test('init persists a local profile and edit preserves defaults and resume variants', async () => {
  const dir = await temp();
  const resume = join(dir, 'base.txt');
  await writeFile(resume, 'TypeScript engineer');
  const result = await run(dir, false, [
    'Ada Example', 'Backend Engineer', 'Senior', 'TypeScript, SQLite', 'in,us', 'Kolkata',
    'yes', 'in=yes,us=no', 'yes', 'no', '1000000', '30 days', '', '', 'inr', '', '', '', '',
    'ada@example.com', resume, '{"Why this work?":"I like databases."}', '', '', '', '',
    '101', '', '', '', 'immigration',
  ]);
  expect(result).toContain('<=100');
  const data = join(dir, 'data');
  await withDb(data, async db => {
    expect(await readProfile(db)).toMatchObject({
      workAuthorization: { IN: true, US: false }, salaryFloor: 1_000_000, currency: 'INR',
      dailyCap: 15, fitThreshold: 75, neverAutoAnswer: expect.arrayContaining(['legal', 'immigration']),
    });
    expect(await db.resume.findMany()).toMatchObject([{ userId: OWNER, sourcePath: resume }]);
  });
  if (process.platform !== 'win32') expect((await stat(join(data, 'jobagent.sqlite'))).mode & 0o777).toBe(0o600);

  const edit = Array<string>(30).fill('');
  edit[2] = '-';
  edit[19] = 'updated@example.com';
  await run(dir, true, edit);
  await withDb(data, async db => {
    const p = await readProfile(db);
    expect(p.email).toBe('updated@example.com');
    expect(p.seniority).toBeUndefined();
    expect(await db.resume.count()).toBe(1);
  });
  await expect(run(dir, false, [])).rejects.toThrow('Profile already exists');
});

test('aborting onboarding leaves no partial owner or profile', async () => {
  const dir = await temp();
  await expect(run(dir, false, ['Ada Example', 'Engineer'])).rejects.toThrow('No changes saved');
  await withDb(join(dir, 'data'), async db => expect(await db.user.count()).toBe(0));
});

test('config paths are portable and the hard cap cannot be configured away', async () => {
  const dir = await temp();
  const configFile = join(dir, 'custom.json');
  await writeFile(configFile, '{"dataDir":"storage","dailyCap":100}');
  expect(await loadConfig({ JOBAGENT_CONFIG: configFile }, '/tmp')).toMatchObject({
    dataDir: join(dir, 'storage'), dailyCap: 100, fitThreshold: 75,
  });
  await writeFile(configFile, '{"dailyCap":101}');
  await expect(loadConfig({ JOBAGENT_CONFIG: configFile })).rejects.toThrow('dailyCap');
});
