// Yasal ve tanıtım metinleri ürünün gerçek davranışına bağlıdır: kaydın yazdığı WhatsApp modu (core DEFAULT_WA_MODE;
// API testi: apps/api/test/subscription.test.ts), gecikme ve veri silme takvimi (core/admin/lifecycle).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DATA_DELETION_AFTER_DAYS, DATA_EXPORT_WINDOW_DAYS, DUNNING_READ_ONLY_DAYS, DUNNING_SUSPEND_DAYS, TRIAL_GRACE_DAYS } from '@siparis/core/admin/lifecycle';
import { DEFAULT_WA_MODE } from '@siparis/core/plans';
import { FAQ } from './faq';
import { WA_DEFAULT_NOTICE, WA_DEFAULT_TEXT } from './site';

const WEB = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const read = (p: string) => readFileSync(join(WEB, p), 'utf8').replace(/\s+/g, ' ');
const page = (p: string) => read(`app/(marketing)/${p}/page.tsx`);

describe('WhatsApp varsayılanı tek cümle (KAN-08)', () => {
  it('cümle kaydın yazdığı modu anlatır', () => {
    expect(DEFAULT_WA_MODE).toBe('shared');
    expect(WA_DEFAULT_NOTICE).toBe(
      'Bugün yeni açılan hesaplar ortak Yemek Gelsin WhatsApp numarasıyla başlar; bu kanalda Meta ve WhatsApp iş çözümü sağlayıcısı (Twilio ya da 360dialog) alt işleyendir.',
    );
  });

  it('yasal sayfalar ve tanıtım bu cümleyi kullanır; tersini söyleyen eski cümle kalmaz', () => {
    const legal = ['yasal/kullanim-kosullari', 'yasal/gizlilik', 'yasal/alt-isleyenler', 'yasal/kvkk-aydinlatma'];
    for (const p of legal) expect(page(p), p).toContain('{WA_DEFAULT_NOTICE}');
    const marketing = [page('fiyatlar'), read('app/(marketing)/page.tsx'), read('components/marketing/site-footer.tsx')];
    for (const s of marketing) expect(s).toContain('{WA_DEFAULT_TEXT}');
    for (const id of ['numara-gerekir-mi', 'meta-ucreti']) expect(FAQ.find((f) => f.id === id)!.a, id).toContain(WA_DEFAULT_TEXT);
    for (const s of [...legal.map(page), ...marketing, FAQ.map((f) => f.a).join(' ')]) expect(s).not.toMatch(/varsayılan kullanım|geçiş döneminde/i);
  });
});

describe('kullanım koşulları abonelik takvimiyle aynı', () => {
  const terms = page('yasal/kullanim-kosullari');
  it('gecikme, askı, silme ve bildirim günleri', () => {
    expect(terms).toContain(`${DUNNING_READ_ONLY_DAYS}. günden itibaren`);
    expect(terms).toContain(`${DUNNING_SUSPEND_DAYS}. günden itibaren`);
    expect(terms).toContain(`dönem bitiminden ${DATA_DELETION_AFTER_DAYS.unpaidPeriodEnd} gün`);
    expect(terms).toContain(`deneme bitiminden ${DATA_DELETION_AFTER_DAYS.trialEnd} gün`);
    expect(terms).toContain(`en az ${DATA_DELETION_AFTER_DAYS.cancellation} gün`);
    expect(terms).toContain(`günü en az ${DATA_EXPORT_WINDOW_DAYS} gün önce`);
    expect(terms).toContain(`${TRIAL_GRACE_DAYS} gün uyarı`);
  });
  it('panel yolu, e-posta yolu ve KEP yükümlülüğü yazar; kart çekimi vaat edilmez', () => {
    expect(terms).toContain('Ayarlar &gt; Abonelik');
    expect(terms).toContain('kayıtlı e-posta adresinizden');
    expect(terms).toMatch(/KEP adresi almak .* işletmenin yasal yükümlülüğüdür/);
    expect(terms).not.toMatch(/yeniden denenir|otomatik olarak yenilenir/);
  });
});
