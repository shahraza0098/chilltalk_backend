import type { getHostApplication, listHostApplications } from '@/server/host-review/host-review';
import type { getKycApplication, listKycApplications } from '@/server/kyc/kyc-admin';
import type { getMonetizationReview, listMonetizationReviews } from '@/server/monetization/monetization';

/**
 * Response shapes of the review endpoints the console reads, taken from the server functions that
 * build them (type-only imports: no server code reaches the browser). If an endpoint's response
 * changes, the console stops compiling instead of silently showing the wrong field.
 */

type Data<F extends (...args: never[]) => unknown> = Awaited<ReturnType<F>>;

export type HostApplicationList = Data<typeof listHostApplications>;
export type HostApplicationListItem = HostApplicationList['items'][number];
export type HostApplicationDetail = Data<typeof getHostApplication>;

export type KycApplicationList = Data<typeof listKycApplications>;
export type KycApplicationListItem = KycApplicationList['items'][number];
export type KycApplicationDetail = Data<typeof getKycApplication>;
export type KycDocumentDetail = KycApplicationDetail['documents'][number];

export type MonetizationList = Data<typeof listMonetizationReviews>;
export type MonetizationListItem = MonetizationList['items'][number];
export type MonetizationDetail = Data<typeof getMonetizationReview>;
