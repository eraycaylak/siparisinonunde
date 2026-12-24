// Telefon siparişi formunun saf mantığı (04 §4.13): müşteriden doldurulan alanlar ve teslimat bölgesi seçimi.

import { allNeighborhoods } from '@siparis/core/zones';
import type { CustomerLookupItem, ManualMenuResponse } from '@siparis/core/orders/contracts';
import { formatMoney, searchKey } from '@/lib/format';

/** Bölge seçimi: `n:<mahalle>`, `z:<bölge id>` (yarıçap/harita bölgesi), `out` (listede yok) ya da boş (seçilmedi). */
export type AreaChoice = string;
export const AREA_OUT = 'out';

export interface ContactFields {
  phone: string;
  name: string;
  area: AreaChoice;
  /** Listeden mahalle seçilmediğinde yazılan mahalle adı. */
  neighborhood: string;
  addressLine: string;
  directions: string;
}

export const EMPTY_CONTACT: ContactFields = { phone: '', name: '', area: '', neighborhood: '', addressLine: '', directions: '' };

type Zone = ManualMenuResponse['zones'][number];

const activeZones = (zones: readonly Zone[]) => zones.map((z) => ({ ...z, isActive: true }));

/** Tek listede: mahalleler, konumla tanımlı bölgeler (ad + ücret) ve "listede yok". */
export function areaOptions(zones: readonly Zone[]): { value: AreaChoice; label: string }[] {
  return [
    ...allNeighborhoods(activeZones(zones)).map((n) => ({ value: `n:${n}`, label: n })),
    ...zones.filter((z) => z.kind !== 'neighborhoods').map((z) => ({ value: `z:${z.id}`, label: `${z.name} · ${z.feeKurus ? formatMoney(z.feeKurus) : 'ücretsiz'}` })),
    { value: AREA_OUT, label: 'Listede yok / bölge dışı' },
  ];
}

/** Hiç bölge tanımlı değilse seçilecek bir şey yoktur: doğrudan bölge dışı sayılır. */
export function effectiveArea(area: AreaChoice, zones: readonly Zone[]): AreaChoice {
  return area || (zones.length ? '' : AREA_OUT);
}

/** Önizleme ve kayıt isteğinin ortak bölge alanları; ücreti sunucu hesaplar. */
export function areaRequest(area: AreaChoice, neighborhood: string): { neighborhood?: string; zoneId?: string } {
  if (area.startsWith('n:')) return { neighborhood: area.slice(2) };
  const typed = neighborhood.trim() || undefined;
  return { ...(typed ? { neighborhood: typed } : {}), ...(area.startsWith('z:') ? { zoneId: area.slice(2) } : {}) };
}

/** Müşteri kaydından forma yazılacak değerler. */
export function autofillOf(c: CustomerLookupItem, zones: readonly Zone[]): ContactFields {
  const a = c.addresses?.[0];
  const known = a?.neighborhood ? allNeighborhoods(activeZones(zones)).find((n) => searchKey(n) === searchKey(a.neighborhood!)) : undefined;
  return {
    phone: c.phoneE164 ? `0${c.phoneE164.slice(3)}` : '',
    name: c.name ?? '',
    area: known ? `n:${known}` : '',
    neighborhood: known ? '' : (a?.neighborhood ?? ''),
    addressLine: a?.addressLine ?? '',
    directions: a?.directions ?? '',
  };
}

/** Önceki müşteriden gelip hâlâ aynı duran alanları boşaltır; kasiyerin elle yazdığı değer kalır. */
export function clearAutofill(form: ContactFields, auto: ContactFields | null): ContactFields {
  if (!auto) return form;
  const next = { ...form };
  for (const key of Object.keys(auto) as (keyof ContactFields)[]) if (next[key] === auto[key]) next[key] = '';
  return next;
}

/**
 * Yeni müşterinin değerlerini yazar (önce `clearAutofill` çalışmış olmalı). Elle yazılmış açık adres varsa adres
 * alanlarına hiç dokunulmaz: bir müşterinin mahallesi ile başka bir adres karışmasın.
 */
export function applyAutofill(form: ContactFields, auto: ContactFields): ContactFields {
  const who = { phone: auto.phone || form.phone, name: auto.name || form.name };
  if (!auto.addressLine || form.addressLine.trim()) return { ...form, ...who };
  return { ...auto, ...who };
}
