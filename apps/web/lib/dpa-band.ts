// Panel sözleşme bandının kararı (00 §9 "DPA kabul kaydı"; KAN-12; 04 bantlar UI-09). Saf mantık: bileşen ve test aynı
// fonksiyonu kullanır. Kabul iki belgeyi birlikte kapsar: kullanım koşulları ve veri işleme sözleşmesi (DPA).

import type { DpaStatus, PanelDpaStatusResponse } from '@siparis/core';
import { legalVersionsSince } from '@siparis/core/legal/versions';
import { formatDateLong } from './format';

export type DpaBandKind = 'missing' | 'new_version' | 'upcoming';

export interface DpaBandModel {
  kind: DpaBandKind;
  message: string;
}

/**
 * Bant gösterilecek mi, ne yazacak. Yürürlükteki sürüm kabul edildiyse null (bant yok). Bant kapatılamaz: yalnız
 * kabulle kalkar. Önemli değişiklik yürürlüğe girmeden önce tarih ve özet yazılır (30 gün ön bildirim); eski koşullar sürer.
 */
export function dpaBandModel(status: PanelDpaStatusResponse | null | undefined): DpaBandModel | null {
  if (!status || status.accepted) return null;
  const changes = status.acceptedVersion ? legalVersionsSince(status.acceptedVersion, status.currentVersion) : [];
  if (status.upcoming) {
    // Şimdi verilen kabul yürürlükteki SON sürümü kapsar: araya giren esaslı olmayan değişiklikler de yazılır
    const minor = changes.filter((v) => !v.material).map((v) => v.summary).join('; ');
    return {
      kind: 'upcoming',
      message:
        `Koşullar ${formatDateLong(status.upcoming.effectiveAt)} tarihinde değişiyor: ${status.upcoming.summary}. O güne kadar eski koşullar ` +
        'geçerlidir. Değişikliği istemiyorsanız ceza ödemeden aboneliğinizi iptal edebilirsiniz.' +
        (minor ? ` Ayrıca yasal metinlerde güncellenenler: ${minor}.` : ''),
    };
  }
  if (status.acceptedVersion) {
    const summary = changes.map((v) => v.summary).join('; ');
    // Hak ve yükümlülüğe dokunmayan sürümde fesih hatırlatılmaz. Bunu özet değil kod söyler: özetler birleşince yanlış kalırdı
    const minorOnly = changes.length > 0 && !changes.some((v) => v.material);
    return {
      kind: 'new_version',
      // Sürüm tek ve küresel (LEGAL_DOCUMENT_VERSION): herhangi bir yasal metin değişince bant döner. Bu yüzden tek belge
      // değişmiş gibi yazılmaz; hizmet durmaz ve "Değişiklikler" maddesindeki cezasız fesih hakkı hatırlatılır.
      message:
        `Yasal metinlerimizin yeni sürümü yayımlandı. ${summary ? `Değişen: ${summary}. ` : ''}` +
        (minorOnly
          ? 'Bu değişiklik haklarınızı ve yükümlülüklerinizi etkilemez. Kullanım koşullarını ve veri işleme sözleşmesini (DPA) okuyup kabul edin. Hizmetiniz sürer.'
          : 'Kullanım koşullarını ve veri işleme sözleşmesini (DPA) okuyup kabul edin. Hizmetiniz ' +
            'sürer; değişikliği kabul etmiyorsanız kullanım koşullarındaki "Değişiklikler" maddesine göre ceza ödemeden fesih hakkınız vardır.'),
    };
  }
  return {
    kind: 'missing',
    message:
      'Kullanım koşullarını ve veri işleme sözleşmesini (DPA) henüz kabul etmediniz. DPA, müşterilerinizin kişisel verilerini ' +
      'sizin adınıza hangi kurallarla işlediğimizi yazar. İkisini de okuyup kabul edin.',
  };
}

/** Kabul edemeyen oturumda (destek görünümü) düğme yerine gösterilen not. */
export const DPA_BAND_READ_ONLY_NOTE = 'Sözleşmeleri yalnız işletme sahibi kendi hesabıyla kabul edebilir.';

/** Panel sorgu anahtarı (kabulden sonra geçersiz kılınır). */
export const DPA_QUERY_KEY = ['panel', 'legal', 'dpa'] as const;

/** Admin işletme detayındaki DPA rozeti (05 A-04; 00 §9). */
export function dpaAdminBadge(status: DpaStatus): { label: string; variant: 'success' | 'warning' | 'danger' } {
  if (status.accepted) return { label: 'Kabul edildi', variant: 'success' };
  if (status.acceptedVersion) return { label: 'Yeni sürüm bekliyor', variant: 'warning' };
  return { label: 'Kabul edilmedi', variant: 'danger' };
}
