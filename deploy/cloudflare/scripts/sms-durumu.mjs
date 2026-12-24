// İş akışı özetindeki SMS satırı (docs/18 §2): Worker'da hangi Netgsm secret'ı TANIMLI. Yalnız adlara bakar; değerin
// geçerli olup olmadığını ve SMS'in gerçekten açık olduğunu söylemez (kararı çalışırken Worker verir: src/mode.ts;
// kanıtı Admin > SMS ekranıdır). Okunamazsa "okunamadı" yazar ve yine 0 ile biter.
// Kullanım: node scripts/sms-durumu.mjs <wrangler secret list çıktısı (JSON)> --mode domain|staging
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { NETGSM_SECRET_NAMES } from '../src/mode.ts';

/** `wrangler secret list --format json` çıktısı → secret adları; beklenmedik biçimde null. */
export function secretNames(text) {
  try {
    const list = JSON.parse(text);
    return Array.isArray(list) ? list.map((s) => String(s?.name ?? '')) : null;
  } catch {
    return null;
  }
}

/** @param {{ names: string[] | null, mode: string, github?: string[] }} v `github`: aynı adla GitHub'da da verilenler */
export function smsSummary({ names, mode, github = [] }) {
  if (mode === 'staging') return ['- SMS: simülatör (gizli staging gerçek SMS göndermez; Worker\'daki Netgsm secret\'larına dokunulmadı).'];
  const where = 'Cloudflare > Workers & Pages > siparisinonunde-dev > Settings > Variables and Secrets';
  const check = 'SMS\'in açık olduğunu Admin > SMS ekranı gösterir (docs/18 §2).';
  const lines = [];
  if (!names) lines.push(`- SMS (Netgsm): Cloudflare'deki secret listesi okunamadı. ${check}`);
  else {
    const missing = NETGSM_SECRET_NAMES.filter((n) => !names.includes(n));
    lines.push(
      missing.length
        ? `- SMS (Netgsm): Cloudflare'de eksik: ${missing.join(', ')} (${where}; tür "Secret").`
        : `- SMS (Netgsm): ${NETGSM_SECRET_NAMES.join(' ve ')} Cloudflare'de tanımlı. ${check}`,
    );
  }
  if (github.length) lines.push(`- SMS: ${github.join(', ')} GitHub secret'ı olarak da verilmiş; her dağıtım Cloudflare'deki değerin üzerine yazar. Yalnız bir yeri kullanın.`);
  return lines;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const i = process.argv.indexOf('--mode');
  let names = null;
  try {
    names = secretNames(readFileSync(process.argv[2], 'utf8'));
  } catch {
    names = null;
  }
  const github = NETGSM_SECRET_NAMES.filter((n) => (process.env[n] ?? '').trim());
  console.log(smsSummary({ names, mode: i > 0 ? process.argv[i + 1] : 'domain', github }).join('\n'));
}
