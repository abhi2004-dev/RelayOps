import { Pool } from "pg";
import { logger } from "./logger";

/**
 * Creates a PostgreSQL connection pool configured with short timeouts for health checks.
 */
export function createPgPool(
  connectionString = process.env.DATABASE_URL ??
    "postgresql://relayops:relayops_dev_password@localhost:5432/relayops",
): Pool {
  const pool = new Pool({
    connectionString,
    connectionTimeoutMillis: 2000,
    idleTimeoutMillis: 10000,
  });

  pool.on("error", (err) => {
    logger.error({ err }, "Unexpected PostgreSQL pool error");
  });

  return pool;
}
