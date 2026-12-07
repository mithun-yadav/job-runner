import { mkdir, open, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PrismaClient } from '@prisma/client';

export const OWNER = 'owner';
const migrations = ['001_initial.sql', '002_api_usage.sql'];

export async function withDb<T>(dataDir: string, action: (db: PrismaClient) => Promise<T>) {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const file = join(dataDir, 'jobagent.sqlite');
  try {
    const handle = await open(file, 'ax', 0o600);
    await handle.close();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }

  const db = new PrismaClient({ datasourceUrl: pathToFileURL(file).href });
  try {
    const [{ user_version }] = await db.$queryRaw<Array<{ user_version: bigint | number }>>`PRAGMA user_version`;
    if (Number(user_version) > migrations.length) {
      throw new Error('Unsupported database version.');
    }
    if (Number(user_version) < migrations.length) {
      await db.$transaction(async tx => {
        const [{ user_version: current }] = await tx.$queryRaw<Array<{ user_version: bigint | number }>>`PRAGMA user_version`;
        if (Number(current) > migrations.length) throw new Error('Unsupported database version.');
        for (const file of migrations.slice(Number(current))) {
          const migration = await readFile(new URL(`../prisma/${file}`, import.meta.url), 'utf8');
          for (const statement of migration.split(';').map(sql => sql.trim()).filter(Boolean)) {
            await tx.$executeRawUnsafe(statement);
          }
        }
        await tx.$executeRawUnsafe(`PRAGMA user_version = ${migrations.length}`);
      });
    }
    return await action(db);
  } finally {
    await db.$disconnect();
  }
}
