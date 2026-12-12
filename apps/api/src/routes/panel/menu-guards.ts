// Panel yazma kapıları.
//
// 1) Menü rotalarının rol yardımcıları (04 §2.3–2.4): owner/manager menüyü düzenler; cashier/kitchen yalnız okur
//    ve "tükendi" aç/kapar.
// 2) `tenantWritable` — işletme aboneliğinin YAZMA kapısı (00 §9, 05 §A.2.1, 08 §6.3). `read_only` (deneme bitti
//    ya da dunning G+10), `suspended` ve `churned` aşamalarında panel OKUNUR kalır, yazma kapanır: menü ve fiyat
//    düzenleme, ayarlar, teslimat bölgesi, personel ekleme/düzenleme ve telefon siparişi kaydı. Operasyonel
//    aksiyonlar ("tükendi", duraklat/yoğun, kurye oturumu) açık kalır — hâlihazırda alınmış siparişler
//    tamamlanabilsin.
//    Kapı ada bağlı DEĞİLDİR (denetim 04.10.2026 (C)): `tenantMenuWritable` yalnız menüye takılıydı, dokümanın
//    kapalı dediği ayar ve personel uçları açık kalmıştı. Aşama listesi tek kaynaktan gelir
//    (`@siparis/core/admin/lifecycle` → `isOrderingBlockedStage`, 00 §9).
// 3) `requirePersonalSession` — kırmızı çizgi (00 §9 "Kırmızı çizgi korumaları" madde 1; 08 §4.2): menüyü ve
//    fiyatı işletme yetkilisi kendi oturumuyla yazar/yayınlar. Destek görünümü (impersonation) salt-okunur olsa
//    da olmasa da menüye, fiyata, seçeneğe ve görsele YAZAMAZ: salt-okunur oturum `requireTenantRole` içinde
//    403 `read_only_session` alır; yazılabilir destek oturumu (bugün admin ucu açmıyor, ama oturum tablosu
//    izin veriyor) burada 403 `impersonation_not_allowed` alır.

import type { TenantRole } from '@siparis/core';
import { isOrderingBlockedStage } from '@siparis/core/admin/lifecycle';
import { tenants, type Database } from '@siparis/db';
import { eq } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import { AppError, forbidden } from '../../lib/errors';
import { requireTenantRole, tenantAuth } from '../../plugins/auth';

export const MENU_EDIT_ROLES: readonly TenantRole[] = ['owner', 'manager'];
export const MENU_READ_ROLES: readonly TenantRole[] = ['owner', 'manager', 'cashier', 'kitchen'];

/** Salt-okunur abonelikte 403 gövdesinin varsayılan Türkçe mesajı. */
export const TENANT_READ_ONLY_MESSAGE = 'Aboneliğiniz şu an salt-okunur durumda; değişiklik yapılamaz. Ödeme alındığında yeniden açılır.';

/**
 * İşletme aboneliği yazmaya kapalıysa 403 `tenant_read_only`. `message` ile uca özgü cümle verilir
 * (menü / ayar / personel / telefon siparişi); kod hep aynı kalır, panel tek yerde karşılar.
 *
 * Tenant satırı okunamazsa kapı AÇILIR: `requireTenantRole` zaten geçerli bir üyelik görmüştür, yani satırın
 * yokluğu pratikte imkânsızdır (üyelik tenant'la birlikte silinir ve oturum `tenant_required` ile düşer);
 * burada 403 atmak yalnız ulaşılamaz bir dal eklerdi.
 */
export function tenantWritable(db: Database, message: string = TENANT_READ_ONLY_MESSAGE): preHandlerAsyncHookHandler {
  return async function tenantWritableHook(request: FastifyRequest, _reply: FastifyReply) {
    const auth = tenantAuth(request);
    const [t] = await db.select({ stage: tenants.lifecycleStage }).from(tenants).where(eq(tenants.id, auth.tenantId));
    if (t && isOrderingBlockedStage(t.stage)) throw new AppError(403, 'tenant_read_only', message);
  };
}

/** Bu oturum menüyü düzenleyebilir mi (panelin `canEdit` bayrağı; kapıyla aynı kural). */
export function canEditMenu(auth: { role: TenantRole | null; readOnly: boolean; session: { kind: string } }): boolean {
  return auth.role !== null && MENU_EDIT_ROLES.includes(auth.role) && !auth.readOnly && auth.session.kind === 'user';
}

/** Yalnız kişisel oturum (parolayla açılan `user`): destek görünümü ve diğer oturum türleri 403. */
export async function requirePersonalSession(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
  const auth = tenantAuth(request);
  if (auth.session.kind !== 'user') {
    throw forbidden('Menü ve fiyatları yalnız işletme yetkilisi kendi hesabıyla değiştirebilir.', 'impersonation_not_allowed');
  }
}

/** Menü düzenleme: owner/manager + yazılabilir kişisel oturum + yazılabilir abonelik. */
export function menuEditGuard(db: Database): preHandlerAsyncHookHandler[] {
  return [
    requireTenantRole(MENU_EDIT_ROLES),
    requirePersonalSession,
    tenantWritable(db, 'Aboneliğiniz şu an salt-okunur durumda; menü düzenlenemez. Ödeme alındığında düzenleme yeniden açılır.'),
  ];
}
