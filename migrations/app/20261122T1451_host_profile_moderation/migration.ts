#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/82de857ec2f122e889267430550866d19550f2cbb9c40f02a19f316737ca8e75/contract';
import startContract from '../../snapshots/82de857ec2f122e889267430550866d19550f2cbb9c40f02a19f316737ca8e75/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/b483b0ef6a462880f8e16e4aba0f6e37077d7cb77d2c6fcf092b112bf5eda66f/contract';
import endContract from '../../snapshots/b483b0ef6a462880f8e16e4aba0f6e37077d7cb77d2c6fcf092b112bf5eda66f/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  checkExpression,
  col,
  fn,
  lit,
  primaryKey,
  sql,
} from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createTable({
        schema: 'public',
        table: 'HostProfileRevision',
        columns: [
          col('bio', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('categoryIds', 'text[]', {
            notNull: true,
            default: lit([]),
            codecRef: { codecId: 'pg/text@1', many: true },
          }),
          col('changedFields', 'text[]', {
            notNull: true,
            default: lit([]),
            codecRef: { codecId: 'pg/text@1', many: true },
          }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('decisionReason', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('gender', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('hostId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('languages', 'text[]', {
            notNull: true,
            default: lit([]),
            codecRef: { codecId: 'pg/text@1', many: true },
          }),
          col('profileImage', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('reviewedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('reviewedBy', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('status', 'text', {
            notNull: true,
            default: lit('PENDING'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('submittedAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('supersededAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'HostProfileRevision_categoryIds_elem_not_null_22b48027',
            sql`array_position("categoryIds", NULL) IS NULL`,
          ),
          checkExpression(
            'HostProfileRevision_changedFields_elem_not_null_e9400b21',
            sql`array_position("changedFields", NULL) IS NULL`,
          ),
          checkExpression(
            'HostProfileRevision_languages_elem_not_null_d4aa0a00',
            sql`array_position("languages", NULL) IS NULL`,
          ),
          checkExpression(
            'HostProfileRevision_status_check_a9eb1371',
            sql`"status" IN ('NOT_SUBMITTED', 'PENDING', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'RESUBMISSION_REQUIRED')`,
          ),
        ],
      }),
      this.createIndex({
        schema: 'public',
        table: 'HostProfileRevision',
        index: 'HostProfileRevision_hostId_idx_05205577',
        columns: ['hostId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'HostProfileRevision',
        index: 'HostProfileRevision_hostId_status_idx_8e08345f',
        columns: ['hostId', 'status'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'HostProfileRevision',
        index: 'HostProfileRevision_status_submittedAt_idx_0938dd64',
        columns: ['status', 'submittedAt'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'HostProfileRevision',
        foreignKey: {
          name: 'HostProfileRevision_hostId_fkey',
          columns: ['hostId'],
          references: { schema: 'public', table: 'HostProfile', columns: ['id'] },
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
