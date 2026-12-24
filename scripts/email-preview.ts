// Hizmet e-postalarını örnek veriyle dosyaya yazar (14 §12.8, 15 §13): her şablon için .html ve .txt. Hiçbir e-posta GÖNDERMEZ,
// veritabanına bağlanmaz.
//
//   node --import tsx scripts/email-preview.ts [hedef klasör]        # varsayılan: sistem geçici klasörü/email-preview
//
// Altbilgideki künye LEGAL_* ortam değişkenlerinden gelir; verilmezse satırları yazılmaz.

import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { platformIdentity } from '../apps/api/src/email/templates/identity';
import { renderEmail } from '../apps/api/src/email/templates/layout';
import { emailSamples } from '../apps/api/test/email-samples';

const out = resolve(process.argv[2] ?? join(tmpdir(), 'email-preview'));
const baseUrl = (process.env.APP_BASE_URL ?? 'https://yemekgelsin.net').replace(/\/+$/, '');
const identity = platformIdentity();
mkdirSync(out, { recursive: true });
for (const [name, content] of Object.entries(emailSamples({ baseUrl, supportEmail: identity.supportEmail }))) {
  const mail = renderEmail(content, { baseUrl, identity });
  writeFileSync(join(out, `${name}.html`), mail.html);
  writeFileSync(join(out, `${name}.txt`), `Konu: ${mail.subject}\n\n${mail.text}\n`);
  console.log(`${name}: ${mail.subject} (${Math.round(mail.html.length / 1024)} KB)`);
}
