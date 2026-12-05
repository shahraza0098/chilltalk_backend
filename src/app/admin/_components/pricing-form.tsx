'use client';

import { useId, useState, type ChangeEvent } from 'react';
import { createPricingSchema, hostShareBps, PRICING_LIMITS } from '@/server/pricing/pricing-rules';
import type { AdminPricingVersion } from '../_lib/finance-types';
import { formatBps, formatDateTime, formatPaise } from '../_lib/format';
import { fieldErrorsFrom, fromDateTimeLocal, numberInput } from '../_lib/form-values';
import { ConfirmActionDialog } from './ui/confirm-action-dialog';
import { Callout } from './ui/review';

type Values = {
  audioCoinsPerMinute: string;
  videoCoinsPerMinute: string;
  coinValuePaise: string;
  platformCommissionBps: string;
  billingIntervalSeconds: string;
  effectiveFrom: string;
};

type NumericField = Exclude<keyof Values, 'effectiveFrom'>;

/** Satisfies the server's reason rule while the form is checked; the real reason is asked for in the dialog. */
const REASON_PLACEHOLDER = 'Reason entered in the confirmation dialog';

const FIELDS: { key: NumericField; label: string; unit: string; limits: { min: number; max: number } }[] = [
  { key: 'audioCoinsPerMinute', label: 'Audio call rate', unit: 'coins per minute', limits: PRICING_LIMITS.coinsPerMinute },
  { key: 'videoCoinsPerMinute', label: 'Video call rate', unit: 'coins per minute', limits: PRICING_LIMITS.coinsPerMinute },
  { key: 'coinValuePaise', label: 'Coin value', unit: 'paise per coin', limits: PRICING_LIMITS.coinValuePaise },
  { key: 'platformCommissionBps', label: 'Platform commission', unit: 'basis points (100 = 1%)', limits: PRICING_LIMITS.commissionBps },
  { key: 'billingIntervalSeconds', label: 'Billing interval', unit: 'seconds', limits: PRICING_LIMITS.billingIntervalSeconds },
];

function withoutReason<T extends { reason: string }>(data: T): Omit<T, 'reason'> {
  const copy: Partial<T> = { ...data };
  delete copy.reason;
  return copy as Omit<T, 'reason'>;
}

function valuesFrom(version: AdminPricingVersion | null): Values {
  return {
    audioCoinsPerMinute: version ? String(version.audioCoinsPerMinute) : '',
    videoCoinsPerMinute: version ? String(version.videoCoinsPerMinute) : '',
    coinValuePaise: version ? String(version.coinValuePaise) : '',
    platformCommissionBps: version ? String(version.platformCommissionBps) : '',
    billingIntervalSeconds: version ? String(version.billingIntervalSeconds) : '',
    effectiveFrom: '',
  };
}

/** How a value reads to a person; display only, never sent. */
function describe(key: NumericField, value: number): string {
  if (key === 'coinValuePaise') return `${formatPaise(value)} per coin`;
  if (key === 'platformCommissionBps') return `${formatBps(value)} platform · ${formatBps(hostShareBps(value))} host`;
  if (key === 'billingIntervalSeconds') return `${value} s`;
  return `${value} coins/min`;
}

/**
 * Proposes the next pricing version. Input is checked with the server's own `createPricingSchema`
 * (bounds, whole numbers, whole coins per billing interval) and sent unchanged to
 * `POST /api/admin/pricing`, which validates it again, refuses a stale `expectedLatestVersion`, and
 * records the version and its audit entry together.
 */
export function PricingForm({ base, latestVersion }: { base: AdminPricingVersion | null; latestVersion: number }) {
  const ids = useId();
  const [values, setValues] = useState<Values>(() => valuesFrom(base));
  const [seenVersion, setSeenVersion] = useState(latestVersion);
  const [touched, setTouched] = useState<Partial<Record<keyof Values, boolean>>>({});
  const [saved, setSaved] = useState<AdminPricingVersion | null>(null);

  // After a save (or someone else's), the page reloads with a newer version: start again from it.
  if (seenVersion !== latestVersion) {
    setSeenVersion(latestVersion);
    setValues(valuesFrom(base));
    setTouched({});
  }

  const effectiveFrom = fromDateTimeLocal(values.effectiveFrom);
  const candidate = {
    expectedLatestVersion: latestVersion,
    audioCoinsPerMinute: numberInput(values.audioCoinsPerMinute),
    videoCoinsPerMinute: numberInput(values.videoCoinsPerMinute),
    coinValuePaise: numberInput(values.coinValuePaise),
    platformCommissionBps: numberInput(values.platformCommissionBps),
    billingIntervalSeconds: numberInput(values.billingIntervalSeconds),
    ...(effectiveFrom === null ? {} : { effectiveFrom: effectiveFrom ?? 'invalid' }),
    reason: REASON_PLACEHOLDER,
  };
  const parsed = createPricingSchema.safeParse(candidate);
  const errors = parsed.success ? {} : fieldErrorsFrom(parsed.error);
  const changed = base === null || effectiveFrom !== null || FIELDS.some((f) => candidate[f.key] !== base[f.key]);
  // Once anything is edited, every field's error shows: a rule may involve two fields (rate × interval).
  const showErrors = Object.values(touched).some(Boolean);
  // The parsed values without the placeholder reason; the dialog adds the real one.
  const payload = parsed.success ? withoutReason(parsed.data) : null;

  const set = (key: keyof Values) => (event: ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value;
    setValues((current) => ({ ...current, [key]: value }));
    setTouched((current) => ({ ...current, [key]: true }));
  };

  return (
    <div className="space-y-5 px-5 py-5">
      {saved ? (
        <Callout title={`Version ${saved.version} saved`}>
          Takes effect {formatDateTime(saved.effectiveFrom)}. Audio {saved.audioCoinsPerMinute} coins/min · Video {saved.videoCoinsPerMinute} coins/min · Coin{' '}
          {formatPaise(saved.coinValuePaise)} · Commission {formatBps(saved.platformCommissionBps)} · Interval {saved.billingIntervalSeconds} s.
        </Callout>
      ) : null}

      <div className="grid grid-cols-1 gap-x-6 gap-y-5 md:grid-cols-2">
        {FIELDS.map((field) => {
          const error = showErrors ? errors[field.key] : undefined;
          const value = candidate[field.key];
          return (
            <div key={field.key}>
              <label htmlFor={`${ids}-${field.key}`} className="block text-sm font-medium text-zinc-900 dark:text-zinc-100">
                {field.label}
              </label>
              <input
                id={`${ids}-${field.key}`}
                inputMode="numeric"
                type="number"
                step={1}
                min={field.limits.min}
                max={field.limits.max}
                value={values[field.key]}
                onChange={set(field.key)}
                onBlur={() => setTouched((current) => ({ ...current, [field.key]: true }))}
                aria-invalid={error !== undefined}
                aria-describedby={`${ids}-${field.key}-hint`}
                className="mt-1.5 w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm tabular-nums shadow-xs outline-none focus:border-indigo-400 focus:ring-3 focus:ring-indigo-500/15 aria-invalid:border-red-400 dark:border-zinc-700 dark:bg-zinc-950"
              />
              <p id={`${ids}-${field.key}-hint`} className={`mt-1 text-xs ${error ? 'text-red-600 dark:text-red-400' : 'text-zinc-500'}`}>
                {error ??
                  `${field.unit}, ${field.limits.min.toLocaleString('en-IN')}–${field.limits.max.toLocaleString('en-IN')}${
                    typeof value === 'number' && Number.isInteger(value) ? ` · ${describe(field.key, value)}` : ''
                  }`}
              </p>
            </div>
          );
        })}
        <div>
          <label htmlFor={`${ids}-effectiveFrom`} className="block text-sm font-medium text-zinc-900 dark:text-zinc-100">
            Takes effect
          </label>
          <input
            id={`${ids}-effectiveFrom`}
            type="datetime-local"
            value={values.effectiveFrom}
            onChange={set('effectiveFrom')}
            aria-invalid={showErrors && errors.effectiveFrom !== undefined}
            aria-describedby={`${ids}-effectiveFrom-hint`}
            className="mt-1.5 w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm shadow-xs outline-none focus:border-indigo-400 focus:ring-3 focus:ring-indigo-500/15 aria-invalid:border-red-400 dark:border-zinc-700 dark:bg-zinc-950"
          />
          <p id={`${ids}-effectiveFrom-hint`} className={`mt-1 text-xs ${showErrors && errors.effectiveFrom ? 'text-red-600 dark:text-red-400' : 'text-zinc-500'}`}>
            {showErrors && errors.effectiveFrom
              ? errors.effectiveFrom
              : effectiveFrom
                ? `${formatDateTime(effectiveFrom)}. Your local time; up to ${PRICING_LIMITS.maxScheduleDays} days ahead.`
                : `Leave blank for immediately. Up to ${PRICING_LIMITS.maxScheduleDays} days ahead, never before the latest version.`}
          </p>
        </div>
      </div>

      <div className="flex flex-col gap-3 border-t border-zinc-100 pt-4 sm:flex-row sm:items-center sm:justify-between dark:border-zinc-800">
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          Creates version {latestVersion + 1}. Calls already started keep the version they started with.
        </p>
        <ConfirmActionDialog
          triggerLabel="Review and save"
          title={`Save pricing version ${latestVersion + 1}`}
          description="Check every value. New calls use this pricing from the time it takes effect."
          details={payload ? <PricingDiff base={base} next={payload} /> : null}
          endpoint="/api/admin/pricing"
          payload={payload ?? undefined}
          reason={{
            field: 'reason',
            label: 'Reason for the change',
            required: true,
            hint: 'Recorded in the pricing history and the audit log. Customers do not see it.',
          }}
          confirmText="PRICING"
          confirmLabel={`Save version ${latestVersion + 1}`}
          successMessage={`Pricing version ${latestVersion + 1} saved.`}
          onSuccess={(data) => setSaved(data as AdminPricingVersion)}
          disabled={!parsed.success || !changed}
          disabledReason={!parsed.success ? 'Fix the highlighted values first.' : 'No value has changed.'}
        />
      </div>
      {!changed ? <p className="text-xs text-zinc-500">Change at least one value or set a time to create a new version.</p> : null}
    </div>
  );
}

function PricingDiff({ base, next }: { base: AdminPricingVersion | null; next: Omit<ReturnType<typeof createPricingSchema.parse>, 'reason'> }) {
  return (
    <table className="w-full text-left text-sm">
      <thead>
        <tr className="text-xs uppercase tracking-wide text-zinc-500">
          <th className="py-1.5 font-medium">Value</th>
          <th className="py-1.5 font-medium">Now</th>
          <th className="py-1.5 font-medium">New</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
        {FIELDS.map((field) => {
          const before = base?.[field.key];
          const after = next[field.key];
          const differs = before !== after;
          return (
            <tr key={field.key}>
              <td className="py-1.5 pr-3 text-zinc-600 dark:text-zinc-400">{field.label}</td>
              <td className="py-1.5 pr-3 tabular-nums">{before === undefined ? '—' : describe(field.key, before)}</td>
              <td className={`py-1.5 tabular-nums ${differs ? 'font-semibold text-indigo-700 dark:text-indigo-300' : ''}`}>{describe(field.key, after)}</td>
            </tr>
          );
        })}
        <tr>
          <td className="py-1.5 pr-3 text-zinc-600 dark:text-zinc-400">Takes effect</td>
          <td className="py-1.5 pr-3">{base ? formatDateTime(base.effectiveFrom) : '—'}</td>
          <td className="py-1.5 font-semibold text-indigo-700 dark:text-indigo-300">{next.effectiveFrom ? formatDateTime(next.effectiveFrom) : 'Immediately'}</td>
        </tr>
      </tbody>
    </table>
  );
}
