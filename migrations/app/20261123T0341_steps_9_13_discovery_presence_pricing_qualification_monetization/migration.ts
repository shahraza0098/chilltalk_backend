#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/0b213f3386c6fa3e57abcc108c5e3eb03ad3a40a52b69ac94bb7befa8a5432fd/contract';
import endContract from '../../snapshots/0b213f3386c6fa3e57abcc108c5e3eb03ad3a40a52b69ac94bb7befa8a5432fd/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/457cb17b12496bea7ac0050d913357aa29f2b5e3584693d731bed8a3c1b2d144/contract';
import startContract from '../../snapshots/457cb17b12496bea7ac0050d913357aa29f2b5e3584693d731bed8a3c1b2d144/contract.json' with { type: 'json' };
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
        table: 'HostAvailability',
        columns: [
          col('acceptingCalls', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('audioEnabled', 'bool', {
            notNull: true,
            default: lit(true),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('hostId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('videoEnabled', 'bool', {
            notNull: true,
            default: lit(true),
            codecRef: { codecId: 'pg/bool@1' },
          }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'HostMonetization',
        columns: [
          col('activatedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('decidedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('decidedBy', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('decisionReason', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('hostId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('requestedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('status', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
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
            'HostMonetization_status_check_8b2f902e',
            sql`"status" IN ('PENDING_REVIEW', 'ACTIVE', 'REJECTED', 'SUSPENDED')`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'HostPresence',
        columns: [
          col('hostId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('lastHeartbeatAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('reservationExpiresAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('reservationId', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('reservedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'PricingVersion',
        columns: [
          col('audioCoinsPerMinute', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('billingIntervalSeconds', 'int4', {
            notNull: true,
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('coinValuePaise', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('createdBy', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('effectiveFrom', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('platformCommissionBps', 'int4', {
            notNull: true,
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('reason', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('version', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('videoCoinsPerMinute', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.addColumn({
        schema: 'public',
        table: 'CallSession',
        column: col('isTest', 'bool', {
          notNull: true,
          default: lit(false),
          codecRef: { codecId: 'pg/bool@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'CallSession',
        column: col('pricingVersionId', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'HostProfile',
        column: col('discoveryHiddenAt', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'HostProfile',
        column: col('discoveryHiddenBy', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'HostProfile',
        column: col('discoveryHiddenReason', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'HostQualificationEntry',
        column: col('flags', 'text[]', {
          notNull: true,
          default: lit([]),
          codecRef: { codecId: 'pg/text@1', many: true },
        }),
      }),
      this.addColumnWithTemporaryDefault({
        schema: 'public',
        table: 'HostQualificationEntry',
        column: 'customerId',
        type: 'text',
        temporaryDefault: sql`''`,
      }),
      this.addUnique({
        schema: 'public',
        table: 'HostAvailability',
        constraint: 'HostAvailability_hostId_key',
        columns: ['hostId'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'HostMonetization',
        constraint: 'HostMonetization_hostId_key',
        columns: ['hostId'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'HostPresence',
        constraint: 'HostPresence_hostId_key',
        columns: ['hostId'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'HostPresence',
        constraint: 'HostPresence_reservationId_key',
        columns: ['reservationId'],
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'HostQualificationEntry',
        constraint: 'HostQualificationEntry_flags_elem_not_null_b0673ba3',
        expression: sql`array_position("flags", NULL) IS NULL`,
      }),
      this.addUnique({
        schema: 'public',
        table: 'PricingVersion',
        constraint: 'PricingVersion_version_key',
        columns: ['version'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CallSession',
        index: 'CallSession_pricingVersionId_idx_e0afae56',
        columns: ['pricingVersionId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'HostMonetization',
        index: 'HostMonetization_status_requestedAt_idx_27ce3e29',
        columns: ['status', 'requestedAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'HostPresence',
        index: 'HostPresence_lastHeartbeatAt_idx_45b1701e',
        columns: ['lastHeartbeatAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'HostProfile',
        index: 'host_discovery_03f553e4',
        columns: ['applicationReviewedAt'],
        extras: {
          where: sql`(("verificationStatus" = 'APPROVED') AND "isApproved" AND ("discoveryHiddenAt" IS NULL))`,
        },
      }),
      this.createIndex({
        schema: 'public',
        table: 'HostProfile',
        index: 'host_languages_51fd6cfd',
        columns: ['languages'],
        extras: { type: 'gin' },
      }),
      this.createIndex({
        schema: 'public',
        table: 'HostQualificationEntry',
        index: 'qualification_entry_customer_25869f13',
        columns: ['qualificationId', 'customerId', 'verifiedAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PricingVersion',
        index: 'PricingVersion_effectiveFrom_idx_f27db511',
        columns: ['effectiveFrom'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'HostAvailability',
        foreignKey: {
          name: 'HostAvailability_hostId_fkey',
          columns: ['hostId'],
          references: { schema: 'public', table: 'HostProfile', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'HostMonetization',
        foreignKey: {
          name: 'HostMonetization_hostId_fkey',
          columns: ['hostId'],
          references: { schema: 'public', table: 'HostProfile', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'HostPresence',
        foreignKey: {
          name: 'HostPresence_hostId_fkey',
          columns: ['hostId'],
          references: { schema: 'public', table: 'HostProfile', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'CallSession',
        foreignKey: {
          name: 'CallSession_pricingVersionId_fkey',
          columns: ['pricingVersionId'],
          references: { schema: 'public', table: 'PricingVersion', columns: ['id'] },
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
