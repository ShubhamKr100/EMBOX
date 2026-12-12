import { readFile } from 'node:fs/promises';
import { db } from '../shared/db.ts';

const client = await db.connect();
try {
  await client.query('BEGIN');
  await client.query('SELECT pg_advisory_xact_lock(1248681)');
  await client.query('CREATE TABLE IF NOT EXISTS migrations (version text PRIMARY KEY)');
  for (const [version,file] of [['001','001_emails.sql'],['002','002_accounts.sql'],['003','003_phase3.sql'],['004','004_search.sql']]) {
    const applied = await client.query('SELECT 1 FROM migrations WHERE version=$1',[version]);
    if (applied.rowCount) continue;
    await client.query(await readFile(new URL('../migrations/'+file, import.meta.url), 'utf8'));
    await client.query('INSERT INTO migrations VALUES ($1)',[version]);
  }
  await client.query('COMMIT');
} catch (error) {
  await client.query('ROLLBACK');
  throw error;
} finally {
  client.release();
  await db.end();
}
