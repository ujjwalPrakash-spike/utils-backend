import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { z } from 'zod';
import { AppConfigService } from '../config/app-config.service';
import { DatabaseService } from '../database/database.service';
import * as schema from '../database/schema';
import { selectDomainRows, selectSchema } from './hagen-select';

@Injectable()
export class HagenReadDatabase implements OnModuleDestroy {
  private readonly pool: Pool | null;

  constructor(
    config: AppConfigService,
    private readonly database: DatabaseService,
  ) {
    const credentials = config.hagenQueryCredentials;
    this.pool = credentials
      ? new Pool({ ...config.postgres, ...credentials, max: 2 })
      : null;
  }

  get relationalQueriesEnabled() {
    return this.pool !== null;
  }

  query(input: z.output<typeof selectSchema>) {
    if (!this.pool) {
      if (input.join || input.countAs)
        throw new Error(
          'Joined queries and grouped counts require the configured read-only workspace connection.',
        );
      return selectDomainRows(this.database.db, input);
    }
    return drizzle(this.pool, { schema }).transaction(
      async (tx) => {
        await tx.execute(sql`SET LOCAL statement_timeout = '2s'`);
        return selectDomainRows(tx, input);
      },
      { accessMode: 'read only' },
    );
  }

  async onModuleDestroy() {
    await this.pool?.end();
  }
}
