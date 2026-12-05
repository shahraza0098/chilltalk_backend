import { z } from 'zod';

/** Input rules shared by admin review decisions (KYC and host applications). */

export const DECISION_REASON_MIN_LENGTH = 10;
export const DECISION_REASON_MAX_LENGTH = 1000;

/** A decision reason: enough words to explain the decision to the applicant and to auditors. */
export const decisionReasonInput = z
  .string()
  .transform((value) => value.normalize('NFC').replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim())
  .pipe(
    z
      .string()
      .min(DECISION_REASON_MIN_LENGTH, `Give a reason of at least ${DECISION_REASON_MIN_LENGTH} characters.`)
      .max(DECISION_REASON_MAX_LENGTH, `Keep the reason under ${DECISION_REASON_MAX_LENGTH} characters.`)
      .refine((value) => (value.match(/\p{L}/gu) ?? []).length >= 5, 'Give a meaningful reason.'),
  );

/** The record version the admin reviewed; a decision on a changed record is refused. */
export const expectedVersionInput = z.number().int().min(0);
