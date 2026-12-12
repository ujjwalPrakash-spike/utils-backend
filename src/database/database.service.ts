import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { AppConfigService } from '../config/app-config.service';
import * as schema from './schema';

export type DrizzleDatabase = NodePgDatabase<typeof schema>;

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  readonly pool: Pool;
  private readonly root: DrizzleDatabase;
  private readonly transactionScope = new AsyncLocalStorage<DrizzleDatabase>();

  get db(): DrizzleDatabase {
    return this.transactionScope.getStore() ?? this.root;
  }

  /** Existing service transactions become savepoints within a verified tool action. */
  async inTransaction<T>(
    operation: (tx: DrizzleDatabase) => Promise<T>,
  ): Promise<T> {
    return this.db.transaction((tx) =>
      this.transactionScope.run(tx, () => operation(tx)),
    );
  }

  constructor(config: AppConfigService) {
    const pgConfig = config.postgres;
    this.pool = new Pool({
      host: pgConfig.host,
      port: pgConfig.port,
      user: pgConfig.user,
      password: pgConfig.password,
      database: pgConfig.database,
    });
    this.root = drizzle(this.pool, { schema });
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
