import type { Metadata } from 'next';
import Form from 'next/form';
import Link from 'next/link';
import { Suspense, type ReactNode } from 'react';
import { directoryHandlers } from '@/server/admin-directory/directory-routes';
import { AdminOnly } from '../../_components/admin-only';
import { ClearFilters, FilterTabs } from '../../_components/ui/filters';
import { PageHeader, Panel } from '../../_components/ui/page-header';
import { Pagination } from '../../_components/ui/pagination';
import { EmptyState, ErrorState, ListPanelSkeleton, PageHeaderSkeleton } from '../../_components/ui/states';
import { Badge, type BadgeTone } from '../../_components/ui/status-badge';
import { AUDIT_CATEGORY_FILTERS, auditActionLabel, auditEntityHref, auditFieldLabel, categoryLabel, formatAuditValue } from '../../_lib/audit-labels';
import type { AdminAuditEntry, AdminAuditPage } from '../../_lib/directory-types';
import { formatDateTime, formatRelative } from '../../_lib/format';
import { invokeAdminRead } from '../../_lib/invoke-admin-read';
import { hrefWith, pickParams, type SearchParamsRecord } from '../../_lib/query';

export const metadata: Metadata = { title: 'Audit log' };

const BASE_PATH = '/admin/audit';
const QUERY_KEYS = ['category', 'action', 'actorId', 'entityType', 'entityId', 'from', 'to', 'page'] as const;
const FILTER_FIELDS = [
  { name: 'actorId', label: 'Actor user ID', placeholder: 'Exact user ID' },
  { name: 'action', label: 'Action', placeholder: 'e.g. REFUND_REQUESTED' },
  { name: 'entityType', label: 'Entity type', placeholder: 'e.g. HostProfile' },
  { name: 'entityId', label: 'Entity ID', placeholder: 'Exact ID' },
] as const;

const CATEGORY_TONES: Record<string, BadgeTone> = {
  FINANCIAL: 'warning',
  HOST_REVIEW: 'info',
  MONETIZATION: 'success',
  CONFIGURATION: 'accent',
  ACCESS: 'danger',
  KYC: 'neutral',
  OTHER: 'neutral',
};

export default function AuditLogPage({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  return (
    <AdminOnly
      fallback={
        <>
          <PageHeaderSkeleton />
          <ListPanelSkeleton />
        </>
      }
    >
      <PageHeader
        title="Audit log"
        description="What administrators did, newest first, and the separate KYC trail (hosts, administrators and the malware scanner). Read-only: entries are never edited or deleted. Stored values are shown only from an allow-list."
      />
      <Suspense fallback={<ListPanelSkeleton />}>
        <AuditList searchParams={searchParams} />
      </Suspense>
    </AdminOnly>
  );
}

async function AuditList({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  const query = pickParams(await searchParams, QUERY_KEYS);
  const result = await invokeAdminRead<AdminAuditPage>(directoryHandlers.auditLog, { path: '/api/admin/audit-log', query });
  const filtered = FILTER_FIELDS.some((f) => query[f.name]) || Boolean(query.from || query.to);
  const kyc = query.category === 'KYC';

  return (
    <Panel>
      <div className="space-y-4 border-b border-zinc-100 px-5 py-4 dark:border-zinc-800">
        <FilterTabs basePath={BASE_PATH} query={query} param="category" options={AUDIT_CATEGORY_FILTERS} label="Audit category" />
        <Form action={BASE_PATH} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7" aria-label="Filter audit entries">
          {query.category ? <input type="hidden" name="category" value={query.category} /> : null}
          {FILTER_FIELDS.filter((f) => !(kyc && f.name === 'entityType')).map((f) => (
            <label key={f.name} className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
              {kyc && f.name === 'entityId' ? 'KYC application ID' : f.label}
              <input name={f.name} defaultValue={query[f.name] ?? ''} placeholder={f.placeholder} maxLength={64} className={INPUT} />
            </label>
          ))}
          <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
            From (IST)
            <input type="date" name="from" defaultValue={query.from ?? ''} className={INPUT} />
          </label>
          <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
            To (IST)
            <input type="date" name="to" defaultValue={query.to ?? ''} className={INPUT} />
          </label>
          <div className="flex items-end gap-3">
            <button type="submit" className="rounded-lg bg-indigo-600 px-3.5 py-2 text-sm font-medium text-white shadow-xs hover:bg-indigo-500">
              Apply
            </button>
            {filtered ? <ClearFilters basePath={query.category ? `${BASE_PATH}?category=${query.category}` : BASE_PATH} /> : null}
          </div>
        </Form>
      </div>
      {result.ok ? (
        result.data.items.length === 0 ? (
          <EmptyState title="No audit entries match" description={filtered ? 'Try a wider date range or fewer filters.' : undefined} />
        ) : (
          <>
            <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {result.data.items.map((entry) => (
                <AuditRow key={entry.entryId} entry={entry} />
              ))}
            </ul>
            <Pagination basePath={BASE_PATH} query={query} {...result.data} />
          </>
        )
      ) : (
        <div className="p-5">
          <ErrorState error={result.error} retryHref={hrefWith(BASE_PATH, query, {})} />
        </div>
      )}
    </Panel>
  );
}

const INPUT =
  'mt-1 w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-sm font-normal text-zinc-900 shadow-xs outline-none focus:border-indigo-400 focus:ring-3 focus:ring-indigo-500/15 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100';

function AuditRow({ entry }: { entry: AdminAuditEntry }) {
  const href = auditEntityHref(entry.entity.type, entry.entity.id);
  const actorLabel = entry.actor.name ?? `${entry.actor.role === 'ADMIN' ? 'Administrator' : entry.actor.role === 'HOST' ? 'Host' : 'System'} ${entry.actor.id.length > 10 ? `${entry.actor.id.slice(0, 8)}…` : entry.actor.id}`;
  return (
    <li>
      <details className="group">
        <summary className="flex cursor-pointer list-none flex-col gap-1 px-5 py-3 hover:bg-zinc-50/80 sm:flex-row sm:items-center sm:gap-4 dark:hover:bg-zinc-800/40">
          <span className="w-28 shrink-0">
            <Badge tone={CATEGORY_TONES[entry.category] ?? 'neutral'}>{categoryLabel(entry.category)}</Badge>
          </span>
          <span className="min-w-0 flex-1">
            <span className="text-sm font-medium text-zinc-900 dark:text-zinc-100">{auditActionLabel(entry.action)}</span>
            <span className="block truncate text-xs text-zinc-500">
              by <span data-sensitive>{actorLabel}</span> · {entry.entity.type} <span className="font-mono">{entry.entity.id}</span>
            </span>
          </span>
          <time dateTime={entry.createdAt} title={formatDateTime(entry.createdAt)} className="shrink-0 text-xs text-zinc-500">
            {formatRelative(entry.createdAt)}
          </time>
        </summary>
        <div className="space-y-3 bg-zinc-50/60 px-5 pb-4 pt-2 text-sm dark:bg-zinc-950/40">
          <dl className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
            <Item label="When">{formatDateTime(entry.createdAt)}</Item>
            <Item label="Action">
              <span className="font-mono text-xs">{entry.action}</span>
            </Item>
            <Item label="Actor">
              {entry.actor.name ? <span data-sensitive>{entry.actor.name} </span> : null}
              <span className="font-mono text-xs">{entry.actor.id}</span> ({entry.actor.role.toLowerCase()})
            </Item>
            <Item label="Target">
              {href ? (
                <Link href={href} prefetch={false} className="text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
                  {entry.entity.type} {entry.entity.id}
                </Link>
              ) : (
                `${entry.entity.type} ${entry.entity.id}`
              )}
              {entry.documentId ? <span className="text-zinc-500"> · document {entry.documentId}</span> : null}
            </Item>
          </dl>
          {entry.reason ? (
            <p className="rounded-lg bg-white px-3 py-2 text-zinc-700 ring-1 ring-zinc-200 dark:bg-zinc-900 dark:text-zinc-300 dark:ring-zinc-800">
              <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">Reason </span>
              {entry.reason}
            </p>
          ) : null}
          {entry.changes.length > 0 ? (
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="text-xs uppercase tracking-wide text-zinc-500">
                  <th className="py-1 font-medium">Field</th>
                  <th className="py-1 font-medium">{entry.source === 'KYC' ? '' : 'Before'}</th>
                  <th className="py-1 font-medium">{entry.source === 'KYC' ? 'Value' : 'After'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {entry.changes.map((change) => (
                  <tr key={change.field}>
                    <td className="py-1 pr-3 text-zinc-600 dark:text-zinc-400">{auditFieldLabel(change.field)}</td>
                    <td className="py-1 pr-3 break-all">{entry.source === 'KYC' ? '' : formatAuditValue(change.field, change.before)}</td>
                    <td className="py-1 break-all">{formatAuditValue(change.field, change.after)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-xs text-zinc-500">No recorded values.</p>
          )}
          {entry.omittedFields > 0 ? (
            <p className="text-xs text-zinc-500">
              {entry.omittedFields} stored {entry.omittedFields === 1 ? 'field is' : 'fields are'} not shown (outside the allow-list).
            </p>
          ) : null}
        </div>
      </details>
    </li>
  );
}

function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-2">
      <dt className="w-16 shrink-0 text-xs text-zinc-500">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}
