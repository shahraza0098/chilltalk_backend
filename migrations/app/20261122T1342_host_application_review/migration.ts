#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/17b02111e360993eff7bd3dd8b9a0287296b205fde603d8687b87c74d243d1d5/contract';
import startContract from '../../snapshots/17b02111e360993eff7bd3dd8b9a0287296b205fde603d8687b87c74d243d1d5/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/82de857ec2f122e889267430550866d19550f2cbb9c40f02a19f316737ca8e75/contract';
import endContract from '../../snapshots/82de857ec2f122e889267430550866d19550f2cbb9c40f02a19f316737ca8e75/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.addColumn({
        schema: 'public',
        table: 'HostProfile',
        column: col('applicationDecisionReason', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'HostProfile',
        column: col('applicationReviewedAt', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'HostProfile',
        column: col('applicationReviewedBy', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'HostProfile',
        column: col('applicationSubmittedAt', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'HostProfile',
        column: col('applicationVersion', 'int4', {
          notNull: true,
          default: lit(0),
          codecRef: { codecId: 'pg/int4@1' },
        }),
      }),
      this.createIndex({
        schema: 'public',
        table: 'HostProfile',
        index: 'HostProfile_review_queue_idx',
        columns: ['verificationStatus', 'applicationSubmittedAt'],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
