// Yasal metin sürümlerinin takvimi (00 §9 "Abonelik sözleşmesi kuralları"; 08 §7.5; kullanım koşulları "Değişiklikler").
// Koşullar tek taraflı ve bildirimsiz değişmez: ESASLI değişiklik yürürlükten en az 30 gün önce panelde ve e-postayla
// duyurulur. Bu dosya yasal metin özetine GİRMEZ (sürüm bilgisi metnin kendisi değildir).
//
// YENİ SÜRÜM YAYIMLARKEN: `LEGAL_DOCUMENT_VERSION` yükseltilir ve buraya en üste bir satır eklenir. `summary` işletme
// sahibinin göreceği tek cümledir ("… değişiyor: <summary>"). `material: true` ise `effectiveAt`, `publishedAt`'ten en az
// 30 gün sonra olmalıdır; `scripts/check-legal.ts` aksini reddeder.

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

/** İstanbul gün başı (UTC+3, yaz saati yok). */
const istanbulDay = (day: string): Date => new Date(`${day}T00:00:00+03:00`);

/** Takvim kuralları; ihlalleri döner (boşsa tamam). `current` yürürlükteki `LEGAL_DOCUMENT_VERSION`. */
export function legalVersionProblems(current: string, versions: readonly LegalVersion[] = LEGAL_VERSIONS): string[] {
  const out: string[] = [];
  if (!findLegalVersion(current, versions)) out.push(`"${current}" sürümü LEGAL_VERSIONS listesinde yok: neyin ne zaman değiştiği işletmelere duyurulamaz.`);
  const seen = new Set<string>();
  for (const v of versions) {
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
