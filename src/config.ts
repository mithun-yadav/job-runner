import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import pino from 'pino';
import { z } from 'zod';

export const dailyCap = z.number().int().min(1).max(100);
export const fitThreshold = z.number().int().min(0).max(100);

const schema = z.strictObject({
  dataDir: z.string().min(1).default('data'),
  dailyCap: dailyCap.default(15),
  fitThreshold: fitThreshold.default(75),
  logLevel: z.enum(['silent', 'error', 'warn', 'info', 'debug']).default('info'),
  companiesFile: z.string().min(1).default('companies.yml'),
  models: z.strictObject({
    score: z.string().trim().min(1).default('claude-haiku-4-5-20251001'),
  }).default({ score: 'claude-haiku-4-5-20251001' }),
});

export class UserError extends Error {}

export async function loadConfig(env = process.env, cwd = process.cwd()) {
  const path = resolve(cwd, env.JOBAGENT_CONFIG ?? 'config.json');
  let raw: unknown = {};
  try {
    raw = JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (env.JOBAGENT_CONFIG || (error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new UserError(`Could not read valid JSON from ${path}.`);
    }
  }
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new UserError(`Invalid configuration in ${path}: ${result.error.issues.map(
      ({ path, message }) => `${path.join('.') || 'config'}: ${message}`,
    ).join('; ')}`);
  }
  return {
    ...result.data,
    dataDir: env.JOBAGENT_DATA_DIR
      ? resolve(cwd, env.JOBAGENT_DATA_DIR)
      : resolve(dirname(path), result.data.dataDir),
    companiesFile: resolve(dirname(path), result.data.companiesFile),
  };
}

export type Config = Awaited<ReturnType<typeof loadConfig>>;

export function logger(config: Config) {
  return pino({ level: config.logLevel }, pino.destination(2));
}
