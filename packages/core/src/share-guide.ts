// "Menü linkini nasıl paylaşırım" rehberinin metinleri (00 §9 "Kırmızı çizgi korumaları" madde 2; 08 §3, §4.2).
//
// İşletme adına toplu link ya da kampanya gönderim yolu YOKTUR. Rehber yalnız müşterinin başlattığı paylaşım
// yollarını öğretir: QR, WhatsApp Business karşılama mesajı, hızlı yanıt, Instagram biyografisi. Hazır metinler
// düz menü bağlantısıdır; tanıtım (kampanya, indirim, fırsat) içermez — tanıtım içeren ileti ticari iletidir ve
// işletmenin İYS kaydını ve alıcının önceden onayını gerektirir.
// Tek kaynak: panel (apps/web/lib/share-guide.ts yeniden dışa aktarır) ve yayın e-postası (14 §12.8) aynı metni kullanır.

export interface ShareTexts {
  /** WhatsApp Business › İşletme araçları › Karşılama mesajı */
  welcome: string;
  /** WhatsApp Business › Hızlı yanıtlar: kısayol ("/menu") ve mesaj */
  quickReplyShortcut: string;
  quickReply: string;
  /** Instagram profil biyografisi / bağlantı alanı */
  instagramBio: string;
}

export function shareTexts(businessName: string, menuUrl: string): ShareTexts {
  const name = businessName.trim() || 'İşletmemiz';
  return {
    welcome: `${name}: Merhaba, yazdığınız için teşekkürler. Menümüze bakıp siparişinizi buradan verebilirsiniz: ${menuUrl}`,
    quickReplyShortcut: 'menu',
    quickReply: `Menümüz ve online sipariş: ${menuUrl}`,
    instagramBio: `Online sipariş: ${menuUrl}`,
  };
}

/** Panelde ve yayın e-postasında gösterilen İYS uyarısı. */
export const SHARE_IYS_WARNING =
  'Menü, kampanya ya da indirim mesajını istemeyen ya da size yazmamış kişilere göndermek ticari iletidir. Bunun için işletmenizin İYS (İleti Yönetim Sistemi) kaydı ve alıcının önceden verdiği onay gerekir. Yemek Gelsin toplu gönderim yapmaz; bağlantıyı yalnız size yazan müşteriye yanıt olarak ya da QR ve profiliniz üzerinden paylaşın.';

/** Hazır metinlerde ve hizmet e-postalarında tanıtım ifadesi var mı (testler ve geliştirici güvencesi için). */
const PROMOTION_RE = /indirim|kampanya|fırsat|firsat|bedava|hediye|kupon|%|promosyon|kod\b/i;

export function containsPromotion(text: string): boolean {
  return PROMOTION_RE.test(text);
}
