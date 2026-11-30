import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres, { type Sql } from 'postgres';
import * as schema from './schema.js';

export type AppDatabase = PostgresJsDatabase<typeof schema>;

export interface DatabaseHandle {
  sql: Sql;
  db: AppDatabase;
  checkHealth: () => Promise<boolean>;
  close: () => Promise<void>;
}

export function createDatabase(connectionString: string): DatabaseHandle {
  const sql = postgres(connectionString, {
    max: 10,
    idle_timeout: 20,
    connect_timeout: 5,
    onnotice: () => {},
  });
  const db = drizzle(sql, { schema });

  return {
    sql,
    db,
    async checkHealth(): Promise<boolean> {
      try {
        await sql`SELECT 1`;
        return true;
      } catch {
        return false;
      }
    },
    async close(): Promise<void> {
      await sql.end({ timeout: 5 });
    },
  };
}
