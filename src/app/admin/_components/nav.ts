import type { IconName } from './icons';

/**
 * Console navigation. Modules are delivered in phases; a module that is not built yet is listed but
 * not linked, so the structure is visible without dead links.
 */

export type NavItem = {
  href: string;
  label: string;
  icon: IconName;
  /** Delivery phase; items from a later phase render as "Soon". */
  phase: number;
};

export type NavGroup = { label: string | null; items: NavItem[] };

/** The last delivered phase. Raise it as modules ship. */
export const DELIVERED_PHASE = 3;

export const NAV_GROUPS: NavGroup[] = [
  { label: null, items: [{ href: '/admin', label: 'Overview', icon: 'overview', phase: 1 }] },
  { label: 'People', items: [{ href: '/admin/users', label: 'Users', icon: 'users', phase: 6 }] },
  {
    label: 'Hosts',
    items: [
      { href: '/admin/hosts', label: 'Host applications', icon: 'hosts', phase: 2 },
      { href: '/admin/kyc', label: 'KYC', icon: 'kyc', phase: 2 },
      { href: '/admin/monetization', label: 'Monetization', icon: 'monetization', phase: 2 },
    ],
  },
  {
    label: 'Finance',
    items: [
      { href: '/admin/pricing', label: 'Pricing', icon: 'pricing', phase: 3 },
      { href: '/admin/coin-packages', label: 'Coin packages', icon: 'packages', phase: 3 },
      { href: '/admin/payments', label: 'Payments', icon: 'payments', phase: 4 },
      { href: '/admin/refunds', label: 'Refunds', icon: 'refunds', phase: 4 },
      { href: '/admin/wallets', label: 'Wallets', icon: 'wallets', phase: 4 },
      { href: '/admin/earnings', label: 'Earnings', icon: 'earnings', phase: 5 },
      { href: '/admin/reconciliation', label: 'Reconciliation', icon: 'reconciliation', phase: 5 },
    ],
  },
  { label: 'System', items: [{ href: '/admin/audit', label: 'Audit log', icon: 'audit', phase: 6 }] },
];

export function isNavItemAvailable(item: NavItem): boolean {
  return item.phase <= DELIVERED_PHASE;
}

/** True when `pathname` is the item's page or one of its detail pages. Overview matches only itself. */
export function isNavItemActive(item: NavItem, pathname: string): boolean {
  if (item.href === '/admin') return pathname === '/admin' || pathname === '/admin/';
  return pathname === item.href || pathname.startsWith(`${item.href}/`);
}
