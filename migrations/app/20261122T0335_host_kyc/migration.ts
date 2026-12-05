#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/53567015f34b3b6f4cc2df15415393fb064a837115c9a0e7801c14a595bbd720/contract';
import endContract from '../../snapshots/53567015f34b3b6f4cc2df15415393fb064a837115c9a0e7801c14a595bbd720/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/6ee4acd6bd57b05ddda461bf3950a5483eb35c690ba8c85dc41e6b7c6e0c8fa3/contract';
import startContract from '../../snapshots/6ee4acd6bd57b05ddda461bf3950a5483eb35c690ba8c85dc41e6b7c6e0c8fa3/contract.json' with { type: 'json' };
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
      this.dropCheckConstraint({
        schema: 'public',
        table: 'HostProfile',
        constraint: 'HostProfile_verificationStatus_check_f1e8d91a',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'HostVerificationDocument',
        constraint: 'HostVerificationDocument_status_check_8b5f5ac0',
      }),
      this.createTable({
        schema: 'public',
        table: 'HostKycApplication',
        columns: [
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('decisionReason', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('hostId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('requestedDocumentTypes', 'text[]', {
            notNull: true,
            default: lit([]),
            codecRef: { codecId: 'pg/text@1', many: true },
          }),
          col('reviewedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('reviewedBy', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('status', 'text', {
            notNull: true,
            default: lit('NOT_SUBMITTED'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('submissionCount', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('submittedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('version', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'HostKycApplication_requestedDocumentTypes_elem_not_nul_abcc360e',
            sql`array_position("requestedDocumentTypes", NULL) IS NULL`,
          ),
          checkExpression(
            'HostKycApplication_status_check_a9eb1371',
            sql`"status" IN ('NOT_SUBMITTED', 'PENDING', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'RESUBMISSION_REQUIRED')`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'HostKycAuditEvent',
        columns: [
          col('action', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('actorRole', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('actorUserId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('applicationId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('documentId', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('metadata', 'json', { codecRef: { codecId: 'pg/json@1' } }),
          col('reason', 'text', { codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'HostKycAuditEvent_action_check_f5f600ab',
            sql`"action" IN ('UPLOAD_URL_ISSUED', 'DOCUMENT_ADDED', 'DOCUMENT_REPLACED', 'DOCUMENT_DELETED', 'SUBMITTED', 'RESUBMITTED', 'DOCUMENTS_ACCESSED', 'APPROVED', 'REJECTED', 'RESUBMISSION_REQUESTED')`,
          ),
          checkExpression(
            'HostKycAuditEvent_actorRole_check_9f68c284',
            sql`"actorRole" IN ('HOST', 'ADMIN')`,
          ),
        ],
      }),
      this.addColumn({
        schema: 'public',
        table: 'HostVerificationDocument',
        column: col('mimeType', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'HostVerificationDocument',
        column: col('sizeBytes', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'HostVerificationDocument',
        column: col('submittedAt', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'HostVerificationDocument',
        column: col('supersededAt', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      this.addUnique({
        schema: 'public',
        table: 'HostKycApplication',
        constraint: 'HostKycApplication_hostId_key',
        columns: ['hostId'],
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'HostProfile',
        constraint: 'HostProfile_verificationStatus_check_f796bc96',
        expression: sql`"verificationStatus" IN ('NOT_SUBMITTED', 'PENDING', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'RESUBMISSION_REQUIRED')`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'HostVerificationDocument',
        constraint: 'HostVerificationDocument_status_check_a9eb1371',
        expression: sql`"status" IN ('NOT_SUBMITTED', 'PENDING', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'RESUBMISSION_REQUIRED')`,
      }),
      this.addUnique({
        schema: 'public',
        table: 'HostVerificationDocument',
        constraint: 'HostVerificationDocument_storageKey_key',
        columns: ['storageKey'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'HostKycApplication',
        index: 'HostKycApplication_status_submittedAt_idx_0938dd64',
        columns: ['status', 'submittedAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'HostKycAuditEvent',
        index: 'HostKycAuditEvent_actorUserId_action_createdAt_idx_19cdb1a1',
        columns: ['actorUserId', 'action', 'createdAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'HostKycAuditEvent',
        index: 'HostKycAuditEvent_applicationId_createdAt_idx_9384a092',
        columns: ['applicationId', 'createdAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'HostKycAuditEvent',
        index: 'HostKycAuditEvent_applicationId_idx_8158f91a',
        columns: ['applicationId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'HostVerificationDocument',
        index: 'HostVerificationDocument_hostId_supersededAt_idx_28576ad5',
        columns: ['hostId', 'supersededAt'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'HostKycApplication',
        foreignKey: {
          name: 'HostKycApplication_hostId_fkey',
          columns: ['hostId'],
          references: { schema: 'public', table: 'HostProfile', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'HostKycAuditEvent',
        foreignKey: {
          name: 'HostKycAuditEvent_applicationId_fkey',
          columns: ['applicationId'],
          references: { schema: 'public', table: 'HostKycApplication', columns: ['id'] },
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
