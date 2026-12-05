#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/2293455971bec92f846836bf6344ebcf36a3217116ecfd38b87a4e102b752528/contract';
import startContract from '../../snapshots/2293455971bec92f846836bf6344ebcf36a3217116ecfd38b87a4e102b752528/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/6a6b6e0b4d1a60e1f60454942fb35f28737ea13ca0b99ded6ae7b6c77d9bd30e/contract';
import endContract from '../../snapshots/6a6b6e0b4d1a60e1f60454942fb35f28737ea13ca0b99ded6ae7b6c77d9bd30e/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit, sql } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropCheckConstraint({
        schema: 'public',
        table: 'CallEvent',
        constraint: 'CallEvent_eventType_check_cabe7912',
      }),
      this.addColumn({
        schema: 'public',
        table: 'CallSession',
        column: col('billingCutoffSeconds', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'CallSession',
        column: col('endedBy', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'CallSession',
        column: col('expiresAt', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'CallSession',
        column: col('reservedIntervals', 'int4', {
          notNull: true,
          default: lit(0),
          codecRef: { codecId: 'pg/int4@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'CallSession',
        column: col('settledAt', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'CallSession',
        column: col('settlementError', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'CallEvent',
        constraint: 'CallEvent_eventType_check_be706aa7',
        expression: sql`"eventType" IN ('REQUESTED', 'ACCEPTED', 'REJECTED', 'CANCELLED', 'ROOM_CREATED', 'PARTICIPANT_JOINED', 'PARTICIPANT_LEFT', 'BILLING_STARTED', 'BILLING_CHARGED', 'LOW_BALANCE', 'RECONNECTED', 'COMPLETED', 'FAILED', 'MISSED', 'CONNECTED', 'SETTLED')`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'CallSession',
        constraint: 'call_session_counters_76e4cfac',
        expression: sql`"reservedIntervals" >= 0 AND "billedIntervals" >= 0 AND "billedIntervals" <= "reservedIntervals" AND "durationSeconds" >= 0`,
      }),
      this.createIndex({
        schema: 'public',
        table: 'CallSession',
        index: 'CallSession_status_expiresAt_idx_c206f415',
        columns: ['status', 'expiresAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CallSession',
        index: 'call_one_open_per_customer_d60cee0c',
        columns: ['customerId'],
        extras: {
          where: sql`("status" IN ('REQUESTED', 'ACCEPTED', 'CONNECTING', 'ACTIVE'))`,
          unique: true,
        },
      }),
      this.createIndex({
        schema: 'public',
        table: 'CallSession',
        index: 'call_one_open_per_host_cd156e56',
        columns: ['hostId'],
        extras: {
          where: sql`("status" IN ('REQUESTED', 'ACCEPTED', 'CONNECTING', 'ACTIVE'))`,
          unique: true,
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
