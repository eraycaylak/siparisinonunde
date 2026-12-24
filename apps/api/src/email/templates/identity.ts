// E-posta altbilgisindeki platform künyesi (14 §12.8; 08 §4.7). Değerler YALNIZ ortam değişkenlerinden (`LEGAL_*`,
// deploy/cloudflare/wrangler.jsonc) gelir; koda yazılmaz ve uydurulmaz. Boş alanın satırı hiç yazılmaz.

import { legalEntityKindOf } from '@siparis/core';

/** Marka e-postası (00 §12a madde 9); `LEGAL_SUPPORT_EMAIL` ile değiştirilebilir (web: apps/web/lib/site.ts ile aynı kural). */
const DEFAULT_SUPPORT_EMAIL = 'destek@yemekgelsin.net';

export interface PlatformIdentity {
  supportEmail: string;
  /** Künye satırları, yazılacağı sırayla ("Etiket: değer" ya da yalnız değer) */
  lines: string[];
}

export function platformIdentity(env: Record<string, string | undefined> = process.env): PlatformIdentity {
  const v = (name: string) => env[name]?.trim() || null;
  const supportEmail = v('LEGAL_SUPPORT_EMAIL') ?? DEFAULT_SUPPORT_EMAIL;
  const labelled = (label: string, value: string | null) => (value ? `${label}: ${value}` : null);
  const taxOffice = v('LEGAL_ENTITY_TAX_OFFICE');
  const taxNo = v('LEGAL_ENTITY_TAX_NO');
  const mersis = labelled('MERSİS no', v('LEGAL_ENTITY_MERSIS'));
  const tax = labelled('Vergi', [taxOffice, taxNo].filter(Boolean).join(', ') || null);
  const ids = legalEntityKindOf(v('LEGAL_ENTITY_TYPE')) === 'merchant' ? [mersis, tax] : [tax, mersis];
  const lines = [
    v('LEGAL_ENTITY_NAME'),
    v('LEGAL_ENTITY_ADDRESS'),
    ...ids,
    labelled('KEP', v('LEGAL_ENTITY_KEP')),
    labelled('Telefon', v('LEGAL_ENTITY_PHONE')),
    labelled('E-posta', supportEmail),
  ];
  return { supportEmail, lines: lines.filter((l): l is string => l !== null) };
}
