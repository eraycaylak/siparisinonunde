// Görsel yükleme kapısı (denetim 24.12.2026, G2-04 / G1-05 / ISL-14). Tek container 1 GiB'tır ve veritabanı, API, worker ve
// web aynı belleği ve diski paylaşır: sınırsız yükleme platformun tamamını durdurabilir.
//   - Süreç genelinde aynı anda en çok bir görsel işlenir; gövdesi bellekte duran istek sayısı sınırlıdır.
//   - Kullanıcı ve işletme başına hız sınırı (bellekte) ve işletme başına günlük/haftalık kota (audit_log; yeniden
//     başlatmada sıfırlanmaz). Sınırlar tek günde bütün menüyü fotoğraflayan işletmeye yeter.
//   - Disk azaldıysa yeni görsel kabul edilmez (veritabanı aynı diskte).

import type { Database } from '@siparis/db';
import { sql } from 'drizzle-orm';
import { statfs } from 'node:fs/promises';
import { AppError, tooManyRequests } from '../../lib/errors';

/** Gövdesi alınan + işlenen + sırada bekleyen istek (en çok 6 × 5 MB bellek). */
export const UPLOAD_SLOTS = 6;
/** Bir işletme bütün yerleri kapatıp diğerlerini bekletemesin. */
export const UPLOAD_SLOTS_PER_TENANT = 3;
/** Gövdenin okunması bu süreyi aşarsa yer boşaltılır (yavaş gönderim yerleri süresiz tutmasın). */
export const UPLOAD_BODY_TIMEOUT_MS = 120_000;
export const UPLOAD_QUOTA = { perDay: 300, perWeek: 1000 } as const;
/** İki koşul birlikte: küçük container diskinde oran, büyük geliştirme diskinde mutlak alan yanlış alarm vermesin. */
export const UPLOAD_MIN_DISK_FREE = { pct: 15, bytes: 1024 * 1024 * 1024 } as const;

export interface UploadGate {
  /** Yer ayırır; doluysa 429. Dönen işlev yeri boşaltır (tekrar çağrılması zararsız). */
  enter(tenantId: string): () => void;
  /** İşi sıraya koyar: aynı anda yalnız bir tanesi çalışır. */
  run<T>(fn: () => Promise<T>): Promise<T>;
}

export function createUploadGate(slots: number = UPLOAD_SLOTS, perTenant: number = UPLOAD_SLOTS_PER_TENANT): UploadGate {
  let used = 0;
  const byTenant = new Map<string, number>();
  let tail: Promise<unknown> = Promise.resolve();
  return {
    enter(tenantId) {
      const mine = byTenant.get(tenantId) ?? 0;
      if (used >= slots || mine >= perTenant) throw tooManyRequests(5);
      used++;
      byTenant.set(tenantId, mine + 1);
      let open = true;
      return () => {
        if (!open) return;
        open = false;
        used--;
        const left = (byTenant.get(tenantId) ?? 1) - 1;
        if (left > 0) byTenant.set(tenantId, left);
        else byTenant.delete(tenantId);
      };
    },
    run(fn) {
      const next = tail.then(fn, fn);
      tail = next.catch(() => undefined);
      return next;
    },
  };
}

/** Gövde süresinde okunamazsa 408 verir ve akışı keser. */
export async function readBodyWithTimeout(read: () => Promise<Buffer>, abort: () => void, ms: number = UPLOAD_BODY_TIMEOUT_MS): Promise<Buffer> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new AppError(408, 'request_timeout', 'Görsel zamanında yüklenemedi. Bağlantınızı kontrol edip yeniden deneyin.'));
          abort();
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** İşletmenin günlük/haftalık yükleme kotası (audit_log `menu.upload`). Dolduysa 429. */
export async function enforceUploadQuota(db: Database, tenantId: string, quota: { perDay: number; perWeek: number } = UPLOAD_QUOTA): Promise<void> {
  const rows = (await db.execute<{ day: number; week: number }>(sql`
    select count(*) filter (where created_at > now() - interval '1 day')::int as day, count(*)::int as week
      from audit_log
     where tenant_id = ${tenantId} and action = 'menu.upload' and created_at > now() - interval '7 days'`)) as unknown as { day: number; week: number }[];
  const { day, week } = rows[0] ?? { day: 0, week: 0 };
  if (Number(day) >= quota.perDay || Number(week) >= quota.perWeek) {
    throw new AppError(429, 'upload_quota_exceeded', 'Bugün yükleyebileceğiniz görsel sayısı doldu. Yarın yeniden deneyin.');
  }
}

export interface DiskFree {
  pct: number;
  bytes: number;
}

/** Yolun bulunduğu diskin boş alanı; okunamazsa null (yükleme engellenmez). */
export async function readDiskFree(dir: string): Promise<DiskFree | null> {
  try {
    const fs = await statfs(dir);
    const total = Number(fs.blocks) * Number(fs.bsize);
    const free = Number(fs.bavail) * Number(fs.bsize);
    return total > 0 ? { pct: (free / total) * 100, bytes: free } : null;
  } catch {
    return null;
  }
}

export function isDiskLow(free: DiskFree | null): boolean {
  return free !== null && free.pct < UPLOAD_MIN_DISK_FREE.pct && free.bytes < UPLOAD_MIN_DISK_FREE.bytes;
}
