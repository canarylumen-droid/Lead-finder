import "dotenv/config";
import { drizzle as drizzlePg, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import path from "path";
import * as schema from "../shared/schema.js";
import { SCHEMA_SQL } from "./schema-sql.js";

const { Pool } = pg;

const useExternalPostgres = Boolean(process.env.DATABASE_URL?.trim());

export const pool = useExternalPostgres
  ? new Pool({ connectionString: process.env.DATABASE_URL })
  : null;

const pgliteClient = useExternalPostgres
  ? null
  : new PGlite(process.env.PGLITE_DIR || path.resolve(process.cwd(), ".pgdata"));

if (!useExternalPostgres) {
  console.log("[db] DATABASE_URL not set — using embedded local PostgreSQL (.pgdata)");
}

export const db: NodePgDatabase<typeof schema> = useExternalPostgres
  ? drizzlePg(pool!, { schema })
  : (drizzlePglite(pgliteClient!, { schema }) as unknown as NodePgDatabase<typeof schema>);

let _schemaReady: Promise<void> | null = null;

export async function ensureSchema(): Promise<void> {
  if (!_schemaReady) {
    _schemaReady = (async () => {
      if (pool) {
        await pool.query(SCHEMA_SQL);
      } else if (pgliteClient) {
        await pgliteClient.exec(SCHEMA_SQL);
      }
    })();
  }
  return _schemaReady;
}

export async function closeDatabase(): Promise<void> {
  if (pool) await pool.end();
  if (pgliteClient) await pgliteClient.close();
}
