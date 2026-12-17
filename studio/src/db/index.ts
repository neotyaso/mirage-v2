import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

const DEFAULT_DB_URL = "postgresql://apple@localhost:5432/mirage";

declare global {
  var __miragePgPool: Pool | undefined;
}

export function getDatabaseUrl(): string {
  return process.env.DATABASE_URL?.trim() || DEFAULT_DB_URL;
}

export function getPool(): Pool {
  if (!globalThis.__miragePgPool) {
    globalThis.__miragePgPool = new Pool({
      connectionString: getDatabaseUrl(),
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 3_000,
    });
  }
  return globalThis.__miragePgPool;
}

export const db = drizzle(getPool(), { schema });
export * from "./schema";
