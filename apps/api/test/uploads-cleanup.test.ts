// Kullanılmayan yükleme temizliği (services/menu/uploads-cleanup.ts): yalnız 7 günden eski ve HİÇBİR işletmenin
// kullanmadığı görseller silinir; şüphede hiçbir şey silinmez.

import { products, retentionRuns, tenants, type Database } from '@siparis/db';
import { eq, sql } from 'drizzle-orm';
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { processDueJobs, registeredCrons } from '../src/lib/jobs';
import { UPLOADS_CLEANUP_MIN_SETS, UPLOAD_REFERENCE_COLUMNS, cleanupOrphanUploads } from '../src/services/menu/uploads-cleanup';
import { createTestContext, type TestContext, type TestTenant } from './helpers';

const DAY = 86_400_000;
let ctx: TestContext;
let a: TestTenant;
let b: TestTenant;
let dir: string;

beforeAll(async () => {
  ctx = await createTestContext();
  await ctx.truncateAll();
  a = await ctx.createTenantWithOwner();
  b = await ctx.createTenantWithOwner();
});
afterAll(() => ctx.close());
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'siparis-temizlik-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Bir görselin iki dosyasını yazar; geri düşme karesinin adresini döner. */
function put(token: string, ageDays: number): string {
  const at = new Date(Date.now() - ageDays * DAY);
  for (const n of [`${token}.640x480.320.webp`, `${token}.640x480.640.jpg`]) {
    writeFileSync(join(dir, n), 'x');
    utimesSync(join(dir, n), at, at);
  }
  return `/api/v1/uploads/${token}.640x480.640.jpg`;
}
const has = (token: string) => existsSync(join(dir, `${token}.640x480.320.webp`));

async function addProduct(tenantId: string, imageUrl: string, deleted = false): Promise<void> {
  const [cat] = (await ctx.db.execute(
    sql`insert into categories (tenant_id, name) values (${tenantId}, ${`K-${imageUrl.slice(-12)}`}) returning id`,
  )) as unknown as { id: string }[];
  await ctx.db.insert(products).values({ tenantId, categoryId: cat!.id, name: 'Ürün', priceKurus: 100, imageUrl, deletedAt: deleted ? new Date() : null });
}

describe('kullanılmayan yükleme temizliği', () => {
  it('eski ve kullanılmayan silinir; başka işletmenin ürünü/logosu/kapağı, silinmiş ürün, taze ve tanınmayan dosya kalır', async () => {
    put('oksuz', 8);
    put('taze', 1);
    await addProduct(b.tenantId, put('digerIsletmeUrunu', 60));
    await addProduct(a.tenantId, put('silinmisUrun', 60), true);
    await addProduct(a.tenantId, `https://yemekgelsin.net${put('tamAdres', 60)}`);
    await ctx.db.update(tenants).set({ logoUrl: put('logo', 60), coverUrl: put('kapak', 60) }).where(eq(tenants.id, b.tenantId));
    writeFileSync(join(dir, 'eski-ad.png'), 'x');
    utimesSync(join(dir, 'eski-ad.png'), new Date(0), new Date(0));

    const res = await cleanupOrphanUploads(ctx.db, dir);
    expect(res).toEqual({ sets: 7, orphanSets: 1, deletedFiles: 2, halted: false });
    expect(has('oksuz')).toBe(false);
    for (const t of ['taze', 'digerIsletmeUrunu', 'silinmisUrun', 'tamAdres', 'logo', 'kapak']) expect(has(t), t).toBe(true);
    expect(existsSync(join(dir, 'eski-ad.png'))).toBe(true);
  });

  it('başvuru sorgusu hata verirse hiçbir dosya silinmez', async () => {
    put('oksuz', 30);
    const broken = { execute: () => Promise.reject(new Error('veritabanı yok')) } as unknown as Database;
    await expect(cleanupOrphanUploads(broken, dir)).rejects.toThrow();
    expect(has('oksuz')).toBe(true);
  });

  it('beklenenden çok görsel kullanılmıyor görünüyorsa durur', async () => {
    for (let i = 0; i <= UPLOADS_CLEANUP_MIN_SETS; i++) put(`k${i}`, 30);
    expect(await cleanupOrphanUploads(ctx.db, dir)).toMatchObject({ halted: true, deletedFiles: 0 });
    expect(has('k0')).toBe(true);
  });

  it('dizin yoksa sessizce biter', async () => {
    expect(await cleanupOrphanUploads(ctx.db, join(dir, 'yok'))).toMatchObject({ sets: 0, deletedFiles: 0 });
  });

  it('şemadaki her görsel sütunu temizliğin başvuru listesindedir (yeni sütun unutulursa kullanılan görsel silinirdi)', async () => {
    const rows = (await ctx.db.execute(sql`
      select table_name as t, column_name as c from information_schema.columns
       where table_schema = 'public' and column_name ~ '(image|logo|cover|photo|picture|avatar|gallery|banner|media)' and column_name ~ 'url|path|file'`)) as unknown as { t: string; c: string }[];
    expect(rows.map((r) => `${r.t}.${r.c}`).sort()).toEqual(UPLOAD_REFERENCE_COLUMNS.map((x) => x.join('.')).sort());
  });

  it('günlük iş kayıtlıdır ve sonucunu imha tutanağına yazar', async () => {
    expect(registeredCrons().find((c) => c.name === 'uploads_cleanup')?.schedule).toEqual({ dailyAt: '03:40' });
    await ctx.db.execute(sql`delete from jobs`);
    await ctx.db.execute(sql`insert into jobs (queue, type, payload) values ('cron', 'cron.uploads_cleanup', '{}')`);
    await processDueJobs({ db: ctx.db, config: ctx.config, log: ctx.app.log, workerId: 'temizlik-testi' });
    const runs = await ctx.db.select().from(retentionRuns).where(eq(retentionRuns.jobName, 'retention.uploads'));
    expect(runs).toHaveLength(1);
    expect(runs[0]!.error).toBeNull();
  });
});
