import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import { accountEmailModel, canPostponePassword, isTokenInvalid, mustSetPassword, passwordError, type AccountStatus } from './account';

const account = (over: Partial<AccountStatus> = {}): AccountStatus => ({
  emailMasked: 'a***@ornek.com',
  emailVerified: false,
  hasPassword: false,
  welcomeEmail: 'pending',
  verificationRequired: false,
  ...over,
});

describe('hesap e-postasının anlatımı (14 §12.6 "Ekran dili")', () => {
  it('"gönderdik" yalnız e-posta gerçekten gittiyse yazılır', () => {
    for (const hasPassword of [true, false]) {
      for (const welcomeEmail of ['none', 'pending', 'failed'] as const) {
        const m = accountEmailModel(account({ welcomeEmail, hasPassword }));
        expect(`${m?.title} ${m?.body}`, welcomeEmail).not.toMatch(/gönderdik/);
      }
      expect(accountEmailModel(account({ welcomeEmail: 'sent', hasPassword }))?.title).toMatch(/gönderdik/);
    }
  });

  it('bekleyen e-posta varken yeniden gönder yok; gidemeyen ve gitmiş olanda var', () => {
    expect(accountEmailModel(account({ welcomeEmail: 'pending' }))?.canResend).toBe(false);
    expect(accountEmailModel(account({ welcomeEmail: 'failed' }))?.canResend).toBe(true);
    expect(accountEmailModel(account({ welcomeEmail: 'sent' }))?.canResend).toBe(true);
  });

  it('doğrulanmış ya da hiç e-posta üretilmemiş (eski) hesapta kart yok', () => {
    expect(accountEmailModel(account({ emailVerified: true, welcomeEmail: 'sent' }))).toBeNull();
    expect(accountEmailModel(account({ welcomeEmail: 'none' }))).toBeNull();
  });
});

describe('parola adımı', () => {
  it('e-posta gitmediyse atlanamaz; gittiyse sonraya bırakılabilir', () => {
    expect(mustSetPassword(account({ welcomeEmail: 'pending' }))).toBe(true);
    expect(mustSetPassword(account({ welcomeEmail: 'failed' }))).toBe(true);
    expect(mustSetPassword(account({ welcomeEmail: 'none' }))).toBe(true);
    expect(mustSetPassword(account({ welcomeEmail: 'sent' }))).toBe(false);
    expect(canPostponePassword(account({ welcomeEmail: 'sent' }))).toBe(true);
    expect(mustSetPassword(account({ hasPassword: true }))).toBe(false);
    // Destek görünümünde hesap durumu yoktur
    expect(mustSetPassword(null)).toBe(false);
  });

  it('uzunluk kuralı sunucuyla aynı (8–200)', () => {
    expect(passwordError('1234567')).toMatch(/en az 8/);
    expect(passwordError('12345678')).toBeNull();
    expect(passwordError('x'.repeat(201))).toMatch(/en çok 200/);
  });
});

describe('bağlantı hatası', () => {
  it('geçersiz bağlantı ile ağ hatası karışmaz', () => {
    expect(isTokenInvalid(new ApiError(400, 'token_invalid', 'x'))).toBe(true);
    expect(isTokenInvalid(new ApiError(0, 'network_error', 'x'))).toBe(false);
    expect(isTokenInvalid(new ApiError(429, 'rate_limited', 'x'))).toBe(false);
  });
});
