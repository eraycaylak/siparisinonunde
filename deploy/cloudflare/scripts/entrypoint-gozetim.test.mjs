// entrypoint.sh DAVRANIŞ testi (denetim 24.12.2026 ISL-03, ISL-05, ISL-08…ISL-11): betik gerçekten çalıştırılır; PostgreSQL
// araçları, node ve curl geçici bir dizindeki küçük taklitlerdir. Çalıştır: node --test.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ENTRYPOINT = fileURLToPath(new URL('../entrypoint.sh', import.meta.url));
const sh = readFileSync(ENTRYPOINT, 'utf8');
const kapanacak = [];
after(() => {
  for (const k of kapanacak) k();
});

const TAKLITLER = {
  initdb: 'mkdir -p "$PGDATA"; echo 16 >"$PGDATA/PG_VERSION"',
  pg_ctl: `case " $* " in
  *" start "*) echo "start $*" >>"$T/pg"; [ ! -e "$T/pg-bozuk" ] || exit 1; touch "$T/pg-ayakta" ;;
  *" stop "*) echo stop >>"$T/pg"; rm -f "$T/pg-ayakta" ;;
  *" status "*) [ -e "$T/pg-ayakta" ] ;;
esac`,
  pg_isready: '[ -e "$T/pg-ayakta" ]',
  // Açılış: veritabanı var, içinde gerçek veri var (geri yükleme yok). Değişiklik izi $T/iz dosyasından okunur.
  psql: `case "$*" in
  *pg_stat_user_tables*) cat "$T/iz" ;;
  *pg_database*) echo 1 ;;
  *) echo 3 ;;
esac`,
  createdb: ':',
  dropdb: ':',
  pg_restore: ':',
  pg_dump: 'while [ $# -gt 0 ]; do [ "$1" != -f ] || echo dokum >"$2"; shift; done',
  node: `case "$*" in
  *src/server.ts*) ad=api ;;
  *src/worker.ts*) ad=worker ;;
  *server.js*) ad=web ;;
  *) exit 0 ;;
esac
echo "$$" >>"$T/$ad"
exec sleep 1000`,
  curl: `for a in "$@"; do son="$a"; done
case "$son" in
  *__yg-bekci-yoklama) [ ! -e "$T/api-asili" ] ;;
  *robots.txt) exit 0 ;;
  *yedek.internal*) echo "$*" >>"$T/yedek" ;;
  *) cat >>"$T/uyari"; echo >>"$T/uyari" ;;
esac`,
};

function baslat(ortam = {}) {
  const T = mkdtempSync(join(tmpdir(), 'yg-giris-'));
  for (const d of ['bin', 'app/apps/api', 'app/web', 'veri']) mkdirSync(join(T, d), { recursive: true });
  for (const [ad, govde] of Object.entries(TAKLITLER)) {
    writeFileSync(join(T, 'bin', ad), `#!/usr/bin/env bash\n${govde}\n`);
    chmodSync(join(T, 'bin', ad), 0o755);
  }
  writeFileSync(join(T, 'iz'), '1:5 1\n');
  const p = spawn('bash', [ENTRYPOINT], {
    env: {
      PATH: `${join(T, 'bin')}:${process.env.PATH}`,
      T,
      APP_DIR: join(T, 'app'),
      WEB_DIR: join(T, 'app/web'),
      PGDATA: join(T, 'veri/pg'),
      UPLOAD_DIR: join(T, 'veri/uploads'),
      PID_DIR: join(T, 'surecler'),
      BACKUP_STATE_FILE: join(T, 'durum.json'),
      BACKUP_LOCK_FILE: join(T, 'kilit'),
      BACKUP_STOP_FILE: join(T, 'dur'),
      BACKUP_INTERVAL_SEC: '1000',
      GOZCU_ARALIK_SEC: '0.1',
      GOZCU_ACILIS_PAYI_SEC: '0',
      YENIDEN_BASLATMA_BEKLEME: '0 0 0',
      ALERT_WEBHOOK_URL: 'http://uyari.test/kanca',
      ...ortam,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  let cikti = '';
  p.stdout.on('data', (d) => (cikti += d));
  p.stderr.on('data', (d) => (cikti += d));
  const bitti = new Promise((coz) => p.on('exit', coz));
  kapanacak.push(() => {
    try {
      process.kill(-p.pid, 'SIGKILL');
    } catch {
      // zaten çıkmış
    }
    rmSync(T, { recursive: true, force: true });
  });
  const oku = (ad) => (existsSync(join(T, ad)) ? readFileSync(join(T, ad), 'utf8').trim() : '');
  const pidler = (ad) => oku(ad).split('\n').filter(Boolean).map(Number);
  const bekle = async (kosul, ne) => {
    for (let i = 0; i < 400; i++) {
      if (kosul()) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.fail(`${ne}\n${cikti}`);
  };
  return { T, p, bitti, oku, pidler, bekle, cikti: () => cikti };
}
const acildi = (g) => g.bekle(() => ['api', 'worker', 'web'].every((a) => g.pidler(a).length === 1), 'uygulamalar açılmadı');
const yasiyor = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('düşen worker yalnız başına yeniden başlar; API ve web aynı süreçle sürer; SIGTERM son yedeği alıp 0 ile çıkar', async () => {
  const g = baslat();
  await acildi(g);
  const [api] = g.pidler('api');
  const [web] = g.pidler('web');
  process.kill(g.pidler('worker')[0], 'SIGKILL');
  await g.bekle(() => g.pidler('worker').length === 2, 'worker yeniden başlamadı');
  await g.bekle(() => g.oku('uyari').includes('surec_yeniden_baslatildi'), 'uyarı gitmedi');
  assert.deepEqual(g.pidler('api'), [api]);
  assert.deepEqual(g.pidler('web'), [web]);
  assert.ok(yasiyor(api) && yasiyor(web));
  const uyari = JSON.parse(g.oku('uyari').split('\n')[0]);
  assert.deepEqual(uyari.data, { surec: 'worker', cikisKodu: 137 });
  assert.equal(uyari.text, uyari.content);

  const basla = Date.now();
  g.p.kill('SIGTERM');
  assert.equal(await g.bitti, 0);
  assert.ok(Date.now() - basla < 8_000, `kapanış ${Date.now() - basla} ms sürdü`);
  assert.ok(g.oku('yedek'), g.cikti());
  assert.match(g.oku('yedek'), /x-yg-yedek-turu: kapanis -H x-yg-yedek-boyut: 6 /);
  assert.match(g.oku('pg'), /stop$/);
  assert.equal(yasiyor(g.pidler('worker')[1]), false, 'yeniden başlatılan süreç kapanışta da durmalı');
});

test('art arda düşüşte (10 dakikada 5\'ten çok) son yedek alınıp hata koduyla çıkılır', async () => {
  const g = baslat({ YENIDEN_BASLATMA_SINIRI: '2' });
  await acildi(g);
  for (let i = 0; i < 3; i++) {
    await g.bekle(() => g.pidler('worker').length === i + 1 && yasiyor(g.pidler('worker')[i]), `${i}. başlatma olmadı`);
    process.kill(g.pidler('worker')[i], 'SIGKILL');
  }
  assert.equal(await g.bitti, 1);
  assert.equal(g.pidler('worker').length, 3);
  assert.match(g.oku('uyari'), /surec_dusus_dongusu/);
  assert.match(g.oku('yedek'), /kapanis/);
});

test('PostgreSQL ölürse gözcü aynı ayarlarla yeniden başlatır; uygulamalara dokunmaz', async () => {
  const g = baslat();
  await acildi(g);
  rmSync(join(g.T, 'pg-ayakta'));
  await g.bekle(() => g.oku('pg').split('\n').length === 2, 'PostgreSQL yeniden başlatılmadı');
  const [ilk, ikinci] = g.oku('pg').split('\n');
  assert.equal(ikinci, ilk);
  assert.match(ilk, /max_wal_size=256MB/);
  await g.bekle(() => g.cikti().includes('PostgreSQL yeniden yanıt veriyor'), 'toparlanma görülmedi');
  assert.match(g.oku('uyari'), /postgres_dustu/);
  for (const ad of ['api', 'worker', 'web']) assert.equal(g.pidler(ad).length, 1, ad);
});

test('PostgreSQL üç denemede kalkmazsa container hata koduyla kapanır', async () => {
  const g = baslat();
  await acildi(g);
  writeFileSync(join(g.T, 'pg-bozuk'), '');
  rmSync(join(g.T, 'pg-ayakta'));
  assert.equal(await g.bitti, 1);
  assert.match(g.oku('uyari'), /postgres_kalkmiyor/);
  assert.equal(g.oku('pg').split('\n').filter((s) => s.startsWith('start')).length, 4, 'açılış + 3 deneme');
});

test('yanıt vermeyen API tek başına yeniden başlatılır', async () => {
  const g = baslat();
  await acildi(g);
  const [web] = g.pidler('web');
  writeFileSync(join(g.T, 'api-asili'), '');
  await g.bekle(() => g.pidler('api').length === 2, 'API yeniden başlatılmadı');
  rmSync(join(g.T, 'api-asili'));
  assert.deepEqual(g.pidler('web'), [web]);
  assert.equal(g.pidler('worker').length, 1);
});

test('açılış payı: yeni başlayan API yoklamaya yanıt vermese de öldürülmez', async () => {
  const g = baslat({ GOZCU_ACILIS_PAYI_SEC: '120' });
  writeFileSync(join(g.T, 'api-asili'), '');
  await acildi(g);
  await new Promise((r) => setTimeout(r, 2_000));
  assert.equal(g.pidler('api').length, 1);
});

test('yedek döngüsü: önemli değişiklikte hemen, yalnız panel nabzı değişince seyrek yedekler', async () => {
  const g = baslat({ BACKUP_INTERVAL_SEC: '0.2', BACKUP_QUIET_SEC: '3' });
  await acildi(g);
  const sayi = () => g.oku('yedek').split('\n').filter(Boolean).length;
  await g.bekle(() => sayi() === 1, 'ilk yedek alınmadı');
  writeFileSync(join(g.T, 'iz'), '1:5 2\n');
  await new Promise((r) => setTimeout(r, 1_000));
  assert.equal(sayi(), 1, 'nabız değişikliği hemen yedek üretmemeli');
  writeFileSync(join(g.T, 'iz'), '2:5 3\n');
  await g.bekle(() => sayi() === 2, 'önemli değişiklik yedeklenmedi');
  writeFileSync(join(g.T, 'iz'), '2:5 4\n');
  await g.bekle(() => sayi() === 3, 'sessiz değişiklik hiç yedeklenmedi');
  assert.match(g.oku('yedek'), /x-yg-yedek-turu: dongu/);
});

test('uyarı kanalı yokken container uyarısı Worker\'ın e-posta ucuna gider', async () => {
  const g = baslat({ ALERT_WEBHOOK_URL: '', EMAIL_GATEWAY_URL: 'http://eposta.internal' });
  await acildi(g);
  process.kill(g.pidler('web')[0], 'SIGKILL');
  await g.bekle(() => g.oku('uyari').includes('"severity":"critical"'), 'uyarı gitmedi');
  assert.match(sh, /"\$\{EMAIL_GATEWAY_URL%\/\}\/v1\/uyari"/);
});

test('geri yüklemeden sonra olay sayacı ileri atlatılır; önce disk yoklanır', () => {
  const fn = sh.slice(sh.indexOf('restore_from_backup() {'), sh.indexOf('# --- Kapanış'));
  assert.ok(fn.indexOf('restore_space_check "$dump"') < fn.indexOf('pg_restore --no-owner'));
  assert.ok(fn.indexOf('branch_events_seq_advance') > fn.indexOf('restore_flag_clear'));
  assert.match(sh, /setval\(pg_get_serial_sequence\('public\.branch_events', 'seq'\), \(select coalesce\(max\(seq\), 0\) from public\.branch_events\) \+ 100000\)/);
});

test('tablosuz veritabanı "veri var" sayılmaz: var olmayan tablo sorguda adıyla anılmaz', () => {
  // CASE içinde bile olmayan tablo ayrıştırma hatası verir; hata "veri var" demekti ve geri yükleme atlanıyordu
  const fn = sh.slice(sh.indexOf('real_data_rows() {'), sh.indexOf('# Durum dosyasındaki iki sayacı'));
  assert.ok(fn.indexOf('to_regclass') < fn.indexOf('from public.tenants'));
  assert.doesNotMatch(fn, /case when to_regclass/);
  for (const t of ['tenants', 'orders', 'leads', 'users']) assert.match(fn, new RegExp(`case " \\$tables " in \\*" ${t} "\\*\\)`));
});
