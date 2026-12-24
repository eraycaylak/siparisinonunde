// Yasal metin sürümlerinin takvimi (00 §9 "Abonelik sözleşmesi kuralları"; 08 §7.5; kullanım koşulları "Değişiklikler").
// Koşullar tek taraflı ve bildirimsiz değişmez: ESASLI değişiklik yürürlükten en az 30 gün önce panelde ve e-postayla
// duyurulur. Bu dosya yasal metin özetine GİRMEZ (sürüm bilgisi metnin kendisi değildir).
//
// YENİ SÜRÜM YAYIMLARKEN: `LEGAL_DOCUMENT_VERSION` yükseltilir ve buraya en üste bir satır eklenir. `summary` işletme
// sahibinin göreceği tek cümledir ("… değişiyor: <summary>") ve YALNIZ o sürümün değişikliğini yazar ("… değişmedi"
// yazılmaz); birikmiş değişiklikleri kod birleştirir. `material: true` ise `effectiveAt`, `publishedAt`'ten en az 30 gün sonra olmalıdır ve değişiklik önceden
// duyurulur. `material: false` sürümün özeti kabul bandında görünür; duyurusu süren eski esaslı sürümün 30 gününe
// dokunmaz, ama ondan önce de yürürlüğe giremez (yeni metin onu içinde taşır). `scripts/check-legal.ts` aksini reddeder.

export const LEGAL_NOTICE_DAYS = 30;
const DAY_MS = 86_400_000;

export interface LegalVersion {
  version: string;
  /** Metnin sitede yayımlandığı gün (YYYY-MM-DD, İstanbul) */
  publishedAt: string;
  /** Mevcut işletmeler için yürürlük günü (YYYY-MM-DD, İstanbul). Yeni işletme kayıtta zaten yeni metni kabul eder. */
  effectiveAt: string;
  /** Neyin değiştiği: tek, sade cümle; nokta ile bitmez */
  summary: string;
  /** İşletmenin hak ve yükümlülüklerini değiştiriyor mu */
  material: boolean;
}

export const LEGAL_VERSIONS: readonly LegalVersion[] = [
  {
    // Kullanım koşulları ve DPA'ya dokunmaz: olan uygulama eksik ya da yanlış yazılmıştı, işletmenin hak ve yükümlülüğü
    // değişmez. Esaslı sayılsaydı 25'inin yolda olan duyurusu düşer, 30 gün baştan başlardı.
    version: '2026-12-26',
    publishedAt: '2026-12-24',
    effectiveAt: '2027-01-25',
    summary:
      'aydınlatma metinlerinde destek e-postalarının Gmail’de tutulduğu, WhatsApp mesajı ve SMS içeriği, ortak numara kaydı ve personel kayıtlarının süresi açık yazıldı; müşteri sözleşmesine onayla ürün çıkarma eklendi',
    material: false,
  },
  {
    version: '2026-12-25',
    publishedAt: '2026-12-24',
    effectiveAt: '2027-01-25',
    summary: 'paketinizi panelden seçip iptal edebilirsiniz, hizmet e-postaları eklendi, veri silme takvimi ve ortak WhatsApp numarasının kullanımı açık yazıldı',
    material: true,
  },
  {
    version: '2026-12-24',
    publishedAt: '2026-12-24',
    effectiveAt: '2026-12-24',
    summary: 'hizmet e-postalarının iletimi, parolanın kayıttan sonra belirlenmesi ve yayın onayı yazıldı',
    material: false,
  },
  {
    version: '2026-12-14',
    publishedAt: '2026-12-14',
    effectiveAt: '2026-12-14',
    summary: 'ilk yayın sürümü',
    material: false,
  },
];

export const findLegalVersion = (version: string, versions: readonly LegalVersion[] = LEGAL_VERSIONS): LegalVersion | null =>
  versions.find((v) => v.version === version) ?? null;

/** Kabul edilen sürümden sonra, yürürlüktekine kadar yayımlananlar (en yeni üstte). Kabul edilen sürüm listede yoksa boş. */
export function legalVersionsSince(accepted: string, current: string, versions: readonly LegalVersion[] = LEGAL_VERSIONS): readonly LegalVersion[] {
  const from = versions.findIndex((v) => v.version === current);
  const to = versions.findIndex((v) => v.version === accepted);
  return from < 0 || to < 0 ? [] : versions.slice(from, to);
}

/** İstanbul gün başı (UTC+3, yaz saati yok). */
const istanbulDay = (day: string): Date => new Date(`${day}T00:00:00+03:00`);

/** Takvim kuralları; ihlalleri döner (boşsa tamam). `current` yürürlükteki `LEGAL_DOCUMENT_VERSION`. */
export function legalVersionProblems(current: string, versions: readonly LegalVersion[] = LEGAL_VERSIONS): string[] {
  const out: string[] = [];
  if (!findLegalVersion(current, versions)) out.push(`"${current}" sürümü LEGAL_VERSIONS listesinde yok: neyin ne zaman değiştiği işletmelere duyurulamaz.`);
  const seen = new Set<string>();
  for (const [i, v] of versions.entries()) {
    if (seen.has(v.version)) out.push(`"${v.version}" LEGAL_VERSIONS içinde iki kez yazılmış.`);
    seen.add(v.version);
    const published = istanbulDay(v.publishedAt).getTime();
    const effective = istanbulDay(v.effectiveAt).getTime();
    if (Number.isNaN(published) || Number.isNaN(effective)) {
      out.push(`"${v.version}" tarihleri YYYY-MM-DD biçiminde değil.`);
      continue;
    }
    if (effective < published) out.push(`"${v.version}" yayımlanmadan yürürlüğe giremez.`);
    if (v.material && effective - published < LEGAL_NOTICE_DAYS * DAY_MS) {
      out.push(`"${v.version}" esaslı değişiklik: yürürlük tarihi yayımdan en az ${LEGAL_NOTICE_DAYS} gün sonra olmalı.`);
    }
    const carried = versions.slice(i + 1).find((o) => istanbulDay(o.effectiveAt).getTime() > effective);
    if (carried) out.push(`"${v.version}" metni "${carried.version}" sürümünün değişikliklerini de taşır; ondan önce yürürlüğe giremez.`);
    if (!v.summary.trim()) out.push(`"${v.version}" için değişiklik özeti yazılmamış.`);
  }
  return out;
}

/**
 * Bir işletme için yürürlük anı: esaslı değişiklikte ilan edilen gün, ama BU işletmeye haber verildikten en az 30 gün
 * sonra (metin geç dağıtıldıysa süre kısalmaz). Esaslı değilse ilan edilen gün.
 */
export function legalEffectiveAt(v: LegalVersion, noticedAt: Date): Date {
  const announced = istanbulDay(v.effectiveAt);
  if (!v.material) return announced;
  return new Date(Math.max(announced.getTime(), noticedAt.getTime() + LEGAL_NOTICE_DAYS * DAY_MS));
}
