// Kullanılmayan yükleme temizliği (denetim 24.12.2026, G2-04 / ISL-14). Yüklenip kaydedilmeyen ya da yenisiyle değiştirilen
// görseller diskte ve her yedekte sonsuza dek kalıyordu. Kurallar temkinlidir: silinen görsel geri gelmez.
//   - Yalnız sunucunun ürettiği ad kalıbı (image-variants.ts) silinir; tanınmayan dosyaya dokunulmaz.
//   - Kümenin EN YENİ dosyası 7 günden gençse kalır (yüklendi ama form henüz kaydedilmedi).
//   - Başvurular BÜTÜN işletmelerden okunur (silinmiş ürünler dahil); sorgu hata verirse hiçbir şey silinmez.
//   - Silinecek küme sayısı hem 20'yi hem toplamın %30'unu aşıyorsa durulur ve uyarı verilir (hatalı sorguya karşı emniyet).

import type { Database } from '@siparis/db';
import { sql } from 'drizzle-orm';
import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { parseVariantName } from './image-variants';

export const UPLOADS_ORPHAN_DAYS = 7;
export const UPLOADS_CLEANUP_MAX_SHARE = 0.3;
export const UPLOADS_CLEANUP_MIN_SETS = 20;

/**
 * Yüklenen görsele başvuran sütunlar. Yeni bir görsel sütunu eklenirse BURAYA da eklenmelidir, yoksa temizlik kullanılan
 * görseli siler; uploads-cleanup.test.ts şemadaki sütunları bu listeyle karşılaştırır.
 */
export const UPLOAD_REFERENCE_COLUMNS = [
  ['products', 'image_url'],
  ['tenants', 'logo_url'],
  ['tenants', 'cover_url'],
] as const;

export interface UploadsCleanupResult {
  sets: number;
  orphanSets: number;
  deletedFiles: number;
  /** Oran sınırı yüzünden durduruldu (hiçbir şey silinmedi). */
  halted: boolean;
}

async function referencedTokens(db: Database): Promise<Set<string>> {
  const parts = UPLOAD_REFERENCE_COLUMNS.map(
    ([table, column]) =>
      sql`select ${sql.identifier(column)} as url from ${sql.identifier(table)} where ${sql.identifier(column)} like '%/uploads/%'`,
  );
  const rows = (await db.execute<{ url: string }>(sql.join(parts, sql` union all `))) as unknown as { url: string }[];
  const out = new Set<string>();
  for (const { url } of rows) {
    const name = /\/uploads\/([^/?#]+)/.exec(url)?.[1];
    // Token adın ilk noktasına kadardır; kalıba uymayan eski adlar zaten silinmez
    if (name) out.add(name.split('.')[0]!);
  }
  return out;
}

export async function cleanupOrphanUploads(db: Database, dir: string, now: number = Date.now()): Promise<UploadsCleanupResult> {
  const sets = new Map<string, string[]>();
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (err) {
    if ((err as { code?: string }).code === 'ENOENT') return { sets: 0, orphanSets: 0, deletedFiles: 0, halted: false };
    throw err;
  }
  for (const name of names) {
    const parsed = parseVariantName(name);
    if (!parsed) continue;
    const list = sets.get(parsed.token);
    if (list) list.push(name);
    else sets.set(parsed.token, [name]);
  }
  // Dizin ÖNCE, başvurular SONRA okunur: arada kaydedilen görsel başvurulu görünür
  const used = await referencedTokens(db);
  const cutoff = now - UPLOADS_ORPHAN_DAYS * 86_400_000;
  const orphans: string[][] = [];
  for (const [token, files] of sets) {
    if (used.has(token)) continue;
    const times = await Promise.all(files.map(async (f) => (await stat(join(dir, f))).mtimeMs));
    if (Math.max(...times) < cutoff) orphans.push(files);
  }
  const base = { sets: sets.size, orphanSets: orphans.length };
  if (orphans.length > UPLOADS_CLEANUP_MIN_SETS && orphans.length > sets.size * UPLOADS_CLEANUP_MAX_SHARE) {
    return { ...base, deletedFiles: 0, halted: true };
  }
  let deletedFiles = 0;
  for (const f of orphans.flat()) {
    await rm(join(dir, f), { force: true });
    deletedFiles++;
  }
  return { ...base, deletedFiles, halted: false };
}
