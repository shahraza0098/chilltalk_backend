import type { Metadata } from 'next';

/**
 * Everything under `/admin`: the sign-in page (`(auth)`) and the gated console (`(console)`). This
 * layout holds no session logic; access is decided in `(console)/layout.tsx` and in every API handler.
 */
export const metadata: Metadata = {
  title: { template: '%s · ChillTalk Admin', default: 'ChillTalk Admin' },
  robots: { index: false, follow: false, nocache: true },
};

export default function AdminRootLayout({ children }: { children: React.ReactNode }) {
  return children;
}
