'use client';

import { useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { OrderCardResponse, PanelCancelRequest, PanelEditOrderRequest, PanelRejectRequest } from '@siparis/core/orders/contracts';
import { errorMessage, isApiError } from '@/lib/api';
import { asOwnCancel } from '@/components/live/attention';
import { ORDERS_ACTIVE_KEY, ORDERS_LIST_KEY, openReceipt, orderActions, orderDetailKey, upsertCard } from './api';

/**
 * Sipariş aksiyonları: başarılı yanıttaki kart önbelleğe yazılır; hata Türkçe tostla gösterilir ve
 * 409 (başka cihaz değiştirdi / bekleyen ret) durumunda liste tazelenir. Hata yeniden fırlatılır.
 */
export function useOrderActions() {
  const qc = useQueryClient();
  return useMemo(() => {
    async function run<T extends OrderCardResponse>(id: string, fn: () => Promise<T>, success?: string): Promise<T> {
      try {
        const res = await fn();
        upsertCard(qc, res.order);
        void qc.invalidateQueries({ queryKey: orderDetailKey(id) });
        void qc.invalidateQueries({ queryKey: ORDERS_LIST_KEY });
        if (success) toast.success(success);
        return res;
      } catch (err) {
        toast.error(errorMessage(err, 'İşlem yapılamadı. Tekrar deneyin.'));
        if (isApiError(err) && (err.status === 409 || err.status === 404)) {
          void qc.invalidateQueries({ queryKey: ORDERS_ACTIVE_KEY });
          void qc.invalidateQueries({ queryKey: orderDetailKey(id) });
        }
        throw err;
      }
    }
    return {
      accept: (id: string, eta: number, version?: number) => run(id, () => orderActions.accept(id, eta, version)),
      reject: (id: string, body: PanelRejectRequest) => run(id, () => orderActions.reject(id, body)),
      undoReject: (id: string) => run(id, () => orderActions.undoReject(id), 'Ret geri alındı.'),
      advance: (id: string, to: 'preparing' | 'ready' | 'on_the_way' | 'delivered', version?: number) =>
        run(id, () => orderActions.advance(id, to, version)),
      cancel: (id: string, body: PanelCancelRequest) => asOwnCancel(id, () => run(id, () => orderActions.cancel(id, body), 'Sipariş iptal edildi.')),
      edit: async (id: string, body: PanelEditOrderRequest) => {
        const res = await run(id, () => orderActions.edit(id, body), body.items ? undefined : 'Sipariş düzeltildi.');
        // Mutfaktaki ve paketteki fiş eski ürünü ve eski tutarı gösterir
        if (body.items) {
          toast.success('Ürün çıkarıldı. Fişi yeniden yazdırın.', {
            duration: 15_000,
            action: { label: 'Fişi yazdır', onClick: () => openReceipt(id, res.order.fulfillmentType === 'delivery' ? ['kitchen', 'delivery'] : 'kitchen') },
          });
        }
        return res;
      },
      delay: async (id: string, extra: number) => {
        const res = await run(id, () => orderActions.delay(id, extra));
        // Mesaj gidemediyse (SMS ile doğrulanan sipariş, kapalı 24 saat penceresi) "bildirildi" denmez
        if (res.customerNotified) toast.success(`Gecikme müşteriye bildirildi (+${extra} dk).`);
        else toast.warning('Süre güncellendi, müşteriye mesaj gidemedi. Lütfen arayın.', { duration: 12_000 });
        return res;
      },
      closeStale: async (ids: string[], to: 'delivered' | 'cancelled') => {
        try {
          const res = await orderActions.closeStale(ids, to);
          toast.success(to === 'delivered' ? `${res.closed} sipariş teslim edildi olarak kapatıldı.` : `${res.closed} sipariş iptal edildi.`);
        } catch (err) {
          toast.error(errorMessage(err, 'İşlem yapılamadı. Tekrar deneyin.'));
        } finally {
          void qc.invalidateQueries({ queryKey: ORDERS_ACTIVE_KEY });
          void qc.invalidateQueries({ queryKey: ORDERS_LIST_KEY });
        }
      },
      assignCourier: (id: string, userId: string | null, onTheWay: boolean) =>
        run(id, () => orderActions.assignCourier(id, userId, onTheWay), userId ? (onTheWay ? 'Kurye atandı, yolda.' : 'Kurye atandı.') : 'Kurye kaldırıldı.'),
      verify: (id: string) => run(id, () => orderActions.verify(id), 'Sipariş doğrulandı.'),
      decide: (id: string, reqId: string, approve: boolean) => {
        const send = () =>
          run(id, () => orderActions.decideCancelRequest(id, reqId, approve), approve ? 'Sipariş iptal edildi (müşteri istedi).' : 'İptal talebi reddedildi.');
        return approve ? asOwnCancel(id, send) : send();
      },
    };
  }, [qc]);
}

export type OrderActions = ReturnType<typeof useOrderActions>;
