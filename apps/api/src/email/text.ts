// E-posta metin yardımcıları (14 §12.8): işletme adı gibi KULLANICI GİRDİSİ HTML'e yalnız `escapeHtml`'den, konu
// satırına yalnız `cleanSubject`'ten geçerek girer.

/** Konu üst sınırı (gelen kutuları zaten kırpar; uzun işletme adı konuyu şişirmesin). */
export const MAX_SUBJECT = 150;

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** HTML metni ve tırnaklı öznitelik değeri için kaçış. */
export function escapeHtml(value: string | null | undefined): string {
  return (value ?? '').replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]!);
}

/**
 * Konu satırı: satır sonu ve denetim karakterleri boşluğa döner (başlık enjeksiyonu: `\r\nBcc: …`), boşluklar
 * sadeleşir, uzunluk sınırlanır. U+2028/2029 ve U+0085 de satır sonu sayılır.
 */
export function cleanSubject(value: string | null | undefined): string {
  return (value ?? '')
    .replace(/[\p{Cc}\u2028\u2029]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_SUBJECT)
    .trimEnd();
}

/**
 * E-postada gösterilecek kişi/işletme adı; gösterilemiyorsa null (şablon genel ifadeyle yazar). `trusted`: alıcı
 * adresini doğruladı. Doğrulanmamış adres ÜÇÜNCÜ BİR KİŞİYE ait olabilir ve ad serbest metindir: "ACİL: hesabınızdan para
 * çekildi, 0850… arayın" yazıp bizim alan adımızdan ona attırılabilir. Bağlantı ya da rakam süzmek yetmez, bu yüzden
 * doğrulanana kadar ad HİÇ basılmaz (14 §12.2, §12.8).
 */
export function displayName(value: string | null | undefined, trusted: boolean): string | null {
  if (!trusted) return null;
  const v = (value ?? '')
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .trimEnd();
  return v || null;
}
