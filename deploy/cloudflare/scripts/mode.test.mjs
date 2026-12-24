// src/mode.ts: kipe göre container ve Worker ayarları (00 §12a madde 10; 15 §13). Çalıştır: npm test.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { containerEnv, modeSettings, netgsmProblems } from '../src/mode.ts';
import { stripJsonc } from './jsonc.mjs';
import { secretNames, smsSummary } from './sms-durumu.mjs';

test('canlı ortam (alan adı kipi): üretim kipi, 2FA zorunlu, geliştirici araçları kapalı ve Worker\'da 404, lead formu açık, dizinlenir, 5651 erişim kaydı açık', () => {
  assert.deepEqual(modeSettings('domain'), {
    deployEnv: 'production',
    devTools: '0',
    adminTotpRequired: 'true',
    publicLeads: '1',
    noindex: false,
    blockDevTools: true,
    erisimKaydi: true,
    emailProvider: 'cloudflare',
  });
});

test('gizli staging: dev kipi (simülatör), 2FA isteğe bağlı, noindex, geliştirici araçları parolanın arkasında, erişim kaydı KAPALI', () => {
  assert.deepEqual(modeSettings('staging'), {
    deployEnv: 'dev',
    devTools: '1',
    adminTotpRequired: 'false',
    publicLeads: '1',
    noindex: true,
    blockDevTools: false,
    erisimKaydi: false,
    emailProvider: 'mock',
  });
});

const INPUTS = {
  APP_BASE_URL: 'https://yemekgelsin.net',
  APP_VERSION: 'abc123',
  DATA_EPOCH: '3',
  SEED_MODE: 'admin',
  DEV_PASSWORD: 'yonetici-parolasi-123',
  SESSION_SECRET: 's'.repeat(64),
  TRACKING_SECRET: 't'.repeat(43),
  ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
  WA_VERIFY_TOKEN: 'a'.repeat(32),
  PLATFORM_WA_WEBHOOK_TOKEN: 'b'.repeat(48),
  VAPID_PUBLIC_KEY: 'p'.repeat(87),
  VAPID_PRIVATE_KEY: 'q'.repeat(43),
};

test('containerEnv canlı ortam: DEPLOY_ENV=production, DEV_TOOLS=0, 2FA zorunlu, lead formu açık, seed admin', () => {
  const env = containerEnv('domain', INPUTS, { PLATFORM_WA_PROVIDER: 'mock' });
  assert.equal(env.NODE_ENV, 'production');
  assert.equal(env.DEPLOY_ENV, 'production');
  assert.equal(env.DEV_TOOLS, '0');
  assert.equal(env.ADMIN_TOTP_REQUIRED, 'true');
  assert.equal(env.PUBLIC_LEADS_ENABLED, '1');
  assert.equal(env.SEED_MODE, 'admin');
  assert.equal(env.SEED_PASSWORD, INPUTS.DEV_PASSWORD);
  assert.equal(env.DATA_EPOCH, '3');
  assert.equal(env.APP_VERSION, 'abc123');
  assert.equal(env.PLATFORM_WA_PROVIDER, 'mock');
  // Mock'ta gösterim numarası verilmez (canlı vitrinde sahte numara görünmesin)
  assert.equal('PLATFORM_WA_DISPLAY_PHONE' in env, false);
  // WhatsApp ortamı geliştirici araçlarını açamaz
  assert.equal(containerEnv('domain', INPUTS, { PLATFORM_WA_PROVIDER: 'mock', DEV_TOOLS: '1' }).DEV_TOOLS, '0');
  // SEED_MODE tanımsız/geçersizse kipin varsayılanı
  assert.equal(containerEnv('domain', { ...INPUTS, SEED_MODE: undefined }, {}).SEED_MODE, 'admin');
  assert.equal(containerEnv('staging', { ...INPUTS, SEED_MODE: 'x' }, {}).SEED_MODE, 'demo');
});

test('containerEnv İMAJ kanıtını (IMAGE_VERSION) ve dağıtım kimliğini (DEPLOY_ID) container ortamına YAZMAZ', () => {
  // IMAGE_VERSION imaja gömülüdür (Dockerfile ARG/ENV): ortamdan yazılsaydı imaj eski kalsa bile yeni SHA görünürdü ve
  // sürüm eşitleme + duman testi eski kodu yeni sanardı. DEPLOY_ID yalnız Worker'ın döngü korumasının anahtarıdır.
  for (const mode of ['domain', 'staging']) {
    const env = containerEnv(mode, { ...INPUTS, IMAGE_VERSION: 'b'.repeat(40), DEPLOY_ID: '123-1' }, { PLATFORM_WA_PROVIDER: 'mock' });
    assert.equal('IMAGE_VERSION' in env, false, `${mode}: IMAGE_VERSION ortama yazılmamalı`);
    assert.equal('DEPLOY_ID' in env, false, `${mode}: DEPLOY_ID ortama yazılmamalı`);
  }
  // İmajın kendisi taşır: çalışma imajında ARG + ENV, wrangler image_vars'ı prepare-config yazar
  const dockerfile = readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8');
  const runner = dockerfile.slice(dockerfile.lastIndexOf('FROM '));
  assert.match(runner, /^ARG IMAGE_VERSION=$/m, 'çalışma imajında ARG IMAGE_VERSION olmalı');
  assert.match(runner, /^ENV IMAGE_VERSION=\$\{IMAGE_VERSION\}$/m, 'çalışma imajında ENV IMAGE_VERSION olmalı');
  const prepare = readFileSync(new URL('./prepare-config.mjs', import.meta.url), 'utf8');
  assert.match(prepare, /image_vars = \{ \.\.\.\(c\.image_vars \?\? \{\}\), IMAGE_VERSION: appVersion \}/, 'prepare-config IMAGE_VERSION\'ı image_vars\'a APP_VERSION ile aynı değerle yazmalı');
  assert.match(prepare, /DEPLOY_ID: \(process\.env\.DEPLOY_ID \?\? ''\)\.trim\(\)/, 'prepare-config DEPLOY_ID\'yi Worker vars\'ına yazmalı');
});

test('containerEnv gizli staging: DEPLOY_ENV=dev, simülatör açık, 2FA isteğe bağlı', () => {
  const env = containerEnv('staging', { ...INPUTS, SEED_MODE: 'demo' }, { PLATFORM_WA_PROVIDER: 'mock' });
  assert.equal(env.DEPLOY_ENV, 'dev');
  assert.equal(env.DEV_TOOLS, '1');
  assert.equal(env.ADMIN_TOTP_REQUIRED, 'false');
  assert.equal(env.SEED_MODE, 'demo');
});

test('containerEnv e-posta: canlıda Worker\'ın iç ucu, staging\'de hiçbiri; vars\'tan EZİLEMEZ, gönderen adresi container\'a verilmez', () => {
  const elle = { ...INPUTS, EMAIL_PROVIDER: 'mock', EMAIL_FROM_ADDRESS: 'bilgi@yemekgelsin.net', EMAIL_REPLY_TO: 'destek@yemekgelsin.net' };
  const canli = containerEnv('domain', elle, { PLATFORM_WA_PROVIDER: 'mock' });
  assert.equal(canli.EMAIL_GATEWAY_URL, 'http://eposta.internal');
  assert.equal('EMAIL_GATEWAY_URL' in containerEnv('staging', { ...INPUTS, EMAIL_GATEWAY_URL: 'http://eposta.internal' }, {}), false);
  // EMAIL_PROVIDER yazılırsa rollout yarışında (yeni ortam + eski imaj) eski API açılmaz: site iner
  for (const ad of ['EMAIL_PROVIDER', 'EMAIL_FROM_ADDRESS', 'EMAIL_FROM_NAME', 'EMAIL_REPLY_TO', 'EMAIL_FROM', 'RESEND_API_KEY']) {
    assert.equal(ad in canli, false, `${ad} container'a geçmemeli`);
  }
});

test('Worker ortamı containerEnv ile kurar; eski sabit değerler (DEPLOY_ENV dev, 2FA kapalı) kalmadı', () => {
  const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  assert.match(src, /this\.envVars = containerEnv\(mode,/);
  assert.doesNotMatch(src, /ADMIN_TOTP_REQUIRED: 'false'/);
  assert.doesNotMatch(src, /env\.DEPLOY_ENV/);
});

test('entrypoint.sh: yedek 30 saniyede bir (değişiklik varsa), kapanışta her durumda', () => {
  const sh = readFileSync(new URL('../entrypoint.sh', import.meta.url), 'utf8');
  assert.match(sh, /BACKUP_INTERVAL_SEC="\$\{BACKUP_INTERVAL_SEC:-30\}"/);
  assert.match(sh, /backup_now force \|\| true\n  pg_ctl/);
  assert.match(sh, /relname <> 'jobs'/);
});

// Yedek zinciri (docs/denetim-2026-10-04-uretim-hazirlik.md FAZ 1.1 + 1.2; docs/15 §13). Kabuk betiği burada
// metin olarak sınanır: container'ı ve R2'yi ayağa kaldırmadan bozulmaması gereken sözleşmeleri çiviler.
test('entrypoint.sh yedek zinciri: her döküm kendi geçici dosyasına, yüklemeden ÖNCE doğrulama, tek yazıcı kilidi', () => {
  const sh = readFileSync(new URL('../entrypoint.sh', import.meta.url), 'utf8');
  // Sabit /tmp/yedek.dump kalmadı: kapanış yedeği ile döngü yedeği aynı dosyaya yazamaz
  assert.doesNotMatch(sh, /dump=\/tmp\/yedek\.dump/);
  assert.match(sh, /dump=\$\(mktemp \/tmp\/yedek-db\.XXXXXX\)/);
  assert.match(sh, /tarball=\$\(mktemp \/tmp\/yedek-uploads\.XXXXXX\)/);
  // Doğrulama upload_backup'tan ÖNCE gelir: döküm okunamıyorsa R2'ye hiç yazılmaz (iyi kopya korunur)
  assert.match(sh, /elif ! pg_restore --list "\$dump" >\/dev\/null 2>&1; then/);
  assert.match(sh, /elif ! tar -tzf "\$tarball" >\/dev\/null 2>&1; then/);
  const dbBlock = sh.slice(sh.indexOf('dump=$(mktemp'), sh.indexOf('rm -f "$dump"'));
  assert.ok(dbBlock.indexOf('pg_restore --list') < dbBlock.indexOf('upload_backup db'));
  // Tek yazıcı: kilit + kapanışta döngüyü önce durdurup bitmesini bekleme
  assert.match(sh, /backup_lock\(\) \{/);
  assert.match(sh, /flock -w "\$BACKUP_LOCK_WAIT_SEC" 9/);
  assert.match(sh, /: >"\$BACKUP_STOP_FILE"/);
  assert.match(sh, /\[ "\$waited" -lt "\$BACKUP_QUIESCE_SEC" \]/);
  // Açılışta önceki turdan kalan geçici döküm ve kilit süpürülür; durum dosyasının KENDİSİ korunur
  assert.match(sh, /rm -rf "\$BACKUP_LOCK_FILE\.d" && rm -f \/tmp\/yedek-db\.\* \/tmp\/yedek-uploads\.\* \/tmp\/geri-db\.\* \/tmp\/geri-uploads\.\* "\$BACKUP_STATE_FILE"\.\*/);
  assert.doesNotMatch(sh, /rm -f "\$BACKUP_STATE_FILE"$/m);
  // Kapanış yedeği hâlâ her durumda alınır ve hemen ardından PostgreSQL kapanır
  assert.match(sh, /backup_now force \|\| true\n  pg_ctl/);
});

test('entrypoint.sh yedek hatası sessiz kalmaz: [ERROR] satırı + /tmp/yedek-durum.json durum dosyası', () => {
  const sh = readFileSync(new URL('../entrypoint.sh', import.meta.url), 'utf8');
  assert.match(sh, /log_error\(\) \{ echo "\[ERROR\] \[baslat\]/);
  assert.match(sh, /BACKUP_STATE_FILE="\$\{BACKUP_STATE_FILE:-\/tmp\/yedek-durum\.json\}"/);
  // Sağlık ucunun okuduğu alanlar ve sıra (backup_state_prev aynı sırayı geri okur)
  assert.match(sh, /"lastSuccessUnix":%s,"lastAttemptUnix":%s,"consecutiveFailures":%s,"lastResult":"%s"/);
  assert.match(sh, /mv -f "\$tmp" "\$BACKUP_STATE_FILE"/);
  // Her hata yolu hem loglanır hem durum dosyasına işlenir
  for (const re of [/backup_state_write hata yedek-hatasi/, /backup_state_write atlandi kilit-alinamadi/,
    /backup_state_write ok yuklendi/, /backup_state_write ok degismedi/]) assert.match(sh, re);
  assert.equal(sh.includes('log "veritabanı yedeği yazılamadı"'), false);
  assert.equal(sh.includes('log "pg_dump başarısız"'), false);
});

test('entrypoint.sh taze açılış kapısı: boş veritabanı R2\'deki iyi yedeği ezemez', () => {
  const sh = readFileSync(new URL('../entrypoint.sh', import.meta.url), 'utf8');
  // fresh=1 dalında zorlamalı ilk yedek YOK (eskiden boş + seed'lenmiş veritabanını hemen R2'ye yazıyordu)
  assert.doesNotMatch(sh, /if \[ "\$fresh" = 1 \]; then\n {2}backup_now force/);
  // Yazma izni bayrağı: taze açılışta kapanır, gerçek veri gelince backup_run açar
  assert.match(sh, /^BACKUP_ARMED=1$/m);
  assert.match(sh, /if \[ "\$fresh" = 1 \]; then\n {2}BACKUP_ARMED=0\n/);
  assert.match(sh, /if \[ "\$BACKUP_ARMED" = 0 \]; then/);
  // Gerçek veri ölçüsü: seed'in kurduğu yönetici ve bayraklar sayılmaz
  assert.match(sh, /real_data_rows\(\) \{/);
  for (const t of ['public.tenants', 'public.orders', 'public.leads', 'totp_enabled_at is not null']) {
    assert.ok(sh.includes(t), `real_data_rows içinde eksik: ${t}`);
  }
  // Veritabanı doluysa üzerine geri yükleme/seed gitmez; sorgu okunamazsa "veri var" sayılır (fail-closed)
  assert.match(sh, /gerçek veri var \(\$rows satır\): yedekten geri yükleme atlandı/);
  assert.match(sh, /'veri var' sayılıyor: geri yükleme atlandı/);
});

test('entrypoint.sh geri yükleme ve migration hatası açılışı DURDURUR (yarım veriyle açılmaz)', () => {
  const sh = readFileSync(new URL('../entrypoint.sh', import.meta.url), 'utf8');
  // İnen döküm geri yüklemeden önce doğrulanır, geri yükleme sessizce atlamaz
  assert.match(sh, /pg_restore --no-owner --no-privileges --exit-on-error -d "\$DB_NAME" "\$dump"/);
  // Yarım veritabanı bırakılmaz: düşür + PostgreSQL'i kapat + sıfır dışı çık
  assert.match(sh, /restore_abort\(\) \{\n {2}dropdb --if-exists "\$DB_NAME"/);
  assert.equal((sh.match(/restore_abort$/gm) || []).length, 3);
  // Göç hatası ölümcül (set -e'ye bırakılmadı, açıkça loglanıp çıkılıyor)
  assert.match(sh, /if ! node --import tsx "\$APP_DIR\/packages\/db\/src\/migrate\.ts"; then/);
  assert.match(sh, /log_error "migration başarısız: container açılmıyor/);
  // Görsellerin geri yüklenememesi artık sessiz değil (ama ölümcül de değil)
  assert.match(sh, /log_error "görsel yedeği açılamadı/);
});

// --- Beyaz liste kapısı (denetim 2026-10-04 sonrası; 15 §13) -----------------------------------------
// containerEnv KAPALI bir beyaz listedir: orada yazmayan hiçbir Worker vars/secret'ı container'a geçmez.
// Faz 0–4'te eklenen künye, canary ve WhatsApp kotası değişkenleri listeye yazılmadığı için canlıda hiç
// devreye girmemişti — künye eksik kalınca sipariş ucu kalıcı 503 döndüğü, duman testi de sipariş ucunu
// denemediği için dağıtım YEŞİL yanarken vitrin sipariş almıyordu. Aşağıdaki vakalar aynı sapmayı bir daha
// sessiz bırakmaz: apps/api'nin OKUDUĞU her ortam değişkeni ya containerEnv çıktısında olmalı ya da
// GEREKÇESİYLE kapsam dışı listesinde bulunmalıdır. Yeni bir değişken eklerken bu test kırmızı yanar.

const ROOT = new URL('../../../', import.meta.url);

/** apps/api/src altındaki tüm .ts dosyalarının içeriği (tek dizge; adayları adıyla arar). */
function apiSourceText() {
  const dir = new URL('apps/api/src/', ROOT);
  const names = readdirSync(dir, { recursive: true, encoding: 'utf8' });
  return names
    .filter((n) => n.endsWith('.ts'))
    .map((n) => readFileSync(new URL(n, dir), 'utf8'))
    .join('\n');
}

/** configSchema'nın (apps/api/src/config.ts) üst düzey anahtarları. */
function configSchemaKeys() {
  const src = readFileSync(new URL('apps/api/src/config.ts', ROOT), 'utf8');
  const start = src.indexOf('export const configSchema = z.object({');
  assert.ok(start > 0, 'apps/api/src/config.ts içinde configSchema bulunamadı (ad değişti mi?)');
  const block = src.slice(start, src.indexOf('\n});', start));
  const keys = [...block.matchAll(/^ {2}([A-Z][A-Z0-9_]*):/gm)].map((m) => m[1]);
  assert.ok(keys.length > 20, `configSchema anahtarları okunamadı (${keys.length} bulundu)`);
  return keys;
}

/** Kaynakta `env.X` / `process.env.X` / `env['X']` olarak okunan BÜYÜK_HARF değişken adları. */
function envNamesReadIn(text) {
  return [...text.matchAll(/(?:process\.)?env(?:\.|\[')([A-Z][A-Z0-9_]{2,})/g)].map((m) => m[1]);
}

/** Dizge dizisi içeren bir TypeScript sabitinin elemanları (ör. REQUIRED_LEGAL_ENTITY_ENVS). */
function stringArrayConst(path, name) {
  const src = readFileSync(new URL(path, ROOT), 'utf8');
  const start = src.indexOf(`${name} = [`);
  assert.ok(start > 0, `${path} içinde ${name} bulunamadı (ad değişti mi?)`);
  const block = src.slice(start, src.indexOf(']', start));
  return [...block.matchAll(/'([A-Z][A-Z0-9_]*)'/g)].map((m) => m[1]);
}

/**
 * Container'a BİLEREK geçirilmeyen değişkenler ve gerekçeleri. Buraya bir ad eklemek "bu değişken canlı
 * ortamda tanımsız kalacak" demektir; gerekçesi olmayan hiçbir ad eklenmemelidir.
 */
const SCOPE_OUT = new Map([
  ['DATABASE_URL', 'entrypoint.sh container içindeki PostgreSQL için kurar (127.0.0.1)'],
  ['TEST_DATABASE_URL', 'yalnız yerel test koşumu'],
  ['API_PORT', 'entrypoint.sh sabit 4000 verir (Worker da bu portu proxy\'ler)'],
  ['API_HOST', 'entrypoint.sh sabit 0.0.0.0 verir'],
  ['WEB_PORT', 'Dockerfile/entrypoint.sh sabit 3000 verir'],
  ['WA_APP_SECRET', 'src/whatsapp-env.ts sağlayıcıya göre yazar (whatsapp-env.test.mjs sınar)'],
  ['PLATFORM_WA_PROVIDER', 'src/whatsapp-env.ts yazar'],
  ['PLATFORM_WA_API_KEY', 'src/whatsapp-env.ts yazar'],
  ['PLATFORM_WA_PHONE_NUMBER_ID', 'src/whatsapp-env.ts yazar'],
  ['PLATFORM_WA_WABA_ID', 'src/whatsapp-env.ts yazar'],
  ['PLATFORM_WA_DISPLAY_PHONE', 'src/whatsapp-env.ts yazar'],
  // E-posta (18 §3): canlıda yalnız EMAIL_GATEWAY_URL geçer; API sağlayıcıyı ondan seçer. Aşağıdakiler geçmez:
  ['EMAIL_PROVIDER', 'EMAIL_GATEWAY_URL\'den türetilir; yazılsaydı yeni ortamla açılan ESKİ imaj `cloudflare` değerini reddedip açılmazdı'],
  ['EMAIL_FROM', 'yalnız EMAIL_PROVIDER=resend; canlıda gönderen adresini Worker belirler (vars EMAIL_FROM_ADDRESS)'],
  ['EMAIL_REPLY_TO', 'canlıda yanıt adresini Worker belirler (aynı adlı Worker var\'ı; container\'a geçmez)'],
  ['RESEND_API_KEY', 'yalnız EMAIL_PROVIDER=resend; canlıda Resend kullanılmıyor (18 §3)'],
  ['ANTHROPIC_API_KEY', 'Faz 2 (AI); canlı ortamda kapalı'],
  ['BACKUP_STATE_FILE', 'entrypoint.sh varsayılanı /tmp/yedek-durum.json (15 §13)'],
  ['BACKUP_STATUS_FILE', 'yalnız geriye dönük ad; kod BACKUP_STATE_FILE\'ı önce okur'],
  ['HEALTH_MAX_BACKUP_AGE_SEC', 'koddaki varsayılan eşik yeterli (15 §10)'],
  ['HEALTH_MIN_DISK_FREE_PCT', 'koddaki varsayılan eşik yeterli (15 §10)'],
  ['HEALTH_MAX_MEM_USED_PCT', 'koddaki varsayılan eşik yeterli (15 §10)'],
  ['HEALTH_MIN_MEM_AVAILABLE_PCT', 'koddaki varsayılan eşik yeterli (15 §10)'],
  ['HEALTH_DISK_PATH', 'verilmezse UPLOAD_DIR kullanılır; tek container\'da aynı disk'],
  [
    'HEALTH_METRICS_TOKEN',
    // Değer verilmediğinde davranış BİLİNÇLİDİR ve güvenlidir: /health/worker ayrıntılı ölçümleri (yedek yaşı,
    // disk, bellek) hiç kimseye görünmez, uç yine 200 döner, eşik aşımının haber yolu (`warnings` + uyarı
    // kanalı) açık kalır. Yani kapsam dışı kalması bir arıza değil, kapalı varsayılandır.
    'ayrıntılı ölçüm belirteci: verilmezse ayrıntılar GİZLİ kalır (kapalı varsayılan). Açmak için: Worker secret' +
      ' + src/mode.ts PASSTHROUGH_KEYS\'e ekle + bu satırı SİL (15 §10)',
  ],
  [
    'IMAGE_VERSION',
    // Bilerek ortamdan GEÇMEZ: imajın kendisinin kanıtıdır (Dockerfile ARG/ENV ← wrangler image_vars). Worker onu
    // envVars ile verseydi imaj eski kalsa bile yeni SHA'yı gösterirdi (src/surum-yenileme.ts guncelMi).
    'imaja gömülü commit (Dockerfile ARG/ENV IMAGE_VERSION): containerEnv onu ASLA yazmaz, yoksa imaj kanıtı ezilir',
  ],
  ['SSE_MAX_PER_BRANCH', 'koddaki varsayılan sınır yeterli'],
  ['SSE_MAX_PER_TENANT', 'koddaki varsayılan sınır yeterli'],
]);

/** Beyaz listedeki her değişkene değer verilmiş girdi: çıktıda hepsi görünmeli. */
const FULL_INPUTS = {
  ...INPUTS,
  ALERT_WEBHOOK_URL: 'https://uyari.example.com/kanca',
  ALERT_MIN_SEVERITY: 'warning',
  LEGAL_ENTITY_NAME: 'ÖRNEK GIDA - AD SOYAD',
  LEGAL_ENTITY_TYPE: 'Şahıs şirketi',
  LEGAL_ENTITY_ADDRESS: 'Örnek Mah. Örnek Sk. No:1, Merkez / Yozgat',
  LEGAL_ENTITY_PHONE: '+90 354 000 00 00',
  LEGAL_ENTITY_TAX_OFFICE: 'Yozgat',
  LEGAL_ENTITY_TAX_NO: '11111111111',
  LEGAL_ENTITY_MERSIS: '0000000000000000',
  LEGAL_ENTITY_CHAMBER: 'Yozgat Ticaret ve Sanayi Odası',
  LEGAL_ENTITY_KEP: 'ornek@hs01.kep.tr',
  LEGAL_SUPPORT_EMAIL: 'destek@yemekgelsin.net',
  CANARY_ENABLED: '1',
  CANARY_STALE_ALERT: '0',
  WABA_CONVERSATION_CAP: '1000',
  WABA_SHED_NONCRITICAL: '1',
  TENANT_DELETION_ENABLED: '1',
  USER_ANONYMIZE_MAX_PER_RUN: '25',
  NETGSM_API_KEY: '11111111-2222-3333-4444-555555555555',
  NETGSM_HEADER: 'YEMEKGELSIN',
  NETGSM_OTP_CHANNEL: 'otp',
};

test('SMS (Netgsm): iki secret da geçerliyse canlıda netgsm; eksik/biçimsizse mock ve değer container\'a yazılmaz; staging her zaman mock', () => {
  const ok = containerEnv('domain', { ...FULL_INPUTS, NETGSM_API_KEY: ` ${FULL_INPUTS.NETGSM_API_KEY} ` }, {});
  assert.equal(ok.SMS_PROVIDER, 'netgsm');
  assert.equal(ok.NETGSM_API_KEY, FULL_INPUTS.NETGSM_API_KEY);
  assert.equal(ok.NETGSM_HEADER, 'YEMEKGELSIN');
  assert.equal(ok.NETGSM_OTP_CHANNEL, 'otp');
  assert.equal('NETGSM_OTP_CHANNEL' in containerEnv('domain', { ...FULL_INPUTS, NETGSM_OTP_CHANNEL: ' ' }, {}), false);
  assert.deepEqual(netgsmProblems(FULL_INPUTS), []);
  for (const bad of [{ NETGSM_API_KEY: undefined }, { NETGSM_API_KEY: '  ' }, { NETGSM_API_KEY: 'parola123' }, { NETGSM_HEADER: '' }, { NETGSM_HEADER: 'X'.repeat(36) }]) {
    const env = containerEnv('domain', { ...FULL_INPUTS, ...bad }, {});
    assert.equal(env.SMS_PROVIDER, 'mock', JSON.stringify(bad));
    assert.equal('NETGSM_API_KEY' in env || 'NETGSM_HEADER' in env, false, JSON.stringify(bad));
    assert.equal(netgsmProblems({ ...FULL_INPUTS, ...bad }).length, 1);
  }
  // Sorun metni gizli değeri taşımaz (iş akışı günlüğüne yazılır)
  assert.doesNotMatch(netgsmProblems({ NETGSM_API_KEY: 'gizli-deger-123', NETGSM_HEADER: 'X' }).join(' '), /gizli-deger/);
  const staging = containerEnv('staging', FULL_INPUTS, {});
  assert.equal(staging.SMS_PROVIDER, 'mock');
  assert.equal(Object.keys(staging).some((k) => k.startsWith('NETGSM_')), false);
});

test('secrets.mjs: GitHub\'da verilen Netgsm secret\'ı tek başına yüklenir; verilmemişse ya da biçimsizse Worker\'dakine dokunulmaz', () => {
  const dir = mkdtempSync(join(tmpdir(), 'netgsm-secrets-'));
  const existing = join(dir, 'existing.json');
  writeFileSync(existing, JSON.stringify([{ name: 'NETGSM_API_KEY' }, { name: 'NETGSM_HEADER' }]));
  const script = fileURLToPath(new URL('./secrets.mjs', import.meta.url));
  const run = (env, ...args) => {
    const r = spawnSync(process.execPath, [script, existing, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, DEV_PASSWORD: 'parola-12345', ...env } });
    assert.equal(r.status, 0, r.stderr);
    return { stderr: r.stderr, netgsm: Object.fromEntries(Object.entries(JSON.parse(r.stdout)).filter(([k]) => k.startsWith('NETGSM_'))) };
  };
  const key = { NETGSM_API_KEY: FULL_INPUTS.NETGSM_API_KEY };
  const header = { NETGSM_HEADER: ' YEMEKGELSIN ' };
  const both = run({ ...key, ...header });
  assert.deepEqual(both.netgsm, { ...key, NETGSM_HEADER: 'YEMEKGELSIN' });
  assert.equal(both.stderr.includes(key.NETGSM_API_KEY), false, 'anahtar günlüğe yazılmamalı');
  assert.deepEqual(run(key).netgsm, key);
  assert.deepEqual(run({}).netgsm, {});
  assert.deepEqual(run({ NETGSM_API_KEY: ' ', NETGSM_HEADER: '' }).netgsm, {});
  const bad = run({ NETGSM_API_KEY: 'bozuk-deger', ...header });
  assert.deepEqual(bad.netgsm, { NETGSM_HEADER: 'YEMEKGELSIN' });
  assert.match(bad.stderr, /::warning::.*NETGSM_API_KEY/);
  assert.doesNotMatch(bad.stderr, /bozuk-deger/);
  assert.deepEqual(run({ ...key, ...header }, '--no-whatsapp').netgsm, {}, 'staging\'de yüklenmez');
});

test('iş akışı özetindeki SMS satırı: yalnız adlara bakar, "SMS KAPALI" demez; liste okunamazsa "okunamadı"', () => {
  const both = ['NETGSM_API_KEY', 'NETGSM_HEADER', 'DEV_PASSWORD'];
  const text = (v) => smsSummary({ mode: 'domain', ...v }).join('\n');
  assert.match(text({ names: both }), /Cloudflare'de tanımlı/);
  assert.match(text({ names: ['NETGSM_API_KEY'] }), /eksik: NETGSM_HEADER \(/);
  assert.match(text({ names: [] }), /eksik: NETGSM_API_KEY, NETGSM_HEADER/);
  assert.match(text({ names: null }), /okunamadı/);
  assert.match(text({ names: both, github: ['NETGSM_API_KEY'] }), /üzerine yazar/);
  assert.match(text({ names: both, mode: 'staging' }), /gerçek SMS göndermez/);
  for (const names of [both, [], null]) assert.doesNotMatch(text({ names }), /KAPALI/i);
  assert.equal(secretNames('okunamadi'), null);
  assert.equal(secretNames('{"error":1}'), null);
  assert.deepEqual(secretNames('[{"name":"A","type":"secret_text"}]'), ['A']);
  // Dosya hiç yoksa da 0 ile biter (yayını bozmaz)
  const cli = spawnSync(process.execPath, [fileURLToPath(new URL('./sms-durumu.mjs', import.meta.url)), '/yok/boyle.json', '--mode', 'domain'], { encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /okunamadı/);
});

test('beyaz liste kapısı: apps/api configSchema\'daki her anahtar container\'a geçer ya da gerekçeli kapsam dışıdır', () => {
  const env = containerEnv('domain', FULL_INPUTS, { PLATFORM_WA_PROVIDER: 'mock' });
  const eksik = configSchemaKeys().filter((k) => !(k in env) && !SCOPE_OUT.has(k));
  assert.deepEqual(
    eksik,
    [],
    `containerEnv beyaz listesine eklenmemiş config anahtar(lar)ı: ${eksik.join(', ')}. ` +
      'Container\'a geçmesi gerekiyorsa src/mode.ts ContainerInputs + PASSTHROUGH_KEYS\'e ekleyin; ' +
      'gerekmiyorsa bu testteki SCOPE_OUT listesine GEREKÇESİYLE yazın.',
  );
});

test('beyaz liste kapısı: apps/api kaynağında process.env ile okunan her değişken container\'a geçer ya da gerekçeli kapsam dışıdır', () => {
  const env = containerEnv('domain', FULL_INPUTS, { PLATFORM_WA_PROVIDER: 'mock' });
  const okunan = [...new Set(envNamesReadIn(apiSourceText()))];
  // Regex gerçekten çalışıyor mu (kaynak taşınırsa test sessizce "temiz" görünmesin)
  assert.ok(okunan.includes('CANARY_ENABLED'), 'apps/api kaynağı taranamadı: CANARY_ENABLED bulunamadı');
  const eksik = okunan.filter((k) => !(k in env) && !SCOPE_OUT.has(k));
  assert.deepEqual(eksik, [], `apps/api okuyor ama container'a geçmiyor: ${eksik.join(', ')}`);
});

test('beyaz liste kapısı: künyenin (6563 m.3) tüm alanları container\'a geçer — zorunlusu eksikse sipariş ucu 503', () => {
  const env = containerEnv('domain', FULL_INPUTS, { PLATFORM_WA_PROVIDER: 'mock' });
  // apps/api kapısının zorunlu saydığı alanlar
  const zorunlu = stringArrayConst('apps/api/src/services/orders/legal-gate.ts', 'REQUIRED_LEGAL_ENTITY_ENVS');
  assert.equal(zorunlu.length, 7, `REQUIRED_LEGAL_ENTITY_ENVS 7 alan bekleniyordu, ${zorunlu.length} bulundu`);
  // KEP her türde zorunludur (Yönetmelik m.5; docs/00 §9, 11.12.2026)
  assert.ok(zorunlu.includes('LEGAL_ENTITY_KEP'), 'LEGAL_ENTITY_KEP zorunlu künye alanı olmalı');
  for (const name of zorunlu) assert.ok(name in env, `künye zorunlu alanı container'a geçmiyor: ${name}`);
  // Yalnız tacirde zorunlu olanlar (MERSİS) da container'a geçmeli: tacirde eksikse sipariş ucu 503
  const tacirde = stringArrayConst('apps/api/src/services/orders/legal-gate.ts', 'MERCHANT_REQUIRED_LEGAL_ENTITY_ENVS');
  assert.deepEqual(tacirde, ['LEGAL_ENTITY_MERSIS']);
  for (const name of tacirde) assert.ok(name in env, `tacirde zorunlu künye alanı container'a geçmiyor: ${name}`);
  // apps/web künye sayfasının okuduğu alanların TAMAMI (isteğe bağlı olanlar da): biri düşerse künyede "Yok" yazar
  const site = readFileSync(new URL('apps/web/lib/site.ts', ROOT), 'utf8');
  const blok = site.slice(site.indexOf('const LEGAL_ENTITY_FIELDS = {'), site.indexOf('} satisfies Record<string, LegalEntityFieldSpec>'));
  const tumu = [...new Set([...blok.matchAll(/env: '([A-Z][A-Z0-9_]*)'/g)].map((m) => m[1]))];
  assert.equal(tumu.length, 10, `site.ts LEGAL_ENTITY_FIELDS 10 alan bekleniyordu, ${tumu.length} bulundu`);
  for (const name of tumu) assert.ok(name in env, `künye alanı container'a geçmiyor: ${name}`);
  assert.equal(env.LEGAL_ENTITY_NAME, FULL_INPUTS.LEGAL_ENTITY_NAME);
  assert.equal(env.LEGAL_SUPPORT_EMAIL, 'destek@yemekgelsin.net');
});

test('beyaz liste: boş ve yalnız boşluktan oluşan değer DEĞİŞKEN OLARAK YAZILMAZ (tanımlı-ama-geçersiz üretmez)', () => {
  const env = containerEnv('domain', { ...FULL_INPUTS, LEGAL_ENTITY_MERSIS: '', LEGAL_ENTITY_KEP: '   ', CANARY_ENABLED: undefined }, {});
  assert.equal('LEGAL_ENTITY_MERSIS' in env, false);
  assert.equal('LEGAL_ENTITY_KEP' in env, false);
  assert.equal('CANARY_ENABLED' in env, false);
  // Verilen değerlerin kenar boşlukları kırpılır (kopyala-yapıştır kazası künyeye geçmesin)
  assert.equal(containerEnv('domain', { ...FULL_INPUTS, LEGAL_ENTITY_TAX_NO: ' 11111111111 ' }, {}).LEGAL_ENTITY_TAX_NO, '11111111111');
});

test('beyaz liste: wrangler.jsonc\'ye TIRNAKSIZ girilmiş sayı container\'ı düşürmez (metne çevrilir)', () => {
  // vars elle düzenlenir ve JSON tırnaksız sayıyı kabul eder: `"WABA_CONVERSATION_CAP": 1000`. Worker'da bu bir
  // number'dır; çıplak .trim() Durable Object yapıcısında TypeError atar ve container HİÇ açılmaz (tüm site iner).
  const env = containerEnv('domain', { ...FULL_INPUTS, WABA_CONVERSATION_CAP: 1000, LEGAL_ENTITY_TAX_NO: 11111111111 }, {});
  assert.equal(env.WABA_CONVERSATION_CAP, '1000');
  assert.equal(env.LEGAL_ENTITY_TAX_NO, '11111111111');
  // Değerlerin tamamı dizge olmalı: container ortamı Record<string, string>'dir
  for (const [k, v] of Object.entries(env)) assert.equal(typeof v, 'string', `dizge olmayan değer: ${k}`);
});

test('beyaz liste kip ayarlarını EZEMEZ: DEV_TOOLS, 2FA, DEPLOY_ENV ve seed yalnız kipten gelir', () => {
  const src = readFileSync(new URL('../src/mode.ts', import.meta.url), 'utf8');
  const blok = src.slice(src.indexOf('const PASSTHROUGH_KEYS'), src.indexOf('];', src.indexOf('const PASSTHROUGH_KEYS')));
  for (const korunan of ['DEV_TOOLS', 'DEPLOY_ENV', 'ADMIN_TOTP_REQUIRED', 'EMAIL_PROVIDER', 'EMAIL_GATEWAY_URL', 'SEED_MODE', 'PUBLIC_LEADS_ENABLED', 'NODE_ENV']) {
    assert.equal(blok.includes(`'${korunan}'`), false, `${korunan} beyaz listeye girmemeli: kip ayarı olmaktan çıkar`);
  }
  // Gövdede de beyaz liste kip ayarlarından ÖNCE yazılır (sıra bozulursa elle verilen değer kipi ezer)
  assert.ok(src.indexOf('...passthroughEnv(env)') < src.indexOf('DEV_TOOLS: settings.devTools'));
  // Staging'de de aynı: elle verilmiş bir değer 2FA'yı açamaz/kapatamaz
  assert.equal(containerEnv('staging', FULL_INPUTS, {}).ADMIN_TOTP_REQUIRED, 'false');
  assert.equal(containerEnv('domain', FULL_INPUTS, {}).ADMIN_TOTP_REQUIRED, 'true');
});

test('wrangler.jsonc: künye, canary ve kota değişkenleri vars\'ta TANIMLI; künye şirket belgelerinden TAM ve biçimce geçerli', () => {
  const config = JSON.parse(stripJsonc(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8')));
  const vars = config.vars ?? {};
  const beklenen = [
    'LEGAL_ENTITY_NAME', 'LEGAL_ENTITY_TYPE', 'LEGAL_ENTITY_ADDRESS', 'LEGAL_ENTITY_PHONE',
    'LEGAL_ENTITY_TAX_OFFICE', 'LEGAL_ENTITY_TAX_NO', 'LEGAL_ENTITY_MERSIS', 'LEGAL_ENTITY_CHAMBER',
    'LEGAL_ENTITY_KEP', 'LEGAL_SUPPORT_EMAIL', 'CANARY_ENABLED', 'CANARY_STALE_ALERT',
    'WABA_CONVERSATION_CAP', 'WABA_SHED_NONCRITICAL',
    'TENANT_DELETION_ENABLED', 'USER_ANONYMIZE_MAX_PER_RUN',
  ];
  for (const name of beklenen) {
    assert.ok(name in vars, `wrangler.jsonc vars içinde eksik: ${name} (operatör nereye yazacağını bulamaz)`);
  }
  // 13.12.2026: künye şirket belgelerinden dolduruldu (Ticaret Sicil Tasdiknamesi, İmza Sirküleri; KEP ve telefon
  // Eray'dan). Künye kanunen kamuya açıktır (6563 m.3), secret değildir. Kısmi doldurma kapıyı yine kapalı tutar, bu
  // yüzden zorunlu alanlar BİRLİKTE dolu ve biçimce geçerli olmalı; TC kimlik no (11 hane) künyeye YAZILMAZ.
  for (const n of ['LEGAL_ENTITY_NAME', 'LEGAL_ENTITY_TYPE', 'LEGAL_ENTITY_ADDRESS', 'LEGAL_ENTITY_PHONE',
    'LEGAL_ENTITY_TAX_OFFICE', 'LEGAL_ENTITY_TAX_NO', 'LEGAL_ENTITY_KEP']) {
    assert.ok(String(vars[n] ?? '').trim(), `zorunlu künye alanı boş: ${n}`);
  }
  assert.match(vars.LEGAL_ENTITY_TAX_NO, /^\d{10}$/, 'tüzel kişide vergi kimlik no 10 hane olmalı (TC kimlik no yazılmaz)');
  assert.match(vars.LEGAL_ENTITY_MERSIS, /^\d{16}$/, 'tacirde MERSİS no 16 hane ve zorunlu');
  assert.match(vars.LEGAL_ENTITY_KEP, /^[^\s@]+@[a-z0-9.-]+\.kep\.tr$/i, 'KEP adresi .kep.tr ile bitmeli');
  assert.match(vars.LEGAL_ENTITY_PHONE, /^\+90 \d{3} \d{3} \d{2} \d{2}$/, 'telefon +90 xxx xxx xx xx biçiminde');
  for (const [k, v] of Object.entries(vars)) {
    if (k.startsWith('LEGAL_')) assert.doesNotMatch(String(v), /(?<!\d)\d{11}(?!\d)/, `${k}: 11 haneli sayı (TC kimlik no?) künyeye yazılmaz`);
  }
});

// Künyenin İKİNCİ yarısı: web tarafı. /kunye, /yasal/* ve pazarlama altbilgisi künyeyi İSTEK ANINDA okur
// (apps/web/lib/legal-entity.ts + app/(marketing)/yasal/layout.tsx → connection()), yani tek kaynak web sürecinin
// ÇALIŞMA ZAMANI ortamıdır. Eskiden bu sayfalar `next build`'de statik HTML'e dönüşüyordu: canlı ortamda (Cloudflare)
// vars dolu, API kapısı açıkken sayfalar "Eksik yapılandırma: LEGAL_ENTITY_*" basardı. Aşağıdaki vakalar zinciri
// iki dağıtım yolunda da çiviler ve derlemeye gömülen ikinci bir kopyanın (ayrışma kaynağı) geri gelmesini engeller.
function legalEntityEnvNames() {
  const site = readFileSync(new URL('apps/web/lib/site.ts', ROOT), 'utf8');
  const blok = site.slice(site.indexOf('const LEGAL_ENTITY_FIELDS = {'), site.indexOf('} satisfies Record<string, LegalEntityFieldSpec>'));
  const alanlar = [...new Set([...blok.matchAll(/env: '([A-Z][A-Z0-9_]*)'/g)].map((m) => m[1]))];
  assert.equal(alanlar.length, 10, `site.ts LEGAL_ENTITY_FIELDS 10 alan bekleniyordu, ${alanlar.length} bulundu`);
  return alanlar;
}

test('künye web tarafı (canlı ortam, Cloudflare): container ortamından çalışma zamanında okunur, imaja gömülmez', () => {
  const alanlar = legalEntityEnvNames();
  // 1) vars → container: containerEnv beyaz listesi (yukarıdaki "beyaz liste kapısı" vakası da sınar)
  const env = containerEnv('domain', FULL_INPUTS, { PLATFORM_WA_PROVIDER: 'mock' });
  for (const name of alanlar) assert.equal(env[name], FULL_INPUTS[name], `künye container ortamına geçmiyor: ${name}`);

  // 2) container → web süreci: entrypoint.sh web'i ortamı SİLMEDEN başlatır (env -i / env -u yok, ortam devralınır)
  const entrypoint = readFileSync(new URL('../entrypoint.sh', import.meta.url), 'utf8');
  const webSatiri = entrypoint.split('\n').find((line) => line.includes('apps/web/server.js'));
  assert.ok(webSatiri, 'entrypoint.sh web sürecini başlatan satır bulunamadı (apps/web/server.js)');
  assert.doesNotMatch(webSatiri, /\benv\s+-(i|u)\b|--ignore-environment|--unset/, 'web süreci ortamı silinerek başlatılıyor: künye web\'e ulaşmaz');
  for (const name of alanlar) {
    assert.doesNotMatch(entrypoint, new RegExp(`\\bunset\\b[^\\n]*\\b${name}\\b`), `entrypoint.sh ${name}'i siliyor`);
  }

  // 3) imaja derleme anında gömülmez: Dockerfile ARG/ENV'inde ve image_vars'ta künye YOK
  // Yorum satırları hariç (açıklama künyeden söz edebilir); ENV'in devam satırları da kapsanır
  const dockerfile = readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n');
  const config = JSON.parse(stripJsonc(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8')));
  const imageVars = Object.keys(config.containers?.[0]?.image_vars ?? {});
  for (const name of alanlar) {
    assert.equal(dockerfile.includes(name), false, `deploy/cloudflare/Dockerfile künyeyi gömmemeli (ARG/ENV): ${name}`);
    assert.equal(imageVars.some((k) => k === name || k === `NEXT_PUBLIC_${name}`), false, `image_vars künye taşımamalı: ${name}`);
  }
});

test('künye web tarafı (VPS yolu): compose web.environment ile çalışma zamanında verilir, derleme argümanı değildir', () => {
  const alanlar = legalEntityEnvNames();
  const compose = readFileSync(new URL('docker-compose.yml', ROOT), 'utf8');
  const web = compose.slice(compose.indexOf('\n  web:'), compose.indexOf('\n  caddy:'));
  const args = web.slice(web.indexOf('      args:'), web.indexOf('    environment:'));
  const env = web.slice(web.indexOf('    environment:'), web.indexOf('    depends_on:'));
  assert.ok(args.includes('NEXT_PUBLIC_SITE_URL') && env.includes('NODE_ENV'), 'docker-compose web servisinin args/environment blokları bulunamadı');
  const dockerfile = readFileSync(new URL('docker/web.Dockerfile', ROOT), 'utf8');
  const runner = dockerfile.slice(dockerfile.indexOf(' AS runner'));
  // Derleme aşaması (yorumlar hariç): künye ne düz adla ne NEXT_PUBLIC_ önekiyle görünmez — NEXT_PUBLIC_LEGAL_* derlemede
  // koda satır içi gömülür ve çalışma zamanı değerini gölgeler (apps/web/lib/legal-entity-env.ts)
  const builder = dockerfile
    .slice(0, dockerfile.indexOf(' AS runner'))
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n');
  for (const name of alanlar) {
    assert.equal(builder.includes(name), false, `docker/web.Dockerfile derleme aşaması künye taşımamalı: ${name}`);
    // Çalışma zamanı: api ile aynı .env kaynağı; künye değişince `docker compose up -d web` yeter
    assert.match(env, new RegExp(`^ {6}${name}: \\$\\{${name}:-\\}$`, 'm'), `docker-compose web.environment içinde eksik: ${name}`);
    // Derleme argümanı olarak gömülmez (ikinci kopya = ayrışma)
    assert.equal(args.includes(name), false, `docker-compose web.build.args künye taşımamalı: ${name}`);
    // docker/web.Dockerfile: yalnız çalışma imajında isteğe bağlı varsayılan (compose dışı `docker run`); derleme
    // aşamasında YOK, yani `next build` künyeyi görmez
    assert.equal((dockerfile.match(new RegExp(`^ARG ${name}=$`, 'gm')) ?? []).length, 1, `docker/web.Dockerfile'da ${name} için tek ARG bekleniyor (çalışma imajı)`);
    assert.match(runner, new RegExp(`^ARG ${name}=$`, 'm'), `docker/web.Dockerfile ${name} ARG'ı çalışma imajında olmalı`);
    assert.equal((runner.match(new RegExp(`${name}="\\$${name}"`, 'g')) ?? []).length, 1, `docker/web.Dockerfile'da ${name} çalışma imajında ENV olarak (tırnaklı) yazılmalı`);
  }
});

// --- Sağlık ucunun ayrıntılı ölçüm belirteci (denetim 2026-10-05 bulgu A-2) ----------------------------------
// `/api/v1/health/worker` kimlik doğrulamasızdır (src/access.ts HEALTH_PATHS): sade alanlar herkese açıktır,
// ayrıntılı ölçümler (yedek yaşı, disk, bellek) yalnız doğru belirteçle görünür. Worker ile API AYRI paketlerdir
// (apps/api'den import edilemez), yani başlığın adı iki yerde ELLE yazılıdır — aşağıdaki vaka o ikisini çivileyerek
// sessiz ayrışmayı (Worker başlığı gönderiyor sanılır, API tanımaz) engeller.
test('ayrıntılı ölçüm belirteci: başlık adı Worker ile apps/api arasında birebir aynı', () => {
  const health = readFileSync(new URL('apps/api/src/routes/health.ts', ROOT), 'utf8');
  const eslesme = health.match(/HEALTH_METRICS_HEADER = '([a-z0-9-]+)'/);
  assert.ok(eslesme, 'apps/api/src/routes/health.ts içinde HEALTH_METRICS_HEADER bulunamadı (ad değişti mi?)');
  const baslik = eslesme[1];

  const index = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  assert.ok(
    index.includes(`'${baslik}': olcumBelirteci`),
    `src/index.ts yedek gözcüsü "${baslik}" başlığını göndermiyor: ayrıntı alanları gelmez, uyarı gövdesinde yaş/eşik eksilir`,
  );
  assert.ok(index.includes('HEALTH_METRICS_TOKEN?: string;'), 'src/index.ts Env arayüzünde HEALTH_METRICS_TOKEN tanımlı olmalı');
  // Belirteç YOKSA başlık hiç yazılmaz (boş değerli başlık göndermek "yanlış belirteç" ile aynı sonucu verir ama
  // günlükte kafa karıştırır) ve uyarı yolu kapanmaz: karar `warnings` dizisinden verilir (src/alert.ts).
  assert.ok(index.includes('olcumBelirteci ? {'), 'belirteç boşsa başlık gönderilmemeli (koşullu yazım)');

  // Sade alanlar SÖZLEŞMEDİR: dağıtımın duman testi (deploy-dev-cloudflare.yml) ve dış izleme bunlara bakar.
  // Biri belirtecin arkasına taşınırsa duman testi/izleme sessizce körleşir.
  const govdeBasi = health.indexOf('const body = {', health.indexOf("app.get('/health/worker'"));
  assert.ok(govdeBasi > 0, '/health/worker yanıt gövdesi bulunamadı (rota taşındı mı?)');
  const govde = health.slice(govdeBasi, health.indexOf('\n    };', govdeBasi));
  for (const alan of ['ok', 'degraded', 'warnings', 'db', 'jobLagSec', 'stuckJobs', 'maxLagSec', 'time']) {
    assert.match(govde, new RegExp(`^\\s+${alan}[,:]`, 'm'), `/health/worker gövdesinde sade alan kalmamış: ${alan}`);
  }
  // Ayrıntılı ölçümler koşulludur: belirteçsiz yanıtta alan HİÇ BULUNMAZ (null değil, yok).
  assert.ok(govde.includes('...(detailed'), 'ayrıntılı ölçümler belirteç koşuluna bağlı yazılmalı');
  for (const alan of ['lastBackupAgeSec', 'diskFreePct', 'memUsedPct']) {
    assert.ok(govde.includes(alan), `ayrıntılı ölçüm gövdeden düşmüş: ${alan}`);
  }
});

test('ayrıntılı ölçüm belirteci: wrangler.jsonc isteğe bağlı secret olarak belgeli (operatör nereye yazacağını bulur)', () => {
  const ham = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  assert.ok(ham.includes('HEALTH_METRICS_TOKEN'), 'wrangler.jsonc isteğe bağlı secret listesinde HEALTH_METRICS_TOKEN anlatılmalı');
  // Değer DEPOYA YAZILMAZ: secret'tır. `vars` içinde görünmemeli.
  const config = JSON.parse(stripJsonc(ham));
  assert.equal('HEALTH_METRICS_TOKEN' in (config.vars ?? {}), false, 'belirteç vars\'a yazılmamalı (secret\'tır, depoda tutulmaz)');
  assert.equal((config.secrets?.required ?? []).includes('HEALTH_METRICS_TOKEN'), false, 'belirteç ZORUNLU secret değil: verilmezse ayrıntılar gizli kalır, dağıtım yeşil yanar');
});

// --- Kapasite kararı (FAZ 4.9) -------------------------------------------------------------------------------
// 5 Eki 2026 canlı ölçümü: diskFreePct 73, memUsedPct 14 → `basic` YETERLİ, değiştirilmedi. Bu vaka kararı
// çivileyerek "bir ara büyütmüşüz, neden olduğunu kimse bilmiyor" durumunu engeller: örnek tipi değişirse
// buradan kırmızı yanar ve gerekçe docs/15 §16'ya yazılır.
test('kapasite: container örnek tipi basic (ölçüldü, yeterli) ve tek örnek', () => {
  const config = JSON.parse(stripJsonc(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8')));
  const container = (config.containers ?? [])[0] ?? {};
  assert.equal(container.instance_type, 'basic', 'örnek tipi değiştiyse gerekçesi docs/15 §16\'ya yazılmalı (ölçüm: 5 Eki 2026 disk %27, bellek %14 kullanımda)');
  assert.equal(container.max_instances, 1, 'tek container: veritabanı container içindedir, ikinci örnek ikinci veritabanı demektir');
});
