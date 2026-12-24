// Admin işletme yönetim formunun saf kuralları (05 A-04). Bileşen: components/admin/tenant-manage-form.tsx.

/**
 * İndirim yüzdesi → baz puan (%1 = 100). "%25", "25 %", "12,5" kabul edilir. null YALNIZ alan boşken döner (indirim yok);
 * okunamayan ya da 0–100 dışındaki yazı 'invalid'dir: sessizce "indirim yok" sayılırsa kurucu üye indirimi silinirdi.
 */
export function parsePercentBp(raw: string): number | null | 'invalid' {
  if (!raw.trim()) return null;
  const s = raw.replace(/[%\s]/g, '').replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(s)) return 'invalid';
  const pct = Number(s);
  return pct <= 100 ? Math.round(pct * 100) : 'invalid';
}

/** Arka plan yenilemesi: kullanıcının değiştirmediği alan yeni sunucu değerini alır, değiştirdiği alan korunur. */
export function mergeServerValues<T extends object>(edited: T, prev: T, next: T): T {
  const out = { ...next };
  for (const k of Object.keys(next) as (keyof T)[]) if (edited[k] !== prev[k]) out[k] = edited[k];
  return out;
}
