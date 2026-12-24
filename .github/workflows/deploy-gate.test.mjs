// Dağıtım kapısının DEĞİŞMEZLERİ (denetim 2026-10-04 · B4, B5 · FAZ 0.5 + 0.6 + 0.7).
//
// Bu dosya iş akışı YAML'larını veri olarak okur ve kapının sökülmediğini doğrular. Davranışsal karşılığı şudur:
// kapıyı kaldıran (testleri koşmayı bırakan, `needs: testler`i silen, geri alma adımını çıkaran) ya da test
// veritabanının adresini iş akışıyla kod arasında UYUMSUZ hâle getiren bir değişiklik buradan kırmızı döner.
// Kapı kırmızı → dağıtım hiç başlamaz, yani bu testin kendisi de dağıtımdan önce koşar (testler.yml son adım).
//
// Neden YAML ayrıştırıcısı yok: deponun kökünde `yaml` bağımlılığı yok (vitest/wrangler altındaki kopyaya güvenmek
// kırılgan olurdu). Bunun yerine metin üzerinde çapa (anchor) denetimi + GERÇEK kaynak dosyalarla çapraz karşılaştırma
// yapılır; değerli kısım ikincisidir: apps/api/test/helpers.ts'teki varsayılan değişirse CI servisi sessizce yanlış
// veritabanına bağlanmaz, bu test kırmızı yanar.
//
// Çalıştır: node --test .github/workflows/deploy-gate.test.mjs  (testler.yml "Dağıtım kapısı değişmezleri" adımı)

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { degerlendir } from '../../scripts/bagimlilik-denetimi.mjs';

const ROOT = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, ROOT), 'utf8');

const GATE = '.github/workflows/testler.yml';
const CF = '.github/workflows/deploy-dev-cloudflare.yml';
const VPS = '.github/workflows/deploy-production.yml';
/** İki dağıtım iş akışı: ikisinde de aynı kapı ve aynı politika olmalı. */
const DEPLOY_WORKFLOWS = [CF, VPS];

const gate = read(GATE);
const files = new Map([
  [GATE, gate],
  [CF, read(CF)],
  [VPS, read(VPS)],
]);
const src = (p) => files.get(p);

/** "şu metni aynen içeriyor mu" denetimi (girintiyi de kapsar: çapa metinleri girintisiz yazılır). */
function has(text, needle) {
  return text.includes(needle);
}

test('kapı iş akışı çağrılabilir ve elle çalıştırılabilir, `ref` girdisi alır', () => {
  assert.ok(has(gate, 'workflow_call:'), 'testler.yml `workflow_call` ile çağrılabilir olmalı');
  assert.ok(has(gate, 'workflow_dispatch:'), 'kapı dağıtmadan elle de koşulabilmeli');
  // `ref`: geri alma dağıtımında kapı, dalın son hâlinin değil DAĞITILAN sürümün testlerini koşmalı.
  assert.ok(/inputs:\s*\n\s*ref:/.test(gate), 'kapı `ref` girdisi almalı');
  assert.ok(has(gate, "ref: ${{ inputs.ref || github.sha }}"), 'kapı checkout adımı `ref` girdisini kullanmalı');
});

test('kapı gerçek PostgreSQL 16 servisiyle koşar ve sağlık kontrolü bekler', () => {
  assert.ok(has(gate, 'image: postgres:16'), 'PostgreSQL 16 servisi olmalı (üretimdeki sürüm)');
  assert.ok(has(gate, '--health-cmd'), 'servis sağlık komutu olmalı: GitHub, healthy olana kadar adımları başlatmaz');
  assert.ok(has(gate, 'pg_isready'), 'sağlık komutu pg_isready olmalı');
  assert.ok(/--health-retries\s+\d+/.test(gate), 'sağlık denemesi sayısı verilmeli');
  assert.ok(has(gate, '- 5432:5432'), '5432 runner üzerine açılmalı (testler localhost üzerinden bağlanır)');
});

test('servis kimlik bilgileri apps/api/test/helpers.ts varsayılanıyla birebir aynı', () => {
  // Kapının en kolay sessizce bozulacağı yer burası: helpers.ts varsayılanı değişirse testler CI'da var olmayan bir
  // veritabanına bağlanmaya çalışır ve 897 vaka "bağlantı hatası" diye kırmızı yanar (ya da yanlış veritabanına yazar).
  const helpers = read('apps/api/test/helpers.ts');
  const m = helpers.match(/TEST_DATABASE_URL\s*=\s*process\.env\.TEST_DATABASE_URL\s*\?\?\s*'([^']+)'/);
  assert.ok(m, 'apps/api/test/helpers.ts içinde TEST_DATABASE_URL varsayılanı bulunamadı');
  const url = new URL(m[1]);

  assert.equal(url.port, '5432', 'helpers.ts varsayılanı 5432 beklemiyor; servis portunu da güncelleyin');
  assert.ok(['localhost', '127.0.0.1'].includes(url.hostname), 'test veritabanı yerel olmalı');
  const dbName = url.pathname.replace(/^\//, '');

  assert.ok(has(gate, `POSTGRES_USER: ${url.username}`), `servis POSTGRES_USER=${url.username} olmalı (helpers.ts)`);
  assert.ok(has(gate, `POSTGRES_PASSWORD: ${url.password}`), 'servis POSTGRES_PASSWORD helpers.ts ile aynı olmalı');
  assert.ok(has(gate, `POSTGRES_DB: ${dbName}`), `servis POSTGRES_DB=${dbName} olmalı (helpers.ts)`);
  assert.ok(has(gate, `TEST_DATABASE_URL: ${m[1]}`), 'kapıdaki TEST_DATABASE_URL helpers.ts varsayılanıyla aynı olmalı');
  assert.ok(has(gate, `pg_isready -U ${url.username} -d ${dbName}`), 'sağlık komutu aynı kullanıcı/veritabanını yoklamalı');

  // Sıfırlama güvenliği: ad *_test kalıbına uymalı (packages/db/src/reset.ts RESETTABLE_DB_NAME), yoksa kapı yalnız
  // ALLOW_DB_RESET=1 sayesinde çalışır ve o bayrak bir gün kalkarsa sessizce kırılır.
  assert.match(dbName, /_(dev|test)(_s\d+)?$/, 'test veritabanı adı sıfırlanabilir kalıba uymalı');
});

test('kapı tür denetimini ve tüm test takımlarını koşar', () => {
  assert.ok(has(gate, 'pnpm typecheck'), 'tür denetimi koşmalı: üretimde tsx ile çalışıyoruz, tür hatası derlemede yakalanmıyor');
  assert.ok(/run:\s*pnpm test\s*$/m.test(gate), 'core + db + api testleri (`pnpm test`) koşmalı');
  assert.ok(has(gate, 'pnpm --filter @siparis/web test'), 'web birim testleri koşmalı');
  assert.ok(has(gate, 'pnpm test:vps'), 'dağıtım betikleri testleri koşmalı');
  assert.ok(has(gate, 'node --test .github/workflows/deploy-gate.test.mjs'), 'kapı kendi değişmezlerini de koşmalı');
  // Geri alma yolu: `ref` ile kapıdan ÖNCEki bir commit'e dönülürse bu dosya çalışma ağacında yoktur. Varlık
  // denetimi olmazsa `node --test` çöker, kapı kırmızı yanar ve ACİL GERİ ALIŞ hiç başlamaz.
  assert.ok(has(gate, 'if [ -f .github/workflows/deploy-gate.test.mjs ]'), 'değişmez adımı dosya varlığını denetlemeli');
  // Veritabanı sıfırlama izni ve üretim koruması (packages/db/src/reset.ts).
  assert.ok(has(gate, "ALLOW_DB_RESET: '1'"), 'CLAUDE.md komutuyla aynı olsun: ALLOW_DB_RESET=1');
  assert.ok(has(gate, 'NODE_ENV: test'), 'NODE_ENV=test olmalı: reset.ts üretimde sıfırlamayı tümden reddeder');
});

test('kapı yasal metin denetimini de koşar (künye, sürüm, yer tutucu)', () => {
  // Künye ve yasal metin sürümü yayına hazır olmadan canlıya çıkılmasın (denetim B1/B2/B12). Adım bugün
  // `continue-on-error: true` ile SARI yanar (gerçek şirket bilgisi girilmedi); bilgiler girilince o satır
  // kaldırılacak. Bu test adımın VARLIĞINI denetler, bu yüzden `continue-on-error` kaldırıldığında da geçer.
  assert.ok(has(gate, 'pnpm check:legal'), 'kapı yasal metin denetimini koşmalı (pnpm check:legal)');
  const pkg = JSON.parse(read('package.json'));
  assert.ok(pkg.scripts?.['check:legal'], 'package.json içinde check:legal betiği olmalı');
  // Bulgu varken adım sessiz kalmasın: iş akışı özetine uyarı bloğu yazan adım da yerinde olmalı.
  assert.ok(has(gate, "steps.yasal.outcome != 'success'"), 'bulgu varken iş akışı özetine uyarı yazan adım olmalı');
});

test('kapı pnpm sürümünü package.json packageManager alanından alır (tek kaynak)', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.ok(pkg.packageManager?.startsWith('pnpm@'), 'package.json packageManager alanı pnpm sürümünü sabitlemeli');
  assert.ok(has(gate, 'pnpm/action-setup@v4'), 'pnpm kurulumu pnpm/action-setup ile yapılmalı');
  // Sürüm iş akışına YAZILMAMALI: iki yerde sabitlenirse biri eskir ve lockfile uyuşmazlığı CI'da patlar.
  const pinned = pkg.packageManager.split('@')[1];
  assert.ok(!has(gate, `version: ${pinned}`), 'pnpm sürümü iş akışında ikinci kez sabitlenmemeli');
});

test('kapı ile dağıtım işleri aynı Node sürümünü kullanır', () => {
  const engines = JSON.parse(read('package.json')).engines?.node ?? '';
  assert.match(engines, /22/, 'package.json engines.node 22 bekliyor olmalı');
  for (const [name, text] of files) {
    const versions = [...text.matchAll(/node-version:\s*(\S+)/g)].map((x) => x[1]);
    assert.ok(versions.length > 0, `${name}: setup-node adımı yok`);
    for (const v of versions) {
      assert.equal(v, '22', `${name}: node-version ${v}; depo 22 kullanıyor`);
    }
  }
});

test('kapı çalışma zamanı bağımlılıklarının yüksek/kritik açığında durur; kayıt defteri arızasında durmaz', () => {
  assert.ok(has(step(gate, 'Bağımlılık güvenliği (yüksek ve kritik)'), 'node scripts/bagimlilik-denetimi.mjs'));
  assert.ok(!has(step(gate, 'Bağımlılık güvenliği (yüksek ve kritik)'), 'continue-on-error'));
  const rapor = (...a) => JSON.stringify({ metadata: { vulnerabilities: {} }, advisories: Object.fromEntries(a.map((x, i) => [i, { module_name: 'p', title: 't', ...x }])) });
  const yuksek = { severity: 'high', github_advisory_id: 'GHSA-1' };
  assert.equal(degerlendir(rapor()).durum, 'temiz');
  assert.equal(degerlendir(rapor({ severity: 'moderate' })).durum, 'temiz');
  assert.equal(degerlendir(rapor(yuksek)).durum, 'acik');
  assert.equal(degerlendir(rapor({ severity: 'critical' })).durum, 'acik');
  // İstisna yalnız gerekçeli ve süresi dolmamışsa sayılır
  const istisna = { id: 'GHSA-1', gerekce: 'bize uygulanmaz', bitis: '2027-01-31' };
  assert.equal(degerlendir(rapor(yuksek), [istisna], '2027-01-31').durum, 'temiz');
  assert.equal(degerlendir(rapor(yuksek), [istisna], '2027-02-01').durum, 'acik');
  assert.equal(degerlendir(rapor(yuksek), [{ ...istisna, gerekce: '' }], '2027-01-01').durum, 'acik');
  for (const bozuk of ['', 'ECONNRESET', '{"error":{"code":"ERR_PNPM_AUDIT_BAD_RESPONSE"}}']) assert.equal(degerlendir(bozuk).durum, 'okunamadi');
});

test('Cloudflare dağıtımında gizli değer iş düzeyinde verilmez: npm ci ve testler token görmez', () => {
  const text = src(CF);
  const is = text.slice(text.indexOf('\n  deploy:\n'));
  assert.ok(!has(is.slice(0, is.indexOf('\n    steps:')), '${{ secrets.'), 'deploy işinin env\'inde secret olmamalı');
  assert.ok(!has(step(text, 'Worker kabuğu bağımlılıkları, tür denetimi ve testleri'), 'secrets.'), 'npm ci adımı secret almamalı');
  // Her adım kullandığını almalı: wrangler çağıran adımda token, parolayı kullanan adımda parola
  for (const m of is.matchAll(/\n {6}- name: (.+)/g)) {
    const adim = step(text, m[1]);
    const kod = adim.split('\n').filter((l) => !l.trim().startsWith('#') && !l.includes('echo ')).join('\n');
    if (/npx wrangler|\$CLOUDFLARE_API_TOKEN/.test(kod)) assert.ok(has(adim, 'CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}'), `${m[1]}: token verilmemiş`);
    if (/\$DEV_PASSWORD|scripts\/secrets\.mjs/.test(kod)) assert.ok(has(adim, 'DEV_PASSWORD: ${{ secrets.DEV_PASSWORD }}'), `${m[1]}: DEV_PASSWORD verilmemiş`);
  }
  assert.ok(has(step(text, 'Cloudflare hesabı ve alan adı erişimi'), 'echo "CLOUDFLARE_ACCOUNT_ID=$CLOUDFLARE_ACCOUNT_ID" >> "$GITHUB_ENV"'));
});

test('her iki dağıtım iş akışı kapıyı çağırır ve BEKLER', () => {
  for (const name of DEPLOY_WORKFLOWS) {
    const text = src(name);
    assert.ok(has(text, 'uses: ./.github/workflows/testler.yml'), `${name}: kapı iş akışını çağırmıyor`);
    // Kapı kırmızıysa GitHub başarısız bir `needs` işinden sonraki işi çalıştırmaz → dağıtım HİÇ başlamaz.
    assert.ok(has(text, 'needs: [kontrol, testler]'), `${name}: deploy işi "needs: [kontrol, testler]" olmalı`);
    // `if:` içinde always()/success() hileleri kapıyı etkisiz kılar.
    assert.ok(!/if:.*always\(\)/.test(text.split('\n').filter((l) => l.includes('needs.kontrol.outputs.ready')).join('\n')),
      `${name}: deploy işinin if'inde always() olmamalı, yoksa kapı etkisiz kalır`);
    assert.ok(has(text, 'ref: ${{ inputs.ref || github.sha }}'), `${name}: kapı dağıtılan sürümün testlerini koşmalı`);
  }
});

test('her iki dağıtım iş akışı elle sürüm seçmeye (`ref`) izin verir', () => {
  for (const name of DEPLOY_WORKFLOWS) {
    const text = src(name);
    assert.ok(/workflow_dispatch:\s*\n\s*inputs:/.test(text), `${name}: workflow_dispatch girdisi yok`);
    assert.ok(/\n\s{6}ref:\n/.test(text), `${name}: \`ref\` girdisi yok (elle geri alma yolu)`);
    assert.ok(has(text, 'ref: ${{ inputs.ref || github.sha }}'), `${name}: checkout \`ref\` girdisini kullanmıyor`);
  }
});

test('iki dağıtım iş akışı AYNI eşzamanlılık grubunda ve yarım dağıtım kesilmiyor', () => {
  // İkisi de yemekgelsin.net'e dağıtıyor; üst üste çalışırlarsa iki ayrı veritabanında iki ayrı sipariş gerçeği
  // oluşur (denetim bulgu 17, split-brain).
  const groups = DEPLOY_WORKFLOWS.map((name) => src(name).match(/concurrency:\s*\n\s*group:\s*(\S+)/)?.[1]);
  assert.ok(groups[0], `${CF}: concurrency grubu yok`);
  assert.equal(groups[0], groups[1], 'iki dağıtım iş akışının eşzamanlılık grubu aynı olmalı');
  for (const name of DEPLOY_WORKFLOWS) {
    assert.ok(has(src(name), 'cancel-in-progress: false'), `${name}: yarım dağıtım iptal edilmemeli`);
  }
});

test('her iki dağıtım işi production ortamından geçer (zorunlu inceleyici buradan açılır)', () => {
  for (const name of DEPLOY_WORKFLOWS) {
    assert.ok(has(src(name), 'environment: production'), `${name}: deploy işi \`environment: production\` demiyor`);
  }
});

test('Cloudflare yolunda duman testi kırmızıysa otomatik geri alma var', () => {
  const text = src(CF);
  assert.ok(has(text, 'wrangler rollback'), 'geri alma adımı yok');
  // --message verildiğinde wrangler onay/mesaj için etkileşimli soru sormaz; CI'da şart.
  assert.ok(/wrangler rollback[^\n]*--message/.test(text), 'wrangler rollback --message ile çağrılmalı (etkileşimsiz)');
  // Yalnız dağıtım DENENDİYSE koşar; iş zaman aşımına düşse/kesilse de koşar (fail-open olmasın); duman testi
  // YEŞİL geçtikten sonra eklenen bir adım kırmızı yanarsa SAĞLAM dağıtımı geri almaz.
  assert.ok(
    has(
      text,
      "if: ${{ (failure() || cancelled()) && steps.dagit.outputs.attempted == 'true' && steps.duman.outcome != 'success' }}",
    ),
    'geri alma koşulu: (failure() || cancelled()) + attempted + duman testi yeşil DEĞİLSE',
  );
  assert.ok(/^\s+id: duman$/m.test(text), 'duman testi adımının `id: duman` kimliği olmalı (geri alma koşulu okur)');
  // Dağıtım denendi işareti, wrangler deploy'dan ÖNCE yazılmalı: wrangler Worker'ı imaj/rollout adımlarından önce
  // etkinleştirir, deploy hata verse bile yeni Worker canlı olabilir.
  const flag = text.indexOf('attempted=true');
  const deploy = text.indexOf('npx wrangler deploy');
  assert.ok(flag > 0 && deploy > 0 && flag < deploy, '`attempted=true` işareti wrangler deploy satırından önce olmalı');
  // Operatöre yarım geri alışın sınırı yazılmalı: container imajı ve veritabanı geri ALINMIYOR.
  assert.ok(has(text, 'Container imajı geri ALINMADI'), 'özet, container imajının geri alınmadığını söylemeli');
  assert.ok(has(text, 'Veritabanı geri alınmadı'), 'özet, veritabanının geri alınmadığını söylemeli');
  assert.ok(has(text, '$GITHUB_STEP_SUMMARY'), 'geri alma sonucu iş akışı özetine yazılmalı');
});

test('duman testleri kayıt formunu metne değil sabit alana bakarak tanır ve alan formda vardır', () => {
  const yml = read('.github/workflows/deploy-dev-cloudflare.yml');
  assert.match(yml, /grep -q 'name="website"' <<< "\$page" \|\| fail "\/panel\/kayit/);
  assert.match(read('.github/workflows/deploy-production.yml'), /panel\/kayit" \| grep 'name="website"' > \/dev\/null \|\| fail "\/panel\/kayit/);
  assert.match(read('apps/web/components/auth/signup-form.tsx'), /name="website"/);
  // Kapalı kayıt ekranında form çizilmez: alan sayfanın kendisinde durmamalı
  assert.doesNotMatch(read('apps/web/app/panel/kayit/page.tsx'), /name="website"/);
});

test('Cloudflare duman testi GERÇEKTEN dağıtılan sürümü arar (github.sha değil)', () => {
  // `ref` ile eski bir sürüme dönüldüğünde github.sha iş akışını tetikleyen commit'tir. APP_VERSION ve duman
  // testinin karşılaştırması bunu kullanırsa geri alma dağıtımı 20 dk boyunca hiç gelmeyecek bir sürümü bekler.
  const text = src(CF);
  assert.ok(has(text, 'APP_VERSION="$DEPLOY_SHA"'), 'APP_VERSION dağıtılan commit olmalı');
  assert.ok(has(text, 'DEPLOY_SHA=$sha'), 'dağıtılan commit `git rev-parse HEAD` ile belirlenmeli');
  assert.ok(!/"\$ver"\s*=\s*"\$GITHUB_SHA"/.test(text), 'duman testi sürüm karşılaştırması $GITHUB_SHA kullanmamalı');
  assert.ok(/"\$ver"\s*=\s*"\$DEPLOY_SHA"/.test(text), 'duman testi $DEPLOY_SHA ile karşılaştırmalı');
});

test('Cloudflare duman testi yeni sürümü 30 dk bekler (Worker cron\'unun sürüm eşitlemesi için yeterli pay)', () => {
  // 15.10.2026'dan beri yeni container'ı Cloudflare rollout'u değil Worker'ın 5 dakikalık cron'u açıyor
  // (deploy/cloudflare/src/surum-yenileme.ts): ilk tur yalnız gözler (imaj push penceresi), ikinci tur SIGTERM →
  // kapanış yedeği → çıkış → yeni container. 20 dk'lık pencere bir kaçan turla sağlam dağıtımı geri aldırabiliyordu.
  const text = src(CF);
  const m = text.match(/deadline=\$\(\(SECONDS \+ (\d+)\)\)/);
  assert.ok(m, 'duman testinin sürüm bekleme süresi (deadline) bulunamadı');
  assert.ok(Number(m[1]) >= 1800, `duman testi en az 30 dk beklemeli (şu an ${m[1]} sn)`);
  assert.ok(Number(m[1]) <= 2400, 'duman testi 40 dk\'dan fazla beklememeli (iş 60 dk zaman aşımına sığmalı)');
  assert.ok(has(text, 'Yeni sürüm 30 dk içinde devreye girmedi'), 'hata iletisi bekleme süresiyle tutarlı olmalı');
});

test('duman testi kırmızıysa GERİ ALMADAN ÖNCE container tanısı yazılır ve iş akışını bozamaz', () => {
  const text = src(CF);
  const tani = text.indexOf('- name: Duman testi kırmızı → container tanısı');
  const geri = text.indexOf("- name: Duman testi kırmızı → Worker'ı geri al");
  assert.ok(tani > 0, 'container tanısı adımı yok');
  assert.ok(geri > tani, 'tanı adımı geri alma adımından ÖNCE olmalı (geri alma Worker\'ı değiştirir)');
  const adim = text.slice(tani, geri);
  // Koşul geri alma adımıyla aynı: yalnız dağıtım denendiyse ve duman testi yeşil değilse
  assert.ok(
    has(adim, "if: ${{ (failure() || cancelled()) && steps.dagit.outputs.attempted == 'true' && steps.duman.outcome != 'success' }}"),
    'tanı adımının koşulu geri alma adımıyla aynı olmalı',
  );
  assert.ok(has(adim, 'continue-on-error: true'), 'tanı adımı iş akışının sonucunu değiştirmemeli');
  assert.ok(/timeout-minutes:\s*\d+/.test(adim), 'tanı adımı süreyle sınırlı olmalı');
  for (const komut of ['containers list', 'containers info', 'containers instances']) {
    assert.ok(has(adim, `npx wrangler ${komut}`), `tanı adımı \`wrangler ${komut}\` çıktısını yazmalı`);
  }
  // Her wrangler çağrısı süreyle sınırlı ve hatası yutulur
  for (const satir of adim.split('\n').filter((l) => l.includes('npx wrangler containers') && !l.includes('echo'))) {
    assert.match(satir, /timeout \d+ npx wrangler/, `süre sınırı yok → ${satir.trim()}`);
    assert.match(satir, /\|\| true/, `hata yutulmuyor → ${satir.trim()}`);
  }
  assert.ok(has(adim, '$GITHUB_STEP_SUMMARY'), 'tanı iş akışı özetine yazılmalı');
  // Yalnız wrangler'ın token'ı verilir; adım metni onu açmamalı, ortamı dökmemeli
  assert.deepEqual([...adim.matchAll(/\$\{\{ secrets\.(\w+)/g)].map((m) => m[1]), ['CLOUDFLARE_API_TOKEN'], 'tanı adımı yalnız CLOUDFLARE_API_TOKEN almalı');
  for (const yasak of ['$CLOUDFLARE_API_TOKEN', '${CLOUDFLARE_API_TOKEN', '$DEV_PASSWORD', '${DEV_PASSWORD', 'printenv', 'env |', 'set -x', 'export -p']) {
    assert.ok(!has(adim, yasak), `tanı adımı \`${yasak}\` içermemeli (gizli değer özete/günlüğe düşebilir)`);
  }
  // Süreler geri almayı geciktirmeyecek kadar kısa: her wrangler çağrısı ≤ 60 sn, adım ≤ 5 dk
  for (const m of adim.matchAll(/timeout (\d+) npx wrangler/g)) assert.ok(Number(m[1]) <= 60, `wrangler süre sınırı ${m[1]} sn > 60`);
  const dk = adim.match(/timeout-minutes:\s*(\d+)/);
  assert.ok(dk && Number(dk[1]) <= 5, 'tanı adımı en çok 5 dk sürmeli (geri almayı geciktirmesin)');
  // `containers info` ham uygulama nesnesini döker: yalnız beyaz liste yazılmalı (gizli alan sızmasın)
  assert.ok(/containers info[\s\S]*jq 'try \{id, name/.test(adim), '`containers info` çıktısı jq beyaz listesinden geçmeli');
});

test('E-posta alan adı adımı dağıtımı HİÇBİR koşulda düşürmez ve duman testinden sonra koşar', () => {
  const text = src(CF);
  const bas = text.indexOf('- name: E-posta gönderimi (Email Sending) alan adı durumu');
  const duman = text.indexOf('- name: Duman testi\n');
  const tani = text.indexOf('- name: Duman testi kırmızı → container tanısı');
  assert.ok(bas > 0, 'e-posta alan adı adımı yok');
  // Duman testinden SONRA: alan adı hazır değilken sürüm doğrulaması gecikmez, geri alma koşullarına karışmaz
  assert.ok(duman < bas && bas < tani, 'e-posta adımı duman testi ile tanı adımı arasında olmalı');
  const adim = text.slice(bas, text.indexOf('# Duman testi kırmızıysa GERİ ALMADAN ÖNCE', bas));
  assert.ok(has(adim, 'continue-on-error: true'), 'e-posta adımı iş akışının sonucunu değiştirmemeli');
  assert.ok(has(adim, "if: ${{ env.MODE == 'domain' }}"), 'gizli staging alan adına dokunmamalı');
  assert.ok(/timeout-minutes:\s*[1-5]\n/.test(adim), 'adım süreyle sınırlı olmalı');
  for (const satir of adim.split('\n').filter((l) => l.includes('npx wrangler'))) assert.match(satir, /timeout \d+ npx wrangler/, `süre sınırı yok → ${satir.trim()}`);
  assert.ok(!has(adim, 'exit 1') && !has(adim, '::error'), 'alan adı hazır değilken hata değil uyarı yazılmalı');
  assert.ok(has(adim, '::warning'), 'elle yapılacak adım uyarı olarak yazılmalı');
});

test('Cloudflare duman testi İMAJA gömülü commit\'i de arar (ortam etiketi tek başına eski kodu gizleyebilir)', () => {
  // APP_VERSION container'a başlarken Worker'dan gelir: imaj eski kalsa bile yeni SHA görünür. imageVersion
  // (Dockerfile ARG/ENV IMAGE_VERSION ← prepare-config image_vars) imajın kendisini kanıtlar.
  const text = src(CF);
  assert.ok(has(text, "jq -r '.imageVersion // empty'"), 'duman testi imageVersion alanını okumalı');
  assert.ok(/\[ "\$img" = "\$DEPLOY_SHA" \] \|\| fail/.test(text), 'duman testi imageVersion\'ı $DEPLOY_SHA ile karşılaştırıp düşmeli');
  assert.ok(has(text, '[ "$code" = "200" ] && [ "$ver" = "$DEPLOY_SHA" ] && [ "$img" = "$DEPLOY_SHA" ] && break'), 'bekleme döngüsü iki alan eşleşince bitmeli');
  // Döngü korumasının dağıtım kimliği (aynı commit'in yeniden dağıtımı yeni hak alır)
  assert.ok(has(text, 'DEPLOY_ID="$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT" node scripts/prepare-config.mjs'), 'prepare-config DEPLOY_ID almalı');
  // Staging'de sürüm eşitleme yok: hata iletisi bunu söylemeli (yanlış yere yönlendirmesin)
  assert.ok(has(text, "Gizli staging'de sürüm eşitleme YOK"), 'staging için ayrı hata iletisi olmalı');
});

test('Cloudflare duman testi rollout yarışını doğru değerlendirir: imaj yeni + ortam eşdeğer → geçer, imaj eskiyse asla', () => {
  // 13.12.2026: rollout container'ı yeni imajla ama eski Worker'ın ortamıyla başlattı; sürüm eşitleme ikinci kez yeniden
  // başlattı ve ardından ~22 dk kesinti yaşandı. Artık ortam APP_VERSION dışında aynıysa yeniden başlatılmaz ve Worker
  // sağlık yanıtına `x-yg-surum-esitleme: tamam;ortam_esdeger;<sha>` yazar (deploy/cloudflare/src/surum-yenileme.ts).
  const text = src(CF);
  assert.ok(has(text, "grep -i '^x-yg-surum-esitleme:'"), 'duman testi eşitleme başlığını okumalı');
  // Eşdeğer kabulü YALNIZ imaj hedefteyken: başlık tek başına yetmez
  assert.ok(
    has(text, '[ "$code" = "200" ] && [ "$img" = "$DEPLOY_SHA" ] && [ "$esit" = "tamam;ortam_esdeger;$DEPLOY_SHA" ] && break'),
    'eşdeğer kabulü imageVersion = DEPLOY_SHA koşuluna bağlı olmalı',
  );
  assert.ok(
    has(text, 'if [ "$ver" != "$DEPLOY_SHA" ] && [ "$img" = "$DEPLOY_SHA" ] && [ "$esit" = "tamam;ortam_esdeger;$DEPLOY_SHA" ]; then'),
    'döngü sonrası kabul de imaja bağlı olmalı',
  );
  // İmaj denetimi kabul dalından SONRA da koşulsuz durur
  const kabul = text.indexOf('ortam_esdeger;$DEPLOY_SHA" ]; then');
  const imaj = text.search(/\[ "\$img" = "\$DEPLOY_SHA" \] \|\| fail/);
  assert.ok(kabul > 0 && imaj > kabul, 'imageVersion kapısı her yolda çalışmalı');
  // Staging'de (cron yok → başlık yok) yarış KABUL EDİLMEZ ama doğru teşhisle düşer: "container uyanıktı" değil
  // "yeni imaj eski ortamla açıldı"
  const yaris = text.indexOf('if [ "$MODE" = "staging" ] && [ "$img" = "$DEPLOY_SHA" ]; then');
  const genel = text.indexOf("Gizli staging'de sürüm eşitleme YOK (cron yok): container dağıtım anında uyanıktı");
  assert.ok(yaris > kabul && genel > yaris, 'staging yarış teşhisi genel staging iletisinden önce');
  assert.ok(has(text, 'rollout container\'ı yeni imajla, eski Worker sürümünün ortamıyla başlattı (rollout yarışı'), 'staging yarış iletisi');
});

test('`ref` sürüm eşitlemeyi içermeyen eski bir commit\'se dağıtım BAŞLAMADAN durur (tam geri alış sessizce başarısız olmasın)', () => {
  const text = src(CF);
  const kontrol = text.indexOf('- name: Seçilen sürüm sürüm eşitlemeyi içeriyor mu');
  const dagit = text.indexOf('- name: Dağıt (Worker + container imajı');
  const yapilandirma = text.indexOf('- name: Yapılandırma ve gizli değerler');
  assert.ok(kontrol > 0, 'ref ön kontrolü yok');
  assert.ok(kontrol < yapilandirma && kontrol < dagit, 'ön kontrol secret yüklemesinden ve dağıtımdan ÖNCE olmalı');
  const adim = text.slice(kontrol, text.indexOf('- uses:', kontrol));
  assert.ok(has(adim, '[ -f src/surum-yenileme.ts ]'), 'sürüm eşitleme dosyası denetlenmeli');
  assert.ok(has(adim, "grep -q '^ARG IMAGE_VERSION=' Dockerfile"), 'imaj kanıtı denetlenmeli');
  assert.ok(has(adim, 'exit 1'), 'eksikse iş akışı durmalı');
  assert.ok(has(adim, 'git revert'), 'operatöre doğru yol söylenmeli');
  // Geri alma özeti de artık rollout değil sürüm eşitleme der
  assert.ok(!has(text, 'imaj yeniden derlenip rollout edilir'), 'özet eski rollout sözünü vermemeli');
});

test('`ref` girdisi hiçbir kabuk komutuna gömülmüyor (betik enjeksiyonu)', () => {
  // `workflow_dispatch` girdisi serbest metindir. `run:` içine `${{ inputs.ref }}` yazmak, iş akışını çalıştırabilen
  // birine runner üzerinde komut çalıştırma imkânı verir — ve bu runner'da CLOUDFLARE_API_TOKEN ile SSH parolası var.
  // İzinli tek kullanım: `with: ref:` (actions/checkout ve kapı çağrısı), yani `uses:` adımlarının parametresi.
  for (const [name, text] of files) {
    const uses = text.split('\n').filter((l) => l.includes('${{ inputs.ref'));
    assert.ok(uses.length > 0, `${name}: \`ref\` girdisi hiç kullanılmıyor`);
    for (const line of uses) {
      assert.match(line, /^\s*ref:\s*\$\{\{/, `${name}: \`inputs.ref\` yalnız "ref:" parametresinde kullanılabilir → ${line.trim()}`);
    }
  }
});

test('dağıtım iş akışlarında gizli değer ya da kişisel veri sabitlenmemiş', () => {
  // CLAUDE.md kural 7 ve görev kısıtı: sırlar, gerçek telefon/adres koda yazılmaz.
  for (const [name, text] of files) {
    // Yorum satırlarındaki örnek numara (ör. "905321234567") kasıtlı belgedir; secret ATAMASI olmamalı.
    const assignments = text
      .split('\n')
      .filter((l) => /^\s*(WA_PHONE|VPS_PASSWORD|DEV_PASSWORD|ADMIN_PASSWORD|CLOUDFLARE_API_TOKEN|TWILIO_AUTH_TOKEN|D360_API_KEY|NETGSM_API_KEY|NETGSM_HEADER|META_WA_TOKEN|META_APP_SECRET|SSHPASS):/.test(l))
      .filter((l) => !/\$\{\{\s*secrets\./.test(l))
      // Bir adımda iş düzeyindeki secret'ı BOŞALTMAK (`DEV_PASSWORD: ''`) değer sabitlemek değildir (tanı adımı)
      .filter((l) => !/:\s*''\s*$/.test(l));
    assert.deepEqual(assignments, [], `${name}: gizli değer secret dışından geliyor → ${assignments.join(' | ')}`);
  }
});

// --- Netgsm secret'ları Cloudflare panelinden girilir: iş akışı onları SİLEMEZ (docs/18 §2; 23.12.2026) ---------------

/** Bir adımın metni (sonraki adıma kadar). */
function step(text, name) {
  const start = text.indexOf(`- name: ${name}`);
  assert.ok(start > 0, `"${name}" adımı bulunamadı`);
  const rest = text.slice(start);
  const end = rest.slice(1).search(/\n {6}(- |#)/);
  return end < 0 ? rest : rest.slice(0, end + 1);
}
/** Adımın `run: |` betiği (girintisiz). */
function runScript(stepText) {
  const at = stepText.indexOf('        run: |\n');
  assert.ok(at > 0, 'adımda run bloğu yok');
  return stepText.slice(at + '        run: |\n'.length).replace(/^ {10}/gm, '');
}

test('Netgsm secret\'ı silen hiçbir satır yok; silme döngüsü yalnız WhatsApp adlarıdır', () => {
  for (const [name, text] of [[CF, src(CF)], [VPS, src(VPS)]]) {
    const code = text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
    const steps = code.split(/\n {6}- /).filter((x) => /secret (delete|bulk)|\/secrets\/|--keep-vars=false/.test(x));
    if (name === VPS) assert.equal(steps.length, 0);
    else {
      assert.equal(steps.length, 1, 'secret silen tek adım olmalı');
      const loops = [...steps[0].matchAll(/for name in ([^;]*); do/g)].map((m) => m[1].trim());
      assert.deepEqual(loops, ['D360_API_KEY TWILIO_ACCOUNT_SID TWILIO_AUTH_TOKEN META_WA_TOKEN META_WA_PHONE_NUMBER_ID META_WA_WABA_ID META_APP_SECRET WA_PHONE']);
      assert.equal([...steps[0].matchAll(/secret delete/g)].length, 1);
      // NETGSM adı yalnız `env:` atamasında geçer, betikte hiç geçmez
      assert.doesNotMatch(steps[0].slice(steps[0].indexOf('run: |')), /NETGSM/i);
    }
  }
  assert.doesNotMatch(src(CF), /SMS KAPALI/);
});

test('davranış: gizli değer adımı gerçekten koşturulunca paneldeki Netgsm secret\'larına dokunmaz (canlı + staging)', { skip: spawnSync('jq', ['--version']).status !== 0 && 'jq yok' }, () => {
  const script = runScript(step(src(CF), 'Yapılandırma ve gizli değerler'));
  const cwd = fileURLToPath(new URL('deploy/cloudflare/', ROOT));
  const config = join(cwd, 'wrangler.generated.jsonc');
  const before = existsSync(config) ? readFileSync(config, 'utf8') : null;
  const run = (mode, extra = {}) => {
    const dir = mkdtempSync(join(tmpdir(), 'gizli-degerler-'));
    const calls = join(dir, 'npx.log');
    // Sahte npx: çağrıları yazar, `secret list` için panelden girilmiş secret'ları döndürür. Sahte node: yalnız
    // prepare-config'i atlar (depoya dosya yazmasın), secrets.mjs gerçektir.
    writeFileSync(join(dir, 'npx'), `#!/bin/bash\necho "$*" >> "${calls}"\nif [ "$2 $3" = "secret list" ]; then echo '[{"name":"NETGSM_API_KEY"},{"name":"NETGSM_HEADER"},{"name":"WA_PHONE"}]'; fi\n`);
    writeFileSync(join(dir, 'node'), `#!/bin/bash\nif [ "$1" = "scripts/prepare-config.mjs" ]; then exit 0; fi\nexec "${process.execPath}" "$@"\n`);
    for (const f of ['npx', 'node']) chmodSync(join(dir, f), 0o755);
    const r = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', script], {
      cwd,
      encoding: 'utf8',
      env: { PATH: `${dir}${delimiter}${process.env.PATH}`, RUNNER_TEMP: dir, MODE: mode, DEV_PASSWORD: 'parola-12345', SITE_URL: 'https://yemekgelsin.net', DEPLOY_SHA: 'a', GITHUB_RUN_ID: '1', GITHUB_RUN_ATTEMPT: '1', ...extra },
    });
    assert.equal(r.status, 0, r.stderr);
    return { log: readFileSync(calls, 'utf8'), secrets: JSON.parse(readFileSync(join(dir, 'secrets.json'), 'utf8')) };
  };
  for (const mode of ['domain', 'staging']) {
    const { log, secrets } = run(mode);
    assert.match(log, /secret delete WA_PHONE/, 'denetim gerçekten silme döngüsünü koşmalı');
    assert.doesNotMatch(log, /NETGSM/);
    assert.equal(Object.keys(secrets).some((k) => k.startsWith('NETGSM')), false);
  }
  const github = run('domain', { NETGSM_HEADER: 'YEMEKGELSIN' });
  assert.equal(github.secrets.NETGSM_HEADER, 'YEMEKGELSIN');
  assert.doesNotMatch(github.log, /NETGSM/);
  assert.equal(existsSync(config) ? readFileSync(config, 'utf8') : null, before);
});

test('SMS özeti yalnız adları okur ve dağıtımın sonucunu değiştiremez', () => {
  const text = src(CF);
  const adim = step(text, "SMS secret'ları (Cloudflare; yalnız adlar)");
  assert.ok(text.indexOf("- name: SMS secret'ları") > text.indexOf('id: duman'), 'duman testinden sonra koşmalı (kırmızısı geri alma tetiklemesin)');
  assert.match(adim, /continue-on-error: true/);
  assert.match(adim, /if: \$\{\{ steps\.duman\.outcome == 'success' \}\}/);
  assert.match(adim, /wrangler secret list/);
  assert.doesNotMatch(runScript(adim), /secret (put|delete|bulk)|\$NETGSM/);
});

// --- Geri alma ve secret'lar (23.12.2026) ----------------------------------------------------------------------------
// Panelden secret girmek de bir Worker dağıtımıdır ve secret'lar sürümün parçasıdır. Kimliksiz `wrangler rollback` son
// dağıtımdan öncekine döner: sürüm yükleyemeden düşen bir yayın, panelden girilmiş secret'ları geri alırdı.

const jqYok = spawnSync('jq', ['--version']).status !== 0 && 'jq yok';

/** Adımın betiğini sahte `npx` ile koşar; `npx` gövdesi bash, çağrılar `npx.log`a yazılır. */
function kos(adimAdi, npx, env = {}, dosyalar = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'is-akisi-'));
  writeFileSync(join(dir, 'npx'), `#!/bin/bash\necho "$*" >> "${dir}/npx.log"\n${npx}\n`);
  writeFileSync(join(dir, 'node'), `#!/bin/bash\nif [ "$1" = "scripts/prepare-config.mjs" ]; then exit 0; fi\nexec "${process.execPath}" "$@"\n`);
  for (const f of ['npx', 'node']) chmodSync(join(dir, f), 0o755);
  for (const [ad, icerik] of Object.entries({ 'npx.log': '', ozet: '', cikti: '', ...dosyalar })) writeFileSync(join(dir, ad), icerik);
  const r = spawnSync('bash', ['-e', '-c', runScript(step(src(CF), adimAdi))], {
    cwd: fileURLToPath(new URL('deploy/cloudflare/', ROOT)),
    encoding: 'utf8',
    env: { PATH: `${dir}${delimiter}${process.env.PATH}`, RUNNER_TEMP: dir, GITHUB_OUTPUT: join(dir, 'cikti'), GITHUB_STEP_SUMMARY: join(dir, 'ozet'), GITHUB_RUN_ID: '1', GITHUB_RUN_ATTEMPT: '1', DEPLOY_SHA: 'abc', MODE: 'domain', SITE_URL: 'https://yemekgelsin.net', ZONE: 'yemekgelsin.net', DEV_PASSWORD: 'parola-12345', LISTE_BEKLEME_SN: '0', ...env },
  });
  const oku = (ad) => (existsSync(join(dir, ad)) ? readFileSync(join(dir, ad), 'utf8') : null);
  return { status: r.status, cikis: r.stdout + r.stderr, log: oku('npx.log'), ozet: oku('ozet'), cikti: oku('cikti'), oku };
}
const DURUM = (id) => `if [ "$2 $3" = "deployments status" ]; then echo '{"versions":[{"version_id":"${id}","percentage":100}]}'; exit 0; fi`;

test('davranış: secret listesi okunamazsa dağıtım durur, ENCRYPTION_KEY yeniden üretilmez', { skip: jqYok }, () => {
  const ariza = kos('Yapılandırma ve gizli değerler', 'echo "A request to the Cloudflare API failed [code: 10013]" >&2; exit 1');
  assert.equal(ariza.status, 1);
  assert.match(ariza.cikis, /::error::Worker'daki secret listesi okunamadı/);
  assert.equal(ariza.oku('secrets.json'), null);
  assert.doesNotMatch(ariza.log, /secret delete/);
  // Biçimsiz çıktı da boş liste sayılmaz
  assert.equal(kos('Yapılandırma ve gizli değerler', 'echo "<html>"').status, 1);
  // Worker hiç yok (ilk dağıtım): wrangler 4.140 metni
  const ilk = kos('Yapılandırma ve gizli değerler', `echo '✘ [ERROR] Worker "siparisinonunde-dev" not found.' >&2; exit 1`);
  assert.equal(ilk.status, 0, ilk.cikis);
  assert.ok(JSON.parse(ilk.oku('secrets.json')).ENCRYPTION_KEY);
});

test('davranış: deploy adımı önceki sürümü kaydeder ve düz metin girilmiş anahtarı günlüğe yazmaz', { skip: jqYok }, () => {
  const r = kos('Dağıt (Worker + container imajı; canlı ortamda özel alan adı)', `${DURUM('v-panel')}\necho '  -    NETGSM_API_KEY: "0b0b0b0b-gizli"'\necho '  -    NETGSM_HEADER: "BASLIK-X"'\necho '  +    A: "1"'\necho '[ERROR] imaj derlenemedi'; exit 7`);
  assert.equal(r.status, 7, 'wrangler deploy çıkış kodu korunmalı');
  assert.match(r.cikti, /^onceki=v-panel$/m);
  assert.doesNotMatch(r.cikis + r.oku('deploy.log'), /gizli|BASLIK-X/);
  assert.match(r.oku('deploy.log'), /NETGSM_API_KEY: "\*\*\*"[\s\S]*A: "1"[\s\S]*imaj derlenemedi/);
  // Önceki sürüm okunamazsa dağıtım yine sürer
  const okunamadi = kos('Dağıt (Worker + container imajı; canlı ortamda özel alan adı)', 'if [ "$2" = "deployments" ]; then exit 1; fi');
  assert.equal(okunamadi.status, 0, okunamadi.cikis);
  assert.match(okunamadi.cikti, /^onceki=$/m);
});

test('davranış: geri alma, panelden girilmiş secret\'ı taşıyan önceki sürüme döner; sürüm değişmediyse hiçbir şey yapmaz', { skip: jqYok }, () => {
  const ad = "Duman testi kırmızı → Worker'ı geri al (wrangler rollback)";
  const liste = `if [ "$2 $3" = "secret list" ]; then echo '[{"name":"ENCRYPTION_KEY"},{"name":"NETGSM_API_KEY"},{"name":"NETGSM_HEADER"}]'; exit 0; fi`;
  const tam = { 'existing.json': '[{"name":"ENCRYPTION_KEY"},{"name":"NETGSM_API_KEY"},{"name":"NETGSM_HEADER"}]' };

  const ayni = kos(ad, `${DURUM('v-panel')}\n${liste}`, { ONCEKI: 'v-panel' }, tam);
  assert.equal(ayni.status, 0, ayni.cikis);
  assert.doesNotMatch(ayni.log, /rollback/);
  assert.match(ayni.ozet, /hiç değişmemişti/);

  const yeni = kos(ad, `${DURUM('v-bozuk')}\n${liste}`, { ONCEKI: 'v-panel' }, tam);
  assert.match(yeni.log, /wrangler rollback v-panel -c /);
  assert.match(yeni.ozet, /\*\*başarılı\*\*/);
  assert.doesNotMatch(yeni.ozet, /SMS:/);

  // Dağıtım sürerken girilen secret önceki sürümde yoktur: özet yeniden girilmesini ister (yalnız ad)
  const arada = kos(ad, `${DURUM('v-bozuk')}\n${liste}`, { ONCEKI: 'v-panel' }, { 'existing.json': '[{"name":"ENCRYPTION_KEY"},{"name":"NETGSM_API_KEY"}]' });
  assert.match(arada.ozet, /\*\*SMS:\*\* NETGSM_HEADER bu dağıtım başladıktan sonra/);

  // Kimlik okunamadıysa wrangler'ın varsayılanı + uyarı; geri alma hatası iş akışını bozmaz
  const bilinmiyor = kos(ad, 'if [ "$2" = "rollback" ]; then exit 3; fi; exit 1', { ONCEKI: '' });
  assert.equal(bilinmiyor.status, 0, bilinmiyor.cikis);
  assert.match(bilinmiyor.log, /wrangler rollback -c /);
  assert.match(bilinmiyor.ozet, /BAŞARISIZ/);
  assert.match(bilinmiyor.ozet, /önceki sürüm okunamadığı/);
});
