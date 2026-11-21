#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/60622840a7f1d28d15e103ef546860bdfd9b7787f1dda015860eb5bbc52d77d2/contract';
import endContract from '../../snapshots/60622840a7f1d28d15e103ef546860bdfd9b7787f1dda015860eb5bbc52d77d2/contract.json' with { type: 'json' };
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

export default class M extends Migration<never, End> {
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createSchema({ schema: 'public' }),
      this.createTable({
        schema: 'public',
        table: 'AdminAuditLog',
        columns: [
          col('action', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('adminId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('entityId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('entityType', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('ipAddress', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('newValues', 'json', { codecRef: { codecId: 'pg/json@1' } }),
          col('oldValues', 'json', { codecRef: { codecId: 'pg/json@1' } }),
          col('userAgent', 'text', { codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'CallCharge',
        columns: [
          col('bonusCoinsCharged', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
          col('callId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('chargedAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('coinsCharged', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
          col('grossAmountPaise', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
          col('hostAmountPaise', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('intervalNumber', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('journalId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('paidCoinsCharged', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
          col('platformAmountPaise', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'CallConnectionInterval',
        columns: [
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('durationSeconds', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('joinedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('leftAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('participantId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('sourceEventId', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('verified', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'CallEvent',
        columns: [
          col('callId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('eventKey', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('eventType', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('metadata', 'json', { codecRef: { codecId: 'pg/json@1' } }),
          col('occurredAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'CallEvent_eventType_check_cabe7912',
            sql`"eventType" IN ('REQUESTED', 'ACCEPTED', 'REJECTED', 'CANCELLED', 'ROOM_CREATED', 'PARTICIPANT_JOINED', 'PARTICIPANT_LEFT', 'BILLING_STARTED', 'BILLING_CHARGED', 'LOW_BALANCE', 'RECONNECTED', 'COMPLETED', 'FAILED')`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'CallParticipant',
        columns: [
          col('callId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('joinedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('leftAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('role', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('userId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'CallParticipant_role_check_dc7e13d1',
            sql`"role" IN ('CUSTOMER', 'HOST')`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'CallRating',
        columns: [
          col('callId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('customerId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('hostId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('rating', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('review', 'text', { codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'CallSession',
        columns: [
          col('acceptedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('billedIntervals', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('billingIntervalSec', 'int4', {
            notNull: true,
            default: lit(60),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('billingMode', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('bonusCoinsCharged', 'int8', {
            notNull: true,
            default: lit('0'),
            codecRef: { codecId: 'pg/int8@1' },
          }),
          col('callType', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('coinValuePaise', 'int8', {
            notNull: true,
            default: lit('100'),
            codecRef: { codecId: 'pg/int8@1' },
          }),
          col('commissionBps', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('connectedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('customerId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('durationSeconds', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('endReason', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('endedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('grossAmountPaise', 'int8', {
            notNull: true,
            default: lit('0'),
            codecRef: { codecId: 'pg/int8@1' },
          }),
          col('hostEarningsPaise', 'int8', {
            notNull: true,
            default: lit('0'),
            codecRef: { codecId: 'pg/int8@1' },
          }),
          col('hostId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('idempotencyKey', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('livekitRoomName', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('paidCoinsCharged', 'int8', {
            notNull: true,
            default: lit('0'),
            codecRef: { codecId: 'pg/int8@1' },
          }),
          col('platformRevenuePaise', 'int8', {
            notNull: true,
            default: lit('0'),
            codecRef: { codecId: 'pg/int8@1' },
          }),
          col('ratePerMinuteCoins', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
          col('requestedAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('status', 'text', {
            notNull: true,
            default: lit('REQUESTED'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('totalChargedCoins', 'int8', {
            notNull: true,
            default: lit('0'),
            codecRef: { codecId: 'pg/int8@1' },
          }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'CallSession_billingMode_check_313192ad',
            sql`"billingMode" IN ('FREE_QUALIFICATION', 'PAID')`,
          ),
          checkExpression(
            'CallSession_callType_check_2517c7c8',
            sql`"callType" IN ('AUDIO', 'VIDEO')`,
          ),
          checkExpression(
            'CallSession_status_check_791193d0',
            sql`"status" IN ('REQUESTED', 'ACCEPTED', 'CONNECTING', 'ACTIVE', 'COMPLETED', 'REJECTED', 'MISSED', 'CANCELLED', 'FAILED')`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'Category',
        columns: [
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('description', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('isActive', 'bool', {
            notNull: true,
            default: lit(true),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('name', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('slug', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('sortOrder', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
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
        table: 'CoinLedgerEntry',
        columns: [
          col('bucket', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('callId', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('deltaCoins', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('idempotencyKey', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('lotId', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('referenceId', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('referenceType', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('type', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('walletId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'CoinLedgerEntry_bucket_check_6db79ab6',
            sql`"bucket" IN ('PURCHASED', 'BONUS')`,
          ),
          checkExpression(
            'CoinLedgerEntry_type_check_aaa2699c',
            sql`"type" IN ('PURCHASE', 'BONUS_CREDIT', 'PROMOTIONAL_CREDIT', 'CALL_CHARGE', 'REFUND', 'EXPIRY', 'ADMIN_ADJUSTMENT', 'REVERSAL')`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'CoinLot',
        columns: [
          col('bucket', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('expiresAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('originalCoins', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
          col('remainingCoins', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
          col('sourceId', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('sourcePaymentOrderId', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('sourceType', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('walletId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression('CoinLot_bucket_check_6db79ab6', sql`"bucket" IN ('PURCHASED', 'BONUS')`),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'CoinPackage',
        columns: [
          col('baseCoins', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
          col('bonusCoins', 'int8', {
            notNull: true,
            default: lit('0'),
            codecRef: { codecId: 'pg/int8@1' },
          }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('currency', 'text', {
            notNull: true,
            default: lit('INR'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('description', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('name', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('pricePaise', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
          col('sortOrder', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('status', 'text', {
            notNull: true,
            default: lit('DRAFT'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'CoinPackage_status_check_141e8025',
            sql`"status" IN ('DRAFT', 'ACTIVE', 'INACTIVE')`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'CoinWallet',
        columns: [
          col('bonusCoins', 'int8', {
            notNull: true,
            default: lit('0'),
            codecRef: { codecId: 'pg/int8@1' },
          }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('purchasedCoins', 'int8', {
            notNull: true,
            default: lit('0'),
            codecRef: { codecId: 'pg/int8@1' },
          }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('userId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'FinancialAccount',
        columns: [
          col('accountCode', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('currency', 'text', {
            notNull: true,
            default: lit('INR'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('name', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('ownerUserId', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('type', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'FinancialAccount_type_check_e2bdb04f',
            sql`"type" IN ('ASSET', 'LIABILITY', 'REVENUE', 'EXPENSE', 'EQUITY')`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'HostCategory',
        columns: [
          col('categoryId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('hostId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'HostEarning',
        columns: [
          col('availableAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('callId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('commissionPaise', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('grossAmountPaise', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
          col('hostId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('netAmountPaise', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
          col('paidAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('status', 'text', {
            notNull: true,
            default: lit('PENDING'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'HostEarning_status_check_ac5fc320',
            sql`"status" IN ('PENDING', 'AVAILABLE', 'PROCESSING', 'PAID', 'REVERSED')`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'HostPricing',
        columns: [
          col('audioRateCoins', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
          col('commissionBps', 'int4', {
            notNull: true,
            default: lit(3000),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('configuredByAdminId', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('effectiveFrom', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('effectiveUntil', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('hostId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('isActive', 'bool', {
            notNull: true,
            default: lit(true),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('videoRateCoins', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'HostProfile',
        columns: [
          col('averageRating', 'numeric(4,2)', {
            notNull: true,
            default: lit('0.00'),
            codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 4, scale: 2 } },
          }),
          col('bio', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('gender', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('isApproved', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('isOnline', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('languages', 'text[]', {
            notNull: true,
            default: lit([]),
            codecRef: { codecId: 'pg/text@1', many: true },
          }),
          col('lastHeartbeatAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('profileImage', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('totalRatings', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('userId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('verificationStatus', 'text', {
            notNull: true,
            default: lit('NOT_SUBMITTED'),
            codecRef: { codecId: 'pg/text@1' },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'HostProfile_languages_elem_not_null_d4aa0a00',
            sql`array_position("languages", NULL) IS NULL`,
          ),
          checkExpression(
            'HostProfile_verificationStatus_check_f1e8d91a',
            sql`"verificationStatus" IN ('NOT_SUBMITTED', 'PENDING', 'UNDER_REVIEW', 'APPROVED', 'REJECTED')`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'HostQualification',
        columns: [
          col('approvedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('approvedBy', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('completedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('completedSeconds', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('hostId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('requiredSeconds', 'int4', {
            notNull: true,
            default: lit(3600),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('startedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('status', 'text', {
            notNull: true,
            default: lit('NOT_STARTED'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'HostQualification_status_check_f89e0d57',
            sql`"status" IN ('NOT_STARTED', 'QUALIFYING', 'QUALIFICATION_COMPLETED', 'PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED')`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'HostQualificationEntry',
        columns: [
          col('callId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('eligibleSeconds', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('qualificationId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('verifiedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'HostVerificationDocument',
        columns: [
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('documentHash', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('documentType', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('hostId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('remarks', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('reviewedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('reviewedBy', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('status', 'text', {
            notNull: true,
            default: lit('PENDING'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('storageKey', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'HostVerificationDocument_status_check_8b5f5ac0',
            sql`"status" IN ('NOT_SUBMITTED', 'PENDING', 'UNDER_REVIEW', 'APPROVED', 'REJECTED')`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'JournalTransaction',
        columns: [
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('description', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('idempotencyKey', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('reversalOfId', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('sourceId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('sourceType', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('status', 'text', {
            notNull: true,
            default: lit('POSTED'),
            codecRef: { codecId: 'pg/text@1' },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'JournalTransaction_status_check_84d18ad9',
            sql`"status" IN ('POSTED', 'REVERSED')`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'LedgerEntry',
        columns: [
          col('accountId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('creditPaise', 'int8', {
            notNull: true,
            default: lit('0'),
            codecRef: { codecId: 'pg/int8@1' },
          }),
          col('debitPaise', 'int8', {
            notNull: true,
            default: lit('0'),
            codecRef: { codecId: 'pg/int8@1' },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('journalId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'Notification',
        columns: [
          col('body', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('data', 'json', { codecRef: { codecId: 'pg/json@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('isRead', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('readAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('title', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('type', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('userId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'Notification_type_check_188966b9',
            sql`"type" IN ('CALL_REQUEST', 'CALL_ACCEPTED', 'CALL_MISSED', 'CALL_ENDED', 'LOW_BALANCE', 'COINS_PURCHASED', 'QUALIFICATION_PROGRESS', 'QUALIFICATION_COMPLETED', 'MONETIZATION_APPROVED', 'EARNING_RECEIVED', 'PAYOUT_UPDATED', 'ACCOUNT_UPDATE', 'SYSTEM')`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'PaymentOrder',
        columns: [
          col('amountPaise', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
          col('bonusCoins', 'int8', {
            notNull: true,
            default: lit('0'),
            codecRef: { codecId: 'pg/int8@1' },
          }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('currency', 'text', {
            notNull: true,
            default: lit('INR'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('idempotencyKey', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('packageId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('provider', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('providerOrderId', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('providerPaymentId', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('purchasedCoins', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
          col('status', 'text', {
            notNull: true,
            default: lit('CREATED'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('succeededAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('userId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'PaymentOrder_status_check_97665a6b',
            sql`"status" IN ('CREATED', 'PENDING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'REFUNDED', 'PARTIALLY_REFUNDED')`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'PaymentWebhookEvent',
        columns: [
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('eventType', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('payload', 'json', { notNull: true, codecRef: { codecId: 'pg/json@1' } }),
          col('processedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('processingError', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('provider', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('providerEventId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('signatureVerified', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'PayoutDestination',
        columns: [
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('destinationType', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('hostId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('isActive', 'bool', {
            notNull: true,
            default: lit(true),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('isVerified', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('maskedIdentifier', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('providerAccountId', 'text', { codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'PayoutRequest',
        columns: [
          col('amountPaise', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('currency', 'text', {
            notNull: true,
            default: lit('INR'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('destinationId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('failureReason', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('hostId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('idempotencyKey', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('processedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('providerPayoutId', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('reviewedBy', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('status', 'text', {
            notNull: true,
            default: lit('REQUESTED'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'PayoutRequest_status_check_081c0a46',
            sql`"status" IN ('REQUESTED', 'UNDER_REVIEW', 'APPROVED', 'PROCESSING', 'PAID', 'REJECTED', 'FAILED')`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'PayoutWebhookEvent',
        columns: [
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('eventType', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('payload', 'json', { notNull: true, codecRef: { codecId: 'pg/json@1' } }),
          col('processedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('provider', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('providerEventId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('signatureVerified', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'PlatformSetting',
        columns: [
          col('description', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('key', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('updatedBy', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('value', 'json', { notNull: true, codecRef: { codecId: 'pg/json@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'Refund',
        columns: [
          col('amountPaise', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('idempotencyKey', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('paymentOrderId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('providerRefundId', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('reason', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('status', 'text', {
            notNull: true,
            default: lit('REQUESTED'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'Refund_status_check_214a4f47',
            sql`"status" IN ('REQUESTED', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'REJECTED')`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'User',
        columns: [
          col('ageVerifiedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('clerkUserId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('dateOfBirth', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('email', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('name', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('phone', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('role', 'text', {
            notNull: true,
            default: lit('CUSTOMER'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('status', 'text', {
            notNull: true,
            default: lit('PENDING'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression('User_role_check_3cc42c46', sql`"role" IN ('CUSTOMER', 'ADMIN')`),
          checkExpression(
            'User_status_check_361534d6',
            sql`"status" IN ('PENDING', 'ACTIVE', 'SUSPENDED', 'BLOCKED')`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'UserBlock',
        columns: [
          col('blockedId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('blockerId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('reason', 'text', { codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'UserDevice',
        columns: [
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('isActive', 'bool', {
            notNull: true,
            default: lit(true),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('lastUsedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('platform', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('pushToken', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('userId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'UserReport',
        columns: [
          col('callId', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('description', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('reason', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('reportedHostId', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('reportedUserId', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('reporterId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('resolution', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('reviewedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('reviewedBy', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('status', 'text', {
            notNull: true,
            default: lit('OPEN'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'UserReport_status_check_0cd47f74',
            sql`"status" IN ('OPEN', 'UNDER_REVIEW', 'RESOLVED', 'DISMISSED')`,
          ),
        ],
      }),
      this.addUnique({
        schema: 'public',
        table: 'CallCharge',
        constraint: 'CallCharge_journalId_key',
        columns: ['journalId'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'CallCharge',
        constraint: 'CallCharge_callId_intervalNumber_key',
        columns: ['callId', 'intervalNumber'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'CallEvent',
        constraint: 'CallEvent_eventKey_key',
        columns: ['eventKey'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'CallParticipant',
        constraint: 'CallParticipant_callId_userId_key',
        columns: ['callId', 'userId'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'CallRating',
        constraint: 'CallRating_callId_key',
        columns: ['callId'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'CallSession',
        constraint: 'CallSession_livekitRoomName_key',
        columns: ['livekitRoomName'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'CallSession',
        constraint: 'CallSession_idempotencyKey_key',
        columns: ['idempotencyKey'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'Category',
        constraint: 'Category_name_key',
        columns: ['name'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'Category',
        constraint: 'Category_slug_key',
        columns: ['slug'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'CoinLedgerEntry',
        constraint: 'CoinLedgerEntry_idempotencyKey_key',
        columns: ['idempotencyKey'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'CoinWallet',
        constraint: 'CoinWallet_userId_key',
        columns: ['userId'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'FinancialAccount',
        constraint: 'FinancialAccount_accountCode_key',
        columns: ['accountCode'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'HostCategory',
        constraint: 'HostCategory_hostId_categoryId_key',
        columns: ['hostId', 'categoryId'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'HostEarning',
        constraint: 'HostEarning_callId_key',
        columns: ['callId'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'HostProfile',
        constraint: 'HostProfile_userId_key',
        columns: ['userId'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'HostQualification',
        constraint: 'HostQualification_hostId_key',
        columns: ['hostId'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'HostQualificationEntry',
        constraint: 'HostQualificationEntry_callId_key',
        columns: ['callId'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'JournalTransaction',
        constraint: 'JournalTransaction_idempotencyKey_key',
        columns: ['idempotencyKey'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'JournalTransaction',
        constraint: 'JournalTransaction_reversalOfId_key',
        columns: ['reversalOfId'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'PaymentOrder',
        constraint: 'PaymentOrder_providerOrderId_key',
        columns: ['providerOrderId'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'PaymentOrder',
        constraint: 'PaymentOrder_providerPaymentId_key',
        columns: ['providerPaymentId'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'PaymentOrder',
        constraint: 'PaymentOrder_idempotencyKey_key',
        columns: ['idempotencyKey'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'PaymentWebhookEvent',
        constraint: 'PaymentWebhookEvent_provider_providerEventId_key',
        columns: ['provider', 'providerEventId'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'PayoutRequest',
        constraint: 'PayoutRequest_providerPayoutId_key',
        columns: ['providerPayoutId'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'PayoutRequest',
        constraint: 'PayoutRequest_idempotencyKey_key',
        columns: ['idempotencyKey'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'PayoutWebhookEvent',
        constraint: 'PayoutWebhookEvent_provider_providerEventId_key',
        columns: ['provider', 'providerEventId'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'PlatformSetting',
        constraint: 'PlatformSetting_key_key',
        columns: ['key'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'Refund',
        constraint: 'Refund_providerRefundId_key',
        columns: ['providerRefundId'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'Refund',
        constraint: 'Refund_idempotencyKey_key',
        columns: ['idempotencyKey'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'User',
        constraint: 'User_clerkUserId_key',
        columns: ['clerkUserId'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'User',
        constraint: 'User_email_key',
        columns: ['email'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'User',
        constraint: 'User_phone_key',
        columns: ['phone'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'UserBlock',
        constraint: 'UserBlock_blockerId_blockedId_key',
        columns: ['blockerId', 'blockedId'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'UserDevice',
        constraint: 'UserDevice_pushToken_key',
        columns: ['pushToken'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'AdminAuditLog',
        index: 'AdminAuditLog_adminId_createdAt_idx_5015ed56',
        columns: ['adminId', 'createdAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'AdminAuditLog',
        index: 'AdminAuditLog_entityType_entityId_idx_ea0fa809',
        columns: ['entityType', 'entityId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CallCharge',
        index: 'CallCharge_callId_idx_94f83d57',
        columns: ['callId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CallCharge',
        index: 'CallCharge_chargedAt_idx_d0b9934e',
        columns: ['chargedAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CallConnectionInterval',
        index: 'CallConnectionInterval_participantId_idx_e6c70ceb',
        columns: ['participantId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CallConnectionInterval',
        index: 'CallConnectionInterval_participantId_joinedAt_idx_299f07d0',
        columns: ['participantId', 'joinedAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CallEvent',
        index: 'CallEvent_callId_idx_94f83d57',
        columns: ['callId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CallEvent',
        index: 'CallEvent_callId_occurredAt_idx_2179407e',
        columns: ['callId', 'occurredAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CallParticipant',
        index: 'CallParticipant_callId_idx_94f83d57',
        columns: ['callId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CallParticipant',
        index: 'CallParticipant_userId_idx_a489d58a',
        columns: ['userId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CallParticipant',
        index: 'CallParticipant_userId_joinedAt_idx_2b8621c7',
        columns: ['userId', 'joinedAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CallRating',
        index: 'CallRating_customerId_idx_b2a8a46c',
        columns: ['customerId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CallRating',
        index: 'CallRating_hostId_createdAt_idx_f64437ac',
        columns: ['hostId', 'createdAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CallRating',
        index: 'CallRating_hostId_idx_05205577',
        columns: ['hostId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CallSession',
        index: 'CallSession_billingMode_status_idx_18dbb680',
        columns: ['billingMode', 'status'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CallSession',
        index: 'CallSession_customerId_createdAt_idx_f10a1fb1',
        columns: ['customerId', 'createdAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CallSession',
        index: 'CallSession_customerId_idx_b2a8a46c',
        columns: ['customerId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CallSession',
        index: 'CallSession_hostId_idx_05205577',
        columns: ['hostId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CallSession',
        index: 'CallSession_hostId_status_idx_8e08345f',
        columns: ['hostId', 'status'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CallSession',
        index: 'CallSession_status_connectedAt_idx_1f904539',
        columns: ['status', 'connectedAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CoinLedgerEntry',
        index: 'CoinLedgerEntry_callId_idx_94f83d57',
        columns: ['callId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CoinLedgerEntry',
        index: 'CoinLedgerEntry_lotId_idx_89e2b884',
        columns: ['lotId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CoinLedgerEntry',
        index: 'CoinLedgerEntry_referenceType_referenceId_idx_d11658f3',
        columns: ['referenceType', 'referenceId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CoinLedgerEntry',
        index: 'CoinLedgerEntry_walletId_createdAt_idx_5931d2fb',
        columns: ['walletId', 'createdAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CoinLedgerEntry',
        index: 'CoinLedgerEntry_walletId_idx_2e003173',
        columns: ['walletId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CoinLot',
        index: 'CoinLot_sourcePaymentOrderId_idx_44e0b8a6',
        columns: ['sourcePaymentOrderId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CoinLot',
        index: 'CoinLot_walletId_bucket_expiresAt_idx_29827c2a',
        columns: ['walletId', 'bucket', 'expiresAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CoinLot',
        index: 'CoinLot_walletId_idx_2e003173',
        columns: ['walletId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CoinPackage',
        index: 'CoinPackage_status_sortOrder_idx_f274e6a2',
        columns: ['status', 'sortOrder'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'FinancialAccount',
        index: 'FinancialAccount_ownerUserId_type_idx_c6ef8312',
        columns: ['ownerUserId', 'type'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'HostCategory',
        index: 'HostCategory_categoryId_idx_15c304f2',
        columns: ['categoryId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'HostCategory',
        index: 'HostCategory_hostId_idx_05205577',
        columns: ['hostId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'HostEarning',
        index: 'HostEarning_hostId_idx_05205577',
        columns: ['hostId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'HostEarning',
        index: 'HostEarning_hostId_status_createdAt_idx_8475dda1',
        columns: ['hostId', 'status', 'createdAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'HostPricing',
        index: 'HostPricing_hostId_idx_05205577',
        columns: ['hostId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'HostPricing',
        index: 'HostPricing_hostId_isActive_effectiveFrom_idx_d33e9a0b',
        columns: ['hostId', 'isActive', 'effectiveFrom'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'HostProfile',
        index: 'HostProfile_isApproved_isOnline_idx_4affa62a',
        columns: ['isApproved', 'isOnline'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'HostProfile',
        index: 'HostProfile_verificationStatus_idx_d9c050e0',
        columns: ['verificationStatus'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'HostQualification',
        index: 'HostQualification_status_idx_e98638ab',
        columns: ['status'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'HostQualificationEntry',
        index: 'HostQualificationEntry_qualificationId_idx_758f367d',
        columns: ['qualificationId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'HostQualificationEntry',
        index: 'HostQualificationEntry_qualificationId_verifiedAt_idx_87c00d6e',
        columns: ['qualificationId', 'verifiedAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'HostVerificationDocument',
        index: 'HostVerificationDocument_hostId_idx_05205577',
        columns: ['hostId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'HostVerificationDocument',
        index: 'HostVerificationDocument_hostId_status_idx_8e08345f',
        columns: ['hostId', 'status'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'JournalTransaction',
        index: 'JournalTransaction_createdAt_idx_9575dbd7',
        columns: ['createdAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'JournalTransaction',
        index: 'JournalTransaction_sourceType_sourceId_idx_9b8c3bc3',
        columns: ['sourceType', 'sourceId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'LedgerEntry',
        index: 'LedgerEntry_accountId_createdAt_idx_843b5d93',
        columns: ['accountId', 'createdAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'LedgerEntry',
        index: 'LedgerEntry_accountId_idx_cbfb3085',
        columns: ['accountId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'LedgerEntry',
        index: 'LedgerEntry_journalId_idx_f612d3ad',
        columns: ['journalId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Notification',
        index: 'Notification_userId_idx_a489d58a',
        columns: ['userId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Notification',
        index: 'Notification_userId_isRead_createdAt_idx_33778255',
        columns: ['userId', 'isRead', 'createdAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PaymentOrder',
        index: 'PaymentOrder_packageId_idx_51f866f4',
        columns: ['packageId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PaymentOrder',
        index: 'PaymentOrder_status_createdAt_idx_58610442',
        columns: ['status', 'createdAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PaymentOrder',
        index: 'PaymentOrder_userId_createdAt_idx_f726f04a',
        columns: ['userId', 'createdAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PaymentOrder',
        index: 'PaymentOrder_userId_idx_a489d58a',
        columns: ['userId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PaymentWebhookEvent',
        index: 'PaymentWebhookEvent_processedAt_idx_e83f4a54',
        columns: ['processedAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PayoutDestination',
        index: 'PayoutDestination_hostId_idx_05205577',
        columns: ['hostId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PayoutDestination',
        index: 'PayoutDestination_hostId_isActive_idx_5e15a4ee',
        columns: ['hostId', 'isActive'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PayoutRequest',
        index: 'PayoutRequest_destinationId_idx_1646ee5c',
        columns: ['destinationId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PayoutRequest',
        index: 'PayoutRequest_hostId_idx_05205577',
        columns: ['hostId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PayoutRequest',
        index: 'PayoutRequest_hostId_status_createdAt_idx_8475dda1',
        columns: ['hostId', 'status', 'createdAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Refund',
        index: 'Refund_paymentOrderId_idx_8a364cd5',
        columns: ['paymentOrderId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Refund',
        index: 'Refund_paymentOrderId_status_idx_e3aae269',
        columns: ['paymentOrderId', 'status'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'User',
        index: 'User_createdAt_idx_9575dbd7',
        columns: ['createdAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'User',
        index: 'User_role_status_idx_e87879e1',
        columns: ['role', 'status'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'UserBlock',
        index: 'UserBlock_blockedId_idx_e3047657',
        columns: ['blockedId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'UserBlock',
        index: 'UserBlock_blockerId_idx_a25bd35c',
        columns: ['blockerId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'UserDevice',
        index: 'UserDevice_userId_idx_a489d58a',
        columns: ['userId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'UserDevice',
        index: 'UserDevice_userId_isActive_idx_c5d1c334',
        columns: ['userId', 'isActive'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'UserReport',
        index: 'UserReport_reportedHostId_idx_33363c5d',
        columns: ['reportedHostId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'UserReport',
        index: 'UserReport_reportedUserId_idx_3f833bb2',
        columns: ['reportedUserId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'UserReport',
        index: 'UserReport_reporterId_idx_aa245831',
        columns: ['reporterId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'UserReport',
        index: 'UserReport_status_createdAt_idx_58610442',
        columns: ['status', 'createdAt'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'CallCharge',
        foreignKey: {
          name: 'CallCharge_callId_fkey',
          columns: ['callId'],
          references: { schema: 'public', table: 'CallSession', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'CallCharge',
        foreignKey: {
          name: 'CallCharge_journalId_fkey',
          columns: ['journalId'],
          references: { schema: 'public', table: 'JournalTransaction', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'CallConnectionInterval',
        foreignKey: {
          name: 'CallConnectionInterval_participantId_fkey',
          columns: ['participantId'],
          references: { schema: 'public', table: 'CallParticipant', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'CallEvent',
        foreignKey: {
          name: 'CallEvent_callId_fkey',
          columns: ['callId'],
          references: { schema: 'public', table: 'CallSession', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'CallParticipant',
        foreignKey: {
          name: 'CallParticipant_callId_fkey',
          columns: ['callId'],
          references: { schema: 'public', table: 'CallSession', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'CallParticipant',
        foreignKey: {
          name: 'CallParticipant_userId_fkey',
          columns: ['userId'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'CallRating',
        foreignKey: {
          name: 'CallRating_callId_fkey',
          columns: ['callId'],
          references: { schema: 'public', table: 'CallSession', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'CallRating',
        foreignKey: {
          name: 'CallRating_customerId_fkey',
          columns: ['customerId'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'CallRating',
        foreignKey: {
          name: 'CallRating_hostId_fkey',
          columns: ['hostId'],
          references: { schema: 'public', table: 'HostProfile', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'CallSession',
        foreignKey: {
          name: 'CallSession_customerId_fkey',
          columns: ['customerId'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'CallSession',
        foreignKey: {
          name: 'CallSession_hostId_fkey',
          columns: ['hostId'],
          references: { schema: 'public', table: 'HostProfile', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'CoinLedgerEntry',
        foreignKey: {
          name: 'CoinLedgerEntry_walletId_fkey',
          columns: ['walletId'],
          references: { schema: 'public', table: 'CoinWallet', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'CoinLedgerEntry',
        foreignKey: {
          name: 'CoinLedgerEntry_lotId_fkey',
          columns: ['lotId'],
          references: { schema: 'public', table: 'CoinLot', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'CoinLedgerEntry',
        foreignKey: {
          name: 'CoinLedgerEntry_callId_fkey',
          columns: ['callId'],
          references: { schema: 'public', table: 'CallSession', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'CoinLot',
        foreignKey: {
          name: 'CoinLot_walletId_fkey',
          columns: ['walletId'],
          references: { schema: 'public', table: 'CoinWallet', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'CoinLot',
        foreignKey: {
          name: 'CoinLot_sourcePaymentOrderId_fkey',
          columns: ['sourcePaymentOrderId'],
          references: { schema: 'public', table: 'PaymentOrder', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'CoinWallet',
        foreignKey: {
          name: 'CoinWallet_userId_fkey',
          columns: ['userId'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'HostCategory',
        foreignKey: {
          name: 'HostCategory_hostId_fkey',
          columns: ['hostId'],
          references: { schema: 'public', table: 'HostProfile', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'HostCategory',
        foreignKey: {
          name: 'HostCategory_categoryId_fkey',
          columns: ['categoryId'],
          references: { schema: 'public', table: 'Category', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'HostEarning',
        foreignKey: {
          name: 'HostEarning_hostId_fkey',
          columns: ['hostId'],
          references: { schema: 'public', table: 'HostProfile', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'HostEarning',
        foreignKey: {
          name: 'HostEarning_callId_fkey',
          columns: ['callId'],
          references: { schema: 'public', table: 'CallSession', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'HostPricing',
        foreignKey: {
          name: 'HostPricing_hostId_fkey',
          columns: ['hostId'],
          references: { schema: 'public', table: 'HostProfile', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'HostProfile',
        foreignKey: {
          name: 'HostProfile_userId_fkey',
          columns: ['userId'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'HostQualification',
        foreignKey: {
          name: 'HostQualification_hostId_fkey',
          columns: ['hostId'],
          references: { schema: 'public', table: 'HostProfile', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'HostQualificationEntry',
        foreignKey: {
          name: 'HostQualificationEntry_qualificationId_fkey',
          columns: ['qualificationId'],
          references: { schema: 'public', table: 'HostQualification', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'HostQualificationEntry',
        foreignKey: {
          name: 'HostQualificationEntry_callId_fkey',
          columns: ['callId'],
          references: { schema: 'public', table: 'CallSession', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'HostVerificationDocument',
        foreignKey: {
          name: 'HostVerificationDocument_hostId_fkey',
          columns: ['hostId'],
          references: { schema: 'public', table: 'HostProfile', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'LedgerEntry',
        foreignKey: {
          name: 'LedgerEntry_journalId_fkey',
          columns: ['journalId'],
          references: { schema: 'public', table: 'JournalTransaction', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'LedgerEntry',
        foreignKey: {
          name: 'LedgerEntry_accountId_fkey',
          columns: ['accountId'],
          references: { schema: 'public', table: 'FinancialAccount', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'Notification',
        foreignKey: {
          name: 'Notification_userId_fkey',
          columns: ['userId'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'PaymentOrder',
        foreignKey: {
          name: 'PaymentOrder_userId_fkey',
          columns: ['userId'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'PaymentOrder',
        foreignKey: {
          name: 'PaymentOrder_packageId_fkey',
          columns: ['packageId'],
          references: { schema: 'public', table: 'CoinPackage', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'PayoutDestination',
        foreignKey: {
          name: 'PayoutDestination_hostId_fkey',
          columns: ['hostId'],
          references: { schema: 'public', table: 'HostProfile', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'PayoutRequest',
        foreignKey: {
          name: 'PayoutRequest_hostId_fkey',
          columns: ['hostId'],
          references: { schema: 'public', table: 'HostProfile', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'PayoutRequest',
        foreignKey: {
          name: 'PayoutRequest_destinationId_fkey',
          columns: ['destinationId'],
          references: { schema: 'public', table: 'PayoutDestination', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'Refund',
        foreignKey: {
          name: 'Refund_paymentOrderId_fkey',
          columns: ['paymentOrderId'],
          references: { schema: 'public', table: 'PaymentOrder', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'UserBlock',
        foreignKey: {
          name: 'UserBlock_blockerId_fkey',
          columns: ['blockerId'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'UserBlock',
        foreignKey: {
          name: 'UserBlock_blockedId_fkey',
          columns: ['blockedId'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'UserDevice',
        foreignKey: {
          name: 'UserDevice_userId_fkey',
          columns: ['userId'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'UserReport',
        foreignKey: {
          name: 'UserReport_reporterId_fkey',
          columns: ['reporterId'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'UserReport',
        foreignKey: {
          name: 'UserReport_reportedHostId_fkey',
          columns: ['reportedHostId'],
          references: { schema: 'public', table: 'HostProfile', columns: ['id'] },
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
