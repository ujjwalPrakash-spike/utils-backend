import 'dotenv/config';
import * as path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';

export interface DbConnectionOptions {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

export function getDbOptionsFromEnv(
  databaseOverride?: string,
): DbConnectionOptions {
  return {
    host: process.env.POSTGRES_HOST ?? '127.0.0.1',
    port: Number(process.env.POSTGRES_PORT ?? 5432),
    user: process.env.POSTGRES_USER ?? 'dockstation',
    password: process.env.POSTGRES_PASSWORD ?? '',
    database: databaseOverride ?? process.env.POSTGRES_DB ?? 'dockstation',
  };
}

export async function runMigrations(
  options: DbConnectionOptions = getDbOptionsFromEnv(),
): Promise<void> {
  const pool = new Pool({
    host: options.host,
    port: options.port,
    user: options.user,
    password: options.password,
    database: options.database,
    max: 1,
  });

  try {
    const db = drizzle(pool);
    const migrationsFolder = path.resolve(process.cwd(), 'drizzle');
    await migrate(db, { migrationsFolder });
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  const targetDb = process.argv[2];
  const options = getDbOptionsFromEnv(targetDb);
  runMigrations(options)
    .then(() => {
      console.log(
        `Migrations applied successfully to database "${options.database}".`,
      );
    })
    .catch((err: unknown) => {
      console.error('Migration failed:', err);
      process.exit(1);
    });
}
