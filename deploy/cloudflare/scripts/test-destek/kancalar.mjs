// Node modül çözümleme kancası (yalnız testler): `cloudflare:workers` → saplama; @cloudflare/containers dist'inin
// uzantısız göreli içe aktarmaları (`./helpers`) → `.js`. Worker paketlemesi (wrangler/esbuild) bunları kendisi çözer.
export async function resolve(belirtec, baglam, sonraki) {
  if (belirtec === 'cloudflare:workers') {
    return { url: new URL('./cloudflare-workers.mjs', import.meta.url).href, shortCircuit: true };
  }
  if (belirtec.startsWith('./') && !belirtec.endsWith('.js') && baglam.parentURL?.includes('/@cloudflare/containers/')) {
    return sonraki(`${belirtec}.js`, baglam);
  }
  // Worker'ın giriş dosyası (src/index.ts) kardeş modülleri uzantısız içe aktarır (scripts/eposta.test.mjs yükler)
  if (belirtec.startsWith('./') && !/\.[a-z]+$/.test(belirtec) && /\/deploy\/cloudflare\/src\/[^/]+\.ts$/.test(baglam.parentURL ?? '')) {
    return sonraki(`${belirtec}.ts`, baglam);
  }
  return sonraki(belirtec, baglam);
}
