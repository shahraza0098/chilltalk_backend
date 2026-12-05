#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/60622840a7f1d28d15e103ef546860bdfd9b7787f1dda015860eb5bbc52d77d2/contract';
import startContract from '../../snapshots/60622840a7f1d28d15e103ef546860bdfd9b7787f1dda015860eb5bbc52d77d2/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/6ee4acd6bd57b05ddda461bf3950a5483eb35c690ba8c85dc41e6b7c6e0c8fa3/contract';
import endContract from '../../snapshots/6ee4acd6bd57b05ddda461bf3950a5483eb35c690ba8c85dc41e6b7c6e0c8fa3/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.addColumn({
        schema: 'public',
        table: 'User',
        column: col('clerkUpdatedAt', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'User',
        column: col('deletedAt', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
