#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/457cb17b12496bea7ac0050d913357aa29f2b5e3584693d731bed8a3c1b2d144/contract';
import endContract from '../../snapshots/457cb17b12496bea7ac0050d913357aa29f2b5e3584693d731bed8a3c1b2d144/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/b483b0ef6a462880f8e16e4aba0f6e37077d7cb77d2c6fcf092b112bf5eda66f/contract';
import startContract from '../../snapshots/b483b0ef6a462880f8e16e4aba0f6e37077d7cb77d2c6fcf092b112bf5eda66f/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, fn, primaryKey, sql } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropCheckConstraint({
        schema: 'public',
        table: 'HostKycAuditEvent',
        constraint: 'HostKycAuditEvent_action_check_aad9def3',
      }),
      this.createTable({
        schema: 'public',
        table: 'HostProfileImage',
        columns: [
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('hostId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('mimeType', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('scanEngine', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('sha256', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('sizeBytes', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('storageKey', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'HostKycAuditEvent',
        constraint: 'HostKycAuditEvent_action_check_0058be7e',
        expression: sql`"action" IN ('UPLOAD_URL_ISSUED', 'DOCUMENT_ADDED', 'DOCUMENT_REPLACED', 'DOCUMENT_DELETED', 'SUBMITTED', 'RESUBMITTED', 'DOCUMENTS_ACCESSED', 'APPROVED', 'REJECTED', 'RESUBMISSION_REQUESTED', 'REOPENED', 'DOCUMENT_SCAN_CLEAN', 'DOCUMENT_INFECTED', 'DOCUMENT_SCAN_FAILED')`,
      }),
      this.addUnique({
        schema: 'public',
        table: 'HostProfileImage',
        constraint: 'HostProfileImage_storageKey_key',
        columns: ['storageKey'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'HostProfileImage',
        index: 'HostProfileImage_hostId_createdAt_idx_f64437ac',
        columns: ['hostId', 'createdAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'HostProfileImage',
        index: 'HostProfileImage_hostId_idx_05205577',
        columns: ['hostId'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'HostProfileImage',
        foreignKey: {
          name: 'HostProfileImage_hostId_fkey',
          columns: ['hostId'],
          references: { schema: 'public', table: 'HostProfile', columns: ['id'] },
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
