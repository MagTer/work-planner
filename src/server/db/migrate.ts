import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Sql } from 'postgres';

// Stable 32-bit advisory lock IDs dedicated to work-planner.
export const MIGRATION_ADVISORY_LOCK_ID = 738291401;
export const WORKSPACE_SYNC_LOCK_ID = 738291402;

function resolveMigrationsDir(override?: string): string {
  if (override) return override;
  const currentDir = dirname(fileURLToPath(import.meta.url));
  // Works both from src/server/db (ts) and dist/server/db (compiled js).
  return resolve(currentDir, '../../../drizzle');
}

export async function runMigrations(
  sql: Sql,
  migrationsDir?: string,
): Promise<string[]> {
  const dir = resolveMigrationsDir(migrationsDir);
  const files = readdirSync(dir)
    .filter((f) => /^\d+_.*\.sql$/.test(f))
    .sort();

  const appliedNow: string[] = [];

  const conn = await sql.reserve();
  try {
    await conn`SELECT pg_advisory_lock(${MIGRATION_ADVISORY_LOCK_ID})`;
    try {
      await conn`
        CREATE TABLE IF NOT EXISTS _work_planner_migrations (
          name text PRIMARY KEY,
          applied_at timestamptz NOT NULL DEFAULT now()
        )
      `;

      const existingRows = await conn<{ name: string }[]>`
        SELECT name FROM _work_planner_migrations
      `;
      const existing = new Set(existingRows.map((r) => r.name));

      for (const file of files) {
        if (existing.has(file)) continue;
        const sqlText = readFileSync(join(dir, file), 'utf8');
        await conn`BEGIN`;
        try {
          await conn.unsafe(sqlText);
          await conn`INSERT INTO _work_planner_migrations (name) VALUES (${file})`;
          await conn`COMMIT`;
        } catch (err) {
          try {
            await conn`ROLLBACK`;
          } catch {
            // Preserve the original migration error if the connection dropped.
          }
          throw err;
        }
        appliedNow.push(file);
      }
    } finally {
      try {
        await conn`SELECT pg_advisory_unlock(${MIGRATION_ADVISORY_LOCK_ID})`;
      } catch {
        // PostgreSQL releases session advisory locks when the connection closes.
      }
    }
  } finally {
    conn.release();
  }

  return appliedNow;
}
