import { describe, expect, it } from 'vitest';
import type { CustomerLookupItem, ManualMenuResponse } from '@siparis/core/orders/contracts';
import { AREA_OUT, EMPTY_CONTACT, applyAutofill, areaOptions, areaRequest, autofillOf, clearAutofill, effectiveArea } from './phone-order-form';

type Zone = ManualMenuResponse['zones'][number];
const zone = (z: Partial<Zone>): Zone => ({ id: 'z1', name: 'Merkez', kind: 'neighborhoods', neighborhoods: [], feeKurus: 0, minOrderKurus: 0, etaMinutes: 20, ...z });
const zones = [zone({ neighborhoods: ['Medrese', 'Aşağı Nohutlu'] }), zone({ id: 'r3', name: '3 km', kind: 'radius', feeKurus: 3000 })];

const customer = (c: Partial<CustomerLookupItem>) => ({ id: 'c', name: null, phoneMasked: null, orderCount: 1, isBlocked: false, hasNotes: false, lastOrderAt: null, addressCount: 0, ...c }) as CustomerLookupItem;
const withAddress = customer({
  name: 'Paketli Müşteri',
  phoneE164: '+905321110001',
  addresses: [{ id: 'a', label: null, neighborhood: 'medrese', addressLine: 'Lise Caddesi No: 7', directions: 'Zil bozuk' }] as never,
});
const withoutAddress = customer({ name: 'Gelal Müşterisi', phoneE164: '+905321110002', addresses: [] });

describe('müşteriden doldurma', () => {
  it('adresli müşteriden sonra adressiz seçilince ilk müşterinin adresi formda kalmaz', () => {
    const first = autofillOf(withAddress, zones);
    const filled = applyAutofill(EMPTY_CONTACT, first);
    expect(filled).toMatchObject({ phone: '05321110001', area: 'n:Medrese', addressLine: 'Lise Caddesi No: 7' });
    const second = applyAutofill(clearAutofill(filled, first), autofillOf(withoutAddress, zones));
    expect(second).toEqual({ ...EMPTY_CONTACT, phone: '05321110002', name: 'Gelal Müşterisi' });
  });

  it('adı olmayan müşteride eski ad kalmaz', () => {
    const first = autofillOf(withAddress, zones);
    const filled = applyAutofill(EMPTY_CONTACT, first);
    expect(applyAutofill(clearAutofill(filled, first), autofillOf(customer({ phoneE164: '+905321110003' }), zones)).name).toBe('');
  });

  it('elle yazılan adres silinmez ve başka müşterinin mahallesiyle karışmaz', () => {
    const typed = { ...EMPTY_CONTACT, area: AREA_OUT, addressLine: 'Sanayi sitesi 4. blok' };
    expect(clearAutofill(typed, autofillOf(withAddress, zones)).addressLine).toBe('Sanayi sitesi 4. blok');
    expect(applyAutofill(typed, autofillOf(withAddress, zones))).toMatchObject({ area: AREA_OUT, addressLine: 'Sanayi sitesi 4. blok', phone: '05321110001' });
  });
});

describe('bölge seçimi', () => {
  it('yarıçap/harita bölgeleri ücretiyle listelenir ve isteğe zoneId olarak girer', () => {
    const options = areaOptions(zones);
    expect(options.map((o) => o.value)).toEqual(['n:Aşağı Nohutlu', 'n:Medrese', 'z:r3', AREA_OUT]);
    expect(options[2]!.label).toContain('30');
    expect(areaRequest('z:r3', ' Köseoğlu ')).toEqual({ neighborhood: 'Köseoğlu', zoneId: 'r3' });
    expect(areaRequest('n:Medrese', 'eski yazı')).toEqual({ neighborhood: 'Medrese' });
    expect(areaRequest(AREA_OUT, '')).toEqual({});
  });

  it('seçim yapılmadan bölge dışı sayılmaz; hiç bölge yoksa doğrudan bölge dışıdır', () => {
    expect(effectiveArea('', zones)).toBe('');
    expect(effectiveArea('', [])).toBe(AREA_OUT);
  });
});
