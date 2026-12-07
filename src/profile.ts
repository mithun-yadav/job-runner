import { stat } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { dailyCap, fitThreshold, UserError, type Config } from './config.js';
import { OWNER } from './db.js';

const list = z.array(z.string().trim().min(1));
const country = z.string().regex(/^[A-Z]{2}$/, 'Use a two-letter country code.');
const currency = z.string().regex(/^[A-Z]{3}$/, 'Use a three-letter currency code.');
const amount = z.number().nonnegative().optional();
const webUrl = z.url({ protocol: /^https?$/ }).optional();

const mandatoryReview = ['salary expectation', 'salary', 'CTC', 'demographic', 'EEO', 'criminal history', 'legal'];

export const profileSchema = z.object({
  targetRoles: list.min(1),
  seniority: z.string().optional(),
  skills: list,
  countries: z.array(country),
  cities: list,
  remoteOnly: z.boolean(),
  workAuthorization: z.record(country, z.boolean()),
  sponsorshipNeeded: z.boolean().optional(),
  relocation: z.boolean(),
  salaryFloor: amount,
  currency: currency.optional(),
  noticePeriod: z.string().optional(),
  currentCtc: amount,
  expectedCtc: amount,
  github: webUrl,
  portfolio: webUrl,
  linkedIn: webUrl,
  phone: z.string().optional(),
  email: z.email(),
  answers: z.record(z.string().min(1), z.string().min(1)),
  excludedCompanies: list,
  excludedIndustries: list,
  excludedCountries: z.array(country),
  excludedKeywords: list,
  dailyCap,
  fitThreshold,
  approvalMode: z.enum(['important', 'always']),
  neverAutoAnswer: list,
}).refine(p => p.currency || [p.salaryFloor, p.currentCtc, p.expectedCtc].every(v => v === undefined), {
  message: 'Provide a currency when entering salary or CTC.', path: ['currency'],
});

export type Profile = z.infer<typeof profileSchema>;

const optionalText = z.string().trim().min(1).optional();
const split = (value: string) => [...new Set(value.split(',').map(item => item.trim()).filter(Boolean))];
const upper = (value: string) => value.toUpperCase();
const bool = (value: string) => /^(y|yes)$/i.test(value) ? true : /^(n|no)$/i.test(value) ? false : value;
const numeric = (value: string) => /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : value;
const identity = (value: string) => value;

function authorization(value: string) {
  return Object.fromEntries(split(value).map(entry => {
    const [code, answer, ...rest] = entry.split('=').map(s => s.trim());
    return [upper(code), answer && !rest.length ? bool(answer) : null];
  }));
}

export async function readProfile(db: PrismaClient) {
  const row = await db.profile.findUnique({ where: { userId: OWNER } });
  if (!row) throw new UserError('Run jobagent init first.');
  return profileSchema.parse(row.json);
}

export async function onboard(db: PrismaClient, config: Config, edit: boolean, io: {
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
} = { input: process.stdin, output: process.stdout }) {
  const owner = await db.user.findUnique({ where: { id: OWNER }, include: { profile: true, resumes: true } });
  if (!edit && owner) throw new UserError('Profile already exists. Run jobagent profile edit to update it.');
  if (edit && !owner) throw new UserError('Run jobagent init first.');
  const previous = owner?.profile ? profileSchema.parse(owner.profile.json) : undefined;

  const rl = createInterface(io);
  const lines = rl[Symbol.asyncIterator]();
  async function ask<T>(label: string, schema: z.ZodType<T>, fallback?: T, parse: (value: string) => unknown = identity, clear?: T): Promise<T> {
    while (true) {
      io.output.write(`${label}${fallback !== undefined ? ' [Enter for default/keep]' : ''}: `);
      const line = await lines.next();
      if (line.done) throw new UserError('Input ended. No changes saved.');
      const value = line.value.trim();
      const result = schema.safeParse(!value ? fallback : value === '-' ? clear : parse(value));
      if (result.success) return result.data;
      io.output.write(`${result.error.issues[0].message}\n`);
    }
  }

  try {
    io.output.write('Profile information is saved locally. Use - to clear optional fields and lists.\n');
    const name = await ask('Full name', z.string().min(1), owner?.name);
    const targetRoles = await ask('Target roles (comma-separated)', list.min(1), previous?.targetRoles, split);
    const seniority = await ask('Seniority', optionalText, previous?.seniority);
    const skills = await ask('Skills (comma-separated)', list, previous?.skills ?? [], split, []);
    const countries = await ask('Target countries (ISO codes)', z.array(country), previous?.countries ?? [], s => split(s).map(upper), []);
    const cities = await ask('Target cities', list, previous?.cities ?? [], split, []);
    const remoteOnly = await ask('Remote only (y/n)', z.boolean(), previous?.remoteOnly ?? false, bool);
    const workAuthorization = await ask('Work authorization (e.g. IN=y,US=n)', z.record(country, z.boolean()), previous?.workAuthorization ?? {}, authorization, {});
    const sponsorshipNeeded = await ask('Sponsorship needed (y/n, optional)', z.boolean().optional(), previous?.sponsorshipNeeded, bool);
    const relocation = await ask('Open to relocation (y/n)', z.boolean(), previous?.relocation ?? false, bool);
    const salaryFloor = await ask('Annual salary floor (optional)', amount, previous?.salaryFloor, numeric);
    const noticePeriod = await ask('Notice period', optionalText, previous?.noticePeriod);
    const currentCtc = await ask('Current annual CTC (optional)', amount, previous?.currentCtc, numeric);
    const expectedCtc = await ask('Expected annual CTC (optional)', amount, previous?.expectedCtc, numeric);
    const salaryProvided = [salaryFloor, currentCtc, expectedCtc].some(value => value !== undefined);
    const currencyCode = await ask('Salary currency (ISO code)', salaryProvided ? currency : currency.optional(), previous?.currency, upper);
    const github = await ask('GitHub URL', webUrl, previous?.github);
    const portfolio = await ask('Portfolio URL', webUrl, previous?.portfolio);
    const linkedIn = await ask('LinkedIn URL', webUrl, previous?.linkedIn);
    const phone = await ask('Phone', optionalText, previous?.phone);
    const email = await ask('Email', z.email(), previous?.email);
    let resumePaths: string[];
    while (true) {
      resumePaths = await ask('Local resume paths (comma-separated, optional)', list, owner?.resumes.map(r => r.sourcePath) ?? [], value => split(value).map(path => resolve(path)), []);
      const statuses = await Promise.allSettled(resumePaths.map(path => stat(path)));
      if (statuses.every(result => result.status === 'fulfilled' && result.value.isFile() && result.value.size > 0)) break;
      io.output.write('Each resume path must point to a non-empty local file.\n');
    }
    const answers = await ask('Answers bank (JSON object of question and answer pairs)', z.record(z.string().min(1), z.string().min(1)), previous?.answers ?? {}, input => {
      try { return JSON.parse(input); } catch { return null; }
    }, {});
    const excludedCompanies = await ask('Excluded companies', list, previous?.excludedCompanies ?? [], split, []);
    const excludedIndustries = await ask('Excluded industries', list, previous?.excludedIndustries ?? [], split, []);
    const excludedCountries = await ask('Excluded countries (ISO codes)', z.array(country), previous?.excludedCountries ?? [], s => split(s).map(upper), []);
    const excludedKeywords = await ask('Excluded keywords', list, previous?.excludedKeywords ?? [], split, []);
    const cap = await ask('Daily application cap (1–100)', dailyCap, previous?.dailyCap ?? config.dailyCap, numeric);
    const threshold = await ask('Minimum fit score (0–100)', fitThreshold, previous?.fitThreshold ?? config.fitThreshold, numeric);
    const approvalMode = await ask('Approval mode (important/always)', profileSchema.shape.approvalMode, previous?.approvalMode ?? 'important');
    const extraReview = await ask('Additional never-auto-answer labels', list, previous?.neverAutoAnswer.filter(label => !mandatoryReview.includes(label)) ?? [], split, []);
    const profile = profileSchema.parse({
      targetRoles, seniority, skills, countries, cities, remoteOnly, workAuthorization, sponsorshipNeeded, relocation,
      salaryFloor, currency: currencyCode, noticePeriod, currentCtc, expectedCtc, github, portfolio, linkedIn, phone, email,
      answers, excludedCompanies, excludedIndustries, excludedCountries, excludedKeywords, dailyCap: cap,
      fitThreshold: threshold, approvalMode, neverAutoAnswer: [...new Set([...mandatoryReview, ...extraReview])],
    });
    await db.$transaction(async tx => {
      if (edit) {
        await tx.user.update({ where: { id: OWNER }, data: { name, profile: { update: { json: profile } } } });
      } else {
        await tx.user.create({ data: { id: OWNER, name, profile: { create: { json: profile } } } });
      }
      await tx.resume.deleteMany({ where: { userId: OWNER, sourcePath: { notIn: resumePaths } } });
      for (const sourcePath of resumePaths) {
        await tx.resume.upsert({
          where: { userId_sourcePath: { userId: OWNER, sourcePath } },
          create: { userId: OWNER, sourcePath, label: basename(sourcePath) },
          update: {},
        });
      }
    });
  } finally {
    rl.close();
  }
}
