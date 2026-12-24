// Hiçbir işletmede üyeliği kalmayan panel hesabının 30 gün sonra anonimleştirilmesi (`retention.users`; 08 §2.8 satır 14).
//
//   1. Günlük iş üyeliksiz hesabı damgalar (`users.memberless_since`), üyeliği ya da daveti olanın damgasını siler. Damga
//      kodun tek bir yerinde yazılır: üyeliğin nereden silindiği (personel çıkarma, davet reddi, erişim gözden geçirme) önemsizdir.
//   2. Damgası 30 günü geçen hesap, satır KİLİDİ altında yeniden denetlenip anonimleştirilir.
//
// ASLA dokunulmayanlar: platform kullanıcısı; herhangi bir üyeliği olan (devre dışı, bekleyen ve geçersiz davet dahil);
// işletme sahipliği yapmış olan (sözleşmeyi kabul etmiş, kaydı açmış ya da sahip rolündeyken çıkarılmış): onun kaydı
// işletmenin silinme kuralına bağlıdır (services/admin/offboarding.ts).
//
// Sigorta: bir turda `maxPerRun`'dan çok hesap düşüyorsa HİÇBİRİNE dokunulmaz, iş hata verir ve kritik uyarı gider. Çok
// sayıda üyeliğin birden kaybolması olağan değildir; anonimleştirme geri alınamaz.

import { users, type Database } from '@siparis/db';
import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { DELETED_USER_NAME, anonymizeUserRows } from './anonymize';

export const MEMBERLESS_USER_DAYS = 30;
/** Varsayılan sigorta (USER_ANONYMIZE_MAX_PER_RUN). */
export const USER_ANONYMIZE_MAX_DEFAULT = 10;

export class UserRetentionStopped extends Error {
  constructor(
    readonly due: number,
    readonly limit: number,
  ) {
    super(`durduruldu: ${due} hesap anonimleştirilecekti, sınır ${limit}; hiçbirine dokunulmadı (15 §13 "Üyeliksiz hesaplar")`);
    this.name = 'UserRetentionStopped';
  }
}

const noMembership: SQL = sql`not exists (select 1 from memberships m where m.user_id = "users"."id")`;
const eligible: SQL = and(
  eq(users.isPlatformAdmin, false),
  isNull(users.platformRole),
  sql`${users.name} <> ${DELETED_USER_NAME}`,
  noMembership,
  sql`not exists (select 1 from legal_acceptances l where l.user_id = "users"."id")`,
  sql`not exists (select 1 from audit_log a where a.action = 'tenant.signup' and a.actor_user_id = "users"."id")`,
  sql`not exists (select 1 from audit_log a where a.action = 'staff.remove' and a.entity_id = "users"."id"::text and a.data->>'role' = 'owner')`,
)!;

/** Damgaları günceller, vakti gelenleri anonimleştirir; kaç hesabın anonimleştiğini döner. */
export async function runUserRetention(db: Database, opts: { maxPerRun?: number; now?: Date } = {}): Promise<number> {
  const now = opts.now ?? new Date();
  const limit = opts.maxPerRun ?? USER_ANONYMIZE_MAX_DEFAULT;
  await db.execute(sql`update users set memberless_since = null where memberless_since is not null and exists (select 1 from memberships m where m.user_id = users.id)`);
  await db.update(users).set({ memberlessSince: now }).where(and(isNull(users.memberlessSince), eligible));

  const cutoff = new Date(now.getTime() - MEMBERLESS_USER_DAYS * 86_400_000);
  const due = and(sql`${users.memberlessSince} <= ${cutoff.toISOString()}::timestamptz`, eligible);
  const ids = (await db.select({ id: users.id }).from(users).where(due)).map((u) => u.id);
  if (ids.length > limit) throw new UserRetentionStopped(ids.length, limit);

  let done = 0;
  for (const id of ids) {
    done += await db.transaction(async (tx) => {
      // Önce satır kilitlenir, koşul KİLİTTEN SONRA yeniden okunur: araya giren yeni üyelik ya görülür ya da
      // anonimleşmiş (kapatılmış) hesaba takılır (services/staff createStaff)
      await tx.select({ id: users.id }).from(users).where(eq(users.id, id)).for('update');
      const [still] = await tx.select({ id: users.id }).from(users).where(and(eq(users.id, id), due));
      return still ? anonymizeUserRows(tx, [id], now) : 0;
    });
  }
  return done;
}
