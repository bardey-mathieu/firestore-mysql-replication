import { z } from 'zod';

/**
 * Environment of the consumer and of the CLIs, validated once at startup (see .env.example).
 * MySQL is configured either with MYSQL_URL (local, CI) or with separate variables (Cloud Run,
 * where the password comes from Secret Manager and Cloud SQL from a Unix socket).
 */
const schema = z
  .object({
    PORT: z.coerce.number().int().positive().default(8080),
    MYSQL_URL: z.url().optional(),
    MYSQL_HOST: z.string().optional(),
    MYSQL_PORT: z.coerce.number().int().positive().default(3306),
    MYSQL_USER: z.string().optional(),
    MYSQL_PASSWORD: z.string().optional(),
    MYSQL_DATABASE: z.string().optional(),
    /** Cloud SQL Unix socket mounted by Cloud Run: /cloudsql/PROJECT:REGION:INSTANCE */
    MYSQL_SOCKET_PATH: z.string().optional(),
    /**
     * Keep it small: Cloud Run scales out by instances, and every instance opens up to this many
     * connections. max instances × pool size must stay below the MySQL max_connections.
     */
    MYSQL_POOL_SIZE: z.coerce.number().int().min(1).max(50).default(5),
  })
  .refine((c) => c.MYSQL_URL || (c.MYSQL_USER && c.MYSQL_DATABASE && (c.MYSQL_HOST || c.MYSQL_SOCKET_PATH)), {
    message: 'set MYSQL_URL, or MYSQL_USER + MYSQL_DATABASE + MYSQL_HOST (or MYSQL_SOCKET_PATH)',
  });

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return schema.parse(env);
}
