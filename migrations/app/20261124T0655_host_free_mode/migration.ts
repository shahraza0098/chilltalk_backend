#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/497c865b5807e4af3d4888f8cb5c37336593547fbebe4a6ac85e61e9b30e24b1/contract';
import endContract from '../../snapshots/497c865b5807e4af3d4888f8cb5c37336593547fbebe4a6ac85e61e9b30e24b1/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/6a6b6e0b4d1a60e1f60454942fb35f28737ea13ca0b99ded6ae7b6c77d9bd30e/contract';
import startContract from '../../snapshots/6a6b6e0b4d1a60e1f60454942fb35f28737ea13ca0b99ded6ae7b6c77d9bd30e/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit, sql } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropCheckConstraint({
        schema: 'public',
        table: 'CallSession',
        constraint: 'CallSession_billingMode_check_313192ad',
      }),
      this.addColumn({
        schema: 'public',
        table: 'HostAvailability',
        column: col('acceptPaidCalls', 'bool', {
          notNull: true,
          default: lit(true),
          codecRef: { codecId: 'pg/bool@1' },
        }),
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'CallSession',
        constraint: 'CallSession_billingMode_check_fdf1b748',
        expression: sql`"billingMode" IN ('FREE_QUALIFICATION', 'PAID', 'FREE_HOST_MODE')`,
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
