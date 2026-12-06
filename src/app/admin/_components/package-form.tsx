'use client';

import { useRouter } from 'next/navigation';
import { useId, useState, type ChangeEvent, type ReactNode } from 'react';
import { createPackageSchema, PACKAGE_LIMITS } from '@/server/payments/package-rules';
import type { AdminCoinPackage } from '../_lib/finance-types';
import { formatDateTime, formatPaise, humanizeEnum } from '../_lib/format';
import { fieldErrorsFrom, fromDateTimeLocal, numberInput, toDateTimeLocal } from '../_lib/form-values';
import { ConfirmActionDialog } from './ui/confirm-action-dialog';

type Values = {
  name: string;
  description: string;
  pricePaise: string;
  coins: string;
  bonusCoins: string;
  sortOrder: string;
  effectiveFrom: string;
  effectiveUntil: string;
  status: 'DRAFT' | 'ACTIVE' | 'INACTIVE';
};

type EditableField = Exclude<keyof Values, 'status'>;

/** Satisfies the server's reason rule while the form is checked; the real reason is asked for in the dialog. */
const REASON_PLACEHOLDER = 'Reason entered in the confirmation dialog';

const LABELS: Record<EditableField, string> = {
  name: 'Name',
  description: 'Description',
  pricePaise: 'Price',
  coins: 'Coins',
  bonusCoins: 'Bonus coins',
  sortOrder: 'Display order',
  effectiveFrom: 'On sale from',
  effectiveUntil: 'On sale until',
};

/** Changing these on an active package changes what customers pay or get. */
const TERMS: EditableField[] = ['pricePaise', 'coins', 'bonusCoins'];

function valuesFrom(pkg: AdminCoinPackage | null): Values {
  return {
    name: pkg?.name ?? '',
    description: pkg?.description ?? '',
    pricePaise: pkg ? String(pkg.pricePaise) : '',
    coins: pkg ? String(pkg.coins) : '',
    bonusCoins: pkg ? String(pkg.bonusCoins) : '0',
    sortOrder: pkg ? String(pkg.sortOrder) : '0',
    effectiveFrom: toDateTimeLocal(pkg?.effectiveFrom),
    effectiveUntil: toDateTimeLocal(pkg?.effectiveUntil),
    status: pkg?.status ?? 'DRAFT',
  };
}

/** How a value reads to a person; display only, never sent. */
function display(field: EditableField, value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  if (field === 'pricePaise') return formatPaise(value as number);
  if (field === 'coins' || field === 'bonusCoins') return `${Number(value).toLocaleString('en-IN')} coins`;
  if (field === 'effectiveFrom' || field === 'effectiveUntil') return formatDateTime(String(value));
  return String(value);
}

/**
 * Creates a coin package or edits one. Input is checked with the server's own package schema
 * (`src/server/payments/package-rules.ts`: bounds, whole numbers, sale window order) and sent as
 * typed to `POST /api/admin/coin-packages` or `PATCH /api/admin/coin-packages/:id`, which validate
 * it again; an edit sends only the changed fields with the version the admin loaded.
 */
export function PackageForm({ pkg }: { pkg: AdminCoinPackage | null }) {
  const router = useRouter();
  const ids = useId();
  const [values, setValues] = useState<Values>(() => valuesFrom(pkg));
  const [seenVersion, setSeenVersion] = useState(pkg?.version ?? 0);
  const [edited, setEdited] = useState(false);

  // After a save the page reloads with the new version: start again from it.
  if (pkg && seenVersion !== pkg.version) {
    setSeenVersion(pkg.version);
    setValues(valuesFrom(pkg));
    setEdited(false);
  }

  const dateValue = (raw: string) => {
    const iso = fromDateTimeLocal(raw);
    return iso === undefined ? 'invalid' : iso;
  };
  const description = values.description.trim() === '' ? null : values.description;
  const input = {
    name: values.name,
    description,
    pricePaise: numberInput(values.pricePaise),
    coins: numberInput(values.coins),
    bonusCoins: numberInput(values.bonusCoins),
    sortOrder: numberInput(values.sortOrder),
    effectiveFrom: dateValue(values.effectiveFrom),
    effectiveUntil: dateValue(values.effectiveUntil),
  };
  const parsed = createPackageSchema.safeParse({ ...input, status: values.status, reason: REASON_PLACEHOLDER });
  const errors = parsed.success ? {} : fieldErrorsFrom(parsed.error);

  // Fields that differ from the package as loaded (an edit sends only these).
  const original = pkg ? valuesFrom(pkg) : null;
  const changedFields: EditableField[] = original
    ? (Object.keys(LABELS) as EditableField[]).filter((field) => {
        if (field === 'name' && parsed.success) return parsed.data.name !== pkg!.name;
        if (field === 'description' && parsed.success) return (parsed.data.description ?? null) !== pkg!.description;
        return values[field].trim() !== original[field].trim();
      })
    : [];

  const termsChanged = changedFields.some((f) => TERMS.includes(f));
  let payload: Record<string, unknown> | null = null;
  if (parsed.success) {
    payload = pkg ? { expectedVersion: pkg.version, ...Object.fromEntries(changedFields.map((f) => [f, input[f]])) } : { ...input, status: values.status };
  }
  const canSave = parsed.success && (pkg === null || changedFields.length > 0);

  const set = (key: keyof Values) => (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    const value = event.target.value;
    setValues((current) => ({ ...current, [key]: value }));
    setEdited(true);
  };
  const errorFor = (field: string) => {
    if (!edited) return undefined;
    // The server's window rule names its own fields; say it in the form's terms.
    if (field === 'effectiveUntil' && errors.effectiveUntil === 'effectiveUntil must be after effectiveFrom.') return `Must be after the "${LABELS.effectiveFrom}" time.`;
    return errors[field];
  };

  const numberField = (field: 'pricePaise' | 'coins' | 'bonusCoins' | 'sortOrder', unit: string, limits: { min: number; max: number }, preview?: string) => (
    <Field id={`${ids}-${field}`} label={LABELS[field]} error={errorFor(field)} hint={`${unit}, ${limits.min.toLocaleString('en-IN')}–${limits.max.toLocaleString('en-IN')}${preview ? ` · ${preview}` : ''}`}>
      <input
        id={`${ids}-${field}`}
        type="number"
        inputMode="numeric"
        step={1}
        min={limits.min}
        max={limits.max}
        value={values[field]}
        onChange={set(field)}
        aria-invalid={errorFor(field) !== undefined}
        className={INPUT}
      />
    </Field>
  );

  const price = input.pricePaise;
  const isCreate = pkg === null;
  const activeTermsChange = pkg?.status === 'ACTIVE' && termsChanged;

  return (
    <div className="space-y-5 px-5 py-5">
      <div className="grid grid-cols-1 gap-x-6 gap-y-5 md:grid-cols-2">
        <Field id={`${ids}-name`} label={LABELS.name} error={errorFor('name')} hint="Shown to customers. Up to 80 characters.">
          <input id={`${ids}-name`} value={values.name} onChange={set('name')} maxLength={120} aria-invalid={errorFor('name') !== undefined} className={INPUT} />
        </Field>
        {isCreate ? (
          <Field id={`${ids}-status`} label="Status" hint={STATUS_HINT[values.status]}>
            <select id={`${ids}-status`} value={values.status} onChange={set('status')} className={INPUT}>
              <option value="DRAFT">Draft</option>
              <option value="ACTIVE">Active</option>
              <option value="INACTIVE">Inactive</option>
            </select>
          </Field>
        ) : (
          numberField('sortOrder', 'Lower numbers are listed first', { min: 0, max: 10_000 })
        )}
        <div className="md:col-span-2">
          <Field id={`${ids}-description`} label={LABELS.description} error={errorFor('description')} hint="Optional. Shown to customers. Up to 300 characters.">
            <textarea
              id={`${ids}-description`}
              value={values.description}
              onChange={set('description')}
              rows={2}
              maxLength={400}
              aria-invalid={errorFor('description') !== undefined}
              className={`${INPUT} resize-y`}
            />
          </Field>
        </div>
        {numberField('pricePaise', 'Paise', PACKAGE_LIMITS.pricePaise, typeof price === 'number' && Number.isInteger(price) ? formatPaise(price) : undefined)}
        {numberField('coins', 'Coins credited', PACKAGE_LIMITS.coins)}
        {numberField('bonusCoins', 'Extra coins on top, 0 for none', { min: 0, max: PACKAGE_LIMITS.coins.max })}
        {isCreate ? numberField('sortOrder', 'Lower numbers are listed first', { min: 0, max: 10_000 }) : <div className="hidden md:block" />}
        <Field id={`${ids}-from`} label={LABELS.effectiveFrom} error={errorFor('effectiveFrom')} hint="Optional, your local time. Blank: no start limit.">
          <input id={`${ids}-from`} type="datetime-local" value={values.effectiveFrom} onChange={set('effectiveFrom')} aria-invalid={errorFor('effectiveFrom') !== undefined} className={INPUT} />
        </Field>
        <Field id={`${ids}-until`} label={LABELS.effectiveUntil} error={errorFor('effectiveUntil')} hint="Optional, your local time. Blank: no end limit.">
          <input id={`${ids}-until`} type="datetime-local" value={values.effectiveUntil} onChange={set('effectiveUntil')} aria-invalid={errorFor('effectiveUntil') !== undefined} className={INPUT} />
        </Field>
      </div>

      <div className="flex flex-col gap-3 border-t border-zinc-100 pt-4 sm:flex-row sm:items-center sm:justify-between dark:border-zinc-800">
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          {isCreate
            ? 'Prices are in INR. Customers see the package only while it is active and within its sale window.'
            : changedFields.length === 0
              ? 'No changes yet.'
              : `Changing: ${changedFields.map((f) => LABELS[f]).join(', ')}. Orders already created keep their terms.`}
        </p>
        <ConfirmActionDialog
          triggerLabel={isCreate ? 'Review and create' : 'Review and save'}
          title={isCreate ? 'Create coin package' : `Save changes to ${pkg.name}`}
          description={
            isCreate
              ? values.status === 'ACTIVE'
                ? 'The package goes on sale to customers within its sale window as soon as it is created.'
                : 'The package is not on sale until it is activated.'
              : activeTermsChange
                ? 'This package is on sale: new orders will use the new price or coins immediately. Orders already created keep their terms.'
                : 'Orders already created keep their terms.'
          }
          details={
            payload ? (
              isCreate ? (
                <DiffTable rows={(Object.keys(LABELS) as EditableField[]).map((f) => ({ label: LABELS[f], after: display(f, input[f]) })).concat([{ label: 'Status', after: humanizeEnum(values.status) }])} />
              ) : (
                <DiffTable rows={changedFields.map((f) => ({ label: LABELS[f], before: display(f, pkg[f]), after: display(f, input[f]) }))} />
              )
            ) : null
          }
          endpoint={isCreate ? '/api/admin/coin-packages' : `/api/admin/coin-packages/${pkg.packageId}`}
          method={isCreate ? 'POST' : 'PATCH'}
          payload={payload ?? undefined}
          reason={{ field: 'reason', label: 'Reason', required: true, hint: 'Recorded in the audit log. Customers do not see it.' }}
          confirmText={isCreate ? (values.status === 'ACTIVE' ? 'ACTIVATE' : undefined) : activeTermsChange ? 'UPDATE' : undefined}
          confirmLabel={isCreate ? 'Create package' : 'Save changes'}
          successMessage={isCreate ? 'Coin package created.' : 'Coin package updated.'}
          onSuccess={(data) => {
            const created = data as AdminCoinPackage | null;
            if (isCreate && created?.packageId) {
              router.push(`/admin/coin-packages/${created.packageId}`);
              return 'navigated';
            }
          }}
          disabled={!canSave}
          disabledReason={!parsed.success ? 'Fix the highlighted fields first.' : 'Nothing has changed.'}
        />
      </div>
    </div>
  );
}

const STATUS_HINT: Record<Values['status'], string> = {
  DRAFT: 'Not on sale. Activate it later from the package page.',
  ACTIVE: 'On sale to customers within its sale window.',
  INACTIVE: 'Not on sale.',
};

const INPUT =
  'mt-1.5 w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm shadow-xs outline-none focus:border-indigo-400 focus:ring-3 focus:ring-indigo-500/15 aria-invalid:border-red-400 dark:border-zinc-700 dark:bg-zinc-950';

function Field({ id, label, hint, error, children }: { id: string; label: string; hint?: string; error?: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-zinc-900 dark:text-zinc-100">
        {label}
      </label>
      {children}
      {error || hint ? <p className={`mt-1 text-xs ${error ? 'text-red-600 dark:text-red-400' : 'text-zinc-500'}`}>{error ?? hint}</p> : null}
    </div>
  );
}

function DiffTable({ rows }: { rows: { label: string; before?: string; after: string }[] }) {
  const showBefore = rows.some((r) => r.before !== undefined);
  return (
    <table className="w-full text-left text-sm">
      <thead>
        <tr className="text-xs uppercase tracking-wide text-zinc-500">
          <th className="py-1.5 font-medium">Field</th>
          {showBefore ? <th className="py-1.5 font-medium">Now</th> : null}
          <th className="py-1.5 font-medium">{showBefore ? 'New' : 'Value'}</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
        {rows.map((row) => (
          <tr key={row.label}>
            <td className="py-1.5 pr-3 text-zinc-600 dark:text-zinc-400">{row.label}</td>
            {showBefore ? <td className="py-1.5 pr-3 break-words">{row.before}</td> : null}
            <td className={`py-1.5 break-words ${showBefore ? 'font-semibold text-indigo-700 dark:text-indigo-300' : ''}`}>{row.after}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
