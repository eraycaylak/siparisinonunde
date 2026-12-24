// Panel hesabının anonimleştirilmesi (08 §2.8 satır 14): satır ve kabul kayıtları kalır; ad, iletişim, parola, ikinci adım ve
// açık erişim yolları gider. İki çağıran var: işletmenin tümü silinirken (services/admin/offboarding.ts) ve hiçbir işletmede
// üyeliği kalmayan hesapta (user-retention.ts).

import { accountTokens, phoneVerifications, sessions, users, type Database } from '@siparis/db';
import { inArray } from 'drizzle-orm';

export const DELETED_USER_NAME = 'Silinmiş kullanıcı';

/** Kimin anonimleşeceğine ÇAĞIRAN karar verir (satırları kilitleyerek). */
export async function anonymizeUserRows(tx: Database, ids: string[], now: Date): Promise<number> {
  if (!ids.length) return 0;
  await tx.delete(sessions).where(inArray(sessions.userId, ids));
  await tx.delete(accountTokens).where(inArray(accountTokens.userId, ids));
  await tx.delete(phoneVerifications).where(inArray(phoneVerifications.userId, ids));
  await tx
    .update(users)
    .set({
      name: DELETED_USER_NAME,
      email: null,
      phone: null,
      emailVerifiedAt: null,
      phoneVerifiedAt: null,
      passwordHash: null,
      passwordSetByOtherAt: null,
      passwordSetByTenantId: null,
      emailSetByTenantId: null,
      totpSecretEnc: null,
      totpEnabledAt: null,
      totpPendingSecretEnc: null,
      totpLastStep: null,
      totpRecoveryHashes: [],
      lastLoginAt: null,
      memberlessSince: null,
      disabledAt: now,
    })
    .where(inArray(users.id, ids));
  return ids.length;
}
