// Şablonların ortak parçaları: adresler, tarih biçimi ve selamlama. Bağlantılar yalnız APP_BASE_URL köküyle kurulur.

import { DEFAULT_TIMEZONE, formatClockTR, localDateString } from '@siparis/core';
import type { EmailBlock } from './layout';

/** "6 Ocak 2027 Çarşamba" (Europe/Istanbul) */
export function dateTR(d: Date): string {
  return new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'long', year: 'numeric', weekday: 'long', timeZone: DEFAULT_TIMEZONE }).format(d);
}

/** Konu satırı için kısa tarih: "6 Ocak" */
export function shortDateTR(d: Date): string {
  return new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'long', timeZone: DEFAULT_TIMEZONE }).format(d);
}

/** "6 Ocak 2027 Çarşamba, saat 14.30" */
export function dateTimeTR(d: Date): string {
  return `${dateTR(d)}, saat ${formatClockTR(d)}`;
}

/** Yerel gün anahtarı (tekilleştirme): 'YYYY-MM-DD' */
export const dayKey = (d: Date): string => localDateString(d);

export function panelUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, '')}${path}`;
}

/** "Merhaba Eray Usta, …" (ad gösterilemiyorsa "Merhaba, …") */
export function greeting(name: string | null, rest: string): EmailBlock {
  return { kind: 'p', text: `Merhaba${name ? ` ${name}` : ''}, ${rest}` };
}

/** "Bozok Pide için" ya da ad gösterilemiyorsa "işletmeniz için" */
export const forBusiness = (business: string | null): string => (business ? `${business} için` : 'işletmeniz için');
