'use client';

import { RefreshCw } from 'lucide-react';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { useNewVersionReady } from '@/lib/app-version';

/** Açık panelin arkasında yeni sürüm yayınlandı (lib/app-version). Yenilemeyi kullanıcı seçer: sayfa kendi yenilenmez. */
export function NewVersionBand() {
  if (!useNewVersionReady()) return null;
  return (
    <Banner
      tone="info"
      icon={RefreshCw}
      action={
        <Button variant="secondary" size="sm" onClick={() => window.location.reload()}>
          Yenile
        </Button>
      }
    >
      Panelin yeni sürümü hazır. Uygun olduğunuzda yenileyin; yeniledikten sonra sipariş sesinin açık olduğunu kontrol edin.
    </Banner>
  );
}
