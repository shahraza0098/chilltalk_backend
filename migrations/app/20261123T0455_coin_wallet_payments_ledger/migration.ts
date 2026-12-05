#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/0b213f3386c6fa3e57abcc108c5e3eb03ad3a40a52b69ac94bb7befa8a5432fd/contract';
import startContract from '../../snapshots/0b213f3386c6fa3e57abcc108c5e3eb03ad3a40a52b69ac94bb7befa8a5432fd/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/2293455971bec92f846836bf6344ebcf36a3217116ecfd38b87a4e102b752528/contract';
import endContract from '../../snapshots/2293455971bec92f846836bf6344ebcf36a3217116ecfd38b87a4e102b752528/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  rawSql,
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
        table: 'CoinHold',
        columns: [
          col('amountCoins', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
          col('capturedCoins', 'int8', {
            notNull: true,
            default: lit('0'),
            codecRef: { codecId: 'pg/int8@1' },
          }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('expiresAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('holdKey', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('referenceId', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('referenceType', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('status', 'text', {
            notNull: true,
            default: lit('HELD'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('walletId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'CoinHold_status_check_00ffdb64',
            sql`"status" IN ('HELD', 'CAPTURED', 'RELEASED')`,
          ),
          checkExpression(
            'coin_hold_amounts_69d391a9',
            sql`"amountCoins" > 0 AND "capturedCoins" >= 0 AND "capturedCoins" <= "amountCoins"`,
          ),
        ],
      }),
      this.addColumn({
        schema: 'public',
        table: 'CoinLedgerEntry',
        column: col('actorUserId', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'CoinLedgerEntry',
        column: col('reason', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'CoinPackage',
        column: col('effectiveFrom', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'CoinPackage',
        column: col('effectiveUntil', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'CoinPackage',
        column: col('version', 'int4', {
          notNull: true,
          default: lit(1),
          codecRef: { codecId: 'pg/int4@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'CoinWallet',
        column: col('heldCoins', 'int8', {
          notNull: true,
          default: lit('0'),
          codecRef: { codecId: 'pg/int8@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'PaymentOrder',
        column: col('expiresAt', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'PaymentOrder',
        column: col('failureReason', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'PaymentOrder',
        column: col('packageName', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'PaymentOrder',
        column: col('packageVersion', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'PaymentOrder',
        column: col('refundedPaise', 'int8', {
          notNull: true,
          default: lit('0'),
          codecRef: { codecId: 'pg/int8@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'PaymentWebhookEvent',
        column: col('paymentOrderId', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'Refund',
        column: col('bonusCoinsReversed', 'int8', {
          notNull: true,
          default: lit('0'),
          codecRef: { codecId: 'pg/int8@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'Refund',
        column: col('failureReason', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'Refund',
        column: col('purchasedCoinsReversed', 'int8', {
          notNull: true,
          default: lit('0'),
          codecRef: { codecId: 'pg/int8@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'Refund',
        column: col('requestedBy', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'Refund',
        column: col('settledAt', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      this.addColumnWithTemporaryDefault({
        schema: 'public',
        table: 'CoinLedgerEntry',
        column: 'balanceAfterCoins',
        type: 'int8',
        temporaryDefault: sql`0`,
      }),
      this.addColumnWithTemporaryDefault({
        schema: 'public',
        table: 'CoinLedgerEntry',
        column: 'operationKey',
        type: 'text',
        temporaryDefault: sql`''`,
      }),
      this.addUnique({
        schema: 'public',
        table: 'CoinHold',
        constraint: 'CoinHold_holdKey_key',
        columns: ['holdKey'],
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'CoinLedgerEntry',
        constraint: 'coin_ledger_amounts_aeff2ff4',
        expression: sql`"deltaCoins" <> 0 AND "balanceAfterCoins" >= 0`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'CoinLot',
        constraint: 'coin_lot_amounts_ac129df6',
        expression: sql`"originalCoins" > 0 AND "remainingCoins" >= 0 AND "remainingCoins" <= "originalCoins"`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'CoinPackage',
        constraint: 'coin_package_amounts_c0f629cf',
        expression: sql`"pricePaise" > 0 AND "baseCoins" > 0 AND "bonusCoins" >= 0 AND "currency" = 'INR'`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'CoinWallet',
        constraint: 'coin_wallet_balance_440f1cd4',
        expression: sql`"purchasedCoins" >= 0 AND "bonusCoins" >= 0 AND "heldCoins" >= 0 AND "heldCoins" <= "purchasedCoins" + "bonusCoins"`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'LedgerEntry',
        constraint: 'ledger_entry_one_side_987f1a2f',
        expression: sql`"debitPaise" >= 0 AND "creditPaise" >= 0 AND (("debitPaise" = 0) <> ("creditPaise" = 0))`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'PaymentOrder',
        constraint: 'payment_order_amounts_e9596f77',
        expression: sql`"amountPaise" > 0 AND "purchasedCoins" > 0 AND "bonusCoins" >= 0 AND "refundedPaise" >= 0 AND "refundedPaise" <= "amountPaise"`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Refund',
        constraint: 'refund_amounts_a2db8067',
        expression: sql`"amountPaise" > 0 AND "purchasedCoinsReversed" >= 0 AND "bonusCoinsReversed" >= 0`,
      }),
      this.createIndex({
        schema: 'public',
        table: 'CoinHold',
        index: 'CoinHold_status_expiresAt_idx_c206f415',
        columns: ['status', 'expiresAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CoinHold',
        index: 'CoinHold_walletId_idx_2e003173',
        columns: ['walletId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CoinHold',
        index: 'CoinHold_walletId_status_idx_656253f4',
        columns: ['walletId', 'status'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CoinLedgerEntry',
        index: 'CoinLedgerEntry_operationKey_idx_cc13cd46',
        columns: ['operationKey'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CoinLot',
        index: 'CoinLot_walletId_createdAt_idx_5931d2fb',
        columns: ['walletId', 'createdAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PaymentWebhookEvent',
        index: 'PaymentWebhookEvent_paymentOrderId_idx_8a364cd5',
        columns: ['paymentOrderId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Refund',
        index: 'Refund_status_createdAt_idx_58610442',
        columns: ['status', 'createdAt'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'CoinHold',
        foreignKey: {
          name: 'CoinHold_walletId_fkey',
          columns: ['walletId'],
          references: { schema: 'public', table: 'CoinWallet', columns: ['id'] },
        },
      }),
      // Ledger integrity, enforced by the database whatever the application does:
      // ledger rows are append-only (corrections are compensating entries) and every journal balances.
      rawSql({
        id: 'function.public.ledger_append_only',
        label: 'Create function "ledger_append_only" and append-only triggers on the ledger tables',
        operationClass: 'additive',
        target: { id: 'postgres', details: { schema: 'public', objectType: 'function' as 'dependency', name: 'ledger_append_only' } },
        precheck: [],
        execute: [
          {
            description: 'create function "ledger_append_only"',
            sql: `CREATE OR REPLACE FUNCTION "public"."ledger_append_only"() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  RAISE EXCEPTION '% rows are append-only; record a compensating entry instead', TG_TABLE_NAME USING ERRCODE = 'P0001';
END;
$fn$`,
          },
          ...['CoinLedgerEntry', 'JournalTransaction', 'LedgerEntry'].flatMap((table) => [
            {
              description: `refuse UPDATE and DELETE on "${table}"`,
              sql: `CREATE TRIGGER "${table}_append_only" BEFORE UPDATE OR DELETE ON "public"."${table}" FOR EACH ROW EXECUTE FUNCTION "public"."ledger_append_only"()`,
            },
            {
              description: `refuse TRUNCATE on "${table}"`,
              sql: `CREATE TRIGGER "${table}_no_truncate" BEFORE TRUNCATE ON "public"."${table}" FOR EACH STATEMENT EXECUTE FUNCTION "public"."ledger_append_only"()`,
            },
          ]),
        ],
        postcheck: [
          {
            description: 'verify the append-only triggers exist',
            sql: `SELECT count(*) = 6 AS "result" FROM "pg_trigger" WHERE "tgname" IN ('CoinLedgerEntry_append_only', 'CoinLedgerEntry_no_truncate', 'JournalTransaction_append_only', 'JournalTransaction_no_truncate', 'LedgerEntry_append_only', 'LedgerEntry_no_truncate')`,
          },
        ],
      }),
      rawSql({
        id: 'function.public.journal_must_balance',
        label: 'Create function "journal_must_balance" and deferred balance triggers',
        operationClass: 'additive',
        target: { id: 'postgres', details: { schema: 'public', objectType: 'function' as 'dependency', name: 'journal_must_balance' } },
        precheck: [],
        execute: [
          {
            description: 'create function "journal_must_balance"',
            sql: `CREATE OR REPLACE FUNCTION "public"."journal_must_balance"() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  jid text;
  lines integer;
  debits numeric;
  credits numeric;
BEGIN
  IF TG_TABLE_NAME = 'LedgerEntry' THEN jid := NEW."journalId"; ELSE jid := NEW."id"; END IF;
  SELECT count(*), coalesce(sum("debitPaise"), 0), coalesce(sum("creditPaise"), 0)
    INTO lines, debits, credits FROM "public"."LedgerEntry" WHERE "journalId" = jid;
  IF lines < 2 OR debits <> credits THEN
    RAISE EXCEPTION 'journal % does not balance (lines %, debits %, credits %)', jid, lines, debits, credits USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END;
$fn$`,
          },
          {
            description: 'check each new journal balances at commit',
            sql: 'CREATE CONSTRAINT TRIGGER "JournalTransaction_balanced" AFTER INSERT ON "public"."JournalTransaction" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "public"."journal_must_balance"()',
          },
          {
            description: 'check the journal of each new ledger line balances at commit',
            sql: 'CREATE CONSTRAINT TRIGGER "LedgerEntry_balanced" AFTER INSERT ON "public"."LedgerEntry" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "public"."journal_must_balance"()',
          },
        ],
        postcheck: [
          {
            description: 'verify the balance triggers exist',
            sql: `SELECT count(*) = 2 AS "result" FROM "pg_trigger" WHERE "tgname" IN ('JournalTransaction_balanced', 'LedgerEntry_balanced')`,
          },
        ],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
