// Panel DPA bandının kararı (00 §9 "DPA kabul kaydı"; 04 bantlar UI-09). Saf mantık: bileşen ve test aynı fonksiyonu kullanır.

import type { DpaStatus } from '@siparis/core';

export type DpaBandKind = 'missing' | 'new_version';

export interface DpaBandModel {
  kind: DpaBandKind;
  message: string;
}

/**
 * Bant gösterilecek mi, ne yazacak. Yürürlükteki sürüm kabul edildiyse null (bant yok). Bant kapatılamaz: yalnız
 * kabulle kalkar. Hiç kabul yoksa "henüz kabul edilmedi", eski sürüm kabul edildiyse "yeni sürüm" metni.
 */
export function dpaBandModel(status: DpaStatus | null | undefined): DpaBandModel | null {
  if (!status || status.accepted) return null;
  if (status.acceptedVersion) {
    return {
      kind: 'new_version',
      // Sürüm tek ve küresel (LEGAL_DOCUMENT_VERSION): herhangi bir yasal metin değişince bant döner. Bu yüzden "DPA
      // değişti" denmez; hizmet durmaz ve "Değişiklikler" maddesindeki 30 gün + cezasız fesih hakkı hatırlatılır.
      message:
        'Yasal metinlerimizin yeni sürümü yayımlandı. Veri işleme sözleşmesinin (DPA) güncel sürümünü okuyup kabul edin. Hizmetiniz ' +
        'sürer; değişikliği kabul etmiyorsanız kullanım koşullarındaki "Değişiklikler" maddesine göre ceza ödemeden fesih hakkınız vardır.',
    };
  }
  return {
    kind: 'missing',
    message:
      'Veri işleme sözleşmesini (DPA) henüz kabul etmediniz. Müşterilerinizin kişisel verilerini sizin adınıza hangi kurallarla ' +
      'işlediğimizi yazan metni okuyup kabul edin.',
  };
}

/** Kabul edemeyen oturumda (destek görünümü) düğme yerine gösterilen not. */
export const DPA_BAND_READ_ONLY_NOTE = 'Sözleşmeyi yalnız işletme sahibi kendi hesabıyla kabul edebilir.';

/** Panel sorgu anahtarı (kabulden sonra geçersiz kılınır). */
export const DPA_QUERY_KEY = ['panel', 'legal', 'dpa'] as const;

/** Admin işletme detayındaki DPA rozeti (05 A-04; 00 §9). */
export function dpaAdminBadge(status: DpaStatus): { label: string; variant: 'success' | 'warning' | 'danger' } {
  if (status.accepted) return { label: 'Kabul edildi', variant: 'success' };
  if (status.acceptedVersion) return { label: 'Yeni sürüm bekliyor', variant: 'warning' };
  return { label: 'Kabul edilmedi', variant: 'danger' };
}
