#!/usr/bin/env node
// Çalışma zamanı bağımlılıklarında yüksek/kritik açık varsa 1 ile çıkar (testler.yml "Bağımlılık güvenliği").
// `pnpm audit` doğrudan kullanılmaz: kayıt defteri yanıt vermediğinde de 1 döner ve acil bir düzeltmenin yayınını durdururdu.
// Kullanım: node scripts/bagimlilik-denetimi.mjs

import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/**
 * İSTİSNA: güncellemesi olmayan ya da bize uygulanamayan açık. Her satırda gerekçe ve bitiş günü zorunludur; süresi dolan
 * istisna sayılmaz. Örnek: { id: 'GHSA-xxxx-xxxx-xxxx', gerekce: 'yalnız Windows', bitis: '2027-02-01' }
 * @type {{ id: string, gerekce: string, bitis: string }[]}
 */
export const ISTISNALAR = [];

const DURDURAN = new Set(['high', 'critical']);

/** `pnpm audit --json` çıktısı → { durum: 'temiz' | 'acik' | 'okunamadi', bulgular } */
export function degerlendir(ham, istisnalar = ISTISNALAR, bugun = new Date().toISOString().slice(0, 10)) {
  let json;
  try {
    json = JSON.parse(ham);
  } catch {
    return { durum: 'okunamadi', bulgular: [] };
  }
  if (!json?.metadata?.vulnerabilities || typeof json.advisories !== 'object' || json.advisories === null) return { durum: 'okunamadi', bulgular: [] };
  const gecerli = new Set(istisnalar.filter((i) => i.gerekce && i.bitis >= bugun).map((i) => i.id));
  const bulgular = Object.values(json.advisories)
    .filter((a) => DURDURAN.has(a.severity) && !gecerli.has(a.github_advisory_id))
    .map((a) => `${a.severity} ${a.module_name} ${a.github_advisory_id ?? ''}: ${a.title} (düzelten sürüm: ${a.patched_versions ?? 'yok'})`);
  return { durum: bulgular.length ? 'acik' : 'temiz', bulgular };
}

function main() {
  for (let deneme = 1; deneme <= 3; deneme++) {
    const r = spawnSync('pnpm', ['audit', '--prod', '--json'], { encoding: 'utf8', timeout: 90_000, maxBuffer: 64 * 1024 * 1024 });
    const { durum, bulgular } = degerlendir(r.stdout ?? '');
    if (durum === 'temiz') return console.log('Çalışma zamanı bağımlılıklarında yüksek ya da kritik açık yok.');
    if (durum === 'acik') {
      for (const b of bulgular) console.log(`::error title=Bağımlılık açığı::${b}`);
      console.log('Paketi güncelleyin (gerekirse pnpm-workspace.yaml overrides) ya da gerekçeli istisna ekleyin: scripts/bagimlilik-denetimi.mjs');
      process.exitCode = 1;
      return;
    }
  }
  console.log('::warning title=Bağımlılık denetimi yapılamadı::Kayıt defteri yanıt vermedi; bağımlılık açıkları bu çalıştırmada denetlenmedi.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
