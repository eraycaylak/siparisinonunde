import { describe, expect, it } from 'vitest';
import { isPathAllowed } from '@/components/panel/nav-config';
import { SETUP_GUIDE } from '@siparis/core/onboarding/guide';
import { SHARE_IYS_WARNING } from '@siparis/core/share-guide';
import { HELP_TOPICS, helpTopicsFor } from './help';

describe('yardım içeriği (14 §12.8)', () => {
  it('konu kimlikleri tekil ve adres çapası olabilir', () => {
    const ids = HELP_TOPICS.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z][a-z-]*$/);
  });

  it('istenen konuların hepsi var', () => {
    expect(HELP_TOPICS.map((t) => t.id)).toEqual(
      expect.arrayContaining(['siparis-gelince', 'ses', 'menu', 'saatler', 'bolge', 'odeme', 'paylas', 'etbis', 'yayin', 'kunye', 'deneme', 'destek']),
    );
  });

  it('her rol yalnız açabildiği sayfaya yönlendirilir', () => {
    for (const role of ['owner', 'manager', 'cashier', 'kitchen'] as const) {
      const topics = helpTopicsFor(role);
      expect(topics.length, role).toBeGreaterThan(0);
      for (const t of topics) {
        if (t.link?.href.startsWith('/panel')) expect(isPathAllowed(t.link.href.split(/[?#]/)[0]!, role), `${role} → ${t.id}`).toBe(true);
      }
    }
    expect(helpTopicsFor('kitchen').map((t) => t.id)).not.toContain('menu');
    expect(helpTopicsFor('manager').map((t) => t.id)).not.toContain('deneme');
    expect(helpTopicsFor('courier')).toEqual([]);
  });

  it('kurulum konuları e-posta ve sihirbazla aynı kaynaktan', () => {
    expect(HELP_TOPICS.find((t) => t.id === 'etbis')?.steps).toBe(SETUP_GUIDE.etbis.how);
  });

  it('olmayan özellik ve abartılı söz yok', () => {
    // İYS uyarısı "indirim mesajı göndermeyin" der; söz değildir
    const text = JSON.stringify(HELP_TOPICS).replace(SHARE_IYS_WARNING, '');
    expect(text).not.toMatch(/otomatik ödeme|indirim|garanti|hemen dönüş|dakikalar içinde|sizi ararız|sizi arayalım/i);
  });

  it('arama Türkçe harf ve büyük/küçük duyarsız; birden çok kelime', () => {
    expect(helpTopicsFor('owner', 'ETBIS').map((t) => t.id)).toContain('etbis');
    expect(helpTopicsFor('owner', 'teslimat ücret').map((t) => t.id)).toContain('bolge');
    expect(helpTopicsFor('owner', 'zzzz')).toEqual([]);
  });
});
