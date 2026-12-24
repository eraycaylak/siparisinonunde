import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AdminOpsAlertStatus } from '@siparis/core/admin/ops-alerts';
import { OpsAlertView } from './ops-alert-card';

const html = (over: Partial<AdminOpsAlertStatus> = {}) =>
  renderToStaticMarkup(
    <OpsAlertView
      status={{ webhookSet: false, emailAvailable: true, recipientMasked: null, myEmailMasked: 'y***@ornek.test', myEmailVerified: false, verificationPending: false, ...over }}
    />,
  );

describe('Kritik uyarılar kartı', () => {
  it('uyarı kimseye gitmiyorsa açıkça söyler ve doğrulama düğmesi verir', () => {
    expect(html()).toContain('kimseye ulaşmıyor');
    expect(html()).toContain('Adresimi doğrula');
  });

  it('e-posta ya da kanal çalışıyorsa alarm göstermez; doğrulanmış adreste düğme yoktur', () => {
    const ok = html({ recipientMasked: 'y***@ornek.test', myEmailVerified: true });
    expect(ok).not.toContain('kimseye ulaşmıyor');
    expect(ok).not.toContain('<button');
    expect(html({ webhookSet: true, emailAvailable: false })).not.toContain('kimseye ulaşmıyor');
  });
});
