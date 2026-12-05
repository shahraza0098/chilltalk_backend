'use client';

import { useState } from 'react';
import type { AdminReconciliationReport } from '../_lib/finance-types';
import { formatCount } from '../_lib/format';
import { integrityKindLabel, RECONCILIATION_COUNTERS } from '../_lib/money-labels';
import { ConfirmActionDialog } from './ui/confirm-action-dialog';
import { Badge } from './ui/status-badge';

/**
 * Runs payment reconciliation (`POST /api/admin/payments/reconcile`). Unlike everything else on the
 * page this changes records, so it sits behind a typed confirmation, and its report (returned by
 * that call; the server keeps no readable history of runs) is shown here afterwards.
 */
export function ReconciliationRun() {
  const [report, setReport] = useState<AdminReconciliationReport | null>(null);

  return (
    <div className="space-y-4">
      <ConfirmActionDialog
        triggerLabel="Run reconciliation"
        triggerTone="danger"
        title="Run payment reconciliation"
        description="This asks the payment provider about open orders and refunds and applies what it reports. It changes records."
        checklist={[
          'Open orders older than five minutes that the provider reports as paid are credited to the customer (once, as a webhook would).',
          'Expired unpaid orders are cancelled; orders the provider reports as failed are marked failed.',
          'Refunds the provider never accepted are resubmitted with the same idempotency key; finished refunds are settled.',
          'Expired coin holds are released, then every wallet is checked against its ledger, lots and holds.',
        ]}
        endpoint="/api/admin/payments/reconcile"
        confirmText="RECONCILE"
        confirmLabel="Run reconciliation"
        successMessage="Reconciliation finished."
        onSuccess={(data) => setReport(data as AdminReconciliationReport)}
      />

      {report ? (
        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800">
          <p className="border-b border-zinc-100 px-4 py-3 text-sm font-medium dark:border-zinc-800">Result of the run you started</p>
          <dl className="divide-y divide-zinc-100 text-sm dark:divide-zinc-800">
            {RECONCILIATION_COUNTERS.map((counter) => (
              <div key={counter.key} className="flex items-center justify-between gap-4 px-4 py-2">
                <dt className="text-zinc-600 dark:text-zinc-400">
                  {counter.label}
                  {counter.changesRecords && report[counter.key] > 0 ? <span className="ml-2"><Badge tone="warning">Records changed</Badge></span> : null}
                </dt>
                <dd className="font-medium tabular-nums">{formatCount(report[counter.key])}</dd>
              </div>
            ))}
          </dl>
          <div className="border-t border-zinc-100 px-4 py-3 text-sm dark:border-zinc-800">
            {report.integrityIssues.length === 0 ? (
              <p className="text-emerald-700 dark:text-emerald-300">Every wallet checked matches its ledger, lots and holds.</p>
            ) : (
              <>
                <p className="font-medium text-red-700 dark:text-red-300">{report.integrityIssues.length} wallet integrity issue(s) need investigation</p>
                <ul className="mt-2 space-y-1">
                  {report.integrityIssues.map((issue, index) => (
                    <li key={`${issue.walletId}-${issue.kind}-${index}`} className="text-zinc-600 dark:text-zinc-400">
                      {integrityKindLabel(issue.kind)} · wallet <span className="font-mono text-xs">{issue.walletId}</span>
                      {issue.detail ? <span className="block text-xs text-zinc-500">{issue.detail}</span> : null}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
