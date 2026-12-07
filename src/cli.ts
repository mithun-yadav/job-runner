#!/usr/bin/env node
import { Command } from 'commander';
import { loadConfig, logger, UserError } from './config.js';
import { withDb } from './db.js';
import { onboard } from './profile.js';

const cli = new Command('jobagent').description('Curate local job applications.').showHelpAfterError();

async function saveProfile(edit: boolean) {
  const config = await loadConfig();
  await withDb(config.dataDir, db => onboard(db, config, edit));
  logger(config).info(edit ? 'Profile updated.' : 'Profile saved.');
}

cli.command('init').description('Create your local profile').action(() => saveProfile(false));
cli.command('profile').description('Manage your local profile')
  .command('edit').description('Edit your local profile').action(() => saveProfile(true));

try {
  await cli.parseAsync();
} catch (error) {
  const message = error instanceof UserError ? error.message : 'Unexpected error. Check the configuration and local database permissions.';
  process.stderr.write(`jobagent: ${message}\n`);
  process.exitCode = 1;
}
