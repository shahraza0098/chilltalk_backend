'use client';

import { useRouter } from 'next/navigation';
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { DECISION_REASON_MAX_LENGTH, DECISION_REASON_MIN_LENGTH, decisionReasonInput } from '@/server/admin/decision-input';
import type { AdminApiError } from '../../_lib/admin-api';
import { adminMutation, newIdempotencyKey, type AdminMutationMethod } from '../../_lib/admin-mutation';
import { useToast } from '../toast';
import { ErrorState } from './states';

type Tone = 'primary' | 'danger' | 'neutral';

export type ConfirmActionDialogProps = {
  /** Button that opens the dialog. */
  triggerLabel: string;
  triggerTone?: Tone;
  title: string;
  description: string;
  /** The existing admin API route to call, e.g. `/api/admin/kyc/<id>/approve`. */
  endpoint: string;
  method?: AdminMutationMethod;
  /** Fixed body fields, e.g. `{ expectedVersion: 3 }` from the record the admin is looking at. */
  payload?: Record<string, unknown>;
  /** A free-text reason or note, validated with the server's own rule before sending. */
  reason?: { field: 'reason' | 'note'; label: string; required: boolean; placeholder?: string; hint?: string };
  /** What will change, shown above the form (e.g. a before/after table). */
  details?: ReactNode;
  /**
   * Called with the endpoint's `data` after success. Return `'navigated'` after starting a navigation
   * (e.g. to a record just created): the dialog then skips refreshing the current page, which would
   * otherwise cancel that navigation.
   */
  onSuccess?: (data: unknown) => void | 'navigated';
  /**
   * Optional checkboxes sent as an array under `field`, e.g. which KYC documents to request again.
   * Nothing selected omits the field, so the endpoint applies its own default.
   */
  choices?: { field: string; label: string; hint?: string; options: { value: string; label: string }[] };
  /** Points the admin should check before confirming, shown above the form. */
  checklist?: string[];
  /** For high-risk actions: the admin must type this exact text to enable the confirm button. */
  confirmText?: string;
  /** Adds a fresh idempotency key (one per opening of the dialog) under this body field. */
  idempotencyKeyField?: string;
  confirmLabel: string;
  successMessage: string;
  disabled?: boolean;
  disabledReason?: string;
};

const BUTTON: Record<Tone, string> = {
  primary: 'bg-indigo-600 text-white hover:bg-indigo-500 focus-visible:outline-indigo-600 disabled:bg-indigo-300 dark:disabled:bg-indigo-900',
  danger: 'bg-red-600 text-white hover:bg-red-500 focus-visible:outline-red-600 disabled:bg-red-300 dark:disabled:bg-red-900',
  neutral:
    'border border-zinc-200 bg-white text-zinc-800 hover:bg-zinc-50 focus-visible:outline-zinc-500 disabled:text-zinc-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800',
};

/**
 * Confirmation for a console action, using the native `<dialog>` element (focus trap, Escape, inert
 * background). The action is the existing admin API route: this component adds no rules of its own
 * beyond mirroring the server's reason validation for faster feedback. The server stays the authority,
 * and its error (validation, version conflict, permission) is shown in the dialog.
 */
export function ConfirmActionDialog(props: ConfirmActionDialogProps) {
  const router = useRouter();
  const toast = useToast();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const ids = useId();
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [touched, setTouched] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<AdminApiError | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null);

  const tone = props.triggerTone ?? 'primary';
  const reasonCheck = props.reason && (props.reason.required || reason.trim() !== '') ? decisionReasonInput.safeParse(reason) : null;
  const reasonError = reasonCheck && !reasonCheck.success ? (reasonCheck.error.issues[0]?.message ?? 'Invalid reason.') : null;
  const typedOk = props.confirmText === undefined || typed === props.confirmText;
  const canSubmit = !pending && reasonError === null && typedOk;

  function open() {
    setReason('');
    setTyped('');
    setChosen([]);
    setTouched(false);
    setError(null);
    setIdempotencyKey(props.idempotencyKeyField ? newIdempotencyKey() : null);
    dialogRef.current?.showModal();
  }

  function close() {
    if (!pending) dialogRef.current?.close();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (!canSubmit) return;
    setPending(true);
    setError(null);
    const body: Record<string, unknown> = { ...props.payload };
    if (props.reason && reasonCheck?.success) body[props.reason.field] = reasonCheck.data;
    if (props.idempotencyKeyField && idempotencyKey) body[props.idempotencyKeyField] = idempotencyKey;
    if (props.choices && chosen.length > 0) body[props.choices.field] = props.choices.options.map((o) => o.value).filter((v) => chosen.includes(v));

    const result = await adminMutation(props.endpoint, { method: props.method ?? 'POST', body });
    setPending(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    dialogRef.current?.close();
    toast.show(props.successMessage);
    if (props.onSuccess?.(result.data) !== 'navigated') router.refresh();
  }

  return (
    <>
      <button
        type="button"
        onClick={open}
        disabled={props.disabled}
        title={props.disabled ? props.disabledReason : undefined}
        className={`inline-flex items-center justify-center rounded-lg px-3.5 py-2 text-sm font-medium shadow-xs transition focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed ${BUTTON[tone]}`}
      >
        {props.triggerLabel}
      </button>

      <dialog
        ref={dialogRef}
        aria-labelledby={`${ids}-title`}
        aria-describedby={`${ids}-description`}
        onCancel={(event) => {
          if (pending) event.preventDefault();
        }}
        className="m-auto w-[calc(100%-2rem)] max-w-lg rounded-2xl border border-zinc-200 bg-white p-0 text-zinc-900 shadow-2xl dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
      >
        <form onSubmit={submit} noValidate>
          <div className="px-6 pt-6">
            <h2 id={`${ids}-title`} className="text-base font-semibold">
              {props.title}
            </h2>
            <p id={`${ids}-description`} className="mt-1.5 text-sm text-zinc-600 dark:text-zinc-400">
              {props.description}
            </p>
          </div>

          <div className="max-h-[60dvh] space-y-4 overflow-y-auto px-6 py-5">
            {props.details ? <div>{props.details}</div> : null}

            {props.checklist && props.checklist.length > 0 ? (
              <ul className="space-y-1.5 rounded-xl bg-zinc-50 p-3 text-sm text-zinc-700 dark:bg-zinc-950/60 dark:text-zinc-300">
                {props.checklist.map((item) => (
                  <li key={item} className="flex gap-2">
                    <span aria-hidden="true" className="mt-2 size-1.5 shrink-0 rounded-full bg-zinc-400" />
                    {item}
                  </li>
                ))}
              </ul>
            ) : null}

            {props.choices ? (
              <fieldset>
                <legend className="text-sm font-medium">{props.choices.label}</legend>
                <div className="mt-2 space-y-1.5">
                  {props.choices.options.map((option) => (
                    <label key={option.value} className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={chosen.includes(option.value)}
                        onChange={(event) =>
                          setChosen((current) => (event.target.checked ? [...current, option.value] : current.filter((v) => v !== option.value)))
                        }
                        className="size-4 rounded border-zinc-300 accent-indigo-600"
                      />
                      {option.label}
                    </label>
                  ))}
                </div>
                {props.choices.hint ? <p className="mt-1.5 text-xs text-zinc-500">{props.choices.hint}</p> : null}
              </fieldset>
            ) : null}

            {props.reason ? (
              <div>
                <label htmlFor={`${ids}-reason`} className="block text-sm font-medium">
                  {props.reason.label}
                  {props.reason.required ? null : <span className="font-normal text-zinc-500"> (optional)</span>}
                </label>
                <textarea
                  id={`${ids}-reason`}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  onBlur={() => setTouched(true)}
                  rows={4}
                  maxLength={DECISION_REASON_MAX_LENGTH + 100}
                  placeholder={props.reason.placeholder}
                  aria-invalid={touched && reasonError !== null}
                  aria-describedby={`${ids}-reason-hint`}
                  className="mt-1.5 w-full resize-y rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm shadow-xs outline-none transition placeholder:text-zinc-400 focus:border-indigo-400 focus:ring-3 focus:ring-indigo-500/15 aria-invalid:border-red-400 dark:border-zinc-700 dark:bg-zinc-950"
                />
                <p id={`${ids}-reason-hint`} className={`mt-1 text-xs ${touched && reasonError ? 'text-red-600 dark:text-red-400' : 'text-zinc-500'}`}>
                  {touched && reasonError
                    ? reasonError
                    : (props.reason.hint ??
                      `${DECISION_REASON_MIN_LENGTH}–${DECISION_REASON_MAX_LENGTH} characters. Recorded in the audit log${props.reason.field === 'reason' ? ' and may be shown to the user' : ''}.`)}
                </p>
              </div>
            ) : null}

            {props.confirmText !== undefined ? (
              <div>
                <label htmlFor={`${ids}-typed`} className="block text-sm font-medium">
                  Type <span className="rounded bg-zinc-100 px-1 font-mono text-[13px] dark:bg-zinc-800">{props.confirmText}</span> to confirm
                </label>
                <input
                  id={`${ids}-typed`}
                  value={typed}
                  onChange={(event) => setTyped(event.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  className="mt-1.5 w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 font-mono text-sm shadow-xs outline-none focus:border-indigo-400 focus:ring-3 focus:ring-indigo-500/15 dark:border-zinc-700 dark:bg-zinc-950"
                />
              </div>
            ) : null}

            {error ? <ErrorState error={error} compact /> : null}
          </div>

          <div className="flex flex-col-reverse gap-2 border-t border-zinc-100 bg-zinc-50/70 px-6 py-4 sm:flex-row sm:justify-end dark:border-zinc-800 dark:bg-zinc-950/40">
            <button type="button" onClick={close} disabled={pending} className={`rounded-lg px-3.5 py-2 text-sm font-medium ${BUTTON.neutral}`}>
              Cancel
            </button>
            <button type="submit" disabled={!canSubmit} className={`rounded-lg px-3.5 py-2 text-sm font-medium shadow-xs ${BUTTON[tone === 'neutral' ? 'primary' : tone]}`}>
              {pending ? 'Working…' : props.confirmLabel}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
