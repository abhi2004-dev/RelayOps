import type { Pool } from "pg";
import { createPgPool } from "../lib/db";

export { createPgPool };

let sharedPool: Pool | null = null;

/**
 * Returns a lazily initialized singleton pg Pool for the API process.
 */
export function getPool(): Pool {
  if (!sharedPool) {
    sharedPool = createPgPool();
  }
  return sharedPool;
}
