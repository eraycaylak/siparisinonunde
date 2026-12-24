'use client';

// Kurye bildirimi (04 §9.2; denetim KY-04): sipariş atanınca telefon ceptedeyken de haber verir. İzin yalnız düğmeyle
// istenir; düğmenin yanında aydınlatma bağlantısı vardır (KVKK m.10). Bildirimde müşteri adı, telefonu ve adresi yoktur.

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { UsersNoticeLink } from '@/components/common/users-notice-link';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { COURIER_PUSH, currentSubscription, enablePush, fetchPushPublicKey, isPushSupported, syncPushSubscription } from '@/components/push/push-client';
import { pushFailureText } from '@/components/push/push-failure';

export function CourierPush() {
  const [offer, setOffer] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void (async () => {
      if (!isPushSupported()) return;
      // Açık olan aboneliği bu oturuma bağla (telefon başka kuryedeyse bildirim ona gitmesin)
      if (await syncPushSubscription(COURIER_PUSH)) return;
      const [key, sub] = await Promise.all([fetchPushPublicKey(COURIER_PUSH), currentSubscription(COURIER_PUSH)]);
      if (alive && key.enabled && !(sub && Notification.permission === 'granted')) setOffer(true);
    })().catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  if (!offer) return null;
  const turnOn = async () => {
    setBusy(true);
    const res = await enablePush({ app: COURIER_PUSH });
    setBusy(false);
    if (res.ok) {
      setOffer(false);
      toast.success('Bildirimler açıldı.');
    } else toast.error(pushFailureText(res));
  };
  return (
    <Alert
      variant="info"
      title="Yeni teslimatı kaçırmayın"
      action={
        <Button onClick={() => void turnOn()} loading={busy}>
          Bildirimleri aç
        </Button>
      }
    >
      Size sipariş atanınca telefonunuza bildirim gelir.{' '}
      <UsersNoticeLink />
    </Alert>
  );
}
