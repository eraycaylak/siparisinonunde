import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiFetch, apiPath, errorMessage, fieldErrorsOf, withQuery } from './api';

describe('api yardımcıları', () => {
  it('yol çözümleme', () => {
    expect(apiPath('/auth/me')).toBe('/api/v1/auth/me');
    expect(apiPath('auth/me')).toBe('/api/v1/auth/me');
    expect(apiPath('/api/v1/panel/stream')).toBe('/api/v1/panel/stream');
    expect(withQuery('/x', { a: 1, b: '', c: null, d: 'ş' })).toBe('/x?a=1&d=%C5%9F');
  });

  it('alan hataları: API issues biçimi, İngilizce mesaj yerine Türkçe', () => {
    const err = new ApiError(400, 'validation_error', 'Gönderilen bilgiler geçersiz.', {
      issues: [
        { path: '/email', message: 'Invalid email address' },
        { path: '/phone', message: 'Telefon geçersiz.' },
      ],
    });
    expect(fieldErrorsOf(err)).toEqual({ email: 'Bu alanı kontrol edin.', phone: 'Telefon geçersiz.' });
  });

  it('alan hataları: zod dizi ve fieldErrors', () => {
    expect(fieldErrorsOf(new ApiError(422, 'x', 'm', [{ path: ['name'], message: 'Ad gerekli.' }]))).toEqual({ name: 'Ad gerekli.' });
    expect(fieldErrorsOf(new ApiError(422, 'x', 'm', { fieldErrors: { city: ['İl gerekli.'] } }))).toEqual({ city: 'İl gerekli.' });
  });

  it('hata metni', () => {
    expect(errorMessage(new ApiError(0, 'network_error', 'Sunucuya ulaşılamadı.'))).toBe('Sunucuya ulaşılamadı.');
    expect(errorMessage(new Error('x'), 'Varsayılan')).toBe('Varsayılan');
  });
});

describe('apiFetch zaman aşımı', () => {
  afterEach(() => vi.unstubAllGlobals());
  /** Yanıtı hiç gelmeyen sunucu; yalnız kesilince reddeder. */
  const hang = (init?: RequestInit) =>
    new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('x', 'AbortError'))));

  it('süre dolunca network_error döner (yeniden denenebilir), çağıranın iptali iptal olarak kalır', async () => {
    vi.stubGlobal('fetch', vi.fn((_: string, init?: RequestInit) => hang(init)));
    await expect(apiFetch('/x', { timeoutMs: 20 })).rejects.toMatchObject({ status: 0, code: 'network_error' });
    const ctrl = new AbortController();
    const p = apiFetch('/x', { timeoutMs: 5_000, signal: ctrl.signal });
    ctrl.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('başlıklar gelip gövde takılırsa da kesilir', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_: string, init?: RequestInit) => {
        const body = new ReadableStream({ start: (c) => init?.signal?.addEventListener('abort', () => c.error(new DOMException('x', 'AbortError'))) });
        return new Response(body, { headers: { 'content-type': 'application/json' } });
      }),
    );
    await expect(apiFetch('/x', { timeoutMs: 20 })).rejects.toMatchObject({ status: 0, code: 'network_error' });
  });

  it('zamanında gelen yanıt etkilenmez', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"a":1}', { headers: { 'content-type': 'application/json' } })));
    await expect(apiFetch('/x', { timeoutMs: 1_000 })).resolves.toEqual({ a: 1 });
  });
});
