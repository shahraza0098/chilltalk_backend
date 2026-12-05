import type { Metadata } from 'next';
import { AdminOnly } from '../../../_components/admin-only';
import { PackageForm } from '../../../_components/package-form';
import { PageHeader, Panel } from '../../../_components/ui/page-header';
import { DetailSkeleton, PageHeaderSkeleton } from '../../../_components/ui/states';

export const metadata: Metadata = { title: 'New coin package' };

export default function NewCoinPackagePage() {
  return (
    <AdminOnly
      fallback={
        <>
          <PageHeaderSkeleton />
          <DetailSkeleton />
        </>
      }
    >
      <PageHeader
        title="New coin package"
        back={{ href: '/admin/coin-packages', label: 'Coin packages' }}
        description="New packages start as drafts unless you choose otherwise. Every field is checked again by the server."
      />
      <Panel>
        <PackageForm pkg={null} />
      </Panel>
    </AdminOnly>
  );
}
